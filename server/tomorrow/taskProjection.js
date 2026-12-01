import { evidenceFreshUntil } from './evidenceChain.js';

// Only the worker that finished organizing the plan can report this completion.
export function completedPlanResult(draft, sourceText) {
  return {
    title: draft.title, items: draft.items, evidence: draft.evidence,
    uncertainties: draft.uncertainties, mode: draft.mode, modeLabel: draft.modeLabel,
    sourceText, progress: 100, freshUntil: evidenceFreshUntil(draft.evidence),
  };
}

function storedObject(value, serialized) {
  if (value && typeof value === 'object') return value;
  if (typeof serialized !== 'string') return null;
  try { return JSON.parse(serialized); } catch { return null; }
}

function measured(value) {
  return Number.isFinite(value) && value >= 0 && value <= 100 ? value : null;
}

// Both task reads use the same projection. The JSON backend stores worker facts as JSON strings.
export function projectTask(t) {
  if (!t) return null;
  const result = storedObject(t.result, t.result_json);
  const checkpoint = storedObject(t.checkpoint, t.checkpoint_json);
  const completed = measured(result?.progress);
  const recorded = measured(checkpoint?.progress);
  return {
    ...t,
    ...(result && !t.result ? { result } : {}),
    title: t.name,
    executionStatus: t.status,
    disposition: t.disposition || 'pending',
    summary: typeof result?.title === 'string' && result.title ? result.title : null,
    progress: t.status === 'succeeded' ? completed ?? recorded : recorded ?? completed,
    freshUntil: evidenceFreshUntil(result?.evidence, result?.freshUntil),
  };
}
