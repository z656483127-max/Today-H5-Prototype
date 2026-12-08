import { isRecentSignal } from './readModels/slowLoopSignals.js';
export { slowLoopSignalsOf } from './readModels/slowLoopSignals.js';

export const SLOW_LOOP_ACTIONS = Object.freeze(['mute', 'unmute', 'demote']);
export const SLOW_LOOP_THRESHOLDS = Object.freeze({ mute: 3, demote: 2, unmute: 2 });

const magnitude = (value) => Number.isSafeInteger(value) && value > 0 ? value : 0;
/** Return proposals only. An explicit user mute or taboo always wins over a proposal. */
export function slowLoopPlan({ signals = {}, qualityCounts = {}, now = Date.now() } = {}) {
  const adjustments = [];
  if (!signals || typeof signals !== 'object' || Array.isArray(signals) || !Number.isFinite(now)) return { adjustments };
  const helpfulNo = magnitude(qualityCounts?.helpfulness?.no);
  const helpfulYes = magnitude(qualityCounts?.helpfulness?.yes);
  for (const [topic, signal] of Object.entries(signals).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) {
    if (!topic.trim() || !signal || !isRecentSignal(signal.lastAt, now) || signal.mutedByUser || signal.taboo) continue;
    const negatives = magnitude(signal.notInterested);
    const down = magnitude(signal.ratedDown);
    const up = magnitude(signal.ratedUp);
    const over = magnitude(signal.qualityTags?.over_selected);
    const under = magnitude(signal.qualityTags?.under_selected);
    if (signal.mutedBySlowLoop) {
      if (!negatives && !down && !over && up >= SLOW_LOOP_THRESHOLDS.unmute && helpfulYes >= SLOW_LOOP_THRESHOLDS.unmute) {
        adjustments.push({ topic, action: 'unmute', basis: '近期多次确认有帮助，建议解除先前自动静音' });
      }
    } else if (negatives >= SLOW_LOOP_THRESHOLDS.mute && helpfulNo >= SLOW_LOOP_THRESHOLDS.mute && !up && !under) {
      adjustments.push({ topic, action: 'mute', basis: '近期多次明确表示对此主题不感兴趣' });
    } else if (!up && !under && (negatives >= SLOW_LOOP_THRESHOLDS.demote || over >= SLOW_LOOP_THRESHOLDS.demote
      || (down >= SLOW_LOOP_THRESHOLDS.demote && helpfulNo >= SLOW_LOOP_THRESHOLDS.demote))) {
      adjustments.push({ topic, action: 'demote', basis: '近期重复出现负向反馈，建议降低该主题的呈现频次' });
    }
  }
  return { adjustments };
}
