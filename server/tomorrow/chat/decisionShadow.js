// S2 影子对照（2026-12-19，docs/erzong/S2-判断收敛.md）：「每轮一个决定」的第一步——只记录、不生效。
// 现状：这一轮「聊 / 问 / 办」由多处各自判断（意图路由、写入许可、追问、工具开关…），回复计划（responsePlan）
// 已经产出同样的判断但只有少数地方在读。这里把旧判断和回复计划的判断并排比一次，记下哪几项不一致，
// 用评测里的真实分歧决定后面该修回复计划的哪一部分、再让各处改读它（绞杀者模式：先并行、再切换、后删旧）。
// 纯函数零 IO；只记判定结果与原因码，不记他的原话。开关 TOMORROW_DECISION_SHADOW=1（默认关，关时不算不记）。

export const DECISION_SHADOW_VERSION = 's2-shadow-v1';
export const DECISION_SHADOW_PREFIX = '[decision.shadow] ';

export function decisionShadowEnabled(env = process.env) {
  return env.TOMORROW_DECISION_SHADOW === '1';
}

// 意图路由的 intent → 回复计划的 mode 应当落在哪几类（同一件事两种说法）
const ROUTE_TO_MODES = Object.freeze({
  chat: ['chat', 'answer'],
  task: ['action'],
  event: ['action'],
  routine: ['action'],
  routine_update: ['action'],
  document: ['deliver'],
  memory: ['memory'],
});
const WRITE_TOOLS = new Set(['task_create', 'event_create', 'routine_create']);
const PLAN_REFINES = new Set(['change_existing', 'accept_write_offer', 'answer_write_question', 'correct_recent_write']);

/**
 * @param {object} input
 * @param {object|null} input.plan        responsePlan（mode/needs_action/needs_clarification/reason）
 * @param {object|null} input.intent      意图路由结果（intent/decision/reasonCode）
 * @param {boolean|null} input.writeConsent 写入许可（toolContext.__writeConsent；undefined 视为允许）
 * @param {number} input.questions        本轮规则追问条数
 * @param {boolean} input.rule            是否走规则档（不调模型）
 * @param {Array} input.tools             本轮给模型的工具
 * @param {boolean} input.work            是否走确定性办事链（workAction：规则直接建/改提醒、任务、例程）
 */
export function decisionShadowOf({ plan = null, intent = null, writeConsent = undefined, questions = 0, rule = false, tools = [], work = false } = {}) {
  if (!plan || typeof plan !== 'object') return null;
  const names = (Array.isArray(tools) ? tools : []).map((t) => t && t.function && t.function.name).filter(Boolean);
  const old = {
    route: intent && intent.ok !== false ? String(intent.intent || '') : 'failed',
    routeDecision: intent ? String(intent.decision || '') : '',
    reasonCode: intent ? String(intent.reasonCode || '') : '',
    ask: Number(questions) > 0 || !!(intent && intent.decision === 'ask'),
    work: !!work,
    write: !!work || (writeConsent !== false && names.some((n) => WRITE_TOOLS.has(n))),
    rule: !!rule,
    toolCount: names.length,
  };
  const mode = String(plan.mode || '');
  const planView = {
    mode,
    act: !!plan.needs_action && (mode === 'action' || mode === 'deliver'),
    ask: !!plan.needs_clarification,
    reason: String(plan.reason || '').slice(0, 60),
  };
  const diffs = [];
  const expected = ROUTE_TO_MODES[old.route];
  // 路由没有「改 / 取消」这一类（交给模型工具做），计划把它细分成 action/change_existing：这是计划更具体，不算分歧
  // 上下文类（应了提议 / 答了追问 / 更正刚建的）同理：路由只看这一句，计划看了上一句
  const refines = old.route === 'chat' && mode === 'action' && PLAN_REFINES.has(planView.reason);
  if (expected && !expected.includes(mode) && !refines) diffs.push('route_vs_mode');
  if (old.ask !== planView.ask) diffs.push(old.ask ? 'ask_only_old' : 'ask_only_plan');
  // 写：旧链路允许新建且给了写工具，回复计划却不认为要办（或反过来）
  if (old.write && !planView.act) diffs.push('write_only_old');
  if (!old.write && planView.act && mode === 'action' && !old.ask) diffs.push('act_only_plan');
  return { v: DECISION_SHADOW_VERSION, agree: diffs.length === 0, diffs, old, plan: planView };
}

export function decisionShadowLine(shadow) {
  return shadow ? DECISION_SHADOW_PREFIX + JSON.stringify(shadow) : '';
}
