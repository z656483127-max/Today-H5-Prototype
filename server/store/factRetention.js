import { DAY_MS } from '../tomorrow/contracts/memoryStrength.js';

// New writes require finite nonnegative numbers. A null decay explicitly clears it;
// a null refresh timestamp falls back to the previous refresh or the creation stamp.
export function validRetentionFields(input) {
  return [input.lastRefreshedAt, input.decay].every(value => value == null || (Number.isFinite(value) && value >= 0));
}

export function retentionFieldsOnSave(input, previous, stamp) {
  return {
    lastRefreshedAt: input.lastRefreshedAt ?? previous?.lastRefreshedAt ?? stamp,
    decay: input.decay !== undefined ? input.decay : previous?.decay ?? null,
  };
}

// Strength is a time-dependent view of the stored fields. Reading older JSON rows
// retains their numeric coercion; computing the view never refreshes a fact.
export function strengthAt(fact, now) {
  if (!fact) return null;
  if ((fact.type || 'fact') === 'taboo') return 1;
  if (fact.pinned === true) return 1; // 置顶记忆不衰减（跨月不淘汰，同 3.0 pinned / xagent importance≥4 语义）
  const rate = Number(fact.decay);
  if (!Number.isFinite(rate) || rate <= 0) return 1;
  const refreshed = Number(fact.lastRefreshedAt);
  if (!Number.isFinite(refreshed)) return 1;
  const days = Math.max(0, (Number(now) - refreshed) / DAY_MS);
  return Math.exp(-rate * days);
}
