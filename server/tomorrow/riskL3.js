// riskL3.js — B3 #54 预判 L3 风险预警（规则版，OWN）
//
// 概念依据：B1 §6b.3（B1:476-497）：
//   L3 风险预警 = 「按现在这个节奏，三个月后会出问题」，置信中，**上限：必须给依据，不给结论**；
//   L3 的表达必须长这样：「如果按现在这样，可能会……依据是这三点……你怎么看？」（B1:497）。
//   L4 替他决策（「你不该接这个项目」）置信高——**永远不做**（B1:496、1433、1445）。
// 本模块只做规则版硬触发基线（白盒可查、可追溯）：
//   1) miss_due：任务被延后且 deferredUntil 临近（≤24h 窗口，含已过期）→ 可能错过
//   2) stale_pending：已成功但长时间（默认 ≥3 天）未处置 → 悬置
//   3) unknown_outcome：执行结果未知（needs_reconciliation）→ 待对账
//   4) overload：待处置任务数 ≥5（与 #49 容量阈值同口径）→ 可能积压
// 输出每条预警：{risk, severity, confidence:'medium', statement(假设句+你怎么看？), evidence[](≥1 可追溯), advisory:null}
//   - severity 仅**内部排序**字段（sevRank 排序用），**永不渲染给用户**——前端只显示 risk/statement/evidence；
//     谁把 severity 展示给用户（徽标/颜色/文案）谁违反红线（severity 语义等同三档风险等级=焦虑指标）。
//   - advisory 恒 null（只给依据不给结论）；
//   - L4 决策字段**永不存在**：L4_FORBIDDEN_FIELDS 禁止出现，assertNoL4 供测试/端点自检（fail-closed）。
// 真实模型路径默认禁用：mode 只接受 'rule'，其它一律 fail-closed（不静默 mock）。
//
// 迁移 029_patterns.sql 为 SQLite 模式/预警表预留；本模块纯函数无副作用（端点只读）。
import { complete } from '../../lib/llm.js';
import { anchorAudit, checkModelAnchors } from './anchorCheck.js';

export const RISK_VERSION = 1;
export const RISK_CONFIDENCE = 'medium';
export const RISK_RULE = 'L3 风险预警（规则版）· 只给依据不给结论；L4 替他决策永不做';
export const RISK_MODEL_PATH_ENABLED = false;
export const RISK_MODEL_DISABLED_REASON = '真实模型路径默认禁用：B3 需真实验收，禁止静默 mock 回退';
export const L4_SUPPORTED = false;
export const L4_FORBIDDEN_FIELDS = Object.freeze([
  'advisoryConclusion', 'recommendation', 'suggestion', 'decision', 'action', 'nextAction', 'shouldDo', 'verdict', 'l4', 'l4Decision', 'advice',
]);
export const RISK_DEFAULTS = Object.freeze({ windowHours: 24, staleDays: 3, overloadPending: 5 });
export const RISK_TYPES = Object.freeze(['miss_due', 'stale_pending', 'unknown_outcome', 'overload']);

function fail(code, message, extra = {}) {
  return { ok: false, error: { code, message, ...extra } };
}
function titleOf(task) {
  return String((task && (task.name || task.title)) || (task && task.id) || '该事项').slice(0, 60);
}
/** L4 自检：出现任何 L4/结论式字段立即抛出（fail-closed，端点与测试共用）。 */
export function assertNoL4(warning) {
  if (!warning || typeof warning !== 'object') throw new Error('L3 预警必须是对象');
  for (const key of Object.keys(warning)) {
    if (L4_FORBIDDEN_FIELDS.includes(key)) throw new Error('L3 预警出现 L4/结论字段：' + key + '（L4 永不做）');
  }
  if (warning.advisory !== null) throw new Error('L3 advisory 必须恒为 null（只给依据不给结论）');
  if (!Array.isArray(warning.evidence) || warning.evidence.length < 1) throw new Error('L3 预警必须有依据（evidence 非空）');
  return true;
}
export function ensureRuleMode(mode) {
  const m = mode === undefined ? 'rule' : String(mode);
  if (m === 'rule') return { ok: true, mode: 'rule', modelPath: { enabled: false, reason: RISK_MODEL_DISABLED_REASON } };
  if (m === 'model' || m === 'fake' || m === 'mock') return fail('risk.model_disabled', '风险预警真实模型路径默认禁用；规则版仅支持 mode=rule', { mode: m });
  return fail('risk.invalid_input', '非法 mode：' + m);
}
function makeWarning({ id, risk, severity, statement, evidence, taskId = null }) {
  const w = {
    id,
    risk,
    severity,
    confidence: RISK_CONFIDENCE,
    statement,
    evidence,
    advisory: null,
    askUser: '你怎么看？',
    taskId,
  };
  return w;
}

/**
 * L3 风险预警（纯函数）：
 * @param {{tasks?:Array, taskStates?:Array, now?:number|Function, windowHours?:number, staleDays?:number, overloadPending?:number, mode?:string}} input
 * @returns {ok:true, warnings, counts, mode, advisoryPolicy, l4} | {ok:false,error}
 */
export function detectRisks(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return fail('risk.invalid_input', '输入必须是对象');
  const modeCheck = ensureRuleMode(input.mode);
  if (!modeCheck.ok) return modeCheck;
  const tasks = input.tasks === undefined ? [] : input.tasks;
  const taskStates = input.taskStates === undefined ? [] : input.taskStates;
  if (!Array.isArray(tasks)) return fail('risk.invalid_input', 'tasks 必须是数组');
  if (!Array.isArray(taskStates)) return fail('risk.invalid_input', 'taskStates 必须是数组');
  const windowHours = input.windowHours === undefined ? RISK_DEFAULTS.windowHours : Number(input.windowHours);
  if (!Number.isFinite(windowHours) || windowHours <= 0 || windowHours > 24 * 30) return fail('risk.invalid_input', 'windowHours 必须是 (0,720] 内的数');
  const staleDays = input.staleDays === undefined ? RISK_DEFAULTS.staleDays : Number(input.staleDays);
  if (!Number.isFinite(staleDays) || staleDays < 1 || staleDays > 365) return fail('risk.invalid_input', 'staleDays 必须是 [1,365] 内的数');
  const overloadPending = input.overloadPending === undefined ? RISK_DEFAULTS.overloadPending : Number(input.overloadPending);
  if (!Number.isInteger(overloadPending) || overloadPending < 1) return fail('risk.invalid_input', 'overloadPending 必须是 ≥1 的整数');
  const nowMs = typeof input.now === 'function' ? input.now() : (Number.isFinite(input.now) ? input.now : Date.now());

  const taskById = new Map();
  for (const t of tasks) if (t && typeof t === 'object' && typeof t.id === 'string') taskById.set(t.id, t);
  const warnings = [];

  // 1) miss_due：延后且临近到期（窗口内/已过期）
  const winMs = windowHours * 3600 * 1000;
  for (const st of taskStates) {
    if (!st || typeof st !== 'object' || st.state !== 'deferred') continue;
    const until = new Date(st.deferredUntil).getTime();
    if (!Number.isFinite(until)) continue;
    if (until > nowMs + winMs) continue; // 还远，不预警
    const task = taskById.get(st.taskId) || null;
    const overdue = until <= nowMs;
    const evidence = [
      { type: 'task_state', taskId: st.taskId, field: 'state', value: 'deferred' },
      { type: 'task_state', taskId: st.taskId, field: 'deferredUntil', value: new Date(until).toISOString() },
      { type: 'clock', field: 'now', value: new Date(nowMs).toISOString() },
    ];
    const statement = '如果按现在这样，「' + titleOf(task || st.taskId) + '」的延后窗口 ' + (overdue ? '已过期' : '将在 ' + windowHours + ' 小时内到期') + '，可能会被错过；依据是：延后状态、到期时间 ' + new Date(until).toISOString() + '、当前时间 ' + new Date(nowMs).toISOString() + '；你怎么看？';
    warnings.push(makeWarning({ id: 'risk-miss_due-' + st.taskId, risk: 'miss_due', severity: overdue ? 'high' : 'medium', statement, evidence, taskId: st.taskId }));
  }

  // 2) stale_pending：已成功但长时间未处置
  let pendingCount = 0;
  for (const t of tasks) {
    if (!t || typeof t !== 'object') continue;
    const disposition = t.disposition || 'pending';
    if (disposition === 'pending' && t.status === 'succeeded') pendingCount += 1;
    if (disposition !== 'pending' || t.status !== 'succeeded') continue;
    const created = new Date(t.createdAt || t.created_at).getTime();
    if (!Number.isFinite(created)) continue;
    const ageDays = Math.floor((nowMs - created) / (24 * 3600 * 1000));
    if (ageDays < staleDays) continue;
    const evidence = [
      { type: 'task', taskId: t.id, field: 'createdAt', value: new Date(created).toISOString() },
      { type: 'task', taskId: t.id, field: 'disposition', value: 'pending' },
      { type: 'clock', field: 'ageDays', value: ageDays },
    ];
    const statement = '如果按现在这样，「' + titleOf(t) + '」已悬置 ' + ageDays + ' 天仍未处置，可能会一直拖下去；依据是：创建于 ' + new Date(created).toISOString() + '、处置状态 pending、已过 ' + ageDays + ' 天；你怎么看？';
    warnings.push(makeWarning({ id: 'risk-stale_pending-' + t.id, risk: 'stale_pending', severity: 'medium', statement, evidence, taskId: t.id }));
  }

  // 3) unknown_outcome：执行结果未知 → 待对账
  for (const t of tasks) {
    if (!t || typeof t !== 'object' || t.status !== 'needs_reconciliation') continue;
    const evidence = [
      { type: 'task', taskId: t.id, field: 'status', value: 'needs_reconciliation' },
      { type: 'task', taskId: t.id, field: 'name', value: titleOf(t) },
    ];
    const statement = '如果按现在这样，「' + titleOf(t) + '」的执行结果未知且未对账，可能无法判断是否失败；依据是：任务状态 needs_reconciliation、任务名称；你怎么看？';
    warnings.push(makeWarning({ id: 'risk-unknown_outcome-' + t.id, risk: 'unknown_outcome', severity: 'high', statement, evidence, taskId: t.id }));
  }

  // 4) overload：待处置任务数达到阈值（与 #49 容量阈值同口径）
  if (pendingCount >= overloadPending) {
    const evidence = [
      { type: 'aggregate', field: 'pendingCount', value: pendingCount },
      { type: 'aggregate', field: 'threshold', value: overloadPending },
    ];
    const statement = '如果按现在这样，待处置 ' + pendingCount + ' 项（阈值 ' + overloadPending + '），可能会积压；依据是：待处置计数 ' + pendingCount + '、阈值 ' + overloadPending + '；你怎么看？';
    warnings.push(makeWarning({ id: 'risk-overload', risk: 'overload', severity: 'medium', statement, evidence, taskId: null }));
  }

  const sevRank = { high: 3, medium: 2, low: 1 };
  warnings.sort((a, b) => (sevRank[b.severity] - sevRank[a.severity]) || (a.risk < b.risk ? -1 : a.risk > b.risk ? 1 : 0) || String(a.taskId).localeCompare(String(b.taskId)));
  for (const w of warnings) assertNoL4(w);
  return {
    ok: true,
    version: RISK_VERSION,
    mode: 'rule',
    modelPath: { enabled: false, reason: RISK_MODEL_DISABLED_REASON },
    rule: RISK_RULE,
    advisoryPolicy: 'advisory 恒 null：只给依据不给结论（B1:495-497）',
    l4: { supported: false, attempted: false, note: 'L4 替他决策永不做（B1:496/1433/1445）' },
    warnings,
    counts: { tasks: tasks.length, taskStates: taskStates.length, pendingCount, warnings: warnings.length, byRisk: RISK_TYPES.reduce((acc, k) => { acc[k] = warnings.filter((w) => w.risk === k).length; return acc; }, {}) },
    now: new Date(nowMs).toISOString(),
  };
}

export const RISK = Object.freeze({
  RISK_RULE,
  RISK_CONFIDENCE,
  RISK_DEFAULTS,
  RISK_TYPES,
  L4_SUPPORTED,
  L4_FORBIDDEN_FIELDS,
  ensureRuleMode,
  detectRisks,
  assertNoL4,
});

// —— 追加（2026-11-30 接真模型，学 fourSelf；不改上方既有导出与行为）——
// 内联 L3_PROMPT（不碰 lib/prompts.js，避免与其他 agent 写冲突）。
// env.RISK_L3_MODEL==='1' 才走模型；失败显式回落规则基线并如实标注 mode:'rule-fallback'（不静默 mock）。
// 产品红线：L2/L3 只做提醒（给依据不下结论），L4（替用户下结论/做决定）永不做；
// 不出现焦虑指标（评分/百分比/风险等级数字）；不下诊断。
export const L3_MODEL = { llmImplemented: false };
export const L3_MODEL_NOTE = 'L3 提醒（DeepSeek · L3_PROMPT）· 只做温和提醒：给依据不下结论、无焦虑指标、不下诊断';
export const L3_RULE_NOTE = 'L3 提醒（规则基线）· 不猜测：自由文本无依据即空提醒；结构化预警以 detectRisks 为准';
export const L3_MAX_REMINDERS = 5;
export const L3_ANXIETY_MARKERS = Object.freeze(['风险等级', '评分', '百分比', '%']);

export const L3_PROMPT = `你是「Tomorrow」的温和提醒助手。请从下面的输入材料中识别「值得提醒的事」。
值得提醒的事包括（但不限于）：
- 临近截止：任务/约定临近到期，或有被错过、来不及的迹象；
- 重复遗忘：同一事项多次推迟、多次未完成，或用户多次提到「忘了」「又忘了」；
- 健康信号：材料中出现睡眠、饮食、休息、身体不适等相关信号（只做温和提醒，不下诊断）。

红线（必须遵守）：
1. 只依据材料中有依据的部分输出；没有任何依据时输出 {"reminders":[]}，绝不编造。
2. 每条提醒含 topic（主题，简短）、reminder（温和提醒文案）、basis（逐字引用材料中的一段原文，不改写，不跨行拼接）。
3. 只做提醒，不下诊断、不下结论；不得出现「你有风险」「你不该」等定论或命令式表达。
4. 不得出现任何焦虑指标：评分、百分比、风险等级数字等一律不输出。
5. reminder 用「如果按现在这样，可能会……」的假设句式，句末可加「你怎么看？」。
6. 只输出 JSON，不要 markdown、不要解释：
{"reminders":[{"topic":"主题","reminder":"温和提醒文案","basis":"依据"}]}`;

// 纯函数校验：模型输出 reminders → 合法条目（topic/reminder/basis 清洗与长度上限、
// 上限 5 条、过滤含焦虑词「风险等级/评分/百分比」的文案、空 reminder 丢弃）。
export function validL3Reminders(arr) {
  if (!Array.isArray(arr)) return [];
  const out = [];
  for (const r of arr) {
    if (!r || typeof r !== 'object') continue;
    const topic = typeof r.topic === 'string' ? r.topic.trim().slice(0, 40) : '';
    const reminder = typeof r.reminder === 'string' ? r.reminder.trim().slice(0, 120) : '';
    const basis = typeof r.basis === 'string' ? r.basis.trim().slice(0, 300) : '';
    if (!reminder) continue;
    // 焦虑指标红线：topic/reminder/basis 任一出现焦虑词 → 整条丢弃（宁可少提醒，不制造焦虑）
    if (L3_ANXIETY_MARKERS.some((m) => (topic + reminder + basis).includes(m))) continue;
    out.push({ topic, reminder, basis });
    if (out.length >= L3_MAX_REMINDERS) break;
  }
  return out;
}

// 模型提醒（异步）：text → 值得提醒的事；mocked/失败 → {ok:false,code}（调用方决定是否回落规则，绝不静默伪装）。
export async function l3WithModel({ text, signal } = {}) {
  const input = typeof text === 'string' ? text.trim().slice(0, 4000) : '';
  if (!input) return { ok: false, code: 'empty_input', message: 'text required' };
  const r = await complete({
    messages: [
      { role: 'system', content: L3_PROMPT },
      { role: 'user', content: input },
    ],
    json: true,
    temperature: 0.3,
    signal,
  });
  if (!r || r.ok === false) return { ok: false, code: (r && r.code) || 'provider_error', message: (r && r.message) || 'model failed' };
  if (r.mocked) return { ok: false, code: 'model_not_enabled', message: '真实模型未启用（mock 结果不作为 L3 提醒）' };
  let parsed = null;
  try { parsed = JSON.parse(r.content || '{}'); } catch (_) { return { ok: false, code: 'bad_json', message: '模型输出不是合法 JSON' }; }
  if (!Array.isArray(parsed?.reminders)) return { ok: false, code: 'bad_shape', message: '模型输出缺少候选清单' };
  const reminders = validL3Reminders(parsed.reminders);
  const checked = checkModelAnchors(reminders, input, 'basis');
  if (!checked.ok) return checked;
  return { ok: true, reminders: checked.items, anchorCount: checked.anchorCount, llmImplemented: true };
}

// gateway 入口：env.RISK_L3_MODEL==='1' 走模型（失败显式回落规则基线并如实标注 mode:'rule-fallback'，空提醒）；
// 否则规则基线（detectRisks 结构化预警为准；自由文本不猜测 → 空提醒）。
export async function l3Profile({ text, env = process.env, signal } = {}) {
  const redline = 'L2/L3 只提醒不下结论（L4 替用户下结论/做决定永不做）；无焦虑指标（评分/百分比/风险等级数字）；不下诊断';
  const modelOn = env && env.RISK_L3_MODEL === '1';
  if (modelOn) {
    const m = await l3WithModel({ text, signal });
    if (m.ok) {
      return {
        ok: true, llmImplemented: true, mode: 'model',
        anchorCount: m.anchorCount,
        rule: L3_MODEL_NOTE,
        reminders: m.reminders.map((item) => ({ ...item, note: '模型推断，待确认' })),
        redline,
        note: '提醒为模型推断（温和提醒，随附依据，待用户确认）；不替代用户判断',
      };
    }
    // 模型失败：显式回落规则基线，如实标注原因（不静默 mock、不伪装成功）
    return {
      ok: true, llmImplemented: true, mode: 'rule-fallback',
      fallbackReason: m.message,
      fallbackCode: m.code,
      anchorCount: m.anchorCount || anchorAudit(),
      rule: L3_RULE_NOTE,
      reminders: [],
      redline,
      note: '模型推断不可用，已回落规则基线（如实标注）；规则基线不猜测 → 空提醒',
    };
  }
  return {
    ok: true, llmImplemented: false, mode: 'rule',
    anchorCount: anchorAudit(),
    rule: L3_RULE_NOTE,
    reminders: [],
    redline,
    note: '规则基线：结构化风险预警以 detectRisks（tasks/taskStates）为准；自由文本不猜测 → 空提醒',
  };
}
