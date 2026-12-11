// events/contract.js —— Today「事件对象（23 字段）」契约（G3 ①，2026-12-11）
//
// 依据：docs/research/today-original-20261205/audit-链路1.md §2 #4 + 11_L5b §5.1。
// 定位：纯函数/零 IO 的契约归一器。写侧由 recordEvent / admitCandidate 在开关
// TOMORROW_EVENT_CONTRACT_V2=1 时调用；读侧（discovery/eventReader、admission.listCandidates、
// candidatePipeline.readCandidateReceipts）按同一形状投影。关闭时调用方不调用本模块，落库列保持 NULL。
//
// 加性兼容：旧数据缺列 → 读侧给 null/空数组（不编造 createdInWindow、不把 NULL 当 0 条证据）；
// 新字段非法 → 归一为 null 而不是抛错（契约不承担准入校验，准入仍由 admission/router 拒绝）。
export const EVENT_CONTRACT_FIELDS = Object.freeze([
  'eventId', 'traceId', 'feedbackSubjectId', 'feedback', 'sourceId', 'sourceTaskId',
  'pipelineVersion', 'sourceSet', 'sourceDefinitionVersion', 'watermarkCompatibilityKey',
  'identityKey', 'phase', 'createdAt', 'createdInWindow', 'occurredAt', 'freshUntil',
  'fact', 'evidences', 'router', 'mergeTarget', 'importanceDeferralCount',
  'importancePendingSince', 'decisionTaskIds',
]);
export const EVENT_CONTRACT_VERSION = 2;
export const PIPELINE_VERSION = 'v5';
export const SOURCE_SETS = Object.freeze(['legacy', 'five_source']);
export const EVENT_PHASES = Object.freeze(['collect', 'judge', 'deliver', 'archive']);
export const ROUTE_STATES = Object.freeze(['fast', 'queue', 'refuse']);

const text = (value, max = 8192) => (typeof value === 'string' ? value.slice(0, max) : null);
const int = (value) => (Number.isSafeInteger(value) && value >= 0 ? value : 0);
function iso(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const ms = typeof value === 'number' ? value : Date.parse(value);
  return Number.isFinite(ms) && Math.abs(ms) <= 8.64e15 ? new Date(ms).toISOString() : null;
}
const plainObject = (value) => (value && typeof value === 'object' && !Array.isArray(value)
  ? value : null);
const jsonSafe = (value) => {
  try { return JSON.parse(JSON.stringify(value)); } catch { return null; }
};

// evidences[] ≤100，每条 statement+source+ref+url+occurredAt（长度上限按 11_L5b §5.1）。
export function normalizeEvidences(value) {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 100).map((entry) => {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) return null;
    const source = entry.source && typeof entry.source === 'object' && !Array.isArray(entry.source)
      ? text(entry.source.id, 128) ?? text(entry.source.name, 128) ?? jsonSafe(entry.source)
      : text(entry.source, 128);
    const statement = text(entry.statement, 16384) ?? text(entry.text, 16384) ?? '';
    const ref = text(entry.ref, 8192);
    const url = text(entry.url, 16384);
    // 既有生产者用 observedAt（admission 口径），Today 契约字段叫 occurredAt：两者都认，不丢观察时间。
    const occurredAt = iso(entry.occurredAt ?? entry.observedAt);
    if (!statement && !ref && !url && !source) return null;
    return {
      statement, source: source === null ? null : (typeof source === 'string' ? source : jsonSafe(source)),
      ref, url, occurredAt,
    };
  }).filter(Boolean);
}

// router{route,reasonCode,confidence}：route 只认 fast/queue/refuse；confidence 0..1 或 null。
export function normalizeRouter(value) {
  const raw = plainObject(value) ? value : {};
  const route = ROUTE_STATES.includes(raw.route) ? raw.route : null;
  const confidence = typeof raw.confidence === 'number' && Number.isFinite(raw.confidence)
    && raw.confidence >= 0 && raw.confidence <= 1 ? raw.confidence : null;
  return { route, reasonCode: text(raw.reasonCode, 128) ?? '', confidence };
}

// mergeTarget：同一件事的聚合（topicId + 三计数 + 来源集 + 时间）。
export function normalizeMergeTarget(value) {
  if (!plainObject(value)) return null;
  return {
    topicId: text(value.topicId, 200),
    content: text(value.content, 32768),
    identityKeys: Array.isArray(value.identityKeys) ? value.identityKeys.map((x) => text(x, 8192)).filter(Boolean).slice(0, 1000) : [],
    sourceIds: Array.isArray(value.sourceIds) ? value.sourceIds.map((x) => text(x, 200)).filter(Boolean).slice(0, 7) : [],
    observationCount: int(value.observationCount),
    evidenceEntryCount: int(value.evidenceEntryCount),
    uniqueEvidenceCount: int(value.uniqueEvidenceCount),
    lastSeenAt: iso(value.lastSeenAt),
    capturedAt: iso(value.capturedAt),
  };
}

export function normalizeEventContract(input = {}, { now = Date.now(), eventId = null } = {}) {
  const raw = plainObject(input) || {};
  const source = plainObject(raw.source) ? raw.source : {};
  const createdAt = iso(raw.createdAt) ?? iso(now);
  const occurredAt = iso(raw.occurredAt) ?? createdAt;
  const routerRaw = plainObject(raw.router) || (ROUTE_STATES.includes(raw.route)
    ? { route: raw.route, reasonCode: raw.reasonCode, confidence: raw.confidence } : {});
  const feedback = plainObject(raw.feedback);
  return {
    eventId: text(eventId ?? raw.eventId, 512),
    traceId: text(raw.traceId, 200),
    feedbackSubjectId: text(raw.feedbackSubjectId, 512),
    feedback: feedback ? jsonSafe(feedback) : null,
    sourceId: text(raw.sourceId, 200) ?? text(source.id, 200) ?? text(source.name, 200) ?? text(raw.channel, 64),
    sourceTaskId: text(raw.sourceTaskId, 512),
    pipelineVersion: text(raw.pipelineVersion, 32) ?? PIPELINE_VERSION,
    sourceSet: SOURCE_SETS.includes(raw.sourceSet) ? raw.sourceSet : 'legacy',
    sourceDefinitionVersion: text(raw.sourceDefinitionVersion, 64),
    watermarkCompatibilityKey: text(raw.watermarkCompatibilityKey, 512),
    identityKey: text(raw.identityKey, 8192),
    phase: EVENT_PHASES.includes(raw.phase) ? raw.phase : 'collect',
    createdAt,
    createdInWindow: raw.createdInWindow === true || raw.createdInWindow === 1 || raw.createdInWindow === '1',
    occurredAt,
    freshUntil: iso(raw.freshUntil),
    fact: typeof raw.fact === 'string' ? raw.fact : (typeof raw.text === 'string' ? raw.text : ''),
    evidences: normalizeEvidences(raw.evidences ?? raw.evidence),
    router: normalizeRouter(routerRaw),
    mergeTarget: normalizeMergeTarget(raw.mergeTarget),
    importanceDeferralCount: int(raw.importanceDeferralCount),
    importancePendingSince: iso(raw.importancePendingSince),
    decisionTaskIds: Array.isArray(raw.decisionTaskIds)
      ? raw.decisionTaskIds.map((x) => text(x, 512)).filter(Boolean).slice(0, 100) : [],
  };
}

// 落库列映射（tomorrow_events / tomorrow_admission_candidates 同名列，047 迁移）。
export function contractColumns(contract) {
  const c = contract || {};
  return {
    trace_id: c.traceId ?? null,
    source_task_id: c.sourceTaskId ?? null,
    pipeline_version: c.pipelineVersion ?? null,
    source_set: c.sourceSet ?? null,
    source_definition_version: c.sourceDefinitionVersion ?? null,
    watermark_compatibility_key: c.watermarkCompatibilityKey ?? null,
    phase: c.phase ?? null,
    created_in_window: c.createdInWindow === true ? 1 : 0,
    evidences_json: c.evidences ? JSON.stringify(c.evidences) : null,
    router_json: c.router ? JSON.stringify(c.router) : null,
    merge_target_json: c.mergeTarget ? JSON.stringify(c.mergeTarget) : null,
    decision_task_ids_json: c.decisionTaskIds ? JSON.stringify(c.decisionTaskIds) : null,
    feedback_subject_id: c.feedbackSubjectId ?? null,
    feedback_json: c.feedback ? JSON.stringify(c.feedback) : null,
    importance_deferral_count: Number.isSafeInteger(c.importanceDeferralCount) ? c.importanceDeferralCount : null,
    importance_pending_since: c.importancePendingSince ?? null,
  };
}

// 读侧投影：只回填实际存在的列；旧行缺失 → null/空数组（不编造默认版本号）。
export function contractFromRow(row = {}) {
  const parse = (value, fallback) => {
    if (typeof value !== 'string' || !value) return fallback;
    try { const parsed = JSON.parse(value); return parsed === null ? fallback : parsed; } catch { return fallback; }
  };
  return {
    eventId: row.event_id ?? null,
    traceId: row.trace_id ?? null,
    feedbackSubjectId: row.feedback_subject_id ?? null,
    feedback: parse(row.feedback_json, null),
    sourceId: row.source_id ?? null,
    sourceTaskId: row.source_task_id ?? null,
    pipelineVersion: row.pipeline_version ?? null,
    sourceSet: row.source_set ?? null,
    sourceDefinitionVersion: row.source_definition_version ?? null,
    watermarkCompatibilityKey: row.watermark_compatibility_key ?? null,
    identityKey: row.identity_key ?? null,
    phase: row.phase ?? null,
    createdAt: row.created_at ?? null,
    createdInWindow: row.created_in_window === 1 || row.created_in_window === true,
    occurredAt: row.occurred_at ?? null,
    freshUntil: row.fresh_until ?? null,
    fact: row.fact ?? row.text ?? null,
    evidences: parse(row.evidences_json, []),
    router: parse(row.router_json, null),
    mergeTarget: parse(row.merge_target_json, null),
    importanceDeferralCount: Number.isSafeInteger(row.importance_deferral_count) ? row.importance_deferral_count : null,
    importancePendingSince: row.importance_pending_since ?? null,
    decisionTaskIds: parse(row.decision_task_ids_json, []),
  };
}
