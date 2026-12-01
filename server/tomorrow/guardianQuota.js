import { ensureSqlite } from '../store/sqlite.js';
import { localDayKey } from './events/identity.js';
import { bumpDayState } from './events/state.js';

function transaction(operation) {
  const db = ensureSqlite();
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = operation(db);
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function deliveredForDay(db, actor, dayKey) {
  const row = db.prepare("SELECT value_json FROM tomorrow_day_state WHERE actor=? AND day_key=? AND field='deliveredToday'").get(actor, dayKey);
  if (!row) return { count: 0, at: null };
  const value = JSON.parse(row.value_json);
  if (!Number.isSafeInteger(value?.count) || value.count < 0) throw new Error('Invalid delivery count');
  return value;
}

export function claimGuardianDelivery({ actor, taskId, nowMs, dailyCap, minIntervalMs }) {
  const dayKey = localDayKey(nowMs);
  return transaction((db) => {
    const prior = db.prepare('SELECT state FROM tomorrow_guardian_dispatches WHERE actor=? AND day_key=? AND task_id=?').get(actor, dayKey, taskId);
    if (prior) return { held: prior.state === 'sent' ? 'dedup' : 'delivery_unconfirmed' };

    const delivered = deliveredForDay(db, actor, dayKey);
    const outstanding = db.prepare("SELECT COUNT(*) AS n FROM tomorrow_guardian_dispatches WHERE actor=? AND day_key=? AND state<>'sent'").get(actor, dayKey);
    if (delivered.count + outstanding.n >= dailyCap) return { held: 'daily_cap' };

    // A legacy delivery may predate the claim table, including one just before midnight.
    const previousDay = new Date(nowMs);
    previousDay.setDate(previousDay.getDate() - 1);
    const previous = deliveredForDay(db, actor, localDayKey(previousDay.getTime()));
    const latest = db.prepare('SELECT MAX(attempted_at) AS at FROM tomorrow_guardian_dispatches WHERE actor=?').get(actor);
    const last = Math.max(latest.at ?? -Infinity, Date.parse(delivered.at) || -Infinity, Date.parse(previous.at) || -Infinity);
    if (nowMs - last < minIntervalMs) return { held: 'interval_throttle' };

    db.prepare("INSERT INTO tomorrow_guardian_dispatches(actor,day_key,task_id,attempted_at,state) VALUES(?,?,?,?,'pending')").run(actor, dayKey, taskId, nowMs);
    return { held: null };
  });
}

export function settleGuardianDelivery({ actor, taskId, nowMs, outcome }) {
  const dayKey = localDayKey(nowMs);
  return transaction((db) => {
    if (outcome === 'failed') {
      db.prepare("DELETE FROM tomorrow_guardian_dispatches WHERE actor=? AND day_key=? AND task_id=? AND state='pending'").run(actor, dayKey, taskId);
      return;
    }
    const changed = db.prepare("UPDATE tomorrow_guardian_dispatches SET state=? WHERE actor=? AND day_key=? AND task_id=? AND state='pending'").run(outcome, actor, dayKey, taskId).changes;
    if (outcome === 'sent' && changed) {
      const previous = deliveredForDay(db, actor, dayKey);
      const written = bumpDayState({ actor, field: 'deliveredToday', now: nowMs, value: {
        count: previous.count + 1, at: new Date(Math.max(nowMs, Date.parse(previous.at) || 0)).toISOString(),
      } });
      if (!written.ok) throw new Error(written.error);
    }
  });
}
