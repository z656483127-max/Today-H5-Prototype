// admissionState.js —— 准入三路的显式状态（G3 ②，2026-12-11）
//
// Today：router.route = fast / queue / refuse，且带 reasonCode（≤128）与 confidence（0..1）；
// 08_L5 §3.3 另有 9 种 routingOutcome（refused_normalize / refused_router / router_no_result /
// queue / fast / duplicate / fast_inflight / fast_suppressed / failed）。
// 本模块把「lane」提升为显式状态并把 routingOutcome 落成可查询值；纯函数、零 IO。
// 持久化在 tomorrow_candidate_routes（047 迁移的 admission_state / confidence / routing_outcome 列），
// 由 candidatePipeline 在开关 TOMORROW_ADMISSION_STATE_V2=1 时写入。
export const ADMISSION_STATES = Object.freeze(['fast', 'queue', 'refuse']);
export const ROUTING_OUTCOMES = Object.freeze([
  'refused_normalize', 'refused_router', 'router_no_result', 'queue', 'fast',
  'duplicate', 'fast_inflight', 'fast_suppressed', 'failed',
]);

// 允许的状态变化：发布后只会因撤回/重放变到 refuse；同态合法（幂等）。
export const ADMISSION_TRANSITIONS = Object.freeze({
  fast: Object.freeze(['fast', 'refuse']),
  queue: Object.freeze(['queue', 'refuse']),
  refuse: Object.freeze(['refuse']),
});

const NORMALIZE_REASONS = new Set(['refused_invalid', 'refused_invalid_context']);

export function canAdmissionTransition(from, to) {
  return ADMISSION_STATES.includes(from) && ADMISSION_STATES.includes(to)
    && (ADMISSION_TRANSITIONS[from] || []).includes(to);
}

// 8 值操作型结果码（第 9 值 failed 只在运行失败时产生）。
export function routingOutcomeOf({ lane, reasonCode, duplicate = false, suppressed = false, failed = false } = {}) {
  if (failed) return 'failed';
  if (!ADMISSION_STATES.includes(lane)) return 'router_no_result';
  if (lane === 'refuse') return NORMALIZE_REASONS.has(reasonCode) ? 'refused_normalize' : 'refused_router';
  if (duplicate) return lane === 'fast' ? 'fast_inflight' : 'duplicate';
  if (lane === 'fast' && suppressed) return 'fast_suppressed';
  return lane;
}

// routeCandidate() 的结果 → 显式准入状态（含 confidence 语义标注；不是模型概率）。
export function admissionStateOf(route, { now = Date.now(), duplicate = false, suppressed = false, failed = false } = {}) {
  const lane = route && ADMISSION_STATES.includes(route.lane) ? route.lane : null;
  const confidence = route && typeof route.confidence === 'number' && Number.isFinite(route.confidence)
    && route.confidence >= 0 && route.confidence <= 1 ? route.confidence : null;
  return {
    state: lane,
    lane,
    reasonCode: route && typeof route.reasonCode === 'string' ? route.reasonCode.slice(0, 128) : '',
    confidence,
    confidenceBasis: confidence === null ? 'unknown' : (confidence === 1 ? 'rule_evidence' : 'rule_missing_value'),
    routingOutcome: routingOutcomeOf({ lane, reasonCode: route?.reasonCode, duplicate, suppressed, failed }),
    decidedAt: new Date(Number.isFinite(now) ? now : Date.now()).toISOString(),
    duplicate: duplicate === true,
  };
}

// router{route,reasonCode,confidence} 的对外契约（回执/发布结果/getPublishedSource 同一形状）。
// 不含 lane/duplicate 等内部字段，避免同一语义两处形状不一致。
export function routerOf(state) {
  const value = state && typeof state === 'object' ? state : {};
  return {
    route: ADMISSION_STATES.includes(value.state) ? value.state : (ADMISSION_STATES.includes(value.lane) ? value.lane : null),
    reasonCode: typeof value.reasonCode === 'string' ? value.reasonCode : '',
    confidence: typeof value.confidence === 'number' ? value.confidence : null,
    confidenceBasis: value.confidenceBasis ?? 'unknown',
    routingOutcome: value.routingOutcome ?? null,
    decidedAt: value.decidedAt ?? null,
  };
}

// 读侧（候选回执）投影：lane 列是历史权威，显式状态列缺失时按 lane 归一（旧行兼容）。
export function admissionStateFromRow(row = {}) {
  const lane = ADMISSION_STATES.includes(row.admission_state) ? row.admission_state
    : (ADMISSION_STATES.includes(row.lane) ? row.lane : null);
  const confidence = typeof row.confidence === 'number' && Number.isFinite(row.confidence)
    && row.confidence >= 0 && row.confidence <= 1 ? row.confidence : null;
  return {
    state: lane,
    reasonCode: typeof row.reason_code === 'string' ? row.reason_code : '',
    confidence,
    confidenceBasis: confidence === null ? 'unknown' : (confidence === 1 ? 'rule_evidence' : 'rule_missing_value'),
    routingOutcome: typeof row.routing_outcome === 'string' && ROUTING_OUTCOMES.includes(row.routing_outcome)
      ? row.routing_outcome : routingOutcomeOf({ lane, reasonCode: row.reason_code }),
    decidedAt: row.state_updated_at ?? row.created_at ?? null,
  };
}
