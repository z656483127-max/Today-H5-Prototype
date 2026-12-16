// 消息会话应用服务（L4）：消息页读取与表情叠加；入口只调本服务。
import { createMessageStore, MAIN_CONVERSATION, validMessageKey } from '../messageStore.js';
export { createMessageStore, MAIN_CONVERSATION };
import { createMemoryStore } from '../memory.js';
import { listPending, removePending } from '../extractStore.js';
import { retireChatTurnEvents } from '../../store/eventCommands.js';
export { defaultFeedbackStore } from '../feedback.js';
export { withMessageReactions } from '../messageReactions.js';

// 指令型对话轮落账（cc 2026-12-06，DSH 代码审计 ⑥）：「记住：X」「X 别再提了」前端直写记忆/禁忌口，
// 不经 /api/chat——这一轮不进消息账本，聊天记录与记忆账本对不上（换设备/刷新后这轮对话消失）。
// 写成功后由服务端把"用户原话 + 服务端拼的回执"按同一 turnId 落进会话（回执 mode=rule，不是模型说的）。
// 尽力而为：落账失败不回滚已成功的记忆写入，结果里如实带 turnRecorded:false。
/** 读本会话最近消息供 L5 路由/入口使用（L4→L3 归属正确；读失败返回空数组，保持 fail-open）。 */
export function recentChatMessages({ actor, conversationId = '', limit = 12 } = {}) {
  try {
    const r = createMessageStore().list({ actor, conversationId, limit });
    return r && r.ok && Array.isArray(r.items) ? r.items : [];
  } catch { return []; }
}
export function recordCommandTurn(actor, turn, replyText) {
  if (!turn || typeof turn !== 'object') return null;
  const conversationId = turn.conversationId ?? MAIN_CONVERSATION;
  const turnId = typeof turn.turnId === 'string' ? turn.turnId : '';
  const utterance = typeof turn.utterance === 'string' ? turn.utterance.trim().slice(0, 2000) : '';
  if (!validMessageKey(conversationId) || !validMessageKey('user-' + turnId) || !turnId || !utterance) return { ok: false, code: 'messages.invalid_input' };
  try {
    const store = createMessageStore();
    const user = store.append({ actor, conversationId, id: 'user-' + turnId, role: 'user', text: utterance });
    if (!user.ok) return user;
    return store.append({ actor, conversationId, id: 'assistant-' + turnId, role: 'assistant', text: replyText, mode: 'rule' });
  } catch { return { ok: false, code: 'messages.storage_error' }; }
}

// 聊天里「删除这条」（cc 2026-12-08，Today 标准：用户说过的话能删）：R2 r2-forget-003 暴露——顺口说的话只成候选、
// 没成事实，记忆页删不了。这里按原文删：这人所有会话里同样的这句话（和紧跟的复述回复）就地墓碑；
// 留删除指纹，情景记忆不再捞回；由这句话抽出来、还没确认的候选一并撤下。已确认的事实不动（在记忆页单独删）。
export function forgetUtterance(actor, text) {
  const want = String(text || '').trim();
  if (!want || want.length > 64000) return { ok: false, code: 'messages.invalid_input', message: '要删的原话不能为空' };
  const r = createMessageStore().redactUserUtterances({ actor, matches: (t) => String(t || '').trim() === want });
  if (!r.ok) return r;
  // P0-1 配套：原话墓碑后，事件层同一轮的 chat/voice 事件正文也必须可删（事件 id 按轮确定性派生）。
  let retiredEvents = 0;
  try {
    for (const hit of r.redacted || []) {
      const retired = retireChatTurnEvents({ actor, conversationId: hit.conversationId, messageId: hit.id });
      if (retired.ok) retiredEvents += retired.removed.length;
    }
  } catch { /* 事件墓碑失败不影响原话删除主链 */ }
  let erasure = { ok: true };
  try { erasure = createMemoryStore().rememberErasure(actor, want); } catch (e) { erasure = { ok: false }; }
  let candidates = 0;
  try {
    for (const p of listPending(actor, { limit: 200 }) || []) {
      if (String(p.originText || '').trim() === want && removePending(actor, p.id)?.removed) candidates++;
    }
  } catch { /* 候选撤不下不影响原话删除 */ }
  return { ok: true, redacted: r.redacted.length, texts: r.texts, candidates, retiredEvents, erasure: erasure.ok !== false };
}
