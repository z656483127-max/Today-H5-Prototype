// Four-layer brief from persisted task results. Missing evidence stays explicit.
export function briefOf(task) {
  const r = task.result || {};
  const e = r.evidence || {};
  const quotes = Array.isArray(e.quotes) ? e.quotes.filter(x => typeof x === 'string') : [];
  return {
    conclusion: typeof r.title === 'string' ? r.title : task.name || '未提供结论',
    evidence: quotes.length ? quotes : (typeof e.sourceText === 'string' && e.sourceText ? [e.sourceText] : []),
    uncertainties: Array.isArray(r.uncertainties) ? r.uncertainties.filter(x => typeof x === 'string') : [],
    uncertaintyRecorded: Array.isArray(r.uncertainties),
    source: { taskId: task.id, runId: r.runId || null, type: 'user_input', text: e.sourceText || r.sourceText || null },
  };
}
