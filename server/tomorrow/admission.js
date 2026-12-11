import { randomUUID } from 'node:crypto';
import { ensureSqlite } from '../store/sqlite.js';
import { normalizeEventContract, contractColumns, contractFromRow } from './events/contract.js';
import { eventContractV2Enabled } from './pipelineFlags.js';

const REASONS = Object.freeze({
  empty_fact: '候选需要非空的事实原文',
  no_evidence: '候选需要带来源和观察时间的证据',
  no_freshness: '候选需要可解析的有效期',
});

const text = value => typeof value === 'string' && value.trim().length > 0;
const timestamp = value => typeof value === 'string' && Number.isFinite(Date.parse(value));
const sourceKnown = source => text(source) || (source && !Array.isArray(source) && (text(source.id) || text(source.name)));
const unavailable = () => ({ ok: false, code: 'admission.storage_error', message: '候选存储暂时不可用，请重试' });
const invalid = () => ({ ok: false, code: 'admission.invalid_input', message: '账号或来源无效，候选字段须可保存为 JSON' });

// G3 ①：候选事件对象的加性字段（fact/evidences/freshUntil/id 已在既有形状里，不重复覆盖）。
// 旧数据读回时缺失列 = null/空数组；不把 NULL 当成 0 次延后（0 只有显式落库才是 0）。
function candidateContractFields(contract) {
  if (!contract) return {};
  return {
    traceId: contract.traceId,
    feedbackSubjectId: contract.feedbackSubjectId,
    feedback: contract.feedback,
    sourceId: contract.sourceId,
    sourceTaskId: contract.sourceTaskId,
    pipelineVersion: contract.pipelineVersion,
    sourceSet: contract.sourceSet,
    sourceDefinitionVersion: contract.sourceDefinitionVersion,
    watermarkCompatibilityKey: contract.watermarkCompatibilityKey,
    identityKey: contract.identityKey,
    phase: contract.phase,
    createdAt: contract.createdAt,
    createdInWindow: contract.createdInWindow,
    occurredAt: contract.occurredAt,
    router: contract.router,
    mergeTarget: contract.mergeTarget,
    importanceDeferralCount: contract.importanceDeferralCount,
    importancePendingSince: contract.importancePendingSince,
    decisionTaskIds: contract.decisionTaskIds,
  };
}

function candidateContractOfRow(row) {
  const contract = contractFromRow(row);
  return candidateContractFields(contract);
}
export { candidateContractOfRow };

function rejection(payload) {
  if (!text(payload?.fact)) return 'empty_fact';
  if (!Array.isArray(payload?.evidences) || !payload.evidences.length ||
      !payload.evidences.every(evidence => evidence && !Array.isArray(evidence) &&
        timestamp(evidence.observedAt) && (text(evidence.url) || text(evidence.text) || sourceKnown(evidence.source)))) {
    return 'no_evidence';
  }
  if (!timestamp(payload?.freshUntil)) return 'no_freshness';
  return null;
}

// Admission records facts supplied by a source. Routing determines whether they are still eligible.
// G3 ②：contract 只做字段补齐；准入三路/拒绝理由仍由 router 决定（这里不新增拒绝分支）。
export function admitCandidate(input = {}) {
  const { actor, source, payload } = input || {};
  const reasonCode = rejection(payload);
  if (reasonCode) return { ok: false, code: 'admission.rejected', reasonCode, message: REASONS[reasonCode] };
  if (!text(actor) || !sourceKnown(source)) return invalid();

  let data;
  try {
    data = JSON.parse(JSON.stringify({ source, fact: payload.fact, evidences: payload.evidences, freshUntil: payload.freshUntil }));
    if (rejection(data) || !sourceKnown(data.source)) return invalid();
  } catch {
    return invalid();
  }

  const contract = eventContractV2Enabled()
    ? normalizeEventContract({
      ...(input.contract || {}), sourceId: (input.contract && input.contract.sourceId) || data.source?.id || data.source?.name || (typeof data.source === 'string' ? data.source : null),
      fact: data.fact, evidences: data.evidences, freshUntil: data.freshUntil, occurredAt: input.contract?.occurredAt,
    }, { now: Number.isFinite(input.now) ? input.now : Date.now() })
    : null;
  const candidate = { id: 'candidate-' + randomUUID(), ...data, freshUntil: new Date(data.freshUntil).toISOString(), reasonCode: null,
    ...candidateContractFields(contract) };
  try {
    const columns = ['id', 'actor', 'source_json', 'fact', 'evidences_json', 'fresh_until'];
    const values = [candidate.id, actor, JSON.stringify(candidate.source), candidate.fact, JSON.stringify(candidate.evidences), candidate.freshUntil];
    if (contract) {
      const extra = { ...contractColumns(contract), identity_key: contract.identityKey ?? null, created_at: contract.createdAt ?? null };
      for (const [column, value] of Object.entries(extra)) { columns.push(column); values.push(value); }
    }
    ensureSqlite().prepare(`INSERT INTO tomorrow_admission_candidates (${columns.join(',')}) VALUES (${columns.map(() => '?').join(',')})`)
      .run(...values);
    return { ok: true, candidate };
  } catch {
    return unavailable();
  }
}

export function listCandidates(input = {}) {
  const actor = input?.actor;
  if (!text(actor)) return invalid();
  try {
    const rows = ensureSqlite().prepare(`SELECT id, source_json, fact, evidences_json, fresh_until,
      trace_id, source_task_id, pipeline_version, source_set, source_definition_version, watermark_compatibility_key,
      phase, identity_key, created_at, created_in_window, merge_target_json, decision_task_ids_json,
      feedback_subject_id, feedback_json, importance_deferral_count, importance_pending_since, router_json
      FROM tomorrow_admission_candidates WHERE actor = ? ORDER BY rowid`).all(actor);
    const contractOn = eventContractV2Enabled();
    const items = rows.map(row => ({
      id: row.id, source: JSON.parse(row.source_json), fact: row.fact,
      evidences: JSON.parse(row.evidences_json), freshUntil: row.fresh_until, reasonCode: null,
      ...(contractOn ? candidateContractOfRow(row) : {}),
    }));
    if (items.some(item => !text(item.id) || !sourceKnown(item.source) || rejection(item))) return unavailable();
    return { ok: true, items };
  } catch {
    return unavailable();
  }
}
