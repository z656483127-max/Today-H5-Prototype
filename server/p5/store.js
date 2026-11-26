import { DatabaseSync } from 'node:sqlite';
import { validateProposal, validateTrace } from './schema.mjs';

// P5-2（N9）隔离存储：独立 sqlite，绝不混用主库 data/app.sqlite
// 幂等：主键 + INSERT OR IGNORE；事务：applyDecision 原子写入
export function openStore(dbPath) {
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode=WAL');
  db.exec('PRAGMA busy_timeout=3000');
  db.exec(`CREATE TABLE IF NOT EXISTS proposals (
    id TEXT PRIMARY KEY, event_ids TEXT NOT NULL, route TEXT NOT NULL, action TEXT NOT NULL,
    reason TEXT NOT NULL, policy_version TEXT NOT NULL, status TEXT NOT NULL,
    approval_required INTEGER NOT NULL, permissions_required TEXT, trace_id TEXT,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`);
  db.exec(`CREATE TABLE IF NOT EXISTS traces (
    id TEXT PRIMARY KEY, correlation_id TEXT NOT NULL, event_id TEXT, decision_id TEXT,
    feedback_id TEXT, policy_version TEXT NOT NULL, caused_by TEXT, status TEXT NOT NULL,
    source_type TEXT NOT NULL, abstain_reason TEXT, ref TEXT, at TEXT NOT NULL)`);
  db.exec(`CREATE TABLE IF NOT EXISTS feedbacks (
    id TEXT PRIMARY KEY, decision_id TEXT NOT NULL, kind TEXT NOT NULL,
    expected_outcome TEXT, note TEXT, policy_version TEXT NOT NULL, created_at TEXT NOT NULL)`);
  db.exec(`CREATE TABLE IF NOT EXISTS policies (
    version TEXT PRIMARY KEY, rules TEXT NOT NULL, source TEXT NOT NULL,
    prev_version TEXT, updated_at TEXT NOT NULL)`);
  db.exec(`CREATE TABLE IF NOT EXISTS queue (
    id TEXT PRIMARY KEY, proposal_id TEXT NOT NULL, dest TEXT NOT NULL,
    authorized_by TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'queued',
    created_at TEXT NOT NULL, processed_at TEXT)`);
  db.exec(`CREATE TABLE IF NOT EXISTS updates (
    id TEXT PRIMARY KEY, correlation_id TEXT NOT NULL, kind TEXT NOT NULL,
    payload TEXT NOT NULL, version TEXT NOT NULL, dedupe_key TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL)`);
  db.exec(`CREATE TRIGGER IF NOT EXISTS trg_trace_guard BEFORE INSERT ON traces WHEN NEW.status='' OR NEW.correlation_id='' BEGIN SELECT RAISE(ABORT,'p5: empty trace field'); END`);
  return db;
}

// 原子决策落地：proposal + trace 同事务；任一步失败全回滚
export function applyDecision(db, { proposal, trace }) {
  const vp = validateProposal(proposal);
  if (!vp.ok) return { ok: false, errors: vp.errors };
  const vt = validateTrace(trace);
  if (!vt.ok) return { ok: false, errors: vt.errors };
  const insP = db.prepare(`INSERT OR IGNORE INTO proposals (id,event_ids,route,action,reason,policy_version,status,approval_required,permissions_required,trace_id,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`);
  const insT = db.prepare(`INSERT OR IGNORE INTO traces (id,correlation_id,event_id,decision_id,policy_version,caused_by,status,source_type,abstain_reason,ref,at) VALUES (?,?,?,?,?,?,?,?,?,?,?)`);
  db.exec('BEGIN');
  try {
    insP.run(proposal.id, JSON.stringify(proposal.eventIds), proposal.route, proposal.action, proposal.reason, proposal.policyVersion, proposal.status, proposal.approvalRequired ? 1 : 0, JSON.stringify(proposal.permissionsRequired || []), proposal.traceId || null, new Date().toISOString(), new Date().toISOString());
    insT.run(trace.id, trace.correlationId, trace.eventId || null, proposal.id, trace.policyVersion, JSON.stringify(trace.causedBy || []), trace.status, trace.sourceType, trace.abstainReason || null, trace.ref || null, trace.at);
    db.exec('COMMIT');
    return { ok: true, created: db.prepare('SELECT changes() AS c').get().c > 0 };
  } catch (e) {
    db.exec('ROLLBACK');
    return { ok: false, error: String(e && e.message).slice(0, 200) };
  }
}

export function recordFeedback(db, fb) {
  const ins = db.prepare(`INSERT OR IGNORE INTO feedbacks (id,decision_id,kind,expected_outcome,note,policy_version,created_at) VALUES (?,?,?,?,?,?,?)`);
  ins.run(fb.id, fb.decisionId, fb.kind, fb.expectedOutcome || null, fb.note || null, fb.policyVersion, fb.createdAt);
  return { ok: true };
}

export function upsertPolicy(db, policy) {
  const ins = db.prepare(`INSERT OR IGNORE INTO policies (version,rules,source,prev_version,updated_at) VALUES (?,?,?,?,?)`);
  ins.run(policy.version, JSON.stringify(policy.rules), policy.source, policy.prevVersion || null, policy.updatedAt);
  return { ok: true };
}