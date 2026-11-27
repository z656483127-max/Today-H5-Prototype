import { createHash } from 'node:crypto';
import { openP5Store } from './persist.js';
import { applyDecision } from './store.js';
import { createApproval, recordApproval, canExecute, consumeExecutionInTx, isAuthorizedFor, subjectHash } from './approve.js';
import { applyFeedbackLoop } from './loop.js';
import { Q2 } from './schema.mjs';

const hashOf = (o) => createHash('sha256').update(JSON.stringify(o)).digest('hex');
const nowIso = () => new Date().toISOString();
function taskNameOf(proposal) {
  const subject = String(proposal.reason || '').replace(/^user-input:\s*/, '').trim();
  return (subject ? '任务：' + subject.slice(0, 40) : '任务（OWN 模拟执行）');
}

export function proposalFromText(text, correlationId) {
  const h = hashOf((correlationId || '') + '|' + text).slice(0, 16);
  return { id: 'prop-' + h, eventIds: ['ev-' + h], route: 'fast', action: 'card', reason: 'user-input: ' + text.slice(0, 60), policyVersion: 'v1', status: 'proposed', approvalRequired: true, permissionsRequired: [], traceId: 'trace-' + h };
}

export function createProposalFromText({ text, actor, correlationId }) {
  const db = openP5Store();
  if (!text || typeof text !== 'string' || text.length > 4000) return { ok: false, error: 'text required (<=4000)' };
  if (!actor) return { ok: false, error: 'actor required' };
  if (!correlationId) return { ok: false, error: 'correlationId required' };
  const p = proposalFromText(text, correlationId);
  const trace = { id: p.traceId, correlationId, eventId: p.eventIds[0], policyVersion: 'v1', status: 'proposed', sourceType: 'rule', ref: 'user-input', at: nowIso() };
  const applied = applyDecision(db, { proposal: p, trace });
  if (!applied.ok && !applied.duplicate) return applied;
  createApproval(db, { operationId: 'op-create-' + p.id, proposalId: p.id, actor, reason: 'create', proposal: p });
  return { ok: true, proposal: p, duplicate: !!applied.duplicate, trace };
}

export function loadProposal(proposalId) {
  const db = openP5Store();
  const row = db.prepare('SELECT * FROM proposals WHERE id=?').get(proposalId);
  if (!row) return null;
  return { id: row.id, eventIds: JSON.parse(row.event_ids), route: row.route, action: row.action, reason: row.reason, policyVersion: row.policy_version, status: row.status, approvalRequired: !!row.approval_required, permissionsRequired: JSON.parse(row.permissions_required || '[]'), traceId: row.trace_id };
}

function approvalOf(db, proposalId) {
  return db.prepare('SELECT decision, revoked_at, subject_hash, expires_at FROM approvals WHERE proposal_id=?').get(proposalId);
}

function ensureExecTrace(db, proposal) {
  const t0 = db.prepare('SELECT correlation_id FROM traces WHERE id=?').get(proposal.traceId);
  db.prepare('INSERT OR IGNORE INTO traces (id,correlation_id,event_id,decision_id,policy_version,caused_by,status,source_type,abstain_reason,ref,at) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
    .run('exec-trace-' + proposal.id, (t0 && t0.correlation_id) || '', proposal.eventIds[0], proposal.id, proposal.policyVersion, JSON.stringify([proposal.traceId]), 'executed', 'simulated-executor', null, 'task:task-' + proposal.id, nowIso());
}

function removeTask(taskStore, taskId) {
  if (taskStore.tasks.remove) { try { taskStore.tasks.remove(taskId); } catch (e) {} }
}

// 模拟执行：任务物化（幂等不覆写）→ P5 事务（consume + execTrace + op）；故障可恢复、重放一致
export function simulateExecute({ proposal, actor, taskStore }) {
  const db = openP5Store();
  const opId = 'exec-' + proposal.id;
  const taskId = 'task-' + proposal.id;
  const row = approvalOf(db, proposal.id);
  if (!row) return { ok: false, error: 'approval not found' };
  if (row.subject_hash !== subjectHash(proposal)) return { ok: false, error: 'conflict: approval bound to different payload' };
  const taskFields = { id: taskId, name: taskNameOf(proposal), description: proposal.reason, status: 'queued', taskType: 'background', labels: ['p5-simulated'] };
  const op = db.prepare('SELECT result_json FROM operations WHERE id=?').get(opId);
  if (op) {
    // 重放：确保任务与执行轨迹一致（修复 RETRY_TRACE_COUNT 0），不覆写用户已编辑字段
    let tc;
    try { tc = taskStore.tasks.create(taskFields); } catch (e) { return { ok: false, error: String(e && e.message).slice(0, 200) }; }
    if (!tc.ok) return { ok: false, error: tc.error };
    ensureExecTrace(db, proposal);
    return { ok: true, executed: true, task: { id: taskId }, duplicate: true, first: JSON.parse(op.result_json) };
  }
  let tc;
  try { tc = taskStore.tasks.create(taskFields); } catch (e) { return { ok: false, error: String(e && e.message).slice(0, 200) }; }
  if (!tc.ok) return { ok: false, error: tc.error };
  const created = tc.created !== false;
  db.exec('BEGIN');
  try {
    const g = consumeExecutionInTx(db, { proposalId: proposal.id });
    if (g.changes === 0) { db.exec('ROLLBACK'); if (created) removeTask(taskStore, taskId); return { ok: false, error: 'cannot execute: revoked or already consumed or not approved' }; }
    ensureExecTrace(db, proposal);
    db.prepare('INSERT INTO operations (id,payload_hash,result_json,created_at) VALUES (?,?,?,?)').run(opId, hashOf({ consumeExecution: 1, proposalId: proposal.id }), JSON.stringify({ ok: true, executed: true, task: { id: taskId } }), nowIso());
    db.exec('COMMIT');
    return { ok: true, executed: true, task: { id: taskId } };
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch (r) {}
    if (created) removeTask(taskStore, taskId);
    return { ok: false, error: String(e && e.message).slice(0, 200) };
  }
}

// 决策：对象级授权在一切分支之前（覆盖首次/重复/补偿），载荷绑定复核
export function decide({ operationId, proposalId, actor, decision, reason, proposal, taskStore }) {
  const db = openP5Store();
  if (!isAuthorizedFor(db, proposalId, actor)) return { ok: false, error: 'not authorized to decide this approval' };
  const rec = recordApproval(db, { operationId, proposalId, actor, decision, reason, proposal });
  if (!rec.ok && !rec.duplicate) {
    if (rec.error && /already decided/.test(rec.error) && decision === Q2.APPROVED) {
      const row = approvalOf(db, proposalId);
      if (!row || row.decision !== Q2.APPROVED) return rec;
      if (row.expires_at != null && Date.now() >= row.expires_at) return { ok: false, error: 'approval expired' }; // G09
      if (row.subject_hash !== subjectHash(proposal)) return { ok: false, error: 'conflict: approval bound to different payload' };
    } else {
      return rec;
    }
  }
  if (decision !== Q2.APPROVED) return { ok: true, decision, executed: false };
  if (!canExecute(db, proposalId)) return { ok: false, error: 'cannot execute: revoked or not approved' };
  return simulateExecute({ proposal, actor, taskStore });
}

export function feedbackLoop({ feedbackId, proposalId, kind, note, actor }) {
  const db = openP5Store();
  if (!actor || typeof actor !== 'string' || !actor.trim()) return { ok: false, error: 'actor required (service boundary)' }; // TM0-02：服务边界拒绝缺身份
  const p = loadProposal(proposalId);
  if (!p) return { ok: false, error: 'proposal not found' };
  if (!isAuthorizedFor(db, proposalId, actor)) return { ok: false, error: 'not authorized to give feedback on this decision' };
  const t0 = db.prepare('SELECT * FROM traces WHERE id=?').get(p.traceId);
  if (!t0) return { ok: false, error: 'trace not found' };
  const trace = { id: t0.id, correlationId: t0.correlation_id, eventId: t0.event_id || undefined, policyVersion: t0.policy_version, causedBy: t0.caused_by ? JSON.parse(t0.caused_by) : [], status: t0.status, sourceType: t0.source_type, at: t0.at };
  const cur = db.prepare('SELECT * FROM policies ORDER BY rowid DESC LIMIT 1').get();
  const currentPolicy = cur ? { version: cur.version, rules: JSON.parse(cur.rules), source: cur.source, updatedAt: cur.updated_at } : { version: 'v1', rules: [{ id: 'r1', effect: 'fast' }], source: 'rule', updatedAt: nowIso() };
  const fb = { id: feedbackId, decisionId: proposalId, kind, policyVersion: p.policyVersion, createdAt: nowIso(), note };
  return applyFeedbackLoop(db, { proposal: p, trace, feedback: fb, currentPolicy });
}

// 轨迹：对象级授权（actor 必须 owner/approvers）
export function traceOf(correlationId, taskStore, actor) {
  const db = openP5Store();
  if (!actor || typeof actor !== 'string' || !actor.trim()) return { ok: false, error: 'actor required (service boundary)' }; // TM0-02：服务边界拒绝缺身份
  const traces = db.prepare('SELECT * FROM traces WHERE correlation_id=? ORDER BY at').all(correlationId);
  const out = traces.map((t) => ({ id: t.id, decisionId: t.decision_id, policyVersion: t.policy_version, status: t.status, sourceType: t.source_type, at: t.at, causedBy: t.caused_by ? JSON.parse(t.caused_by) : [] }));
  const prop = db.prepare('SELECT * FROM proposals WHERE trace_id IN (SELECT id FROM traces WHERE correlation_id=?)').get(correlationId);
  if (!prop) return { ok: false, error: 'no proposal for correlationId' };
  if (!isAuthorizedFor(db, prop.id, actor)) return { ok: false, error: 'not authorized to read this trace' };
  const approval = db.prepare('SELECT decision, revoked_at, consumed_at FROM approvals WHERE proposal_id=?').get(prop.id);
  const feedbacks = db.prepare('SELECT * FROM feedbacks WHERE decision_id=?').all(prop.id);
  const task = taskStore.tasks.get ? taskStore.tasks.get('task-' + prop.id) : null;
  return { ok: true, correlationId, traces: out, proposal: { id: prop.id, reason: prop.reason }, approval: approval || null, feedbacks, task };
}
