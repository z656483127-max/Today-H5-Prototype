// 语义判断层 SemanticJudgement v1（任务卡 20261217-02 · P1 影子期）【L2，经 roleModel 调模型】
// 设计：docs/plan/SemanticDecision-去硬编码-审计与设计-20261217.md §3。
// 本模块只做三件事：
//   ① 一次结构化语义判断（原则 + 最小上下文 + 置信度，不列触发词）——judgeSemantic；
//   ② 程序硬边界合并：把模型判断折成与规则 ResponsePlan 同口径的维度（act / 产出 / 追问 / 未知词 / 记忆 / 日程），
//      模型说什么都要过 H 门（问题只在行动或未知词时、低置信不执行/不放产出、「别记」永远 skip、日程由 parseWorkTime 定）——semanticDims；
//   ③ 规则 plan 的同口径维度与逐维差异——ruleDims / diffDims。
// P1 只记录、不生效：本模块不改 ResponsePlan、不改工具/追问/记忆/回复（接线见 readModels/semanticShadow.js）。
// 提示词是唯一来源：评测探针 scripts/eval/semantic-probe.mjs 也从这里取，线上与评测同一版。
import { roleComplete } from './roleModel.js';
import { circuitStatus } from './modelAccess.js';
import { parseWorkTime } from '../workTime.js';

export const SEMANTIC_JUDGEMENT_VERSION = 1;

// 原则，不是词表：每条讲「看什么」，不列触发词（与 2026-12-17 评测定稿版逐字一致）。
export const SEMANTIC_PROMPT = [
  '你是对话的语义判断器，只判断、不回复用户。根据「当前这句话」和必要的上文，按下面的原则判断，输出 JSON。',
  '原则：',
  '1. act：用户是不是要你（助手）现在替他做/推进一件事。他在说自己的打算、愿望、近况、感受、习惯，或问你意见/信息，都是 "none"；要你产出一份可保存或可发送的成品（文档、表格、PPT、页面、清单、攻略、计划、信件等），或接受你上一句提出的「做一份」，是 "deliver"；要你办事/推进/张罗但不是一份成品，是 "do"。问一件事做好了没、进展如何，是 "none"。',
  '2. is_completion_statement：他在告诉你某件事已经做完了（不是让你做）。',
  '3. is_question：他在向你提问或征求意见。',
  '4. is_schedule_request：他要你设提醒/闹钟/定时事项，或告诉你一件未来具体时间要发生、值得记进日程的事（约会、会议、就诊）。陈述日常作息/习惯、模糊的打算，不算。',
  '5. unknown_term：只有当整句的关键是一个你凭常识和上文都确实无法理解、猜错就会答偏的词时，填这个词；常用词、品牌、网络用语、状态描述、上文解释过的词都填 null。',
  '6. memory_value：（他要你做的事本身、对你上一句提问的简短回答，都不是关于他的长期信息。）这句话里有没有关于他本人、以后还用得上的信息。稳定的身份/偏好/习惯/健康安全信息 → "profile"；可能有用但不确定的（愿望、打算、近况、对你说话方式的长期要求）→ "candidate"；对本轮怎么做的交代、寒暄、应答、提问、一次性请求 → "skip"。',
  '7. needs_clarification：只有 act 不是 none、且缺了不问就一定会做错的关键信息时为 true，此时 question 给出唯一一个最关键的问题；unknown_term 不为 null 时也为 true，question 问这个词是什么。其余情况 false，question 为 null。',
  '8. confidence：0 到 1，你对 act 判断的把握。evidence：支撑判断的原话片段。reason：一句话理由。',
  '只输出 JSON：{"act":"none|do|deliver","is_completion_statement":bool,"is_question":bool,"is_schedule_request":bool,"unknown_term":string|null,"memory_value":"skip|candidate|profile","needs_clarification":bool,"question":string|null,"confidence":number,"evidence":string,"reason":string}',
].join('\n');

export const LOW_CONFIDENCE = 0.5;
const ATTACH_RE = /〔附件：[^〔〕\n]{1,160}〕/g;
const clipTurn = (s, n = 200) => String(s || '').replace(ATTACH_RE, '〔附件〕').slice(0, n);
const textOf = (content) => (typeof content === 'string' ? content
  : Array.isArray(content) ? content.map((p) => (p && typeof p.text === 'string' ? p.text : '')).join('') : '');

/**
 * §3.3 最小输入：当前这句（≤500 字）+ 最近至多 4 条消息（各 ≤200 字，含上一条助手消息）+ 程序给的附件事实。
 * 不放记忆事实、画像、全量历史、灵感库存。history 是本句之前的消息 [{role, content}]（不含本句）。
 */
export function semanticInputOf({ text, history = [], attachment = null } = {}) {
  const prior = Array.isArray(history) ? history.filter((m) => m && (m.role === 'user' || m.role === 'assistant')) : [];
  const recent = prior.slice(-4).map((m) => ({ role: m.role === 'assistant' ? '助手' : '用户', text: clipTurn(textOf(m.content)) }));
  const current = clipTurn(text, 500);
  const att = attachment && typeof attachment === 'object'
    ? { new_this_turn: Number(attachment.new_this_turn) || 0, earlier_in_conversation: Number(attachment.earlier_in_conversation) || 0 }
    : { new_this_turn: (String(text || '').match(ATTACH_RE) || []).length,
      earlier_in_conversation: prior.filter((m) => m.role === 'user').reduce((n, m) => n + (textOf(m.content).match(ATTACH_RE) || []).length, 0) };
  return { recent, current, attachment: att };
}

/** 严格解析：字段不合 schema → null（调用方按失败回退规则 plan） */
export function parseSemanticJudgement(content) {
  let v;
  try { v = typeof content === 'string' ? JSON.parse(content) : content; } catch { return null; }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  if (!['none', 'do', 'deliver'].includes(v.act)) return null;
  if (!['skip', 'candidate', 'profile'].includes(v.memory_value)) return null;
  const conf = typeof v.confidence === 'number' && Number.isFinite(v.confidence) ? Math.min(1, Math.max(0, v.confidence)) : null;
  if (conf === null) return null;
  const unknown = typeof v.unknown_term === 'string' && v.unknown_term.trim() ? v.unknown_term.trim().slice(0, 40) : null;
  const question = typeof v.question === 'string' && v.question.trim() ? v.question.trim().slice(0, 60) : null;
  return {
    act: v.act,
    is_completion_statement: v.is_completion_statement === true,
    is_question: v.is_question === true,
    is_schedule_request: v.is_schedule_request === true,
    unknown_term: unknown,
    memory_value: v.memory_value,
    needs_clarification: v.needs_clarification === true,
    question,
    confidence: conf,
    evidence: typeof v.evidence === 'string' ? v.evidence.slice(0, 80) : '',
    reason: typeof v.reason === 'string' ? v.reason.slice(0, 120) : '',
  };
}

/** 主控·语义判断子任务：每轮最多 1 次；超时/失败/熔断/无 Key → ok:false（调用方回退，不重试） */
export async function judgeSemantic(input, { env = process.env, complete = null, signal } = {}) {
  if (!complete) {
    // 熔断非 closed 时不外呼：半开探针名额要留给主回复，影子调用绝不能占（否则主回复会被「探针进行中」快速失败）
    try { if (circuitStatus().state !== 'closed') return { ok: false, code: 'circuit_not_closed', ms: 0 }; } catch { /* 状态读不到按可外呼 */ }
  }
  const call = complete || roleComplete('chat', env, { task: 'judge' });
  const t0 = Date.now();
  let r;
  try {
    r = await call({
      messages: [{ role: 'system', content: SEMANTIC_PROMPT }, { role: 'user', content: JSON.stringify(input) }],
      json: true, temperature: 0, maxTokens: 300, ...(signal ? { signal } : {}),
    });
  } catch (e) {
    return { ok: false, code: (e && e.name === 'TimeoutError') ? 'timeout' : 'model_error', ms: Date.now() - t0 };
  }
  const ms = Date.now() - t0;
  // 角色超时（1.2s）由 roleComplete 的 AbortSignal 触发，底层记为 cancelled；调用方没传自己的 signal 时就是超时
  if (!r || r.ok === false) return { ok: false, code: (r && r.code === 'cancelled' && !signal) ? 'timeout' : ((r && r.code) || 'model_error'), ms };
  if (r.mocked) return { ok: false, code: 'mocked', ms };
  const judgement = parseSemanticJudgement(r.content);
  const usage = r.usage || {};
  const tokens = { input: Number(usage.prompt_tokens) || 0, output: Number(usage.completion_tokens) || 0 };
  return judgement ? { ok: true, judgement, ms, tokens } : { ok: false, code: 'parse_failed', ms, tokens };
}

/** 规则 plan → 评测同口径维度（与 scripts/eval/semantic-baseline.mjs 的 rulePrediction 一致） */
export function ruleDims(plan, intent = null) {
  const det = intent && intent.ok !== false && ['event', 'routine', 'task'].includes(intent.intent) ? intent.intent : 'chat';
  if (!plan) {
    // 确定性快速路径（H7）这一轮没有 ResponsePlan：只有日程维度可比
    return { path: 'fast', schedule: intent && intent.reasonCode === 'ak7-ask-date' ? 'ask_date' : det };
  }
  return {
    path: 'plan',
    action: (plan.mode === 'action' || plan.mode === 'deliver') && !!plan.needs_action,
    artifact: !!plan.artifact_allowed,
    ask: !!plan.needs_clarification,
    unknown: !!(plan.flags && plan.flags.unknownTerm),
    memory: plan.memory_action || 'skip',
    schedule: intent && intent.reasonCode === 'ak7-ask-date' ? 'ask_date' : det,
    reason: String(plan.reason || ''),
  };
}

/**
 * 语义判断 + 程序硬边界（§3.5 / §3.8）→ 与 ruleDims 同口径的维度。
 * rulePlan 只提供程序事实：修订上一版 / 接受提议（H2 的另外两条放行路径）、明说「别记」（H8）。
 */
export function semanticDims(j, { text = '', rulePlan = null, nowMs = Date.now() } = {}) {
  if (!j) return null;
  const lowConf = j.confidence < LOW_CONFIDENCE;
  const act = j.act;
  const unknown = !!j.unknown_term;
  const ruleReason = String((rulePlan && rulePlan.reason) || '');
  const ruleMemReason = String((rulePlan && rulePlan.signals && rulePlan.signals.memory) || '');
  // H6：是不是日程由语义层判；建什么、缺什么由 parseWorkTime 定
  let schedule = 'chat';
  let scheduleAsk = null;
  if (j.is_schedule_request) {
    let w = null;
    try { w = parseWorkTime(String(text || '').replace(ATTACH_RE, ' ').trim(), { nowMs }); } catch { w = null; }
    if (w && w.ok && (w.kind === 'event' || w.kind === 'routine')) { schedule = w.kind; scheduleAsk = false; }
    else if (w && w.ok) { schedule = 'task'; scheduleAsk = false; }
    else { schedule = w && w.reason === 'no_date' ? 'ask_date' : 'unparsed'; scheduleAsk = w && w.reason === 'no_date'; }
  }
  // H1：最多 1 问，且只在 act≠none 或有未知词时保留
  const ask = scheduleAsk !== null ? scheduleAsk : (j.needs_clarification && (act !== 'none' || unknown));
  // H2：产出只在 deliver + 置信够 + 不是完成陈述时放开；修订上一版 / 接受提议是程序事实，照常放开
  const artifact = (act === 'deliver' && !lowConf && !j.is_completion_statement)
    || ruleReason === 'revise_prior_material' || ruleReason === 'accept_offer';
  // H3/H8：明说别记永远 skip；profile 低置信降为 candidate
  let memory = j.memory_value;
  if (ruleMemReason === 'user_said_do_not_record') memory = 'skip';
  else if (memory === 'profile' && lowConf) memory = 'candidate';
  return {
    action: act !== 'none' && !(lowConf && act === 'do'),
    artifact,
    ask: !!ask,
    unknown,
    memory,
    schedule,
  };
}

const DIMS = ['action', 'artifact', 'ask', 'unknown', 'memory', 'schedule'];
/** 逐维差异：只比两边都有的维度（快速路径只比 schedule） */
export function diffDims(rule, sem) {
  if (!rule || !sem) return [];
  return DIMS.filter((k) => k in rule && k in sem && rule[k] !== sem[k]);
}
