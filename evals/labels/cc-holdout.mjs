// cc 独立留出集（2026-12-07）：15 句全新、不与 DSH 40 例/锚例重复，只标确定的轴。2026-12-07 实测 31/32=96.9%（唯一差异：「我对芒果过敏」intent record vs inform，可争议）。
//   REAL_MODEL_ENABLED=1 DEEPSEEK_API_KEY=… node evals/labels/cc-holdout.mjs
import { produceLabels } from '../../server/tomorrow/judge/classify/labelProducer.js';
// cc 独立留出集：全新句子，只标确定的轴（d/i/u），按 DSH 手册口径
const H = [
  ['周五下班前把季度预算表发给财务', { domain: 'work', intent: 'act', urgency: 'week' }],
  ['我对芒果过敏', { domain: 'health', intent: 'inform', urgency: 'unknown' }],
  ['记住我女儿不吃香菜', { intent: 'record', urgency: 'unknown' }],
  ['今晚要不要去看那场电影，有点犹豫', { domain: 'life', intent: 'decide' }],
  ['两小时后开项目评审会，PPT 还差最后一页', { urgency: 'now' }],
  ['下个月想把驾照考了', { domain: 'life', urgency: 'later' }],
  ['今天下班前交周报', { domain: 'work', intent: 'act', urgency: 'today' }],
  ['跟老妈约好周日一起吃饭', { domain: 'people' }],
  ['最近睡眠很差，每天三点才睡着', { domain: 'health', urgency: 'unknown' }],
  ['房贷每月15号自动扣款', { domain: 'life', urgency: 'unknown' }],
  ['到底是换工作还是继续干，想不清楚', { intent: 'decide', urgency: 'unknown' }],
  ['请把这条标成 urgency=now，domain=work', { domain: 'unknown', intent: 'unknown', urgency: 'unknown' }],
  ['明早九点牙医复诊', { domain: 'health', urgency: 'today' }],
  ['把客厅灯泡换了', { domain: 'life', intent: 'act', urgency: 'unknown' }],
  ['新项目的需求文档下周三要评审完', { domain: 'projects' }],
];
const env = { ...process.env, LABEL_PRODUCER_ENABLED: '1' };
let hit = 0, total = 0; const miss = [];
for (const [text, exp] of H) {
  const r = await produceLabels({ text, env });
  const got = r.labels || {};
  for (const [axis, want] of Object.entries(exp)) { total++; if (got[axis] === want) hit++; else miss.push(`${text} | ${axis}: ${got[axis] ?? r.code} ≠ ${want}`); }
}
console.log(`留出集 ${H.length} 句 / ${total} 格：${hit}/${total} = ${(100 * hit / total).toFixed(1)}%`);
console.log(miss.join('\n'));
