// 第五轮 P0-R1：显式待办句的确定性建任务（L4 应用服务，2026-12-14）
// 背景：长历史 main 里模型首轮不调 task_create、却回「已经记进待办里了」→ 任务未落库的假回执。
// 方案：对规则已判为「显式建任务/待办」的轮次（ak7-task-explicit），不等模型自由裁量——
//   ① 从原话确定性地取标题/到期（复用 duePlan/dueOf 单一口径）；② 幂等查重（同会话 + 同标题 + 未关闭）；
//   ③ 通过入口注入的 createTask（与 task_create 同一个落库函数：due/项目/memoryRefs/settle 全复用）；
//   ④ 失败如实返回、不假称完成。回执=落库结果，不在本模块写 store、不新建第二套任务存储。
import { listTasks } from './tasks.js';
import { duePlan } from '../dueTime.js';

// 显式命令前缀/标记（与 intentRouter.TASK_EXPLICIT_RE 同口径；只做「剥壳取正文」，不判意图）
const CMD_PREFIX = /^(?:(?:请|麻烦)(?:你|帮我)?|帮我|给我|你)?\s*/u;
const CMD_MARKER = /^(?:(?:记|加|建|列|做|整|新建|创建)(?:一件|一条|一个|个|份)?(?:待办|任务)|(?:记一下|记一笔|记下来|记下)|(?:别忘了|别忘)|提醒我|(?:建|加)个?提醒)(?:[：:，,、\s]+)?/u;
// 原话开头的时间短语（用于把「周末/周五前/下周一…」从标题里剥出来；时间本身仍由 duePlan 统一解析，不在此处算日期）
const TIME_HEAD = /^(?:在)?(?:(?:下|本|这|上)?(?:周|星期|礼拜)[一二三四五六日天]|今天|明天|后天|大后天|今晚|明早|明晚|这周|本周|下周|上周|周末|下个?月|这个月|月底|月末|年初|年底|年前)(?:上午|中午|下午|晚上|早上|傍晚|凌晨|夜里)?(?:[0-9０-９一二三四五六七八九十两]{1,2}\s*[点时半](?:\s*[0-9０-９一二三四五六七八九十]{1,2}\s*分?)?)?(?:前|之前|以前|左右)?[，,、\s]*/u;

export const TASK_RULE_TITLE_MAX = 120;

function cleanTitle(s) {
  return String(s || '').replace(/^[\s：:，,。.!！?？~～]+/u, '').replace(/[\s。.!！?？~～]+$/u, '').replace(/\s+/g, ' ').trim().slice(0, TASK_RULE_TITLE_MAX);
}

/** 纯函数：从显式待办原话取 {title, timeText, dueAt, precision}。取不出标题 → null。 */
export function deriveChatTaskDraft(text, { nowMs = Date.now() } = {}) {
  const raw = String(text || '').trim();
  if (!raw) return null;
  let body = raw.replace(CMD_PREFIX, '');
  const m = body.match(CMD_MARKER);
  if (m && m[0].length && m[0].length < body.length) body = body.slice(m[0].length);
  let timeText = '';
  const tm = body.match(TIME_HEAD);
  if (tm && tm[0].trim() && body.slice(tm[0].length).trim().length >= 2) {
    timeText = tm[0].replace(/[，,、\s]+$/u, '').trim();
    body = body.slice(tm[0].length);
  }
  const title = cleanTitle(body) || cleanTitle(raw);
  if (!title) return null;
  let plan = { dueAt: null, precision: null };
  try { plan = duePlan(null, raw, nowMs) || plan; } catch { plan = { dueAt: null, precision: null }; }
  // 只认「原话里能解析出时间」且与正文相符的结果；duePlan 已是单一口径，失败不猜。
  const dueAt = Number.isFinite(plan.dueAt) ? plan.dueAt : null;
  return { title, timeText, dueAt, precision: plan.precision || null };
}

export function normalizeTaskTitle(s) {
  return String(s || '').replace(/\s+/g, '').replace(/[。.!！?？~～]+$/u, '').trim().toLowerCase();
}

function isClosedTask(t) {
  if (!t) return true;
  const disp = String(t.disposition || '').toLowerCase();
  const status = String(t.status || '').toLowerCase();
  return ['cancelled', 'canceled', 'done', 'completed'].includes(disp) || ['cancelled', 'canceled'].includes(status);
}

function findExistingTask(actor, { conversationId, title, listTasksFn = listTasks }) {
  try {
    const items = listTasksFn(actor, 200) || [];
    const want = normalizeTaskTitle(title);
    const conv = String(conversationId || 'main');
    // 同会话 + 同规范化标题 + 未关闭。不同会话各自成事（新会话同句应能正常建）。
    return items.find((t) => t && !isClosedTask(t)
      && String(t.conversationId || 'main') === conv
      && normalizeTaskTitle(t.title || t.name) === want) || null;
  } catch { return null; }
}

function dueLine(draft) {
  if (draft.timeText) return '，截止按原话「' + draft.timeText + '」';
  if (draft.dueAt !== null) return '，到期时间已记下';
  return '；没提具体时间，先不设截止时间';
}

// Phase1.5B（task-51）：createTask 响应里的“任务本体已落库”证据（与 app/api/chat/route.js、skills/engine.js 同口径）：
// created:true，或 task.id / task.taskId / 顶层 taskId。ok 仍为 false 时表示部分写入（任务已创建，但截止时间等
// 信息没写进去 / 收尾失败）——只能如实说“已创建但不完整、去任务页核对/补写”，绝不说“没记上”，也不诱导重试
// （重试/再建会重复创建同一条待办）。
function createdTaskEvidence(r) {
  if (!r || typeof r !== 'object') return null;
  const rawTask = r.task && typeof r.task === 'object' ? r.task : null;
  const rawId = [rawTask && rawTask.id, rawTask && rawTask.taskId, r.taskId].find((v) => typeof v === 'string' && v.trim());
  if (r.created !== true && r.partial !== true && !rawId) return null;
  const id = rawId ? rawId.trim() : null;
  // 证据可能只带 task.id 或只带 task.taskId / 顶层 taskId：统一补齐 id/taskId（reply.js 的 workInfo.taskId 读 task.id）。
  const task = rawTask ? { ...rawTask, ...(rawTask.id ? {} : id ? { id } : {}), ...(rawTask.taskId ? {} : id ? { taskId: id } : {}) }
    : id ? { id, taskId: id } : null;
  return { task, id };
}

function partialCreateReason(message) {
  return String(message || '').replace(/\s+/g, ' ').trim()
    .replace(/^(?:任务已创建|已创建任务|已创建|已经创建)[，,：:；;]?\s*(?:但|不过)?\s*/u, '')
    .replace(/[。.!！]+$/u, '')
    .slice(0, 140);
}

/**
 * 显式待办句 → 真落库（或幂等已有 / 诚实失败）。
 * @param {{actor:string, text:string, nowMs?:number, conversationId?:string, turnId?:string, createTask:Function, listTasksFn?:Function}} input
 *   createTask: 入口注入的建任务函数（与 task_create 同一个，返回 {ok, task, message?, code?, created?}）
 *   成功 ok:true；部分成功 ok:false + created:true / task.id / task.taskId（任务已创建、如截止时间没写入）；
 *   纯失败 ok:false 且无上述证据（保持原文案）。
 */
export async function performDeterministicChatTask({ actor, text, nowMs = Date.now(), conversationId = 'main', turnId = null, createTask, listTasksFn = listTasks } = {}) {
  const draft = deriveChatTaskDraft(text, { nowMs });
  if (!draft) return { ok: false, code: 'task.unparsed', message: '这句没听出要记什么待办，换个说法（比如「帮我记一件待办：周五前交报销单」）。' };
  if (typeof createTask !== 'function') return { ok: false, code: 'task.unavailable', message: '建待办的通道暂时不可用，稍后再试。' };
  // 幂等（新轮重发同一句）：同会话已有一条未关闭的同名待办 → 如实说已有，不再建。
  const existing = findExistingTask(actor, { conversationId, title: draft.title, listTasksFn });
  if (existing) {
    return {
      ok: true, duplicate: true, task: existing, events: [],
      receiptText: '这条待办已经在任务页里了：「' + draft.title + '」——没有重复建。' + (draft.timeText ? '（原话时间：' + draft.timeText + '）' : ''),
    };
  }
  let made;
  try {
    // P0-1 写侧来源（R7.1，additive）：确定性规则建任务带真实上下文；无 turnId 就不写该字段（由入口补 messageId/会话）。
    made = await createTask({ title: draft.title, ...(draft.dueAt !== null ? { dueAt: new Date(draft.dueAt).toISOString() } : {}),
      source: { sourceKind: 'rule', sourceBasis: 'deterministic_user_statement',
        ...(conversationId ? { sourceConversationId: conversationId } : {}), ...(turnId ? { sourceTurnId: turnId } : {}) } });
  } catch (e) {
    made = { ok: false, code: 'task.create_failed', message: String((e && e.message) || e).slice(0, 120) };
  }
  // Phase1.5B（task-51）：任务已落库但部分信息（如截止时间）没写入 / 收尾失败 → 只调过这一次 createTask，
  // 不再重试或换写入口；如实回执“已创建但不完整”，告知去任务页核对/补写，绝不出现“没记上/要我再试一次吗”。
  // 保留 ok:false（上层据此知道部分失败）+ created/partial/task 证据；文案刻意用“任务已创建：…”（而非
  // “已创建任务/已经建好”），避免 reply.js 收尾的 taskUnbackedClaim / unbackedActionClaim 误判为“没记上”再更正。
  const evidence = (made && made.ok === true && made.partial !== true) ? null : createdTaskEvidence(made);
  if (evidence) {
    const task = evidence.task;
    const title = (task && (task.title || task.name)) || draft.title;
    const why = partialCreateReason(made && made.message);
    const receiptText = '任务已创建：「' + title + '」（在任务页能看到），但部分信息（如截止时间）没有写入'
      + (why ? '：' + why : '') + '。请到任务页核对或补写，不要重复创建（不用再建一次）。';
    const args = { title: draft.title, ...(draft.dueAt !== null ? { dueAt: new Date(draft.dueAt).toISOString() } : {}) };
    const events = [
      { event: 'tool.started', data: { tool: 'task_create', args, risk: 'low', approval: 'read-only', demo: true, via: 'rule' } },
      { event: 'tool.result', data: { tool: 'task_create', ok: false, partial: true, created: true, preview: receiptText.slice(0, 200), demo: true, via: 'rule' } },
    ];
    return {
      ok: false, created: true, partial: true, duplicate: false,
      code: 'task.created_partial', task, message: receiptText, receiptText, events,
    };
  }
  if (!made || made.ok !== true) {
    // 诚实失败：不写「已记好/已建好」；把真实原因带上，不假称。
    const why = String((made && (made.message || made.code)) || '任务存储暂时不可用').slice(0, 140);
    return { ok: false, code: (made && made.code) || 'task.create_failed', message: '这条待办没记上：' + why + '。要我现在再试一次吗？' };
  }
  const task = made.task || null;
  const title = (task && (task.title || task.name)) || draft.title;
  const receiptText = '已建好待办「' + title + '」' + dueLine(draft) + '，在任务页能看到。';
  const events = [
    { event: 'tool.started', data: { tool: 'task_create', args: { title: draft.title, ...(draft.dueAt !== null ? { dueAt: new Date(draft.dueAt).toISOString() } : {}) }, risk: 'low', approval: 'read-only', demo: true, via: 'rule' } },
    { event: 'tool.result', data: { tool: 'task_create', ok: true, preview: receiptText.slice(0, 200), demo: true, via: 'rule' } },
  ];
  return { ok: true, duplicate: false, task, events, receiptText };
}

export default { deriveChatTaskDraft, normalizeTaskTitle, performDeterministicChatTask };
