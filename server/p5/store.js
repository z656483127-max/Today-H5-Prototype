import { DatabaseSync } from 'node:sqlite';
import { validateProposal, validateTrace } from './schema.mjs';

// P5-2（N9）隔离存储：独立 sqlite，绝不混用主库（主库路径见 scripts/p5-isolation-check.mjs）
// 幂等/冲突语义（Codex N9N10 复审修复）：
//  - 完全相同的 proposal+trace 重放 → {created:false, duplicate:true}
//  - 同 proposal id 换版本/trace → conflict 拒绝
//  - 同 trace id 关联不同 proposal → conflict 拒绝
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
  // 测试/审计用故障注入点：correlationId=BLOCK 触发真实事务失败（校验层放行）
  db.exec(`CREATE TRIGGER IF NOT EXISTS trg_trace_guard BEFORE INSERT ON traces WHEN NEW.status='' OR NEW.correlation_id='BLOCK' BEGIN SELECT RAISE(ABORT,'p5: trace blocked'); END`);
  return db;
}

// 原子决策落地：先校验，再冲突检测，最后事务写入；任一失败回滚
export function applyDecision(db, { proposal, trace }) {
  const vp = validateProposal(proposal);
  if (!vp.ok) return { ok: false, errors: vp.errors };
  const vt = validateTrace(trace);
  if (!vt.ok) return { ok: false, errors: vt.errors };
  const now = new Date().toISOString();
  db.exec('BEGIN');
  try {
    const existP = db.prepare('SELECT id, policy_version, trace_id FROM proposals WHERE id = ?').get(proposal.id);
    const existT = db.prepare('SELECT id, decision_id FROM traces WHERE id = ?').get(trace.id);
    if (existP) {
      const same = existP.policy_version === proposal.policyVersion && existP.trace_id === proposal.traceId;
      if (!same) { db.exec('ROLLBACK'); return { ok: false, error: 'conflict: proposal id exists with different version/trace' }; }
      db.exec('ROLLBACK');
      return { ok: true, created: false, duplicate: true };
    }
    if (existT && existT.decision_id !== proposal.id) { db.exec('ROLLBACK'); return { ok: false, error: 'conflict: trace id already linked to another decision' }; }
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