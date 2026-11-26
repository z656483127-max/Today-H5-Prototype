import { Q } from './schema.mjs';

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
  const g = guard(row(db, queueId), user, [Q.PROCESSED]); if (g) return { ok: false, error: g.error };
  db.prepare("UPDATE queue SET status='"+Q.AWAITING+"' WHERE id=?").run(queueId);
  return { ok: true, status: 'awaiting' };
}
export function complete(db, queueId, { user } = {}) {
  const g = guard(row(db, queueId), user, [Q.AWAITING]); if (g) return { ok: false, error: g.error };
  db.prepare("UPDATE queue SET status='"+Q.FOLLOWED_UP+"', processed_at=? WHERE id=?").run(new Date().toISOString(), queueId);
  return { ok: true, status: 'followed_up' };
}
export function cancel(db, queueId, { user } = {}) {
  const g = guard(row(db, queueId), user, [Q.PROCESSED, Q.AWAITING]); if (g) return { ok: false, error: g.error };
  db.prepare("UPDATE queue SET status='"+Q.CANCELLED+"' WHERE id=?").run(queueId);
  return { ok: true, status: 'cancelled' };
}
export function expire(db, ttlMs) {
  const cutoff = new Date(Date.now() - ttlMs).toISOString();
  const n = db.prepare("UPDATE queue SET status='"+Q.TIMEOUT+"' WHERE status='"+Q.AWAITING+"' AND created_at < ?").run(cutoff);
  return { ok: true, expired: Number(n.changes) };
}