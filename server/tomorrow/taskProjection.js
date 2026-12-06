import { evidenceFreshUntil } from './evidenceChain.js';
import { taskSalience } from './taskSalience.js';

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
    salience: salienceOf(t),
  };
}

// 任务页用的轻重（cc 2026-12-06，与今天卡/对话同一口径 taskSalience）：phase 决定分组（dormant = 「已过期/较早」组，
// 不删），label 是给人看的短标（「已过期 2 天」「昨天 19:00 的，已过去」「建了 11 天没动静」）。已完成/后台作业 = null。
function salienceOf(t) {
  try {
    const s = taskSalience(t);
    return s.open ? { phase: s.phase, label: s.label, cls: s.cls, importance: s.importance, overdueDays: s.overdueDays || 0, weight: s.weight } : null;
  } catch { return null; }
}
