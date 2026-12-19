import { createHash } from 'node:crypto';
import { BillingDispatchError, createProviderDispatch } from '../billing/providerDispatch.js';
import { openChatTurn } from '../chat/turn.js';
import { runtimeV1Enabled, invoke } from '../runtime/registry.js';
import { defaultCatalogOnce, runChatTool } from '../runtime/catalog.js';
import { createCapUsage, recordSuiteUse } from '../runtime/capUsage.js';
import { createRunLedger, traceEmit } from '../runtime/runLedger.js';
import { addEvalCandidate } from '../evalInbox.js';
import { isNoMemory } from '../noMemoryStore.js';
import { runPlannedTurn } from './planRuns.js'; // C 线 · 底座第三期：主控拆计划（TOMORROW_PLAN_V1 默认关）
import { prepareOwnerReply } from '../chat/context.js';
import { storeCompletedTurnMemory } from '../chat/admission.js';
import { qaCardV2Enabled } from '../askStore.js';
import { recordAsk } from './asks.js';
import { autoCompleteSpoken } from './cardTaskSync.js';
import { rememberExplicit } from './explicitMemory.js';
import { autoCommitEnabled, memoryReceiptItems, noRecordRefersBack } from '../memory/autoCommit.js';
import { retractLatestTurnPending } from '../extractStore.js';
import { recordRejections } from '../extractNegative.js';
import { rememberCommitment } from './agentCommitments.js';
import { qualityEmit } from '../quality/turn.js';
import { createQualityPrecheck } from '../quality/precheck.js';
import { runWithModelFallback } from '../contracts/modelFallback.js';
import { createModelFallbackRecorder } from './modelFallback.js';
import { recordChatTurn, recordVoiceTurn, recordInjectionEvent, recordTurnSnapshotEvent } from '../../store/eventCommands.js';
import { turnSnapshotOf, turnSnapshotEnabled } from '../events/turnSnapshot.js';
import { decisionShadowOf, decisionShadowLine, decisionShadowEnabled } from '../chat/decisionShadow.js';
import { injectionSnapshotOf } from '../memory/injectionSnapshot.js';
import { prefetchSemanticRecall } from '../memory/semanticIndex.js';
import { startSemanticShadow } from '../readModels/semanticShadow.js'; // 任务卡 20261217-02 P1：语义判断影子期（TOMORROW_SEMANTIC_JUDGE=shadow，默认关）

// 2026-12-14 P0-4（历史回执可重建，additive）：把聊天轮里 generateReply emit 的领域事件收成 receipts，
// 随 assistant 消息一起落库（旧消息没有该字段照常可读）。只增不改既有 SSE/消息字段；
// 采集发生在 application/chat.js 这一层（规则分支、工具分支、followup 的 reminder.created 都经过这里的 emit）。
const RECEIPT_MAX = 64;
const RECEIPT_DOC_TEMPLATES = new Set(['proposal', 'weekly', 'review', 'plan']);
const RECEIPT_VISUAL_TEMPLATES = new Set(['project-status', 'timeline', 'compare', 'data-report', 'retro']);
const receiptInt = (value) => {
  const n = Number(value);
  return Number.isInteger(n) && n >= 0 ? n : null;
};
// 事件视图里的 reminders 是分钟数字数组（normalizeReminders → [0,15,...]）；兼容对象形状 [{minutesBefore}]。
const reminderMinutesOf = (list) => {
  const out = [];
  for (const item of Array.isArray(list) ? list : []) {
    const m = typeof item === 'number' ? item
      : (item && typeof item === 'object' ? (item.minutesBefore ?? item.minutes) : null);
    if (Number.isInteger(m) && m >= 0 && !out.includes(m)) out.push(m);
  }
  return out.sort((a, b) => a - b);
};

export function createReceiptCollector() {
  const receipts = [];
  const eventsById = new Map(); // eventId -> { title, start, reminders: number[] }（补工具分支的 reminder 回执用）
  const reminderSeen = new Set();
  const reminderOrdinal = new Map();

  const push = (event, data) => {
    if (!data || typeof data !== 'object' || receipts.length >= RECEIPT_MAX) return;
    if (event === 'event.created') {
      const ev = data.event;
      if (!ev || typeof ev !== 'object' || ev.id === undefined || ev.id === null) return;
      const eventId = String(ev.id);
      const title = typeof ev.title === 'string' ? ev.title : '';
      const start = typeof ev.start === 'string' ? ev.start : null;
      eventsById.set(eventId, { title, start, reminders: reminderMinutesOf(ev.reminders) });
      receipts.push({
        kind: 'event', eventId, title, start,
        ...(typeof ev.end === 'string' && ev.end ? { end: ev.end } : {}),
        allDay: ev.allDay === true,
      });
      return;
    }
    if (event === 'reminder.created') {
      if (data.eventId === undefined || data.eventId === null) return;
      const eventId = String(data.eventId);
      const known = eventsById.get(eventId) || null;
      const dataMinutes = receiptInt(data.minutesBefore);
      const dataFireAt = typeof data.fireAt === 'string' && Number.isFinite(Date.parse(data.fireAt)) ? data.fireAt : null;
      let minutesBefore = dataMinutes;
      const startMs = known && typeof known.start === 'string' ? Date.parse(known.start) : NaN;
      const ordinal = reminderOrdinal.get(eventId) || 0;
      reminderOrdinal.set(eventId, ordinal + 1);
      // 现有 event 视图只用分钟数字；若上游 reminder.created 丢了 minutesBefore（undefined），
      // 用同轮 event.created 的 event.reminders + start 反推，保证回执里 eventId/minutesBefore/fireAt 可用。
      if (minutesBefore === null && known && known.reminders.length) {
        let picked = null;
        if (dataFireAt && Number.isFinite(startMs)) {
          const hit = known.reminders.find((m) => startMs - m * 60000 === Date.parse(dataFireAt));
          if (hit !== undefined) picked = hit;
        }
        if (picked === null) picked = known.reminders[ordinal] ?? known.reminders[known.reminders.length - 1];
        if (picked !== undefined && picked !== null) minutesBefore = picked;
      }
      if (minutesBefore === null && dataFireAt && Number.isFinite(startMs)) {
        const diff = Math.round((startMs - Date.parse(dataFireAt)) / 60000);
        if (diff >= 0) minutesBefore = diff;
      }
      if (minutesBefore === null) minutesBefore = 0;
      let fireAt = dataFireAt;
      if (Number.isFinite(startMs)) {
        const computed = new Date(startMs - minutesBefore * 60000).toISOString();
        // 以 event.start − minutesBefore 为准（上游 payload 少了 minutesBefore 时 fireAt 可能也是按 0 算的）
        if (dataMinutes === null || !fireAt || Date.parse(fireAt) !== Date.parse(computed)) fireAt = computed;
      }
      const title = typeof data.title === 'string' && data.title ? data.title : (known ? known.title : '');
      const key = eventId + '|' + minutesBefore + '|' + (fireAt || '');
      if (reminderSeen.has(key)) return;
      reminderSeen.add(key);
      receipts.push({ kind: 'reminder', eventId, title, minutesBefore, ...(fireAt ? { fireAt } : {}) });
      return;
    }
    if (event === 'routine.created') {
      const r = data.routine;
      if (!r || typeof r !== 'object' || r.id === undefined || r.id === null) return;
      receipts.push({
        kind: 'routine', routineId: String(r.id), title: typeof r.title === 'string' ? r.title : '',
        schedule: r.schedule && typeof r.schedule === 'object' ? r.schedule : null,
      });
      return;
    }
    if (event === 'artifact.created') {
      const hash = typeof data.hash === 'string' ? data.hash : '';
      if (!hash) return;
      const template = typeof data.template === 'string' && data.template ? data.template : null;
      // 规则分支的 artifact.created 带 data.kind；工具分支（reply.js runTools）只带 template → 按模板族反推。
      const kind2 = data.kind === 'document' || data.kind === 'visual' ? data.kind
        : template && RECEIPT_DOC_TEMPLATES.has(template) ? 'document'
        : template && RECEIPT_VISUAL_TEMPLATES.has(template) ? 'visual' : null;
      receipts.push({
        kind: 'artifact', hash, title: typeof data.title === 'string' ? data.title : '', template,
        ...(kind2 ? { kind2 } : {}),
        downloadUrl: typeof data.downloadUrl === 'string' ? data.downloadUrl : null,
        previewUrl: typeof data.previewUrl === 'string' ? data.previewUrl : null,
        gaps: Array.isArray(data.gaps) ? data.gaps : [],
        ...(data.docId ? { docId: data.docId } : {}),
        ...(data.docId && data.docVersion !== undefined ? { docVersion: data.docVersion } : {}),
      });
      return;
    }
    if (event === 'memory.updated' && Array.isArray(data.items)) {
      // task-116：持久回执不再只收 explicit。auto（自动直写）与 agent_commitment（它答应过的做法）在真实落库后
      // 也会 emit memory.updated；它们同样必须进 assistant.receipts，否则刷新/下一轮历史丢失「记忆已更新」与事实锚点。
      // 只认这三种已确认写入的通道：候选/待确认走 memory.admission（或其它 via），不是已存事实，绝不落成记忆回执。
      const via = data.via === 'explicit' ? 'explicit'
        : data.via === 'auto' ? 'auto'
        : data.via === 'agent_commitment' ? 'agent_commitment' : null;
      if (!via) return;
      const first = data.items[0];
      if (first && first.type === 'taboo') {
        const factId = first.factId !== undefined && first.factId !== null && String(first.factId) ? String(first.factId) : null;
        receipts.push({ kind: 'taboo', ...(factId ? { factId } : {}), text: typeof first.text === 'string' ? first.text : '', ...(via !== 'explicit' ? { via } : {}) });
        return;
      }
      // 普通 explicit 记忆（记一下：…）：additive 的 memory 回执，历史消息也能重建「记忆已更新」行。
      for (const item of data.items) {
        if (receipts.length >= RECEIPT_MAX) break;
        if (!item || typeof item.text !== 'string' || !item.text.trim()) continue;
        const factId = item.factId !== undefined && item.factId !== null && String(item.factId) ? String(item.factId) : null;
        // explicit 回执保持原字段集（kind/factId/text/op）；auto/commitment 额外带 via，供 receiptStatus 区分说明，
        // 前端 rcRenderHistoryReceipts 按 kind=memory + text 重建，与 live 的 memory.updated 同一行长相一致。
        receipts.push({ kind: 'memory', ...(factId ? { factId } : {}), text: item.text, ...(item.op ? { op: String(item.op) } : {}), ...(via !== 'explicit' ? { via } : {}) });
      }
    }
  };

  const finish = () => {
    // 工具分支 event_create 带 reminders 时只发 event.created：补出与规则分支同形的 reminder 回执。
    for (const [eventId, ev] of eventsById) {
      if (receipts.length >= RECEIPT_MAX) break;
      const startMs = typeof ev.start === 'string' ? Date.parse(ev.start) : NaN;
      if (!Number.isFinite(startMs)) continue;
      for (const minutesBefore of ev.reminders) {
        if (receipts.length >= RECEIPT_MAX) break;
        const fireAt = new Date(startMs - minutesBefore * 60000).toISOString();
        const key = eventId + '|' + minutesBefore + '|' + fireAt;
        if (reminderSeen.has(key)) continue;
        reminderSeen.add(key);
        receipts.push({ kind: 'reminder', eventId, title: ev.title, minutesBefore, fireAt });
      }
    }
    return receipts.map((item) => ({ ...item }));
  };
  return { push, finish, size: () => receipts.length };
}

// P0-1：用户这一轮的原文进事件层（channel=chat|voice，带 conversationId/turnId/messageId 原文锚点）。
// 事件层此前完全看不到聊天/语音，A9 行为标签、T1-T9 维度、照见与日状态自述都缺最大信息源。
// 观察属于旁路：写失败只少一条事件，绝不阻断对话；同一轮重放由 sourceKey 幂等。
//
// R-01（事件层 P1 唯一主链）：本函数是 /api/chat 每一轮**唯一**的事件写入点——
//   application(L4) → store/eventCommands.recordChatTurn/recordVoiceTurn(L3) → judge/eventSource 判型
//   → events/record.recordEvent（T1-T9 标签、anchor 锚点、行为标签、日状态投影、候选管线）。
// 163 版在 chat/turn.js::openChatTurn 里的 events/record.recordUtteranceEvent 是第二套实现，已删除；
// 两套并存时同一句话会写 2 行（chat|conv|turn|user 与 utterance:chat:…，线上 136 轮 = 272 条）。
// 语音轮标记从 /api/chat 的 body.inputChannel 进（voice-bridge/H5 传），不是 body.channel。
function observeUserTurn(input, turn) {
  try {
    const source = {
      actor: turn.actor,
      conversationId: turn.conversationId,
      turnId: turn.turnId,
      messageId: turn.user && turn.user.id,
      text: turn.text,
      occurredAt: turn.user && turn.user.ts,
    };
    if (input && input.inputChannel === 'voice') recordVoiceTurn(source);
    else recordChatTurn(source);
  } catch { /* 事件观察失败不影响聊天主链 */ }
}

// 底座第一期（TOMORROW_RUNTIME_V1=1）：聊天工具改走统一入口——开关/参数/确认/每日上限/超时/记账/留痕在注册表统一做；关 = 旧路径
export function withRuntime(input, toolContext, { env = process.env, usage = null, ledger = null, runId = null } = {}) {
  if (!runtimeV1Enabled(env) || !toolContext) return toolContext;
  // 2026-12-15：与调用方共用同一 toolContext 对象；另用「共享 holder」跨 context.js 的浅拷贝（memoryTools 时 toolContext 会被展开成新对象）。
  // reply.js 研究前置把来源写入 holder；invokeTool 闭包每次 runner 时合并进传给 executeTool 的 ctx，
  // 这样真实联网材料的 HTML 页脚/参考来源兜底都能读到 __researchSources（原来浅拷贝后丢失，页脚仍写旧文案）。
    // 返回新对象，不修改入口层传进来的 toolContext；research holder 仍通过浅拷贝共享给 reply/context。
    const ctx = { ...toolContext };
  const researchShare = { sources: null, state: null };
  try { ctx.__researchShare = researchShare; } catch { /* ignore */ }
  const capUsage = usage || createCapUsage({ env });
  const runLedger = ledger || createRunLedger({ env });
  let step = 0;
  ctx.invokeTool = (name, args, { emit } = {}) => invoke(defaultCatalogOnce(), name, args, {
    actor: input.actor, surface: 'chat', signal: input.signal, env, usage: capUsage, runId, step: ++step,
    emit: traceEmit({ actor: input.actor, runId, surface: 'chat', ledger: runLedger, emit, groupId: input.conversationId || 'main' }), // 第二期：每一步进运行账（runId=本轮 turnId）
    runners: { [name]: (a) => {
      let toolCtx = ctx;
      if (researchShare.sources || researchShare.state) {
        toolCtx = { ...ctx, __researchSources: researchShare.sources || [], __researchState: researchShare.state || null };
      }
      return runChatTool(name, a, toolCtx);
    } },
  });
  return ctx;
}

export function beginChat(input, toolContext = null) {
  // 「这次聊天不记」以服务端开关为准（前端没带、换了设备也生效）；读失败按前端传的
  try { if (!input.noMemory && isNoMemory(input.actor, input.conversationId || 'main')) input = { ...input, noMemory: true }; } catch { /* 读不了按前端 */ }
  const turn = openChatTurn(input);
  if (!turn.ok) return turn;
  toolContext = withRuntime(input, toolContext, { runId: turn.turnId });
  if (!turn.noMemory) observeUserTurn(input, turn); // 「这次聊天不记」：不进事件层（候选/情景都从那里派生）
  // 全家桶联网工具轮次不经 invoke（DeepSeek 服务端执行）：按 tool.result（suite:true）记一笔能力用量
  const meter = (emit) => (event, data) => {
    if (event === 'tool.result' && data && data.suite === true) recordSuiteUse({ actor: input.actor, name: 'ds_web_tools', ok: data.ok !== false });
    // 失败样本回流：当场被更正的轮次进评测候选箱（「这次聊天不记」的不进）
    if (event === 'chat.claim' && data && data.corrected && !turn.noMemory) addEvalCandidate({ actor: input.actor, kind: 'claim:' + String(data.claim || 'unknown'), request: turn.text, turnId: turn.turnId });
    return emit(event, data);
  };
  // 底座第四期 D2（TOMORROW_QUALITY_V1=1）：每轮收尾给运行账补一条 quality 摘要（只登记命中项，不改判定/正文）。
  // 开关关着时 qualityEmit 返回 (next)=>next，下面 q 与 meter(emit) 完全等价（同一函数对象），行为逐字不变。
  const quality = qualityEmit({ actor: input.actor, runId: turn.turnId, surface: 'chat', env: process.env });
  return {
    ok: true,
    // C 线 · 底座第三期：复杂请求（≥2 个不同动作）先出计划并按步执行；开关关/简单请求时 runPlannedTurn 立刻返回 false，
    // 下面这一行走原来的 runChat，聊天主链逐字不变（唯一接线点；计划本身全在 runtime/plan/** 与 application/planRuns.js）。
    // D 线 · 底座第四期：计划路径与聊天路径共用同一个 q（每轮一个质检收件箱；开关关时 q === meter(emit)）。
    run: async (emit) => {
      const q = quality(meter(emit));
      if (await runPlannedTurn({ input, turn, toolContext, emit: q, env: process.env })) return;
      return runChat(turn, input.noTools, input.signal, q, toolContext, input.thinking);
    },
  };
}

async function admitMemory(turn, signal, emit, assistantText = '') {
  if (turn.noMemory) return; // 「这次聊天不记」：不抽取、不直写、不进候选
  // task-118：第 5 个参数 { holdLock } 经 arguments 读取，保持既有函数签名/源码断言（privacy-nomemory.test）兼容。
  const admitOptions = arguments[4] && typeof arguments[4] === 'object' ? arguments[4] : {};
  const holdLock = admitOptions.holdLock === true;
  const { actor, text, conversationId, turnId, user, replay } = turn;
  // 对话附件那一行「〔附件：…〕」不进自动记忆（文件要记走「读进记忆」）
  const pending = storeCompletedTurnMemory({ actor, text: String(text || '').replace(/\n?〔附件：[^〔〕\n]{1,120}〕/g, '').trim() || text, conversationId, turnId, observedAt: user.ts, replay, signal, assistantText });
  if (pending) {
    /* task-118：恢复会话锁生命周期。
       只有「assistant + receipts 已经持久化」之后的收尾路径（回复落盘后的 admit / replay 已有助手消息）才允许提前放锁，
       这样他马上发下一句不会撞 409「该轮正在生成」（交叉验证抓到）。
       auto 直写为把 memory.updated 收进本轮 receipts 被前置到 saveReply 之前（task-116），此时 holdLock=true：
       等待记忆期间必须继续持有同会话锁，直到 runChatInner 保存 assistant（含 receipts）后由 finally 统一 release；
       否则下一轮会在上一轮 assistant 尚未落盘时进入，读到缺历史/缺回执的会话并造成消息乱序。 */
    if (!holdLock) {
      if (autoCommitEnabled()) { try { turn.release(); } catch { /* 收尾时还会再放一次 */ } }
    }
    const saved = await pending;
    if (!signal.aborted) {
      // 直写（TOMORROW_MEMORY_AUTO_COMMIT=1）：他亲口说的已记下 → 与明说「记住」同一事件，前端在本轮消息下一行「记忆已更新：…」
      if (saved && saved.via === 'auto') {
        const items = memoryReceiptItems((saved.committed || []).filter((i) => i.op !== 'duplicate'));
        if (items.length) { try { emit('memory.updated', { turnId, conversationId, via: 'auto', items }); } catch {} }
        return;
      }
      try { emit('memory.admission', { turnId, conversationId, ...saved }); } catch {}
    }
  }
}

function emitEmotion(turn, signal, emit) {
  if (signal.aborted) return;
  const result = turn.emotion();
  if (result.ok) emit('emotion.updated', { turnId: turn.turnId, basis: result.basis, emotion: result.emotion });
}

// G2 模型降级链（2026-12-11）：降级发生在 lib/llm.js（L1）内部，但账要记到这一轮的 owner+runId 上。
// 这里给整轮套一层 AsyncLocalStorage 上下文：只有真的降级了才写运行账 + 用量归因，正常轮零开销、零行为变化。
// 开关判定留在 lib/llm（TOMORROW_MODEL_FALLBACK，默认关），本层不复制开关。
async function runChat(turn, noTools, signal, emit, toolContext = null, thinking) {
  const recordModelFallback = createModelFallbackRecorder({ actor: turn.actor, runId: turn.turnId, surface: 'chat', env: process.env });
  return runWithModelFallback(recordModelFallback, () => runChatInner(turn, noTools, signal, emit, toolContext, thinking));
}

async function runChatInner(turn, noTools, signal, emit, toolContext = null, thinking) {
  const { actor, turnId, conversationId, replay } = turn;
  const turnStartedAt = Date.now();
  // P0-4：本轮领域事件 → receipts（只随本轮 assistant 消息落库；不改 SSE 事件本身）。
  const receiptCollector = createReceiptCollector();
  const baseEmit = emit;
  emit = (event, data) => {
    try { receiptCollector.push(event, data); } catch { /* 回执收集失败不阻断事件/回复 */ }
    return baseEmit(event, data);
  };
  const cancelled = () => {
    try { emit('turn.cancelled', { ok: false, turnId, code: 'chat.cancelled', reason: 'client_aborted' }); } catch {}
  };
  let dispatch = null;
  // PF-05（呈现→反馈审计 2026-12-08）：本轮是否真正完成（发出 turn.completed）。客户端断流/服务端取消时
  // 在 finally 把用户消息持久标记为「传输中断」，刷新/换设备后前端仍能提示并给恢复入口；重试成功则清标记。
  let completed = false;
  try {
    if (signal.aborted) return cancelled();
    // 「药吃了」→ 先在服务端把唯一对得上的那件标完成（失败不阻断对话，交给模型的 task_complete）
    let spokenDone = null;
    if (!replay) { try { spokenDone = await autoCompleteSpoken(actor, turn.text); } catch { spokenDone = null; } }
    if (spokenDone) { try { emit('task.completed', { turnId, taskId: spokenDone.taskId, name: spokenDone.name, via: 'spoken' }); } catch {} }
    // 明说「记住 X」→ 先写入记忆（本轮注入就带上），再出 memory.updated（前端在消息里补一行「记忆已更新：X」）
    let remembered = null;
    if (!replay) { try { remembered = rememberExplicit(actor, turn.text, { source: { conversationId: turn.conversationId, messageId: turn.user && turn.user.id, turnId: turn.turnId, sourceKind: 'explicit_remember' } }); } catch { remembered = null; } }
    // 「刚说的这个别记」：回复前先撤回本对话上一轮还在待确认的候选，并告诉主控已撤回（卡 05 复核 H05：之前回复说「撤不回来」）
    let retracted = null;
    if (!replay && noRecordRefersBack(turn.text)) {
      try { const r = retractLatestTurnPending(actor, turn.conversationId || conversationId || 'main'); if (r.removed.length) { retracted = { count: r.removed.length }; try { recordRejections(actor, r.removed); } catch {} } } catch { retracted = null; }
    }
    const rememberedItems = memoryReceiptItems([remembered]);
    if (rememberedItems.length) { try { emit('memory.updated', { turnId, conversationId, via: 'explicit', items: rememberedItems }); } catch {} }
    /* 任务卡 20261217-02 P1 影子：语义判断与上下文组装并行发出；只记录、不生效（不改 reply、不发事件、主回复不等它）。
       开关关 / 重放 / 「这次聊天不记」时返回 null，本轮逐字不变。 */
    const semanticShadow = startSemanticShadow({ actor, turnId, conversationId, text: turn.text, history: turn.history, replay, noMemory: turn.noMemory });
    // W1 语义召回预取（2026-12-14）：本轮问句 embedding + 懒同步索引，供 chat/context.js 的 loadOwnerMemories 同步读缓存（retrieve.js R6）。
    // 失败/超时/无 key 全部 fail-open（内部已计数并返回 ok:false，不抛）；不 await 任何模型调用，不改变请求/事件形状。
    if (!replay) { try { await prefetchSemanticRecall({ actor, query: turn.text }); } catch { /* fail-open：回退纯 FTS */ } }
    const reply = prepareOwnerReply({ ...turn, noTools, toolContext, thinking, spokenDone, remembered, retracted });
    if (semanticShadow) { try { semanticShadow.settle(reply); } catch { /* 影子失败只少一条日志 */ } }
    /* S2 影子对照（TOMORROW_DECISION_SHADOW=1，默认关）：旧的多处判断 vs 回复计划，只记一行（不含原话），不改任何行为 */
    if (!replay && reply && reply.ok !== false && decisionShadowEnabled()) {
      try {
        const shadow = decisionShadowOf({ plan: reply.responsePlan, intent: reply.intent, writeConsent: reply.toolContext ? reply.toolContext.__writeConsent : undefined,
          questions: Array.isArray(reply.questions) ? reply.questions.length : 0, rule: !!(reply.model && reply.model.requestMode === 'rule'), tools: reply.tools, work: !!reply.workAction });
        if (shadow) { reply.decisionShadow = shadow; console.info(decisionShadowLine(shadow)); }
      } catch { /* 影子失败只少一条日志 */ }
    }
    if (!reply.ok) {
      emit('turn.failed', { turnId, ...reply });
      return;
    }
    /* P0-3 注入快照审计（2026-12-13，xagent Snapshot/memory_run_audits 口径）：每轮记录
       「注入了哪几条按需记忆 + 常驻/索引/省略/字节水位 + 快照哈希」，落 system 事件（前缀「记忆注入：」）。
       只存 factId 与计数、不存问句原文（同检索命中口径）；sourceKey 按 会话+轮 派生，重放幂等；写失败不阻断对话。 */
    if (!replay) {
      try {
        const snapshot = injectionSnapshotOf({
          actor, conversationId: conversationId || null, turnId,
          retrievedIds: Array.isArray(reply.included) ? reply.included.map((item) => item && item.factId).filter(Boolean) : [],
          stats: reply.memories || {},
        });
        recordInjectionEvent({ actor, conversationId: conversationId || null, turnId, snapshot });
      } catch { /* 注入快照审计失败不阻断对话 */ }
    }
    /* 11b QA 卡生成入口（规则路径）：QA_CARD_V2=1 且本轮有结构化提问 → 规范化 v2 + 落 pending 记录
       + 把 askId/askV2 挂到 reply（generateReply 的 clarify.asks 带 v2 结构）。
       落记录失败不阻断对话：askId 缺失时前端退回旧选项卡（clarify.asks 旧形状）。 */
    if (qaCardV2Enabled() && Array.isArray(reply.asks) && reply.asks.length) {
      try {
        const recorded = recordAsk({ actor, conversationId, input: { asks: reply.asks } });
        if (recorded.ok && recorded.askId) {
          reply.askId = recorded.askId;
          reply.askV2 = recorded.ask;
        }
      } catch { /* 存储不可用只影响结构化回传，不阻断对话 */ }
    }
    const { model } = reply;
    if (replay) {
      emit('turn.started', { turnId, model, memories: null, replayed: true });
      for (const delta of reply.deltas) emit('message.delta', { delta });
      emit('turn.completed', { turnId, messageId: replay.id, model, chars: replay.text.length, tools: [], replayed: true });
      completed = true;
      emitEmotion(turn, signal, emit);
      if (model.requestMode !== 'rule') await admitMemory(turn, signal, emit, replay.text || '');
      return;
    }

    if (model.requestMode === 'real') {
      const requestId = 'chat-' + createHash('sha256').update(JSON.stringify([conversationId, turnId])).digest('hex');
      dispatch = createProviderDispatch({ actor, requestId, dimension: 'chat_runs', units: 1 });
    }
    emit('turn.started', { turnId, model, memories: reply.memories, userMessageId: turn.user.id });
    /* F1 质检前移（开关 TOMORROW_QUALITY_V1=1，默认关）：
       先把这一轮的 message.delta 攒住 → 用 quality/measureChatOutput 判「明显没做成」→ 命中就在发出前让模型重写一次；
       重写通过才发改写版，失败/仍不成立则原样发 reply.js 的版本（含它的更正）。开关关时 run 原样调用 turn.generate，
       参数与返回值逐字不变（唯一接线点在这里，判定与重写都在 server/tomorrow/quality/precheck.js）。 */
    const precheck = createQualityPrecheck({
      env: process.env,
      createDispatch: (requestId) => createProviderDispatch({ actor: turn.actor, requestId, dimension: 'chat_runs', units: 1 }),
    });
    const generated = await precheck.run({ turn, reply, signal, dispatch, emit, userText: turn.text, autoCommit: autoCommitEnabled() });
    if (signal.aborted || generated.cancelled) return cancelled();
    if (!generated.ok) {
      emit('turn.failed', { turnId, ...generated });
      return;
    }

    dispatch?.finish();
    const { text, mode, tools } = generated;
    if (!text.trim()) {
      emit('turn.failed', { ok: false, turnId, code: 'chat.empty_reply', message: '回复为空，请重试', retryable: !dispatch?.hasDispatched() });
      return;
    }
    /* task-116：agent_commitment / 自动记忆的 memory.updated 原先在 saveReply(receiptCollector.finish()) 之后才 emit，
       只进了 live SSE，没进本轮 assistant.receipts → 刷新/下一轮丢「记忆已更新」与 factId 锚点。
       这里先完成这两类「成功真实落库」的记忆写入并把 memory.updated 收进 collector，再一次性 saveReply 落 receipts；
       真正的 SSE 仍按原顺序补发（turn.completed → commitment memory.updated → emotion.updated → auto memory.updated/
       memory.admission），前端 live 看到的时序/行内容与历史重建保持同一口径。候选/待确认走 memory.admission，不进回执。 */
    const deferredBeforeEmotion = [];
    const deferredAfterEmotion = [];
    const emitDeferred = (bucket) => (event, data) => {
      try { receiptCollector.push(event, data); } catch { /* 回执收集失败不阻断事件/回复 */ }
      bucket.push([event, data]);
    };
    // 双向记忆：它在这轮答应了"以后怎么做" → 记进【关于我自己】，换个对话也还记得（失败只少一行回执）
    if (mode !== 'rule') {
      let promised = null;
      try { promised = turn.noMemory ? null : rememberCommitment(actor, turn.text, text); } catch { promised = null; }
      const promisedItems = memoryReceiptItems([promised]);
      if (promisedItems.length) {
        try { emitDeferred(deferredBeforeEmotion)('memory.updated', { turnId, conversationId, via: 'agent_commitment', items: promisedItems }); } catch {}
      }
    }
    // 自动记忆（TOMORROW_MEMORY_AUTO_COMMIT=1）：直写成功且非 duplicate 的 committed 项才 emit memory.updated；
    // 等待其落库回执后再保存 assistant，保证同一轮 receipts 含这些记忆回执（超时/失败/候选待确认不产生回执）。
    // 只在 auto 直写模式前置等待：候选管线/默认模式的 memory.admission 无持久回执需求，仍在回复落盘后按原时序走，
    // 不改变它们的回复保存时机/延迟。autoCommitEnabled() 在候选管线开启时本身为 false（两开关同开不生效）。
    const preAdmitAuto = autoCommitEnabled() && model.requestMode !== 'rule';
    if (preAdmitAuto) {
      // holdLock=true：等待 auto 直写/回执期间不释放会话锁（下面 saveReply 成功落盘 assistant+receipts 后才在 finally release）。
      try { await admitMemory(turn, signal, emitDeferred(deferredAfterEmotion), text, { holdLock: true }); } catch { /* 记忆收尾失败不阻断回复保存 */ }
    }
    // P0-4：保存回复时把本轮回执一并落库（没有回执时不写 receipts 字段，既有消息键集不变）。
    const assistant = turn.saveReply(text, mode, generated.suite || null, receiptCollector.finish());
    if (!assistant.ok) {
      // 记忆写入已是真实副作用：回复虽未落盘，live 回执仍如实补发（只是没有可持久化的 assistant.receipts）。
      for (const [event, data] of [...deferredBeforeEmotion, ...deferredAfterEmotion]) { try { baseEmit(event, data); } catch { /* 观察事件失败不阻断收尾 */ } }
      const details = dispatch?.hasDispatched()
        ? { ok: false, code: 'billing.reconciliation_required', message: '模型已响应，但回复保存失败。请核对本轮记录再发起新请求。', retryable: false }
        : { ...assistant, retryable: true };
      emit('turn.failed', { turnId, ...details });
      return;
    }
    emit('turn.completed', { turnId, messageId: assistant.item.id, model: { ...model, requestMode: mode }, chars: text.length, tools });
    completed = true;
    // 二总融合 M3：轮次快照（开关关不写；失败不阻断收尾）
    if (turnSnapshotEnabled()) {
      try { recordTurnSnapshotEvent({ actor, conversationId: conversationId || null, turnId, snapshot: turnSnapshotOf({ turnId, conversationId, reply, tools, receipts: (assistant.item && assistant.item.receipts) || [], mode, chars: text.length, startedAt: turnStartedAt, usage: generated.usage || null }) }); } catch { /* 快照失败不阻断 */ }
    }
    for (const [event, data] of deferredBeforeEmotion) { try { baseEmit(event, data); } catch { /* 观察事件失败不阻断 */ } }
    emitEmotion(turn, signal, emit);
    for (const [event, data] of deferredAfterEmotion) { try { baseEmit(event, data); } catch { /* 观察事件失败不阻断 */ } }
    // 非 auto 直写模式：收尾记忆（候选待确认/普通抽取）保持原行为——回复落盘、emotion 之后再跑；不产生持久记忆回执。
    if (!preAdmitAuto && model.requestMode !== 'rule') await admitMemory(turn, signal, emit, text);
  } catch (error) {
    if (signal.aborted) return cancelled();
    // 超时（含流式读取阶段）不是取消：显式 provider_timeout + 可重试，别落成不可读的 upstream_error。
    const timedOut = !!error && error.code === 'provider_timeout';
    const code = error instanceof BillingDispatchError ? error.code : (timedOut ? 'provider_timeout' : 'upstream_error');
    try { emit('turn.failed', { ok: false, turnId, code, message: String(error?.message || error).slice(0, 300), retryable: timedOut || !dispatch }); } catch {}
  } finally {
    try { dispatch?.finish(); } catch { /* Keep unconfirmed reservations for reconciliation. */ }
    /* PF-05：只有"没完成且确实被取消/断流"才标传输中断；正常完成/普通失败都清掉可能残留的旧标记。 */
    try { turn.markInterrupted(!completed && signal.aborted); } catch { /* 标记失败不阻断收尾 */ }
    turn.release();
  }
}
