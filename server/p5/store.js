import { DatabaseSync } from 'node:sqlite';
import { validateProposal, validateTrace } from './schema.mjs';

export function openStore(dbPath) {
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode=WAL');
  db.exec('PRAGMA busy_timeout=3000');
  db.exec(`CREATE TABLE IF NOT EXISTS proposals (id TEXT PRIMARY KEY, event_ids TEXT NOT NULL, route TEXT NOT NULL, action TEXT NOT NULL, reason TEXT NOT NULL, policy_version TEXT NOT NULL, status TEXT NOT NULL, approval_required INTEGER NOT NULL, permissions_required TEXT, trace_id TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`);
  db.exec(`CREATE TABLE IF NOT EXISTS traces (id TEXT PRIMARY KEY, correlation_id TEXT NOT NULL, event_id TEXT, decision_id TEXT, feedback_id TEXT, policy_version TEXT NOT NULL, caused_by TEXT, status TEXT NOT NULL, source_type TEXT NOT NULL, abstain_reason TEXT, ref TEXT, at TEXT NOT NULL)`);
  db.exec(`CREATE TABLE IF NOT EXISTS feedbacks (id TEXT PRIMARY KEY, decision_id TEXT NOT NULL, kind TEXT NOT NULL, expected_outcome TEXT, note TEXT, policy_version TEXT NOT NULL, created_at TEXT NOT NULL)`);
  db.exec(`CREATE TABLE IF NOT EXISTS policies (version TEXT PRIMARY KEY, rules TEXT NOT NULL, source TEXT NOT NULL, prev_version TEXT, updated_at TEXT NOT NULL)`);
  db.exec(`CREATE TABLE IF NOT EXISTS queue (id TEXT PRIMARY KEY, proposal_id TEXT NOT NULL, dest TEXT NOT NULL, authorized_by TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'queued', created_at TEXT NOT NULL, processed_at TEXT)`);
  db.exec(`CREATE TABLE IF NOT EXISTS approvals (id TEXT PRIMARY KEY, proposal_id TEXT NOT NULL UNIQUE, actor TEXT NOT NULL, decision TEXT NOT NULL, reason TEXT, subject_hash TEXT, approvers_json TEXT, created_at TEXT NOT NULL, revoked_at TEXT, consumed_at TEXT, expires_at INTEGER)`);
  try { db.exec("ALTER TABLE approvals ADD COLUMN expires_at INTEGER"); } catch (e) { /* 列已存在（新库 DDL 已含）则忽略 */ } // G09：已存在的库幂等补列
  db.exec(`CREATE TABLE IF NOT EXISTS operations (id TEXT PRIMARY KEY, payload_hash TEXT NOT NULL, result_json TEXT NOT NULL, created_at TEXT NOT NULL)`);
  db.exec(`CREATE TABLE IF NOT EXISTS updates (id TEXT PRIMARY KEY, correlation_id TEXT NOT NULL, kind TEXT NOT NULL, payload TEXT NOT NULL, version TEXT NOT NULL, dedupe_key TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL)`);
  db.exec(`CREATE TRIGGER IF NOT EXISTS trg_trace_guard BEFORE INSERT ON traces WHEN NEW.status='' OR NEW.correlation_id='BLOCK' BEGIN SELECT RAISE(ABORT,'p5: trace blocked'); END`);
  return db;
}

export function feedbackExists(db, id) {
  return !!db.prepare('SELECT id FROM feedbacks WHERE id = ?').get(id);
}

// 事务内写入（调用方负责 BEGIN/COMMIT/ROLLBACK）
export function _applyDecisionInTx(db, { proposal, trace }) {
  const vp = validateProposal(proposal); if (!vp.ok) return { ok: false, errors: vp.errors };
  const vt = validateTrace(trace); if (!vt.ok) return { ok: false, errors: vt.errors };
  const now = new Date().toISOString();
  const existP = db.prepare('SELECT id, event_ids, route, action, reason, policy_version, status, approval_required, permissions_required, trace_id FROM proposals WHERE id = ?').get(proposal.id);
  const existT = db.prepare('SELECT id, correlation_id, event_id, decision_id, policy_version, caused_by, status, source_type, abstain_reason, ref FROM traces WHERE id = ?').get(trace.id);
  if (existT && existT.decision_id !== proposal.id) return { ok: false, error: 'conflict: trace id already linked to another decision' };
  if (existP) {
    const sameP = existP.event_ids === JSON.stringify(proposal.eventIds) && existP.route === proposal.route && existP.action === proposal.action && existP.reason === proposal.reason && existP.policy_version === proposal.policyVersion && existP.status === proposal.status && existP.approval_required === (proposal.approvalRequired ? 1 : 0) && existP.permissions_required === JSON.stringify(proposal.permissionsRequired || []) && existP.trace_id === (proposal.traceId || null);
    if (!sameP) return { ok: false, error: 'conflict: proposal id exists with different payload' };
    if (!existT) return { ok: false, error: 'conflict: proposal exists but its trace is missing (inconsistent)' };
    const sameT = existT.correlation_id === trace.correlationId && existT.event_id === (trace.eventId || null) && existT.policy_version === trace.policyVersion && existT.caused_by === JSON.stringify(trace.causedBy || []) && existT.status === trace.status && existT.source_type === trace.sourceType && existT.abstain_reason === (trace.abstainReason || null) && existT.ref === (trace.ref || null);
    if (!sameT) return { ok: false, error: 'conflict: trace payload differs for same id' };
    return { ok: true, created: false, duplicate: true };
  }
  db.prepare(`INSERT INTO proposals (id,event_ids,route,action,reason,policy_version,status,approval_required,permissions_required,trace_id,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(proposal.id, JSON.stringify(proposal.eventIds), proposal.route, proposal.action, proposal.reason, proposal.policyVersion, proposal.status, proposal.approvalRequired ? 1 : 0, JSON.stringify(proposal.permissionsRequired || []), proposal.traceId || null, now, now);
  db.prepare(`INSERT INTO traces (id,correlation_id,event_id,decision_id,policy_version,caused_by,status,source_type,abstain_reason,ref,at) VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(trace.id, trace.correlationId, trace.eventId || null, proposal.id, trace.policyVersion, JSON.stringify(trace.causedBy || []), trace.status, trace.sourceType, trace.abstainReason || null, trace.ref || null, trace.at);
  return { ok: true, created: true };
}

// 独立事务包装（单次决策落地用）
export function applyDecision(db, args) {
  db.exec('BEGIN');
  try {
    const r = _applyDecisionInTx(db, args);
    if (!r.ok) { db.exec('ROLLBACK'); return r; }
    db.exec('COMMIT');
    return r;
  } catch (e) { try { db.exec('ROLLBACK'); } catch (r) {} return { ok: false, error: String(e && e.message).slice(0, 200) }; }
}

export function recordFeedback(db, fb) {
  db.prepare(`INSERT OR IGNORE INTO feedbacks (id,decision_id,kind,expected_outcome,note,policy_version,created_at) VALUES (?,?,?,?,?,?,?)`).run(fb.id, fb.decisionId, fb.kind, fb.expectedOutcome || null, fb.note || null, fb.policyVersion, fb.createdAt);
  return { ok: true };
}

export function upsertPolicy(db, policy) {
  db.prepare(`INSERT OR IGNORE INTO policies (version,rules,source,prev_version,updated_at) VALUES (?,?,?,?,?)`).run(policy.version, JSON.stringify(policy.rules), policy.source, policy.prevVersion || null, policy.updatedAt);
  return { ok: true };
}