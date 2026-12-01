import { SIGNAL_WINDOW_MS } from './judge/feedbackSignals.js';
import { QUALITY_TAGS } from './qualityTags.js';

export const SLOW_LOOP_ACTIONS = Object.freeze(['mute', 'unmute', 'demote']);
export const SLOW_LOOP_THRESHOLDS = Object.freeze({ mute: 3, demote: 2, unmute: 2 });

const magnitude = (value) => Number.isSafeInteger(value) && value > 0 ? value : 0;
const recent = (value, now) => Number.isFinite(value) && value <= now && now - value < SIGNAL_WINDOW_MS;

/** Aggregate distinct feedback targets per topic within the policy window. */
export function slowLoopSignalsOf({ actor, feedbacks = [], now = Date.now() } = {}) {
  if (typeof actor !== 'string' || !actor.trim()) return {};
  const topics = new Map();
  for (const row of Array.isArray(feedbacks) ? feedbacks : []) {
    if (row?.actor !== actor || row.by === 'ai') continue;
    const topic = row.qualityTopic ?? row.theme;
    if (typeof topic !== 'string' || !topic.trim()) continue;
    const at = typeof row.createdAt === 'number' ? row.createdAt : Date.parse(row.createdAt);
    if (!recent(at, now)) continue;
    const id = row.taskId ?? row.msgId ?? row.feedbackId;
    if (typeof id !== 'string' || !id) continue;
    const target = (row.taskId ? 'task:' : row.msgId ? 'message:' : 'feedback:') + id;
    const counters = topics.get(topic) ?? { lastAt: 0, notInterested: new Set(), ratedDown: new Set(), ratedUp: new Set(), tags: new Map() };
    counters.lastAt = Math.max(counters.lastAt, at);
    if (row.kind === 'not_interested') counters.notInterested.add(target);
    if (row.kind === 'rating' && row.rating === 'down') counters.ratedDown.add(target);
    if (row.kind === 'rating' && row.rating === 'up') counters.ratedUp.add(target);
    if (row.kind === 'not_interested' || row.kind === 'dismiss' || (row.kind === 'rating' && row.rating === 'down')) {
      for (const tag of Array.isArray(row.qualityTags) ? row.qualityTags : []) {
        if (!QUALITY_TAGS.includes(tag)) continue;
        const tagged = counters.tags.get(tag) ?? new Set();
        tagged.add(target);
        counters.tags.set(tag, tagged);
      }
    }
    topics.set(topic, counters);
  }
  return Object.fromEntries([...topics].map(([topic, value]) => [topic, {
    lastAt: value.lastAt,
    notInterested: value.notInterested.size,
    ratedDown: value.ratedDown.size,
    ratedUp: value.ratedUp.size,
    qualityTags: Object.fromEntries([...value.tags].map(([tag, ids]) => [tag, ids.size])),
  }]));
}

/** Return proposals only. An explicit user mute or taboo always wins over a proposal. */
export function slowLoopPlan({ signals = {}, qualityCounts = {}, now = Date.now() } = {}) {
  const adjustments = [];
  if (!signals || typeof signals !== 'object' || Array.isArray(signals) || !Number.isFinite(now)) return { adjustments };
  const helpfulNo = magnitude(qualityCounts?.helpfulness?.no);
  const helpfulYes = magnitude(qualityCounts?.helpfulness?.yes);
  for (const [topic, signal] of Object.entries(signals).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) {
    if (!topic.trim() || !signal || !recent(signal.lastAt, now) || signal.mutedByUser || signal.taboo) continue;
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
