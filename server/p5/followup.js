import { QUEUE_STATUS } from './schema.mjs';

// P5-3 跟进：processed→awaiting→followed_up / cancelled / timeout；user 必填
function row(db, queueId) { return db.prepare('SELECT id, status, authorized_by, created_at FROM queue WHERE id = ?').get(queueId); }
function guard(r, user, allowed) {
  const who = String(user || '').trim();
  if (!who) return { error: 'permission denied: user required' };
  if (!r) return { error: 'queue entry not found' };
  if (r.authorized_by !== who) return { error: 'cross-user isolation: owner mismatch' };
  if (!allowed.includes(r.status)) return { error: 'invalid state for this action (' + r.status + ')' };
  return null;
}
export function confirm(db, queueId, { user } = {}) {
  const g = guard(row(db, queueId), user, [QUEUE_STATUS[1]]); if (g) return { ok: false, error: g.error };
  db.prepare("UPDATE queue SET status='awaiting' WHERE id=?").run(queueId);
  return { ok: true, status: 'awaiting' };
}
export function complete(db, queueId, { user } = {}) {
  const g = guard(row(db, queueId), user, [QUEUE_STATUS[2]]); if (g) return { ok: false, error: g.error };
  db.prepare("UPDATE queue SET status='followed_up', processed_at=? WHERE id=?").run(new Date().toISOString(), queueId);
  return { ok: true, status: 'followed_up' };
}
export function cancel(db, queueId, { user } = {}) {
  const g = guard(row(db, queueId), user, [QUEUE_STATUS[1], QUEUE_STATUS[2]]); if (g) return { ok: false, error: g.error };
  db.prepare("UPDATE queue SET status='cancelled' WHERE id=?").run(queueId);
  return { ok: true, status: 'cancelled' };
}
export function expire(db, ttlMs) {
  const cutoff = new Date(Date.now() - ttlMs).toISOString();
  const n = db.prepare("UPDATE queue SET status='timeout' WHERE status='awaiting' AND created_at < ?").run(cutoff);
  return { ok: true, expired: Number(n.changes) };
}