// 方式：请求、计划或决策原话和本任务的明确补充。类型：六个可核对缺件。
// 时间：每次补充重新判。权重：标准、执行与验收优先，不建用户档案。呈现：缺件全集与最多三问。
import { gapDetectPrompt } from '../../../lib/prompts.js';
const slots = [
  ['standard', /(?:标准|验收标准|预算|上限)\s*[:：为是]|不超过/u, '什么样才算合格，有预算或必须满足的标准吗？'],
  ['owner', /(?:执行人|负责人)\s*[:：为是][^，。；\n]+[，。；\n]+\s*(?:验收人\s*[:：为是]|由)[^，。；\n]+(?:验收)?|(?:我|你|由[^，。；]{1,12})负责[^。；\n]*?(?:我|你|由[^，。；]{1,12})验收/u, '谁负责推进，最后由谁验收？'],
  ['need', /(?:需求方|使用人|使用者|受益人)\s*[:：为是]|(?:是|要)给[^，。；]{1,20}(?:用|使用)/u, '这个结果主要给谁用？'],
  ['problem', /(?:问题|痛点|想解决的)\s*[:：为是]|(?:需要解决|要解决)[^，。；]{2,}/u, '要解决谁遇到的什么问题？'],
  ['context', /(?:现状|情况|约束|目前)\s*[:：为是]|目前已经/u, '现在已经做到哪里，有哪些限制？'],
  ['subtext', /(?:顾虑|隐含要求|优先顺序|特别在意)\s*[:：为是]|没有(?:额外要求|其他顾虑)/u, '有没有没说出来的顾虑或要兼顾的要求？'],
];
const intent = /(?:安排|计划|决定|装修|把.{1,16}装一下|推进|筹备|准备(?:一份|一下)|交付|制定|落地|帮我(?:做|处理|整理|定|修|写)|如何(?:做|推进|安排))/u;
const labelPattern = /(?:需求方|使用人|使用者|受益人|问题|痛点|现状|情况|约束|目前|标准|验收标准|预算|上限|执行人|负责人|验收人|顾虑|隐含要求|优先顺序|特别在意)\s*[:：为是](?!\s*(?:未知|待定|没定|不清楚|没有|不知道|未定|[？?]))\s*[^\s；;，,。！？?]/u;
function clearLabels(text) {
  return text.replace(/([^，,。；;\n]{1,18}[:：])\s*(?:未知|待定|没定|不清楚|没有|不知道|未定|[？?])?(?=[，,。；;\n]|$)/gu, '');
}
export function screenGaps({text, context = ''} = {}) {
  if (typeof text !== 'string' || !text.trim() || text.length > 2000 || typeof context !== 'string' || context.length > 2000) {
    return {ok:false,code:'invalid_input',triggered:false,gaps:[],questions:[]};
  }
  const triggered = intent.test(text) || (labelPattern.test(text) && intent.test(context));
  if (!triggered) return {ok:true,triggered:false,basis:'rule',gaps:[],questions:[]};
  const evidence = clearLabels([context,text].filter(Boolean).join('；'));
  const gaps = slots.map(([slot,pattern,question]) => {
    const missing = !pattern.test(evidence);
    return {slot,missing,question:missing ? question : null};
  });
  return {ok:true,triggered:true,basis:'rule',gaps,questions:gaps.filter(row => row.missing).slice(0,3).map(row => row.question)};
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
