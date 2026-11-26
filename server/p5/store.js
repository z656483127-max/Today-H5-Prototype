import { DatabaseSync } from 'node:sqlite';
import { validateProposal, validateTrace } from './schema.mjs';

// P5-2 隔离存储。幂等/冲突语义（Codex N10DELTA 修复）：
//  - 先查 trace 归属：trace id 已关联其他 proposal → conflict（无论 proposal 是否相同）
//  - proposal 已存在：逐字段比对全部载荷，任一不同 → conflict；全同 → duplicate:true
//  - 完全重放 = 载荷全同 + trace 归属一致 → {created:false, duplicate:true}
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
  db.exec(`CREATE TRIGGER IF NOT EXISTS trg_trace_guard BEFORE INSERT ON traces WHEN NEW.status='' OR NEW.correlation_id='BLOCK' BEGIN SELECT RAISE(ABORT,'p5: trace blocked'); END`);
  return db;
}

export function applyDecision(db, { proposal, trace }) {
  const vp = validateProposal(proposal);
  if (!vp.ok) return { ok: false, errors: vp.errors };
  const vt = validateTrace(trace);
  if (!vt.ok) return { ok: false, errors: vt.errors };
  const now = new Date().toISOString();
  db.exec('BEGIN');
  try {
    const existP = db.prepare('SELECT id, event_ids, route, action, reason, policy_version, status, approval_required, permissions_required, trace_id FROM proposals WHERE id = ?').get(proposal.id);
    const existT = db.prepare('SELECT id, decision_id FROM traces WHERE id = ?').get(trace.id);
    // 1) trace 归属冲突先行（Codex：existing proposal hides foreign trace）
    if (existT && existT.decision_id !== proposal.id) { db.exec('ROLLBACK'); return { ok: false, error: 'conflict: trace id already linked to another decision' }; }
    if (existP) {
      // 2) 完整载荷逐字段比对（17 变体任一不同 → conflict）
      const same = existP.event_ids === JSON.stringify(proposal.eventIds)
        && existP.route === proposal.route
        && existP.action === proposal.action
        && existP.reason === proposal.reason
        && existP.policy_version === proposal.policyVersion
        && existP.status === proposal.status
        && existP.approval_required === (proposal.approvalRequired ? 1 : 0)
        && existP.permissions_required === JSON.stringify(proposal.permissionsRequired || [])
        && existP.trace_id === (proposal.traceId || null);
      if (!same) { db.exec('ROLLBACK'); return { ok: false, error: 'conflict: proposal id exists with different payload' }; }
      if (!existT) { db.exec('ROLLBACK'); return { ok: false, error: 'conflict: proposal exists but its trace is missing (inconsistent)' }; }
      db.exec('ROLLBACK');
      return { ok: true, created: false, duplicate: true };
    }
    db.prepare(`INSERT INTO proposals (id,event_ids,route,action,reason,policy_version,status,approval_required,permissions_required,trace_id,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(proposal.id, JSON.stringify(proposal.eventIds), proposal.route, proposal.action, proposal.reason, proposal.policyVersion, proposal.status, proposal.approvalRequired ? 1 : 0, JSON.stringify(proposal.permissionsRequired || []), proposal.traceId || null, now, now);
    db.prepare(`INSERT INTO traces (id,correlation_id,event_id,decision_id,policy_version,caused_by,status,source_type,abstain_reason,ref,at) VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
      .run(trace.id, trace.correlationId, trace.eventId || null, proposal.id, trace.policyVersion, JSON.stringify(trace.causedBy || []), trace.status, trace.sourceType, trace.abstainReason || null, trace.ref || null, trace.at);
    db.exec('COMMIT');
    return { ok: true, created: true };
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch (r) { /* already rolled back */ }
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