import { validateProposal, QUEUE_STATUS } from './schema.mjs';

// P5-2/3 布控：入队必须 approved + 有效 authorizedBy + schema 校验通过（Codex 修复）
export function enqueue(db, proposal, { authorizedBy, dest }) {
  if (proposal.status !== 'approved') {
    return { ok: false, error: 'fail-closed: only approved proposals can be enqueued (got ' + proposal.status + ')' };
  }
  const v = validateProposal(proposal);
  if (!v.ok) return { ok: false, errors: v.errors };
  const who = String(authorizedBy || '').trim();
  if (!who) return { ok: false, error: 'fail-closed: authorizedBy required (permission denied)' };
  const id = 'q-' + proposal.id;
  const ins = db.prepare(`INSERT OR IGNORE INTO queue (id,proposal_id,dest,authorized_by,status,created_at) VALUES (?,?,?,?,?,?)`);
  ins.run(id, proposal.id, dest, who, QUEUE_STATUS[0], new Date().toISOString());
  return { ok: true, queueId: id };
}

// 加工（enrich）：queued→processed；user 必填（缺失身份 = 拒绝）
export function simulateRun(db, queueId, { user } = {}) {
  const who = String(user || '').trim();
  if (!who) return { ok: false, error: 'permission denied: user required' };
  const row = db.prepare('SELECT id, status, authorized_by FROM queue WHERE id = ?').get(queueId);
  if (!row) return { ok: false, error: 'queue entry not found' };
  if (row.authorized_by !== who) return { ok: false, error: 'cross-user isolation: owner mismatch' };
  if (row.status !== QUEUE_STATUS[0]) return { ok: false, error: 'not in queued state (' + row.status + ')' };
  db.prepare("UPDATE queue SET status='processed', processed_at=? WHERE id=?").run(new Date().toISOString(), queueId);
  return { ok: true, status: 'processed' };
}