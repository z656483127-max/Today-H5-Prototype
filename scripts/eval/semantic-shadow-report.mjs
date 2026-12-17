// 语义判断影子期报告（任务卡 20261217-02 · P1）：读 semantic-shadow.json，输出逐维不一致率、超时率、延迟与 token。
// 只读、离线、不调模型。日志不含原文：要人工抽检时，用输出里的 turnId 到消息库按权限查原话。
// 用法：node scripts/eval/semantic-shadow-report.mjs [--file data/semantic-shadow.json] [--actor <id>] [--sample 30]
import { readSemanticShadow, semanticShadowPath, summarizeSemanticShadow } from '../../server/tomorrow/readModels/semanticShadow.js';

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const rows = readSemanticShadow({ actor: opt('--actor', null), filePath: opt('--file', semanticShadowPath()) });
const s = summarizeSemanticShadow(rows);
const pct = (v) => (v === null ? '—' : (v * 100).toFixed(1) + '%');
const lines = [
  '## 语义判断影子期报告', '',
  '- 记录 ' + s.rows + ' 条（plan 路径 ' + s.paths.plan + '，快速路径 ' + s.paths.fast + '），有判断 ' + s.judged + ' 条',
  '- 失败率 ' + pct(s.errorRate) + '（超时 ' + pct(s.timeoutRate) + '）：' + JSON.stringify(s.errors),
  '- 若按 ' + s.budgetMs + ' ms 预算生效：回退规则的比例 ' + pct(s.overBudgetRate) + '（超预算或失败）',
  '- 判断耗时 p50 ' + s.judgeMs.p50 + ' ms，p90 ' + s.judgeMs.p90 + ' ms；若生效首字多等 p50 ' + s.extraWaitMs.p50 + ' ms，p90 ' + s.extraWaitMs.p90 + ' ms',
  '- 平均 token：输入 ' + s.tokens.input + '，输出 ' + s.tokens.output, '',
  '| 维度 | 可比 | 不一致 | 比例 | 规则→语义 |', '|---|---|---|---|---|',
  ...Object.entries(s.dims).map(([k, d]) => '| ' + k + ' | ' + d.compared + ' | ' + d.differ + ' | ' + pct(d.rate) + ' | ' + Object.entries(d.pairs).map(([p, n]) => p + '×' + n).join('，') + ' |'),
  '', '抽检样本（diff 非空，最近 ' + Number(opt('--sample', '30')) + ' 条，turnId → 维度）：',
  ...rows.filter((r) => r.semantic && r.diff && r.diff.length).slice(-Number(opt('--sample', '30'))).map((r) => '- ' + r.turnId + '（' + r.conversationId + '）：' + r.diff.join('、') + (r.model ? ' · act=' + r.model.act + ' conf=' + r.model.confidence : '')),
];
console.log(lines.join('\n'));
