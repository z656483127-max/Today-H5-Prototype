import { createHash } from 'node:crypto';
import { ensureSqlite } from '../store/sqlite.js';
import { admitCandidate, candidateContractOfRow } from './admission.js';
import { routeCandidate } from './router.js';
import { admissionStateOf, admissionStateFromRow, routerOf } from './admissionState.js';
import { normalizeEventContract } from './events/contract.js';
import { admissionStateV2Enabled, eventContractV2Enabled } from './pipelineFlags.js';
import { isCommittedAutomation } from './automationState.js';

// Opt-in only: importing the module never opens a store or installs a scheduler.
export const candidatePipelineEnabled = () => process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED === '1';
const text = value => typeof value === 'string' && value.trim().length > 0 && !value.includes('\0');
const targets = Object.freeze({ plan: 'task', event: 'event', memory_extract: 'memory_extract' });
const failure = () => ({ ok: false, code: 'candidate_queue.storage_error', message: '候选队列暂时不可用，请重试', status: 503 });
const invalid = () => ({ ok: false, code: 'candidate.invalid_input', reasonCode: 'invalid_source', message: '候选来源或业务对象绑定无效', status: 400 });
const disabled = () => ({ ok: true, enabled: false });
const routingHints = hints => Object.fromEntries(['taboo', 'suppressed', 'duplicateOf', 'quality', 'score']
  .filter(key => hints?.[key] !== undefined).map(key => [key, hints[key]]));

function sorted(value) {
  if (Array.isArray(value)) return value.map(sorted);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, sorted(value[key])]));
}

function outcome(row, duplicate = false, router = null) {
  const result = { candidateId: row.candidate_id, lane: row.lane, reasonCode: row.reason_code, duplicate,
    ...(router ? { router } : {}) };
  return row.lane === 'refuse'
    ? { ok: false, ...result, code: 'candidate.refused', message: '候选未进入投递队列：' + row.reason_code, status: 422 }
    : { ok: true, ...result };
}

// G3 ①：候选对象的契约外壳（写侧只补字段，不做准入判定）。
function candidateContractOf({ contract, source, payload, now }) {
  if (!eventContractV2Enabled()) return null;
  return normalizeEventContract({
    ...(contract || {}),
    sourceId: contract?.sourceId ?? source?.id ?? source?.name ?? (typeof source === 'string' ? source : null),
    fact: payload?.fact, evidences: payload?.evidences, freshUntil: payload?.freshUntil,
    occurredAt: contract?.occurredAt ?? payload?.occurredAt,
  }, { now });
}

// Sources are immutable per producer identity. A retry cannot refresh their TTL or erase a refusal.
export function getPublishedSource({ actor, sourceKind, sourceId } = {}) {
  if (!candidatePipelineEnabled()) return { ...disabled(), publication: null };
  if (!text(actor) || !Object.hasOwn(targets, sourceKind) || !text(sourceId)) return invalid();
  try {
    const db = ensureSqlite();
    const row = db.prepare(`SELECT r.*, a.source_json, a.fact, a.evidences_json, a.fresh_until
      FROM tomorrow_candidate_routes r JOIN tomorrow_admission_candidates a
      ON a.id=r.candidate_id AND a.actor=r.actor WHERE r.actor=? AND r.source_kind=? AND r.source_id=?`)
      .get(actor, sourceKind, sourceId);
    if (!row) return { ok: true, publication: null };
    const router = admissionStateV2Enabled() ? routerOf(admissionStateFromRow(row)) : null;
    let contract = null;
    if (eventContractV2Enabled()) {
      const candidateRow = db.prepare('SELECT * FROM tomorrow_admission_candidates WHERE id=? AND actor=?')
        .get(row.candidate_id, actor);
      contract = candidateRow ? candidateContractOfRow(candidateRow) : null;
    }
    return { ok: true, publication: { ...outcome(row, true, router), source: JSON.parse(row.source_json),
      payload: { fact: row.fact, evidences: JSON.parse(row.evidences_json), freshUntil: row.fresh_until },
      ...(contract ? { contract } : {}) } };
  } catch { return failure(); }
}

// Explicit rejection/removal retires every publication for that owner/object. The receipt
// remains as a tombstone so replaying the same extraction cannot resurrect denied material.
export function withdrawPublishedTarget({ actor, targetType, targetId } = {}) {
  if (!candidatePipelineEnabled()) return disabled();
  if (!text(actor) || targetType !== 'memory_extract' || !text(targetId)) return invalid();
  let db, opened = false;
  try {
    db = ensureSqlite();
    db.exec('SAVEPOINT candidate_withdrawal'); opened = true;
    db.prepare("DELETE FROM tomorrow_route_queue WHERE actor=? AND target_type=? AND target_id=?").run(actor,targetType,targetId);
    const stateOn = admissionStateV2Enabled();
    const changed = stateOn
      ? db.prepare(`UPDATE tomorrow_candidate_routes SET lane='refuse',reason_code='refused_withdrawn',
          admission_state='refuse',routing_outcome='refused_router',state_updated_at=?
          WHERE actor=? AND target_type=? AND target_id=?`)
        .run(new Date().toISOString(), actor, targetType, targetId)
      : db.prepare("UPDATE tomorrow_candidate_routes SET lane='refuse',reason_code='refused_withdrawn' WHERE actor=? AND target_type=? AND target_id=?")
        .run(actor,targetType,targetId);
    db.exec('RELEASE candidate_withdrawal'); opened = false;
    return { ok:true, retired:Number(changed.changes) };
  } catch {
    if (opened) { try { db.exec('ROLLBACK TO candidate_withdrawal; RELEASE candidate_withdrawal'); } catch {} }
    return failure();
  }
}

// An owner-scoped observation surface; it exposes routing receipts, not another write path.
export function readCandidateReceipts({ actor, limit = 100 } = {}) {
  if (!candidatePipelineEnabled()) return { ok:false, code:'candidate.disabled', message:'候选生产接线未启用', status:404 };
  if (!text(actor) || !Number.isSafeInteger(limit) || limit < 1 || limit > 200) return invalid();
  try {
    const stateOn = admissionStateV2Enabled();
    const contractOn = eventContractV2Enabled();
    const items = ensureSqlite().prepare(`SELECT r.candidate_id AS candidateId, r.source_kind AS sourceKind,
      r.source_id AS sourceId, r.target_type AS targetType, r.target_id AS targetId, r.lane,
      r.reason_code AS reasonCode, r.created_at AS createdAt, a.fresh_until AS freshUntil,
      r.confidence, r.routing_outcome AS routingOutcome, r.admission_state AS admissionState,
      r.state_updated_at AS stateUpdatedAt,
      a.importance_deferral_count AS importanceDeferralCount, a.importance_pending_since AS importancePendingSince,
      EXISTS(SELECT 1 FROM tomorrow_route_queue q WHERE q.candidate_id=r.candidate_id AND q.actor=r.actor) AS queued
      FROM tomorrow_candidate_routes r JOIN tomorrow_admission_candidates a ON a.id=r.candidate_id AND a.actor=r.actor
      WHERE r.actor=? ORDER BY r.rowid DESC LIMIT ?`).all(actor, limit).map(row => {
      const base = {
        candidateId: row.candidateId, sourceKind: row.sourceKind, sourceId: row.sourceId,
        targetType: row.targetType, targetId: row.targetId, lane: row.lane, reasonCode: row.reasonCode,
        createdAt: row.createdAt, freshUntil: row.freshUntil, queued: !!row.queued,
      };
      if (stateOn) base.router = routerOf(admissionStateFromRow({
        lane: row.lane, reason_code: row.reasonCode, admission_state: row.admissionState,
        routing_outcome: row.routingOutcome, confidence: row.confidence,
        state_updated_at: row.stateUpdatedAt, created_at: row.createdAt,
      }));
      if (contractOn) {
        base.importanceDeferralCount = row.importanceDeferralCount ?? null;
        base.importancePendingSince = row.importancePendingSince ?? null;
      }
      return base;
    });
    return { ok:true, items };
  } catch { return failure(); }
}

export function publishCandidate({ actor, sourceKind, sourceId, source, payload, routeHints = {}, target, contract = null, now = Date.now() } = {}) {
  if (!candidatePipelineEnabled()) return disabled();
  if (!text(actor) || !Object.hasOwn(targets, sourceKind) || !text(sourceId) || sourceId.length > 512
      || target?.type !== targets[sourceKind] || !text(target?.id) || !Number.isFinite(now)) return invalid();
  let frozen, digest;
  try {
    // Only routing fields are accepted. In particular hints cannot replace the admitted fact/id/expiry.
    const hints = routingHints(routeHints);
    frozen = JSON.parse(JSON.stringify({ source, payload, hints, target }));
    digest = createHash('sha256').update(JSON.stringify(sorted(frozen))).digest('hex');
  } catch { return invalid(); }
  const contractOn = eventContractV2Enabled();
  const contractForCandidate = candidateContractOf({ contract, source: frozen.source, payload: frozen.payload, now });
  let db, opened = false;
  try {
    db = ensureSqlite();
    db.exec('SAVEPOINT candidate_publication');
    opened = true;
    const prior = db.prepare(`SELECT r.*, a.id AS admission_id, q.lane AS queued_lane,
        q.target_type AS queued_type, q.target_id AS queued_target
      FROM tomorrow_candidate_routes r
      LEFT JOIN tomorrow_admission_candidates a ON a.id=r.candidate_id AND a.actor=r.actor
      LEFT JOIN tomorrow_route_queue q ON q.candidate_id=r.candidate_id AND q.actor=r.actor
      WHERE r.actor=? AND r.source_kind=? AND r.source_id=?`)
      .get(actor, sourceKind, sourceId);
    if (prior) {
      db.exec('RELEASE candidate_publication');
      opened = false;
      if (prior.payload_hash !== digest) return { ok: false, code: 'candidate.conflict', reasonCode: 'source_conflict', message: '同一候选来源已绑定不同内容，请使用新版本', status: 409 };
      const queueMatches = prior.lane === 'refuse' ? prior.queued_lane == null
        : ['fast','queue'].includes(prior.lane) && prior.queued_lane === prior.lane
          && prior.queued_type === target.type && prior.queued_target === target.id;
      if (!prior.admission_id || prior.target_type !== target.type || prior.target_id !== target.id || !queueMatches) return failure();
      const priorRouter = admissionStateV2Enabled() ? routerOf(admissionStateFromRow(prior)) : null;
      return outcome(prior, true, priorRouter);
    }
    const admitted = admitCandidate({ actor, source: frozen.source, payload: frozen.payload, contract: contractForCandidate, now });
    if (!admitted.ok) {
      db.exec('ROLLBACK TO candidate_publication; RELEASE candidate_publication');
      opened = false;
      return { ...admitted, status: admitted.code === 'admission.storage_error' ? 503 : 422 };
    }
    const routed = routeCandidate({ ...admitted.candidate, ...frozen.hints }, { now });
    const at = new Date(now).toISOString();
    const state = admissionStateV2Enabled()
      ? admissionStateOf(routed, { now, suppressed: frozen.hints.suppressed === true })
      : null;
    const columns = ['actor', 'source_kind', 'source_id', 'candidate_id', 'lane', 'reason_code', 'payload_hash',
      'target_type', 'target_id', 'hints_json', 'created_at'];
    const values = [actor, sourceKind, sourceId, admitted.candidate.id, routed.lane, routed.reasonCode, digest,
      frozen.target.type, frozen.target.id, JSON.stringify(frozen.hints), at];
    if (state) {
      columns.push('confidence', 'routing_outcome', 'admission_state', 'state_updated_at');
      values.push(state.confidence, state.routingOutcome, state.state, state.decidedAt);
    }
    db.prepare(`INSERT INTO tomorrow_candidate_routes (${columns.join(',')}) VALUES (${columns.map(() => '?').join(',')})`)
      .run(...values);
    const router = { route: routed.lane, reasonCode: routed.reasonCode, confidence: routed.confidence };
    if (contractOn && contractForCandidate) {
      db.prepare('UPDATE tomorrow_admission_candidates SET router_json=? WHERE id=? AND actor=?')
        .run(JSON.stringify(router), admitted.candidate.id, actor);
    }
    if (routed.lane !== 'refuse') {
      db.prepare(`INSERT INTO tomorrow_route_queue(candidate_id,actor,lane,target_type,target_id,queued_at)
        VALUES (?,?,?,?,?,?)`).run(admitted.candidate.id, actor, routed.lane, frozen.target.type, frozen.target.id, at);
    }
    db.exec('RELEASE candidate_publication');
    opened = false;
    return { ...outcome({ candidate_id: admitted.candidate.id, lane: routed.lane, reason_code: routed.reasonCode }, false,
      state ? routerOf(state) : null),
      ...(contractOn && contractForCandidate ? { contract: { ...contractForCandidate, router } } : {}) };
  } catch {
    if (opened) { try { db.exec('ROLLBACK TO candidate_publication; RELEASE candidate_publication'); } catch {} }
    return failure();
  }
}

// A durable delivery queue is a reusable read model, not a destructive work pop. Feed refreshes and
// notification deduplication share it; the existing push service owns sent receipts.
export function readRoutedTasks({ actor, taskStore, now = Date.now(), limit = 50, taskId } = {}) {
  if (!candidatePipelineEnabled()) return { ...disabled(), tasks: [] };
  if (!text(actor) || !taskStore?.tasks?.get || !Number.isFinite(now)
      || !Number.isSafeInteger(limit) || limit < 0 || (taskId !== undefined && !text(taskId))) return invalid();
  try {
    // Filter owner before limits. No scan of tasks can backfill an absent or refused queue record.
    const rows = ensureSqlite().prepare(`SELECT q.*, r.source_kind, r.source_id, r.hints_json,
        r.lane AS routed_lane, r.target_id AS routed_target, a.fact, a.evidences_json, a.fresh_until, a.source_json
      FROM tomorrow_route_queue q
      JOIN tomorrow_candidate_routes r ON r.candidate_id=q.candidate_id AND r.actor=q.actor
      JOIN tomorrow_admission_candidates a ON a.id=q.candidate_id AND a.actor=q.actor
      WHERE q.actor=? AND q.target_type='task' AND r.target_type='task' AND r.source_kind='plan'
        AND q.lane IN ('fast','queue') AND r.lane=q.lane
        ${taskId === undefined ? '' : 'AND q.target_id=?'}
      ORDER BY CASE q.lane WHEN 'fast' THEN 0 ELSE 1 END, q.queued_at, q.rowid`)
      .all(...(taskId === undefined ? [actor] : [actor, taskId]));
    const tasks = [], seen = new Set();
    for (const row of rows) {
      if (tasks.length >= limit) break;
      if (row.target_id !== row.routed_target) throw new Error('invalid target binding');
      const hints = routingHints(JSON.parse(row.hints_json));
      const evidence = JSON.parse(row.evidences_json);
      if (!Array.isArray(evidence) || !evidence.length) throw new Error('invalid evidence');
      const route = routeCandidate({ id: row.candidate_id, fact: row.fact, freshUntil: row.fresh_until, ...hints }, { now });
      if (route.lane === 'refuse') continue;
      const task = taskStore.tasks.get(row.target_id);
      if (!task || task.taskType !== 'plan' || task.status !== 'succeeded' || !task.result || seen.has(task.id)) continue;
      let projected = task;
      const source = JSON.parse(row.source_json);
      if (row.source_id.startsWith('automation:') || source?.automation !== undefined) {
        if (!isCommittedAutomation({actor,sourceId:row.source_id,candidateId:row.candidate_id,lane:row.lane,now,source,task})) continue;
        if (!task.result.title) {
          if (!text(task.name)) continue;
          // The automation contract permits the authoritative task name as fact.
          // Expose that same fallback to Feed without editing the stored result.
          projected = {...task,result:{...task.result,title:task.name,titleSource:'task.name'}};
        }
      } else if (task.result.runId !== row.source_id || !task.result.title) continue;
      // Always return the current owner-scoped authoritative task, never a synthetic task for a fact/event.
      seen.add(task.id);
      tasks.push(projected);
    }
    return { ok: true, tasks };
  } catch { return failure(); }
}
