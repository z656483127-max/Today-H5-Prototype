import { createHash } from 'node:crypto';
import { Q2 } from './schema.mjs';
import { enqueue } from './dispatch.js';

// P1-B 审批：四态 pending→approved/rejected 单向；approved→revoked 单向（终态）
const hashOf = (o) => createHash('sha256').update(JSON.stringify(o)).digest('hex');
const nowIso = () => new Date().toISOString();

function opCheck(db, operationId, payloadHash) {
  const row = db.prepare('SELECT payload_hash, result_json FROM operations WHERE id = ?').get(operationId);
  if (!row) return null;
  if (row.payload_hash === payloadHash) return { kind: 'duplicate', result: JSON.parse(row.result_json) };
  return { kind: 'conflict' };
}
function opPut(db, operationId, payloadHash, result) {
  db.prepare('INSERT INTO operations (id,payload_hash,result_json,created_at) VALUES (?,?,?,?)').run(operationId, payloadHash, JSON.stringify(result), nowIso());
}

export function createApproval(db, { operationId, proposalId, actor, reason }) {
  if (!operationId || !proposalId || !actor) return { ok: false, error: 'operationId/proposalId/actor required' };
  const h = hashOf({ createApproval: 1, proposalId, actor, reason });
  const pre = opCheck(db, operationId, h);
  if (pre) return pre.kind === 'duplicate' ? { ok: true, duplicate: true, result: pre.result } : { ok: false, error: 'conflict: same operationId with different payload' };
  db.exec('BEGIN');
  try {
    if (db.prepare('SELECT id FROM approvals WHERE proposal_id = ?').get(proposalId)) { db.exec('ROLLBACK'); return { ok: false, error: 'conflict: approval already exists' }; }
    db.prepare('INSERT INTO approvals (id,proposal_id,actor,decision,reason,created_at) VALUES (?,?,?,?,?,?)').run('ap-' + proposalId, proposalId, actor, Q2.PENDING, reason || null, nowIso());
    const result = { ok: true, created: true, decision: Q2.PENDING };
    opPut(db, operationId, h, result);
    db.exec('COMMIT');
    return result;
  } catch (e) { try { db.exec('ROLLBACK'); } catch (r) {} return { ok: false, error: String(e && e.message).slice(0, 200) }; }
}

export function recordApproval(db, { operationId, proposalId, actor, decision, reason }) {
  if (!operationId || !proposalId || !actor) return { ok: false, error: 'operationId/proposalId/actor required' };
  if (decision !== Q2.APPROVED && decision !== Q2.REJECTED) return { ok: false, error: 'decision must be approved or rejected' };
  const h = hashOf({ recordApproval: 1, proposalId, actor, decision, reason });
  const pre = opCheck(db, operationId, h);
  if (pre) return pre.kind === 'duplicate' ? { ok: true, duplicate: true, result: pre.result } : { ok: false, error: 'conflict: same operationId with different payload' };
  db.exec('BEGIN');
  try {
    const row = db.prepare('SELECT decision, revoked_at FROM approvals WHERE proposal_id = ?').get(proposalId);
    if (!row) { db.exec('ROLLBACK'); return { ok: false, error: 'approval not created (pending first)' }; }
    if (row.decision !== Q2.PENDING) { db.exec('ROLLBACK'); return { ok: false, error: 'conflict: already decided (' + row.decision + ')' }; }
    db.prepare('UPDATE approvals SET decision=?, reason=?, created_at=? WHERE proposal_id=?').run(decision, reason || null, nowIso(), proposalId);
    const result = { ok: true, created: true, decision };
    opPut(db, operationId, h, result);
    db.exec('COMMIT');
    return result;
  } catch (e) { try { db.exec('ROLLBACK'); } catch (r) {} return { ok: false, error: String(e && e.message).slice(0, 200) }; }
}

export function revokeApproval(db, { operationId, proposalId, actor, reason }) {
  if (!operationId || !proposalId || !actor) return { ok: false, error: 'operationId/proposalId/actor required' };
  const h = hashOf({ revokeApproval: 1, proposalId, actor, reason });
  const pre = opCheck(db, operationId, h);
  if (pre) return pre.kind === 'duplicate' ? { ok: true, duplicate: true, result: pre.result } : { ok: false, error: 'conflict: same operationId with different payload' };
  db.exec('BEGIN');
  try {
    const n = db.prepare("UPDATE approvals SET revoked_at=? WHERE proposal_id=? AND decision='approved' AND revoked_at IS NULL").run(nowIso(), proposalId);
    if (Number(n.changes) === 0) { db.exec('ROLLBACK'); return { ok: false, error: 'cannot revoke: not approved or already revoked' }; }
    const result = { ok: true, revoked: true };
    opPut(db, operationId, h, result);
    db.exec('COMMIT');
    return result;
  } catch (e) { try { db.exec('ROLLBACK'); } catch (r) {} return { ok: false, error: String(e && e.message).slice(0, 200) }; }
}

export function canExecute(db, proposalId) {
  const row = db.prepare('SELECT decision, revoked_at, consumed_at FROM approvals WHERE proposal_id = ?').get(proposalId);
  return !!row && row.decision === Q2.APPROVED && !row.revoked_at;
}

// 执行前条件写（撤销/执行竞争由 UPDATE 条件判定，返回受影响行数）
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

// 受控入队：高影响（approvalRequired）必须 canExecute；低影响直接入队
export function enqueueGuarded(db, proposal, { actor }) {
  if (!actor) return { ok: false, error: 'fail-closed: actor required' };
  if (proposal.approvalRequired && !canExecute(db, proposal.id)) {
    return { ok: false, error: 'fail-closed: approval required and not approved' };
  }
  return enqueue(db, { ...proposal, status: 'approved' }, { authorizedBy: actor, dest: 'sim-queue' });
}