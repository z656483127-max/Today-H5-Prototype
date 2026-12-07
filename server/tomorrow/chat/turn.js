import { deriveEmotion } from '../emotion.js';
import { uid } from '../../../lib/store.js';
import { createMessageStore, MAIN_CONVERSATION, MESSAGE_PAGE_LIMIT, validMessageKey } from '../messageStore.js';
import { recordUsage } from '../usageLedger.js';
import { generateReply } from './reply.js';
import { buildEarlierDigest, DIGEST_SOURCE_LIMIT } from './digest.js';

const activeTurns = new Set();

// 任务草案占位（application/plans.js 写的「行动草案：X」）不是助手说过的话：原样进历史，真模型会照抄格式——
// 交叉验证实测：建过两件任务后说「取消明天的面试」，模型回「行动草案：取消面试」，既没调工具也没回话（cc 2026-12-07）。
// 进模型前改写成一句事实陈述；存储与前端展示不变。
export function planEcho(item) {
  const text = String((item && item.text) || '');
  if (!item || item.role !== 'assistant' || !item.planRunId) return text;
  const title = text.replace(/^行动草案[：:]\s*/u, '').trim() || '一件事';
  // 写成一句自然的回执（模型照这个口吻说话没问题），不用括号旁白——真机二测：括号旁白也会被照抄。
  return '好，「' + title + '」我收成任务草案了，你点确认就建成任务。';
}

function countTokens(actor, model, usage) {
  try {
    recordUsage({ actor, kind: 'chat', model: model.model || model.name || '',
      inputTokens: Number(usage.prompt_tokens || 0), outputTokens: Number(usage.completion_tokens || 0) });
  } catch { /* Token statistics are best effort. */ }
}

export function openChatTurn({ actor, conversationId = MAIN_CONVERSATION, turnId = uid('turn'), text, signal }) {
  const fail = (code, message, status) => ({ ok: false, code, message, status });
  if (!validMessageKey(conversationId)) return fail('messages.invalid_input', '会话编号不合法', 400);
  if (signal.aborted) return fail('chat.cancelled', '请求已取消', 409);
  const turnKey = JSON.stringify([actor, conversationId]);
  if (activeTurns.has(turnKey)) return fail('chat.turn_in_progress', '该轮正在生成，请稍后重试', 409);

  const store = createMessageStore();
  const scope = { actor, conversationId };
  const user = store.append({ ...scope, id: 'user-' + turnId, role: 'user', text });
  if (!user.ok) return fail(user.code, user.message, user.code === 'messages.conflict' ? 409 : 503);

  const assistantId = 'assistant-' + turnId;
  const seq = user.item.seq;
  const read = store.list({
    ...scope, cursor: seq > 1 ? seq + ':' + seq : undefined, limit: 11, missing: [assistantId], includeTaskTurns: process.env.TOMORROW_CHAT_LONG_TASK_CONTEXT === '1',
  });
  if (!read.ok) return fail(read.code, read.message, 503);
  const replay = read.missingItems.find((item) => item.role === 'assistant');
  if (!replay && seq < user.highWatermark) {
    return fail('chat.turn_superseded', '这轮之后已有新消息，请重新发送', 409);
  }
  const history = read.items.filter((item) => item.seq < seq && item.mode !== 'mock').reverse()
    .map((item) => ({ role: item.role, content: planEcho(item) }));
  history.push({ role: 'user', content: text });
  // M1 对话压缩：窗口外的旧轮压成「前情」摘要（读失败只少一段前情，不阻断对话）
  let earlier = null;
  if (!replay && read.hasMore && read.nextCursor) {
    try {
      const older = store.list({ ...scope, cursor: read.nextCursor, limit: Math.min(DIGEST_SOURCE_LIMIT, MESSAGE_PAGE_LIMIT) });
      if (older.ok) {
        const digest = buildEarlierDigest(older.items.filter((item) => item.mode !== 'mock').reverse()
          .map((item) => ({ role: item.role, content: item.text })));
        if (digest.text) earlier = { ...digest, sourceMore: !!older.hasMore };
      }
    } catch { earlier = null; }
  }

  activeTurns.add(turnKey);
  return {
    ok: true, actor, conversationId, turnId, text, history, taskTurns: read.taskTurns && [...(seq > 1 ? read.taskTurns : []), text], replay, user: user.item, earlier,
    generate(reply, { signal, dispatch, emit }) {
      return generateReply({ actor, reply, signal, dispatch, emit, onUsage: (usage) => countTokens(actor, reply.model, usage) });
    },
    emotion() { return deriveEmotion({ actor, text: text.trim() }); },
    saveReply(text, mode) {
      return store.append({ ...scope, id: assistantId, role: 'assistant', text, mode });
    },
    release() { activeTurns.delete(turnKey); },
  };
}
