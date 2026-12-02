export function presentBrief(facts) {
  return {
    conclusion: facts.conclusion, evidence: facts.evidence, evidenceRefs: facts.evidenceRefs,
    proposal: false, uncertainties: facts.uncertainties, uncertaintyRecorded: facts.uncertaintyRecorded,
    source: { taskId: facts.taskId, runId: facts.runId, type: 'user_input', text: facts.sourceText,
      refs: facts.refs, url: facts.url, occurredAt: facts.occurredAt, freshUntil: facts.freshUntil },
  };
}
