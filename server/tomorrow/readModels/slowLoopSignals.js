import { SIGNAL_WINDOW_MS } from '../judge/feedbackSignals.js';
import { QUALITY_TAGS } from '../qualityTags.js';

export const isRecentSignal = (value, now) => Number.isFinite(value) && value <= now && now - value < SIGNAL_WINDOW_MS;

/** Aggregate distinct feedback targets per topic within the policy window. */
export function slowLoopSignalsOf({ actor, feedbacks = [], now = Date.now() } = {}) {
  if (typeof actor !== 'string' || !actor.trim()) return {};
  const topics = new Map();
  for (const row of Array.isArray(feedbacks) ? feedbacks : []) {
    if (row?.actor !== actor || row.by === 'ai') continue;
    const topic = row.qualityTopic ?? row.theme;
    if (typeof topic !== 'string' || !topic.trim()) continue;
    const at = typeof row.createdAt === 'number' ? row.createdAt : Date.parse(row.createdAt);
    if (!isRecentSignal(at, now)) continue;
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
