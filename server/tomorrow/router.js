// L1 candidate admission routing. The caller supplies a clock snapshot for the whole batch.
// confidence marks explicit rule evidence (1) versus missing value evidence (0).
// It is an internal routing convention, not a measured probability that a fact is correct.
export const ROUTE_LANES = Object.freeze(['fast', 'queue', 'refuse']);
export const DEFAULT_ROUTE_RULES = Object.freeze({ fastScore: 80, queueScore: 30 });

function timestamp(value) {
  const time = typeof value === 'string' ? Date.parse(value) : value;
  return Number.isFinite(time) && Math.abs(time) <= 8.64e15 ? time : NaN;
}

function scoreValue(value) {
  return Number.isFinite(value) && value >= 0 && value <= 100;
}

export function routeCandidate(candidate, { now, rules } = {}) {
  const candidateId = typeof candidate?.id === 'string' ? candidate.id : '';
  const result = (lane, reasonCode, confidence = 1) => ({ candidateId, lane, reasonCode, confidence });
  const freshUntil = timestamp(candidate?.freshUntil);
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)
      || !candidateId.trim() || typeof candidate.fact !== 'string' || !candidate.fact.trim()
      || candidate.fact.length > 32768 || !Number.isFinite(freshUntil)) {
    return result('refuse', 'refused_invalid');
  }

  // A missing clock cannot establish freshness. Invalid thresholds must not silently admit.
  const time = timestamp(now);
  const thresholds = { ...DEFAULT_ROUTE_RULES, ...rules };
  if (!Number.isFinite(time) || !scoreValue(thresholds.fastScore) || !scoreValue(thresholds.queueScore)
      || thresholds.queueScore > thresholds.fastScore) {
    return result('refuse', 'refused_invalid_context');
  }

  if (candidate.taboo === true) return result('refuse', 'refused_taboo');
  if (candidate.suppressed === true) return result('refuse', 'refused_suppressed');
  if (typeof candidate.duplicateOf === 'string' && candidate.duplicateOf.trim()) {
    return result('refuse', 'refused_duplicate');
  }
  if (time >= freshUntil) return result('refuse', 'refused_stale');

  const hasScore = scoreValue(candidate.score);
  if (candidate.quality === 'low' || (hasScore && candidate.score < thresholds.queueScore)) {
    return result('refuse', 'refused_low_quality');
  }
  if (candidate.quality === 'high' || (hasScore && candidate.score >= thresholds.fastScore)) {
    return result('fast', 'fast_high_value');
  }
  return result('queue', 'queue_normal', hasScore || candidate.quality === 'normal' ? 1 : 0);
}

export function routeCandidates(list, { now, rules, queue } = {}) {
  if (!Array.isArray(list)) return [];
  return Array.from(list, (candidate) => {
    const result = routeCandidate(candidate, { now, rules });
    if (result.lane === 'queue' && typeof queue?.enqueue === 'function') {
      queue.enqueue({ ...result });
    }
    return result;
  });
}

// A batch queue is owned by its caller. It retains only the routing contract's scalar fields.
export function createRouteQueue() {
  const entries = [];
  return {
    enqueue(result) {
      if (!result || result.lane !== 'queue' || typeof result.candidateId !== 'string'
          || !result.candidateId.trim() || typeof result.reasonCode !== 'string'
          || !/^[a-z][a-z0-9_]*$/.test(result.reasonCode) || result.reasonCode === result.lane
          || !Number.isFinite(result.confidence) || result.confidence < 0 || result.confidence > 1) return false;
      const { candidateId, lane, reasonCode, confidence } = result;
      entries.push({ candidateId, lane, reasonCode, confidence });
      return true;
    },
    list() {
      return entries.map((entry) => ({ ...entry }));
    },
  };
}
