// P5-2（N9）布控雏形：仅 approved 的 proposal 可入队；模拟执行器不产生外部动作
export function enqueue(db, proposal, { authorizedBy, dest }) {
  if (proposal.status !== 'approved') {
    return { ok: false, error: 'fail-closed: only approved proposals can be enqueued (got ' + proposal.status + ')' };
  }
  const id = 'q-' + proposal.id;
  const ins = db.prepare(`INSERT OR IGNORE INTO queue (id,proposal_id,dest,authorized_by,status,created_at) VALUES (?,?,?,?,?,?)`);
  ins.run(id, proposal.id, dest, authorizedBy, 'queued', new Date().toISOString());
  return { ok: true, queueId: id };
}

export function simulateRun(db, queueId) {
  const row = db.prepare('SELECT id, status FROM queue WHERE id = ?').get(queueId);
  if (!row) return { ok: false, error: 'queue entry not found' };
  if (row.status !== 'queued') return { ok: false, error: 'not in queued state (' + row.status + ')' };
  db.prepare("UPDATE queue SET status='executed', processed_at=? WHERE id=?").run(new Date().toISOString(), queueId);
  return { ok: true, status: 'executed' };
}