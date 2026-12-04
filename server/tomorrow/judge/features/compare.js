// 对照报告（旁路评估用）——同快照比较旧策略 vs 候选策略，差异可归因。
// 契约：server/tomorrow/judge/contract/BYPASS-EVAL.md（rev2 6.1-6.5）
// 隔离：本模块只读快照、只写评估位置；不发通知、不占用户业务配额、不改生产特征。

import { evaluateFeatures } from './semantics.js';

// 旧策略（基线）：纯主链输出（由调用方传入已算好的主链结果，本模块不 import 生产裁决）
// 候选策略：主链结果 + 旁路特征（调用方决定"采用哪 1-2 个特征"的模拟规则）

export function buildComparison({ baseline, candidate, snapshotMeta }) {
  const rows = [];
  for (const item of baseline) {
    const cand = candidate.find(c => c.id === item.id);
    rows.push({
      id: item.id,
      baselineDecision: item.decision ?? null,          // 是否展示（keep/reform/defer/drop）
      candidateDecision: cand?.decision ?? null,
      baselineForm: item.form ?? null,                   // 形态：full/one（单独记录，不算误推）
      candidateForm: cand?.form ?? null,
      attribution: cand?.attribution ?? [],              // 差异归因（哪条特征导致）
    });
  }
  return { snapshotMeta, rows, generatedAt: new Date().toISOString() };
}

// 指标：误推/漏推只针对"是否展示"；形态差异单列；unknown/无法标注样本单列（不排除后报漂亮结果）
export function computeMetrics(comparison, labels = []) {
  const show = d => d === 'keep' || d === 'reform';
  let falsePos = 0, falseNeg = 0, matched = 0, formDiffs = 0, unlabeled = 0, unknownSamples = 0;
  const errors = [];
  for (const row of comparison.rows) {
    const label = labels.find(l => l.id === row.id);
    if (!label) { unlabeled++; continue; }
    if (label.expected === 'unknown' || label.unlabeled) { unknownSamples++; continue; }
    const b = show(row.baselineDecision), c = show(row.candidateDecision), e = label.expected === 'show';
    if (b === e && c === e) matched++;
    else if (!b && c && !e) { falsePos++; errors.push({ id: row.id, kind: 'false_positive', attribution: row.attribution }); }
    else if (b && !c && e) { falseNeg++; errors.push({ id: row.id, kind: 'false_negative', attribution: row.attribution }); }
    else if (b === c && row.baselineForm !== row.candidateForm) formDiffs++;
  }
  const labeled = comparison.rows.length - unlabeled - unknownSamples;
  return {
    matched, falsePos, falseNeg, formDiffs, unlabeled, unknownSamples,
    labeledDenominator: labeled,
    errorRate: labeled > 0 ? ((falsePos + falseNeg) / labeled) : null,
    errors,
  };
}

// 旁路采用模拟：只在"隔离评估"里用特征（默认不做任何采用——返回基线结果 + attribution 记录）
export function simulateWithFeature(baselineRow, features, featureName, rule) {
  const decision = rule ? rule(baselineRow, features) : baselineRow.decision;
  const attribution = decision !== baselineRow.decision ? [featureName] : [];
  return { ...baselineRow, decision, form: baselineRow.form, attribution };
}

export { evaluateFeatures };
