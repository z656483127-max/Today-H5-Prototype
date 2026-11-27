// Four-layer brief from persisted task results. Missing evidence stays explicit.
// H4：evidence 经 normalizeEvidence 归一（旧形状/异常数据补默认值），出处带 refs/url/occurredAt/freshUntil。
// H9：proposal 格（false=来自已保存成果，非模型建议；未来真模型简报为 true）+ evidenceRefs 证据 ID 级回指
//     （与 evidence 逐项对齐；quotes 为空回退 sourceText 时无条目级回指 → []）。
import { normalizeEvidence } from './evidenceChain.js';
export function briefOf(task) {
  const r = task.result || {};
  const e = normalizeEvidence(r.evidence);
  const quotes = e.quotes;
  const fallbackEvidence = quotes.length ? quotes : (e.sourceText ? [e.sourceText] : []);
  return {
    conclusion: typeof r.title === 'string' ? r.title : task.name || '未提供结论',
    evidence: fallbackEvidence,
    evidenceRefs: quotes.length ? e.refs : [],
    proposal: false,
    uncertainties: Array.isArray(r.uncertainties) ? r.uncertainties.filter(x => typeof x === 'string') : [],
    uncertaintyRecorded: Array.isArray(r.uncertainties),
    source: { taskId: task.id, runId: r.runId || null, type: 'user_input', text: e.sourceText || r.sourceText || null, refs: e.refs, url: e.url, occurredAt: e.occurredAt, freshUntil: e.freshUntil },
  };
}
