import { createHash } from 'node:crypto';
import { Q2 } from './schema.mjs';
import { enqueue } from './dispatch.js';

// P1-B/W1 审批：四态单向 + 资源权限（owner/approvers）+ 载荷绑定（subject_hash）
const hashOf = (o) => createHash('sha256').update(JSON.stringify(o)).digest('hex');
const nowIso = () => new Date().toISOString();

export function subjectHash(proposal) {
  return hashOf({
    id: proposal.id, eventIds: proposal.eventIds, route: proposal.route, action: proposal.action,
    policyVersion: proposal.policyVersion, status: proposal.status,
    approvalRequired: !!proposal.approvalRequired, permissionsRequired: proposal.permissionsRequired || [],
    traceId: proposal.traceId,
  });
}

function opCheck(db, operationId, payloadHash) {
  const row = db.prepare('SELECT payload_hash, result_json FROM operations WHERE id = ?').get(operationId);
  if (!row) return null;
  if (row.payload_hash === payloadHash) return { kind: 'duplicate', result: JSON.parse(row.result_json) };
  return { kind: 'conflict' };
}
function opPut(db, operationId, payloadHash, result) {
  db.prepare('INSERT INTO operations (id,payload_hash,result_json,created_at) VALUES (?,?,?,?)').run(operationId, payloadHash, JSON.stringify(result), nowIso());
}

function approvalRow(db, proposalId) {
  return db.prepare('SELECT actor, decision, revoked_at, subject_hash, approvers_json FROM approvals WHERE proposal_id = ?').get(proposalId);
}
function isAuthorized(row, actor) {
  if (!row || !actor) return false;
  if (row.actor === actor) return true;
  let approvers = [];
  try { approvers = JSON.parse(row.approvers_json || '[]'); } catch (e) { approvers = []; }
  return approvers.includes(actor);
}

export function createApproval(db, { operationId, proposalId, actor, reason, proposal, approvers = [] }) {
  if (!operationId || !proposalId || !actor || !proposal) return { ok: false, error: 'operationId/proposalId/actor/proposal required' };
  const h = hashOf({ createApproval: 1, proposalId, actor, reason, subjectHash: subjectHash(proposal) });
  const pre = opCheck(db, operationId, h);
  if (pre) return pre.kind === 'duplicate' ? { ok: true, duplicate: true, result: pre.result } : { ok: false, error: 'conflict: same operationId with different payload' };
  db.exec('BEGIN');
  try {
    if (approvalRow(db, proposalId)) { db.exec('ROLLBACK'); return { ok: false, error: 'conflict: approval already exists' }; }
    db.prepare('INSERT INTO approvals (id,proposal_id,actor,decision,reason,subject_hash,approvers_json,created_at) VALUES (?,?,?,?,?,?,?,?)')
      .run('ap-' + proposalId, proposalId, actor, Q2.PENDING, reason || null, subjectHash(proposal), JSON.stringify(approvers || []), nowIso());
    const result = { ok: true, created: true, decision: Q2.PENDING, owner: actor };
    opPut(db, operationId, h, result);
    db.exec('COMMIT');
    return result;
  } catch (e) { try { db.exec('ROLLBACK'); } catch (r) {} return { ok: false, error: String(e && e.message).slice(0, 200) }; }
}

export function recordApproval(db, { operationId, proposalId, actor, decision, reason, proposal }) {
  if (!operationId || !proposalId || !actor || !proposal) return { ok: false, error: 'operationId/proposalId/actor/proposal required' };
  if (decision !== Q2.APPROVED && decision !== Q2.REJECTED) return { ok: false, error: 'decision must be approved or rejected' };
  const h = hashOf({ recordApproval: 1, proposalId, actor, decision, reason });
  const pre = opCheck(db, operationId, h);
  if (pre) return pre.kind === 'duplicate' ? { ok: true, duplicate: true, result: pre.result } : { ok: false, error: 'conflict: same operationId with different payload' };
  db.exec('BEGIN');
  try {
    const row = approvalRow(db, proposalId);
    if (!row) { db.exec('ROLLBACK'); return { ok: false, error: 'approval not created (pending first)' }; }
    if (row.decision !== Q2.PENDING) { db.exec('ROLLBACK'); return { ok: false, error: 'conflict: already decided (' + row.decision + ')' }; }
    if (row.subject_hash !== subjectHash(proposal)) { db.exec('ROLLBACK'); return { ok: false, error: 'conflict: approval bound to different payload' }; }
    if (!isAuthorized(row, actor)) { db.exec('ROLLBACK'); return { ok: false, error: 'not authorized to decide this approval' }; }
    db.prepare('UPDATE approvals SET decision=?, reason=?, created_at=? WHERE proposal_id=?').run(decision, reason || null, nowIso(), proposalId);
    const result = { ok: true, created: true, decision };
    opPut(db, operationId, h, result);
    db.exec('COMMIT');
    return result;
  } catch (e) { try { db.exec('ROLLBACK'); } catch (r) {} return { ok: false, error: String(e && e.message).slice(0, 200) }; }
}

export function revokeApproval(db, { operationId, proposalId, actor, reason, proposal }) {
  if (!operationId || !proposalId || !actor || !proposal) return { ok: false, error: 'operationId/proposalId/actor/proposal required' };
  const h = hashOf({ revokeApproval: 1, proposalId, actor, reason });
  const pre = opCheck(db, operationId, h);
  if (pre) return pre.kind === 'duplicate' ? { ok: true, duplicate: true, result: pre.result } : { ok: false, error: 'conflict: same operationId with different payload' };
  db.exec('BEGIN');
  try {
    const row = approvalRow(db, proposalId);
    if (!row) { db.exec('ROLLBACK'); return { ok: false, error: 'approval not found' }; }
    if (!isAuthorized(row, actor)) { db.exec('ROLLBACK'); return { ok: false, error: 'not authorized to revoke this approval' }; }
    const n = db.prepare("UPDATE approvals SET revoked_at=? WHERE proposal_id=? AND decision='approved' AND revoked_at IS NULL").run(nowIso(), proposalId);
    if (Number(n.changes) === 0) { db.exec('ROLLBACK'); return { ok: false, error: 'cannot revoke: not approved or already revoked' }; }
    const result = { ok: true, revoked: true };
    opPut(db, operationId, h, result);
    db.exec('COMMIT');
    return result;
  } catch (e) { try { db.exec('ROLLBACK'); } catch (r) {} return { ok: false, error: String(e && e.message).slice(0, 200) }; }
}

export function canExecute(db, proposalId) {
  const row = approvalRow(db, proposalId);
  return !!row && row.decision === Q2.APPROVED && !row.revoked_at;
}

export function consumeExecution(db, { operationId, proposalId }) {
  if (!operationId || !proposalId) return { ok: false, error: 'operationId/proposalId required' };
  const h = hashOf({ consumeExecution: 1, proposalId });
  const pre = opCheck(db, operationId, h);
  if (pre) return pre.kind === 'duplicate' ? { ok: true, duplicate: true, result: pre.result } : { ok: false, error: 'conflict: same operationId with different payload' };
  db.exec('BEGIN');
  try {
    const n = db.prepare("UPDATE approvals SET consumed_at=? WHERE proposal_id=? AND decision='approved' AND revoked_at IS NULL AND consumed_at IS NULL").run(nowIso(), proposalId);
    if (Number(n.changes) === 0) { db.exec('ROLLBACK'); return { ok: false, error: 'cannot execute: revoked or already consumed or not approved' }; }
    const result = { ok: true, executed: true };
    opPut(db, operationId, h, result);
    db.exec('COMMIT');
    return result;
  } catch (e) { try { db.exec('ROLLBACK'); } catch (r) {} return { ok: false, error: String(e && e.message).slice(0, 200) }; }
}

export function enqueueGuarded(db, proposal, { actor }) {
  if (!actor) return { ok: false, error: 'fail-closed: actor required' };
  if (proposal.approvalRequired) {
    const row = approvalRow(db, proposal.id);
    if (!isAuthorized(row, actor)) return { ok: false, error: 'not authorized to enqueue this approval' };
    if (!canExecute(db, proposal.id)) return { ok: false, error: 'fail-closed: approval required and not approved' };
  }
  return enqueue(db, { ...proposal, status: 'approved' }, { authorizedBy: actor, dest: 'sim-queue' });
}