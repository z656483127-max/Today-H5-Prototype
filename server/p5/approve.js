import { createHash } from 'node:crypto';
import { Q2 } from './schema.mjs';
import { enqueue } from './dispatch.js';

// 审批：四态单向 + 资源权限（owner/approvers）+ 载荷绑定（subject_hash 含全部业务字段）
const hashOf = (o) => createHash('sha256').update(JSON.stringify(o)).digest('hex');
const nowIso = () => new Date().toISOString();

// 规范化载荷：包含实际写入业务对象/执行语义的全部字段（reason 会写入任务 description）
export function subjectHash(proposal) {
  return hashOf({
    id: proposal.id, eventIds: proposal.eventIds, route: proposal.route, action: proposal.action,
    reason: proposal.reason, policyVersion: proposal.policyVersion, status: proposal.status,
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
  return db.prepare('SELECT actor, decision, revoked_at, consumed_at, expires_at, subject_hash, approvers_json FROM approvals WHERE proposal_id = ?').get(proposalId);
}

function isAuthorized(row, actor) {
  if (!row || !actor) return false;
  if (row.actor === actor) return true;
  let approvers = [];
  try { approvers = JSON.parse(row.approvers_json || '[]'); } catch (e) { approvers = []; }
  return approvers.includes(actor);
}

// 对象级授权（供 decide/入队/轨迹读取统一使用）
export function isAuthorizedFor(db, proposalId, actor) {
  return isAuthorized(approvalRow(db, proposalId), actor);
}

// H1：审批状态机读取（只读、纯判定）。expired 仅针对未决审批（decision 为 pending 且
// 未 revoke、未 consume，且 now > expires_at）；已决审批过期仍走既有 canExecute/consume
// 语义，行为不变。fail-closed：expired 视为未授权。
export function approvalState(db, proposalId, now = Date.now) {
  const row = approvalRow(db, proposalId);
  if (!row) return { state: 'missing' };
  const t = typeof now === 'function' ? now() : now;
  const expired = row.expires_at != null && t >= row.expires_at; // 与 recordApproval/canExecute 的 G09 判定一致
  if (row.decision === Q2.PENDING && !row.revoked_at && !row.consumed_at) {
    if (expired) return { state: 'expired', reason: 'approval expired before decision (pending past expires_at)' };
    return { state: 'pending' };
  }
  if (row.revoked_at) return { state: 'revoked' };
  if (row.consumed_at) return { state: 'consumed' };
  if (row.decision === Q2.APPROVED) return { state: 'approved' };
  return { state: row.decision }; // rejected
}

function validExpiry(v) {
  if (v === null || v === undefined) return null;
  if (!Number.isSafeInteger(v) || v < 0) return undefined; // 非法：NaN/Infinity/字符串/负数 → 拒绝
  return v;
}

export function createApproval(db, { operationId, proposalId, actor, reason, proposal, approvers = [], expiresAtMs = null }) {
  if (!operationId || !proposalId || !actor || !proposal) return { ok: false, error: 'operationId/proposalId/actor/proposal required' };
  const expiry = validExpiry(expiresAtMs);
  if (expiry === undefined) return { ok: false, error: 'invalid expiry: 仅接受 null 或非负安全整数 epoch 毫秒' }; // F5
  const h = hashOf({ createApproval: 1, proposalId, actor, reason, expiresAtMs: expiry, subjectHash: subjectHash(proposal) });
  const pre = opCheck(db, operationId, h);
  if (pre) return pre.kind === 'duplicate' ? { ok: true, duplicate: true, result: pre.result } : { ok: false, error: 'conflict: same operationId with different payload' };
  db.exec('BEGIN');
  try {
    if (approvalRow(db, proposalId)) { db.exec('ROLLBACK'); return { ok: false, error: 'conflict: approval already exists' }; }
    db.prepare('INSERT INTO approvals (id,proposal_id,actor,decision,reason,subject_hash,approvers_json,created_at,expires_at) VALUES (?,?,?,?,?,?,?,?,?)')
      .run('ap-' + proposalId, proposalId, actor, Q2.PENDING, reason || null, subjectHash(proposal), JSON.stringify(approvers || []), nowIso(), expiry);
    const result = { ok: true, created: true, decision: Q2.PENDING, owner: actor };
    opPut(db, operationId, h, result);
    db.exec('COMMIT');
    return result;
  } catch (e) { try { db.exec('ROLLBACK'); } catch (r) {} return { ok: false, error: String(e && e.message).slice(0, 200) }; }
}

export function recordApproval(db, { operationId, proposalId, actor, decision, reason, proposal }) {
  if (!operationId || !proposalId || !actor || !proposal) return { ok: false, error: 'operationId/proposalId/actor/proposal required' };
  if (decision !== Q2.APPROVED && decision !== Q2.REJECTED) return { ok: false, error: 'decision must be approved or rejected' };
  // 幂等键绑定载荷摘要：改载荷 → 同 opId 判 conflict
  const h = hashOf({ recordApproval: 1, proposalId, actor, decision, reason, subjectHash: subjectHash(proposal) });
  const pre = opCheck(db, operationId, h);
  if (pre) return pre.kind === 'duplicate' ? { ok: true, duplicate: true, result: pre.result } : { ok: false, error: 'conflict: same operationId with different payload' };
  db.exec('BEGIN');
  try {
    const row = approvalRow(db, proposalId);
    if (!row) { db.exec('ROLLBACK'); return { ok: false, error: 'approval not created (pending first)' }; }
    if (row.expires_at != null && Date.now() >= row.expires_at) { db.exec('ROLLBACK'); return { ok: false, state: 'expired', error: 'approval expired' }; } // G09 + H1：显式标记 expired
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
  const h = hashOf({ revokeApproval: 1, proposalId, actor, reason, subjectHash: subjectHash(proposal) });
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
  return !!row && row.decision === Q2.APPROVED && !row.revoked_at && (row.expires_at == null || Date.now() < row.expires_at); // G09：过期视为不可执行
}

// 事务内条件消费（调用方负责 BEGIN/COMMIT/ROLLBACK）
export function consumeExecutionInTx(db, { proposalId }) {
  const n = db.prepare("UPDATE approvals SET consumed_at=? WHERE proposal_id=? AND decision='approved' AND revoked_at IS NULL AND consumed_at IS NULL AND (expires_at IS NULL OR expires_at > ?)").run(nowIso(), proposalId, Date.now());
  return { changes: Number(n.changes) };
}

export function consumeExecution(db, { operationId, proposalId }) {
  if (!operationId || !proposalId) return { ok: false, error: 'operationId/proposalId required' };
  const h = hashOf({ consumeExecution: 1, proposalId });
  const pre = opCheck(db, operationId, h);
  if (pre) return pre.kind === 'duplicate' ? { ok: true, duplicate: true, result: pre.result } : { ok: false, error: 'conflict: same operationId with different payload' };
  db.exec('BEGIN');
  try {
    const g = consumeExecutionInTx(db, { proposalId });
    if (g.changes === 0) {
      db.exec('ROLLBACK');
      const st = approvalState(db, proposalId);
      if (st.state === 'expired') return { ok: false, state: 'expired', error: 'cannot execute: approval expired before decision' }; // H1：fail-closed 明确原因
      return { ok: false, error: 'cannot execute: revoked or already consumed or not approved' };
    }
    const result = { ok: true, executed: true };
    opPut(db, operationId, h, result);
    db.exec('COMMIT');
    return result;
  } catch (e) { try { db.exec('ROLLBACK'); } catch (r) {} return { ok: false, error: String(e && e.message).slice(0, 200) }; }
}

// 受控入队：authorization + 载荷摘要复核 + 批准状态（fail-closed）
export function enqueueGuarded(db, proposal, { actor }) {
  if (!actor) return { ok: false, error: 'fail-closed: actor required' };
  if (proposal.approvalRequired) {
    const row = approvalRow(db, proposal.id);
    if (!isAuthorized(row, actor)) return { ok: false, error: 'not authorized to enqueue this approval' };
    if (row.subject_hash !== subjectHash(proposal)) return { ok: false, error: 'conflict: approval bound to different payload' };
    const st = approvalState(db, proposal.id);
    if (st.state === 'expired') return { ok: false, state: 'expired', error: 'fail-closed: approval expired before decision' }; // H1：未决过期 → 未授权
    if (!canExecute(db, proposal.id)) return { ok: false, error: 'fail-closed: approval required and not approved' };
  }
  return enqueue(db, { ...proposal, status: 'approved' }, { authorizedBy: actor, dest: 'sim-queue' });
}
