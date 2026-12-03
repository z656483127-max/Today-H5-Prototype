// 方式：请求、计划或决策原话和本任务的明确补充。类型：六个可核对缺件。
// 时间：每次补充重新判，同一字段以用户最后一次更新为准。权重：标准、执行与验收优先。
// 呈现：缺件全集与最多三问。
import { gapDetectPrompt } from '../../../lib/prompts.js';

const fieldOf = {
  标准: 'standard', 验收标准: 'standard', 预算: 'standard', 上限: 'standard',
  执行人: 'executor', 负责人: 'executor', 验收人: 'acceptor',
  需求方: 'need', 使用人: 'need', 使用者: 'need', 受益人: 'need',
  问题: 'problem', 痛点: 'problem', 想解决的: 'problem',
  现状: 'context', 情况: 'context', 约束: 'context', 目前: 'context',
  顾虑: 'subtext', 隐含要求: 'subtext', 优先顺序: 'subtext', 特别在意: 'subtext',
};
const label = new RegExp('^(' + Object.keys(fieldOf).join('|') + ')\\s*[:：为是]\\s*(.*)$', 'u');
const supplement = /^补充\s*[:：]\s*/u;
const unresolved = /^(?:待定|未知|不清楚|不知道|不确定|没有|暂无|未定|没定|(?:暂时?|还|尚)?(?:未|没|没有)(?:明确|确定|决定|敲定)[呀啊吧呢]?|[？?]+)$/u;

const slots = [
  ['standard', '什么样才算合格，有预算或必须满足的标准吗？'],
  ['owner', '谁负责推进，最后由谁验收？'],
  ['need', '这个结果主要给谁用？'],
  ['problem', '要解决谁遇到的什么问题？'],
  ['context', '现在已经做到哪里，有哪些限制？'],
  ['subtext', '有没有没说出来的顾虑或要兼顾的要求？'],
];
const evidenceRules = {
  standard: /不超过\s*[\d一二三四五六七八九十百千万两]|(?:没有|不设)预算上限/u,
  executor: /(?:我|你|由[^。；，,\n]{1,12})负责/u,
  acceptor: /(?:我|你|由[^。；，,\n]{1,12})验收/u,
  need: /(?:是|要)给[^，。；]{1,20}(?:用|使用)/u,
  problem: /(?:需要解决|要解决)[^，。；]{2,}/u,
  context: /目前已经\S/u,
  subtext: /没有(?:额外要求|其他顾虑)/u,
};
const action = /(?:安排|计划|决定|装修|改造|推进|筹备|交付|制定|落地|整理|写|做|处理|定|修|换|买|跳槽|创业|验收|方案)/u;
const requestPrefix = /^(?:请(?:你|帮我)?|帮我|麻烦(?:你)?|能不能帮我|可否帮我)/u;
const decisions = /(?:要不要|该不该)(?:去|做|卖|买|换|继续|跳槽|创业|再忍忍|推迟|确认)|^(?:(?:我|你|我们)(?:想|该|得|要)|给[^。；！\n]{1,12})(?:管管|换|创业|跟.{1,12}说清楚|买|装修|定|安排)/u;
const imperative = /^(?:把.{1,24}(?:装一下|装修|弄一下|做一下|改一下|推进|整理|定下来)|.{0,18}(?:推进|安排|处理|整理|规划|筹备)(?:一下|起来|吧)$|.{0,15}(?:得重新弄弄|定高一点))|^如何(?:做|推进|安排)/u;
const contracted = /^(?:(?:现在|接下来|明天|下周|明年)\s*)?(?:我们|我|你)?(?:要|想|准备|计划|打算)(?:推进|安排|装修|写|做|制定|开始|换|跳槽|创业|完成)/u;

function clauses(text) {
  return text.split(/[，,。；;！!\n]+/u).map(part => part.trim()).filter(Boolean);
}

export function isTaskSupplement(text) {
  if (typeof text !== 'string') return false;
  const first = clauses(text)[0] || '';
  return supplement.test(first) || label.test(first);
}

function isTaskRequest(text) {
  return clauses(text).some(part => {
    const phrase = part.replace(/[？?]+$/u, '').trimEnd();
    if (label.test(phrase) || supplement.test(phrase) || /^(?:请(?:你)?|麻烦你?)\s*(?:别|不要|先别)/u.test(phrase)) return false;
    return (requestPrefix.test(phrase) && action.test(phrase)) || decisions.test(phrase) ||
      imperative.test(phrase) || contracted.test(phrase);
  });
}

function taskEvidence(text, context) {
  const labeled = new Map();
  const narrative = [];
  for (const part of clauses(context + '\n' + text)) {
    const phrase = part.replace(supplement, '');
    const match = label.exec(phrase);
    if (!match) {
      narrative.push(phrase);
      continue;
    }
    const value = match[2].trim();
    labeled.set(fieldOf[match[1]], !!value && !unresolved.test(value));
  }
  const source = narrative.join('；');
  return field => labeled.get(field) ?? evidenceRules[field].test(source);
}

export function screenGaps({ text, context = '' } = {}) {
  if (typeof text !== 'string' || !text.trim() || text.length > 2000 || typeof context !== 'string' || context.length > 2000) {
    return { ok: false, code: 'invalid_input', triggered: false, gaps: [], questions: [] };
  }
  const followsTask = isTaskSupplement(text) && isTaskRequest(context);
  const triggered = isTaskRequest(text) || followsTask;
  if (!triggered) return { ok: true, triggered: false, basis: 'rule', gaps: [], questions: [] };
  const present = taskEvidence(text, followsTask ? context : '');
  const gaps = slots.map(([slot, question]) => {
    const missing = slot === 'owner' ? !present('executor') || !present('acceptor') : !present(slot);
    return { slot, missing, question: missing ? question : null };
  });
  return { ok: true, triggered: true, basis: 'rule', gaps,
    questions: gaps.filter(row => row.missing).slice(0, 3).map(row => row.question) };
}

export async function detectGaps(input = {}) {
  const baseline = screenGaps(input || {});
  if (!baseline.triggered || typeof input?.llm?.run !== 'function' || !baseline.questions.length) return baseline;
  // Model may suggest wording, never erase a missing slot without rule evidence.
  try {
    const response = await input.llm.run({prompt:gapDetectPrompt(),input:{text:input.text,context:input.context || '',missing:baseline.gaps.filter(row => row.missing).map(row => row.slot)}});
    if (!response?.ok || typeof response.text !== 'string' || response.text.length > 4000) return baseline;
    const {gaps} = JSON.parse(response.text);
    // Keep the deterministic questions as the presentation authority. Model notes are diagnostic only.
    if (!Array.isArray(gaps) || gaps.length > slots.length) return baseline;
    const confirmed = new Set(baseline.gaps.filter(row => row.missing).map(row => row.slot));
    const slotsMatched = gaps.filter(row => row?.missing === true && confirmed.has(row.slot)).map(row => row.slot);
    return {...baseline,modelAgreement:[...new Set(slotsMatched)]};
  } catch { return baseline; }
}
