import { deriveEmotion } from '../emotion.js';
import { uid } from '../../../lib/store.js';
import { createMessageStore, MAIN_CONVERSATION, MESSAGE_PAGE_LIMIT, validMessageKey, isRedacted, isQaTraceText } from '../messageStore.js';
import { recordUsage } from '../usageLedger.js';
import { generateReply, historyCharCap, modelCopyOfReply } from './reply.js';
import { buildEarlierDigest, DIGEST_SOURCE_LIMIT } from './digest.js';
import { annotateRelativeDays } from '../relativeDayNote.js';
import { isTaskOp } from '../memory/episodes.js';
import { receiptNotesFor } from './receiptStatus.js';

// 会话级互斥锁：turnKey → 本次 openChatTurn 独有的 token（不是 turnId 字符串）。
// 用 token 校验所有权，release() 只能释放自己持有的那把锁；即使旧轮提前放过锁、后续重试/新一轮又拿到同 key 的锁，
// 旧轮 finally 里再 release 也不会误删新轮的锁。锁的释放点在 application/chat.js（正常轮：assistant+receipts 落盘后
// 的 finally；计划路径：交付落盘后；失败路径：finally），任何路径都不允许在回复/回执持久化之前释放。
const activeTurns = new Map();

// 任务草案占位（application/plans.js 写的「行动草案：X」）不是助手说过的话：原样进历史，真模型会照抄格式——
// 交叉验证实测：建过两件任务后说「取消明天的面试」，模型回「行动草案：取消面试」，既没调工具也没回话（cc 2026-12-07）。
// 进模型前改写成一句事实陈述；存储与前端展示不变。
// S2 时间推理（cc 2026-12-07，记忆基准交叉验证发现）：整段会话进窗口后，几天前说的「下周三」和今天在模型眼里没有区别——
// 真机 5 次里 3 次按今天推成 12-16（应为说话那天的下周三 12-09）。对标 Mem0 时间推理 / Today 历史带时间：
// 不是今天说的用户话，前面标上「[12月1日 周二]」，相对时间就有了锚点。只进模型副本，不改存储与前端。
const WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
// 业务时区（北京）日期部件——不能用机器本地时区（UTC-8 会把 +08:00 的时间算成前一天）
const BIZ_FMT = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' });
function bizDayParts(ms) {
  const parts = BIZ_FMT.formatToParts(new Date(ms));
  const get = (t) => Number((parts.find((p) => p.type === t) || {}).value);
  return { y: get('year'), m: get('month'), d: get('day') };
}
export function dayTag(item, nowMs = Date.now()) {
  if (!item || item.role !== 'user') return '';
  const raw = item.ts ?? item.createdAt;
  const at = typeof raw === 'number' ? raw : Date.parse(raw || '');
  if (!Number.isFinite(at)) return '';
  const d = bizDayParts(at); const n = bizDayParts(nowMs);
  if (d.y === n.y && d.m === n.m && d.d === n.d) return '';
  // 周几按业务时区日期算
  const utcNoon = Date.UTC(d.y, d.m - 1, d.d, 12);
  const wd = new Date(utcNoon).getUTCDay();
  return '[' + d.m + '月' + d.d + '日 ' + WEEK[wd] + '] ';
}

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

export function openChatTurn({ actor, conversationId = MAIN_CONVERSATION, turnId = uid('turn'), text, signal, noMemory = false }) {
  const fail = (code, message, status) => ({ ok: false, code, message, status });
  if (!validMessageKey(conversationId)) return fail('messages.invalid_input', '会话编号不合法', 400);
  if (signal.aborted) return fail('chat.cancelled', '请求已取消', 409);
  const turnKey = JSON.stringify([actor, conversationId]);
  if (activeTurns.has(turnKey)) return fail('chat.turn_in_progress', '该轮正在生成，请稍后重试', 409);

  const store = createMessageStore();
  const scope = { actor, conversationId };
  const user = store.append({ ...scope, id: 'user-' + turnId, role: 'user', text, ...(noMemory === true ? { private: true } : {}) });
  if (!user.ok) return fail(user.code, user.message, user.code === 'messages.conflict' ? 409 : 503);
  // R-01（事件层 P1）：聊天/语音原文事件不由本函数写。唯一生产入口是 application/chat.js
  // beginChat → store/eventCommands.recordChatTurn/recordVoiceTurn（158 主链，含完整 T1-T9 标签与
  // 会话轮锚点、启用候选管线时按轮派生候选）。这里不再调用 events/record.recordUtteranceEvent：
  // 两套 sourceKey（chat|conv|turn|user vs utterance:chat:…）会给同一句话写两行（线上 136 轮 = 272 条）。

  const assistantId = 'assistant-' + turnId;
  const seq = user.item.seq;
  const read = store.list({
    ...scope, cursor: seq > 1 ? seq + ':' + seq : undefined, limit: MESSAGE_PAGE_LIMIT, missing: [assistantId], includeTaskTurns: process.env.TOMORROW_CHAT_LONG_TASK_CONTEXT === '1',
    // ② 多轮回传：联网轮次的 server_tool_calls（含 signature/kind）只在服务端历史装配时读取，客户端读面仍剥离。
    includeServerTools: true,
  });
  if (!read.ok) return fail(read.code, read.message, 503);
  // S1 上下文扩容（cc 2026-12-07，对标 Today：整段会话进窗口）：此前每轮只取最近 11 条，其余压成前情摘要。
  // 现在按页往前读，直到读完或原文量到窗口能装的上限（输入预算按 0.6 token/字折算）。
  // 上限内的原文整段进历史；超出上限的部分（含再往前一页）压成「前情」——不再有"既不在窗口、也不在摘要"的消息。
  const replay = read.missingItems.find((item) => item.role === 'assistant');
  if (!replay && seq < user.highWatermark) {
    return fail('chat.turn_superseded', '这轮之后已有新消息，请重新发送', 409);
  }
  const cap = historyCharCap();
  const items = [...read.items];
  let tail = read;
  let collected = items.reduce((n, it) => n + String(it.text || '').length, 0);
  for (let pages = 1; tail.hasMore && tail.nextCursor && collected < cap && pages < 400; pages++) {
    const more = store.list({ ...scope, cursor: tail.nextCursor, limit: MESSAGE_PAGE_LIMIT, includeServerTools: true });
    if (!more.ok) break;
    items.push(...more.items);
    collected += more.items.reduce((n, it) => n + String(it.text || '').length, 0);
    tail = more;
  }
  // R7.2 QA：旧 QA 测试会话（GA26/验收任务等）原话仍存史，但不进模型上下文/前情，避免周复盘把测试会当成用户上周做过的事。
  const usable = items.filter((item) => item.seq < seq && item.mode !== 'mock' && !isRedacted(item) && !isQaTraceText(item.text)); // 新→旧（删掉的原话墓碑不进模型副本）
  const kept = [];
  const overflow = [];
  let used = String(text || '').length;
  for (const item of usable) {
    const len = String(item.text || '').length;
    if (!overflow.length && used + len <= cap) { kept.push(item); used += len; } else overflow.push(item);
  }
  const nowMs = Date.now();
  // 相对日期按说话那天算好注在后面（R1 基准：模型自己算「下下周三」「下周四」常错），只进模型副本
  const noteOf = (item) => { const at = typeof item.ts === 'number' ? item.ts : Date.parse(item.ts || ''); return item.role === 'user' ? annotateRelativeDays(planEcho(item), at) : (item.planRunId ? planEcho(item) : modelCopyOfReply(item.text)); };
  // 没回上的旧请求（那一轮出错/中断，后面紧跟着又是他的话）：e2e 交叉验证（cc 2026-12-07，接口 402 期间）——
  // 下一轮模型把这些当成待办一口气"补办"，说「交水费取消了」「买洗衣液改到后天了」，其实一件没动。
  // 只标「让我办事」的句子（取消/改时间/提醒我…，与情景原话打标同一口径）；有没有回复按全部消息看（mock 回复也算回过）。只进模型副本。
  const ordered = kept.reverse();
  const all = [...items].sort((a, b) => a.seq - b.seq);
  const answered = new Set(all.filter((it, i) => it.role === 'user' && all[i + 1] && all[i + 1].role === 'assistant').map((it) => it.id));
  const UNANSWERED = '〔这句当时没回上（系统出错），已经过去了；他没再提就别补着办，也别说办了〕';
  // 20261217-03：带执行回执的助手消息补一行系统执行记录（按真实存储核对现状），避免下一轮把规则链路建好的提醒当成编的而道歉改口。
  let receiptNotes = new Map();
  try { receiptNotes = receiptNotesFor(actor, ordered, { nowMs }); } catch { receiptNotes = new Map(); }
  const history = ordered.map((item) => ({ role: item.role,
    content: dayTag(item, nowMs) + noteOf(item) + (item.role === 'user' && !answered.has(item.id) && isTaskOp(item.text) ? UNANSWERED : '')
      + (item.role === 'assistant' && receiptNotes.has(item.id) ? '\n' + receiptNotes.get(item.id) : ''),
    // ② 官方联网工具多轮（文档「多轮对话」）：带 kind/signature 的调用块随助手消息原样回传——
    //    阅读链接的网页正文只在 signature 里，不回传就拼不回上下文；搜索结果/思考不会进上下文，只保留正文。
    ...(item.role === 'assistant' && Array.isArray(item.serverToolCalls) && item.serverToolCalls.length
      ? { server_tool_calls: item.serverToolCalls }
      : {}) }));
  history.push({ role: 'user', content: text });
  // M1 对话压缩：放不进窗口的旧轮压成「前情」摘要（读失败只少一段前情，不阻断对话）
  let earlier = null;
  if (!replay && (overflow.length || (tail.hasMore && tail.nextCursor))) {
    try {
      let source = overflow.slice(0, DIGEST_SOURCE_LIMIT);
      let sourceMore = overflow.length > DIGEST_SOURCE_LIMIT;
      if (source.length < DIGEST_SOURCE_LIMIT && tail.hasMore && tail.nextCursor) {
        const older = store.list({ ...scope, cursor: tail.nextCursor, limit: Math.min(DIGEST_SOURCE_LIMIT - source.length, MESSAGE_PAGE_LIMIT) });
        if (older.ok) { source = source.concat(older.items.filter((item) => item.mode !== 'mock' && !isRedacted(item))); sourceMore = !!older.hasMore; }
        else sourceMore = true;
      }
      const digest = buildEarlierDigest(source.reverse().map((item) => ({ role: item.role, content: item.text })));
      if (digest.text) earlier = { ...digest, sourceMore };
    } catch { earlier = null; }
  }

  const lockToken = Symbol('turn:' + turnId);
  activeTurns.set(turnKey, lockToken);
  return {
    ok: true, actor, conversationId, turnId, text, noMemory: noMemory === true || user.item?.private === true, history, taskTurns: read.taskTurns && [...(seq > 1 ? read.taskTurns : []), text], replay, user: user.item, earlier,
    generate(reply, { signal, dispatch, emit }) {
      return generateReply({ actor, reply, signal, dispatch, emit, onUsage: (usage) => countTokens(actor, reply.model, usage) });
    },
    emotion() { return deriveEmotion({ actor, text: text.trim() }); },
    saveReply(text, mode, meta = null, receipts = null) {
      // ② 联网轮次的调用块/引用随回复持久化（多轮由 history 原样回传 signature；引用供刷新后展示）。
      //    大小/形状归一在 lib/llm.js 生成回复时已做（suiteCallsPersistable / suiteCitationsPersistable）；
      //    这里只做数组守卫，附加字段异常不把已生成的回复判失败。
      const serverToolCalls = meta && Array.isArray(meta.serverToolCalls) && meta.serverToolCalls.length ? meta.serverToolCalls : null;
      const citations = meta && Array.isArray(meta.citations) && meta.citations.length ? meta.citations : null;
      // 2026-12-14 P0-4：工作域回执（event/reminder/routine/artifact/taboo/memory）随 assistant 消息落库；
      // 空数组/缺省不写该字段（旧消息与新普通消息键集保持原样）。
      const receiptList = Array.isArray(receipts) && receipts.length ? receipts : null;
      return store.append({ ...scope, id: assistantId, role: 'assistant', text, mode,
        ...(serverToolCalls ? { serverToolCalls } : {}), ...(citations ? { citations } : {}),
        ...(receiptList ? { receipts: receiptList } : {}) });
    },
    // PF-05：断流持久标记（刷新/换设备后仍能提示）；同 turnId 重试成功时清掉旧标记。
    markInterrupted(interrupted) {
      return store.setInterrupted({ ...scope, id: 'user-' + turnId, interrupted });
    },
    // 幂等 + 所有权校验：只删除本次 turn 自己加的锁（token 相等）。重复 release / 旧轮晚到的 finally 都是 no-op。
    release() { if (activeTurns.get(turnKey) === lockToken) activeTurns.delete(turnKey); },
  };
}
