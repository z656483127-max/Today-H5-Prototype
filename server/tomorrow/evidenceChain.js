import { evidenceFreshUntil } from './judge/evidence.js';
export { EVIDENCE_TTL_MS, evidenceFreshUntil, buildEvidence } from './judge/evidence.js';

// 兼容旧形状（只有 sourceText/quotes）与异常数据：补默认值，不抛错
export function normalizeEvidence(e) {
  if (!e || typeof e !== 'object') {
    return { sourceText: '', quotes: [], refs: [], url: null, occurredAt: null, freshUntil: null };
  }
  return {
    sourceText: typeof e.sourceText === 'string' ? e.sourceText : '',
    quotes: Array.isArray(e.quotes) ? e.quotes.filter((x) => typeof x === 'string') : [],
    refs: Array.isArray(e.refs) ? e.refs.filter((x) => typeof x === 'string') : [],
    url: typeof e.url === 'string' && e.url ? e.url : null,
    occurredAt: typeof e.occurredAt === 'string' && e.occurredAt ? e.occurredAt : null,
    freshUntil: evidenceFreshUntil(e),
  };
}

// Text and provenance read from the persisted plan result. Feed safety checks and
// the four-layer brief consume the same quotes, including the legacy source-text fallback.
export function savedResultFacts(task) {
  const result = task.result || {};
  const source = normalizeEvidence(result.evidence);
  return {
    conclusion: typeof result.title === 'string' ? result.title : task.name || '未提供结论',
    evidence: source.quotes.length ? source.quotes : (source.sourceText ? [source.sourceText] : []),
    evidenceRefs: source.quotes.length ? source.refs : [],
    uncertainties: Array.isArray(result.uncertainties) ? result.uncertainties.filter(x => typeof x === 'string') : [],
    uncertaintyRecorded: Array.isArray(result.uncertainties),
    taskId: task.id, runId: result.runId || null, sourceText: source.sourceText || result.sourceText || null,
    refs: source.refs, url: source.url, occurredAt: source.occurredAt, freshUntil: source.freshUntil,
  };
}
