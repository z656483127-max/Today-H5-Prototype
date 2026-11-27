import { createHash } from 'node:crypto';
import { openP5Store } from './persist.js';
import { applyDecision } from './store.js';
import { createApproval, recordApproval, canExecute, consumeExecution } from './approve.js';
import { applyFeedbackLoop } from './loop.js';
import { Q2 } from './schema.mjs';

const hashOf = (o) => createHash('sha256').update(JSON.stringify(o)).digest('hex');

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
  const trace = { id: p.traceId, correlationId, eventId: p.eventIds[0], policyVersion: 'v1', status: 'proposed', sourceType: 'rule', ref: 'user-input', at: new Date().toISOString() };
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

// 模拟执行：consumeExecution（自带事务）→ 写 OWN 任务（幂等 INSERT OR REPLACE）→ 执行轨迹；
// 任务写失败 → 补偿：清空 consumed_at（无半条成功记录）
export function simulateExecute({ proposal, actor, taskStore }) {
  const db = openP5Store();
  const opId = 'exec-' + proposal.id;
  const taskId = 'task-' + proposal.id;
  const pre = db.prepare('SELECT payload_hash, result_json FROM operations WHERE id = ?').get(opId);
  if (pre) {
    // 重试路径：确保任务已物化（首轮可能因补偿未创建）
    try {
      const again = taskStore.tasks.create({ id: taskId, name: '核对演示报告（OWN 模拟执行）', description: proposal.reason, status: 'queued', taskType: 'background', labels: ['p5-simulated'] });
      if (!again.ok) throw new Error(again.error || 'task create failed');
    } catch (e) {
      db.prepare('UPDATE approvals SET consumed_at=NULL WHERE proposal_id=?').run(proposal.id);
      return { ok: false, error: String(e && e.message).slice(0, 200), compensated: true };
    }
    const r = JSON.parse(pre.result_json);
    return { ok: true, executed: true, task: { id: taskId }, duplicate: true, first: r };
  }
  const g = consumeExecution(db, { operationId: opId, proposalId: proposal.id });
  if (!g.ok) return g;
  let created;
  try {
    created = taskStore.tasks.create({ id: taskId, name: '核对演示报告（OWN 模拟执行）', description: proposal.reason, status: 'queued', taskType: 'background', labels: ['p5-simulated'] });
    if (!created.ok) throw new Error(created.error || 'task create failed');
  } catch (e) {
    db.prepare('UPDATE approvals SET consumed_at=NULL WHERE proposal_id=?').run(proposal.id);
    return { ok: false, error: String(e && e.message).slice(0, 200), compensated: true };
  }
  const t0 = db.prepare('SELECT correlation_id FROM traces WHERE id=?').get(proposal.traceId);
  db.prepare(`INSERT INTO traces (id,correlation_id,event_id,decision_id,policy_version,caused_by,status,source_type,abstain_reason,ref,at) VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
    .run('exec-trace-' + proposal.id, (t0 && t0.correlation_id) || '', proposal.eventIds[0], proposal.id, proposal.policyVersion, JSON.stringify([proposal.traceId]), 'executed', 'simulated-executor', null, 'task:' + taskId, new Date().toISOString());
  return { ok: true, executed: true, task: { id: taskId } };
}
export function decide({ operationId, proposalId, actor, decision, reason, proposal, taskStore }) {
  const db = openP5Store();
  const rec = recordApproval(db, { operationId, proposalId, actor, decision, reason, proposal });
  if (!rec.ok && !rec.duplicate) {
    // 补偿重试：已 approved 且再次 approved → 继续执行路径（幂等重试）
    if (rec.error && /already decided/.test(rec.error) && decision === Q2.APPROVED) {
      const row = db.prepare('SELECT decision FROM approvals WHERE proposal_id=?').get(proposalId);
      if (!row || row.decision !== Q2.APPROVED) return rec;
    } else {
      return rec;
    }
  }
  if (decision !== Q2.APPROVED) return { ok: true, decision, executed: false };
  if (!canExecute(db, proposalId)) return { ok: false, error: 'cannot execute: revoked or not approved' };
  return simulateExecute({ proposal, actor, taskStore });
}

export function feedbackLoop({ feedbackId, proposalId, kind, note }) {
  const db = openP5Store();
  const p = loadProposal(proposalId);
  if (!p) return { ok: false, error: 'proposal not found' };
  const t0 = db.prepare('SELECT * FROM traces WHERE id=?').get(p.traceId);
  if (!t0) return { ok: false, error: 'trace not found' };
  const trace = { id: t0.id, correlationId: t0.correlation_id, eventId: t0.event_id || undefined, policyVersion: t0.policy_version, causedBy: t0.caused_by ? JSON.parse(t0.caused_by) : [], status: t0.status, sourceType: t0.source_type, at: t0.at };
  const cur = db.prepare('SELECT * FROM policies ORDER BY rowid DESC LIMIT 1').get();
  const currentPolicy = cur ? { version: cur.version, rules: JSON.parse(cur.rules), source: cur.source, updatedAt: cur.updated_at } : { version: 'v1', rules: [{ id: 'r1', effect: 'fast' }], source: 'rule', updatedAt: new Date().toISOString() };
  const fb = { id: feedbackId, decisionId: proposalId, kind, policyVersion: p.policyVersion, createdAt: new Date().toISOString(), note };
  return applyFeedbackLoop(db, { proposal: p, trace, feedback: fb, currentPolicy });
}

export function traceOf(correlationId, taskStore) {
  const db = openP5Store();
  const traces = db.prepare('SELECT * FROM traces WHERE correlation_id=? ORDER BY at').all(correlationId);
  const out = traces.map((t) => ({ id: t.id, decisionId: t.decision_id, policyVersion: t.policy_version, status: t.status, sourceType: t.source_type, at: t.at, causedBy: t.caused_by ? JSON.parse(t.caused_by) : [] }));
  const prop = db.prepare('SELECT * FROM proposals WHERE trace_id IN (SELECT id FROM traces WHERE correlation_id=?)').get(correlationId);
  const approval = prop ? db.prepare('SELECT decision, revoked_at, consumed_at FROM approvals WHERE proposal_id=?').get(prop.id) : null;
  const feedbacks = prop ? db.prepare('SELECT * FROM feedbacks WHERE decision_id=?').all(prop.id) : [];
  const task = prop ? (taskStore.tasks.get ? taskStore.tasks.get('task-' + prop.id) : null) : null;
  return { ok: true, correlationId, traces: out, proposal: prop ? { id: prop.id, reason: prop.reason } : null, approval: approval || null, feedbacks, task };
}