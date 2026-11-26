import { QUEUE_STATUS } from './schema.mjs';

// P5-2/3 布控：仅 approved 且 authorizedBy 非空的 proposal 可入队（fail-closed）
export function enqueue(db, proposal, { authorizedBy, dest }) {
  if (proposal.status !== 'approved') {
    return { ok: false, error: 'fail-closed: only approved proposals can be enqueued (got ' + proposal.status + ')' };
  }
  if (!authorizedBy) {
    return { ok: false, error: 'fail-closed: authorizedBy required (permission denied)' };
  }
  const id = 'q-' + proposal.id;
  const ins = db.prepare(`INSERT OR IGNORE INTO queue (id,proposal_id,dest,authorized_by,status,created_at) VALUES (?,?,?,?,?,?)`);
  ins.run(id, proposal.id, dest, authorizedBy, QUEUE_STATUS[0], new Date().toISOString());
  return { ok: true, queueId: id };
}

// 加工（enrich）：queued→processed；必须同一 owner（跨用户隔离）
export function simulateRun(db, queueId, { user } = {}) {
  const row = db.prepare('SELECT id, status, authorized_by FROM queue WHERE id = ?').get(queueId);
  if (!row) return { ok: false, error: 'queue entry not found' };
  if (user !== undefined && row.authorized_by !== user) return { ok: false, error: 'cross-user isolation: owner mismatch' };
  if (row.status !== QUEUE_STATUS[0]) return { ok: false, error: 'not in queued state (' + row.status + ')' };
  db.prepare("UPDATE queue SET status='processed', processed_at=? WHERE id=?").run(new Date().toISOString(), queueId);
  return { ok: true, status: 'processed' };
}