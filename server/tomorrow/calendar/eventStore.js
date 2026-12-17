// 日程存储（P0 日程/日历，2026-12-12）：tomorrow_schedule_events 单表。
// L3：只做持久化事实（增/删/改/查 + 软删），不做业务裁决——重复规则展开在 calendar/rrule.js（SC），
// 入参合法性在 calendar/eventContract.js（SC），HTTP 语义在 L4 application/scheduleEvents。
// owner 隔离沿用现有 SQLite 口径：demo 模式 owner_id 为 NULL，账号模式按 actor 分区。
import { randomUUID } from 'node:crypto';
import { ensureSqlite } from '../../store/sqlite.js';
import { authnEnabled } from '../authn/index.js';
import { eventView } from '../calendar/eventContract.js';

export const SCHEDULE_EVENT_LIMIT = 500;

export function scheduleOwnerKey(actor) {
  return authnEnabled() ? actor : null;
}

function stamp(now) {
  return (typeof now === 'string' ? now : new Date(now).toISOString());
}

function withTx(db, work) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* 回滚失败不掩盖原始错误 */ }
    throw error;
  }
}

export function listScheduleEvents(actor, { limit = SCHEDULE_EVENT_LIMIT } = {}) {
  const db = ensureSqlite();
  const max = Number.isInteger(limit) && limit > 0 ? Math.min(limit, SCHEDULE_EVENT_LIMIT) : SCHEDULE_EVENT_LIMIT;
  const rows = db.prepare(`SELECT * FROM tomorrow_schedule_events
    WHERE owner_id IS ? AND deleted_at IS NULL
    ORDER BY start_at ASC, rowid ASC LIMIT ?`).all(scheduleOwnerKey(actor), max);
  return rows.map(eventView);
}

export function getScheduleEvent(actor, id) {
  const db = ensureSqlite();
  const row = db.prepare('SELECT * FROM tomorrow_schedule_events WHERE id = ? AND owner_id IS ? AND deleted_at IS NULL')
    .get(String(id || ''), scheduleOwnerKey(actor));
  return row ? eventView(row) : null;
}

// 回执状态核对用（20261217-03）：连同软删的一起读，区分「还在 / 已删除 / 查不到」。
export function scheduleEventState(actor, id) {
  const db = ensureSqlite();
  const row = db.prepare('SELECT * FROM tomorrow_schedule_events WHERE id = ? AND owner_id IS ?')
    .get(String(id || ''), scheduleOwnerKey(actor));
  if (!row) return { state: 'missing', event: null };
  return { state: row.deleted_at ? 'deleted' : 'active', event: eventView(row), ...(row.deleted_at ? { deletedAt: row.deleted_at } : {}) };
}

export function insertScheduleEvent(actor, value, { now = Date.now() } = {}) {
  const db = ensureSqlite();
  const id = 'cal-' + randomUUID();
  const at = stamp(now);
  db.prepare(`INSERT INTO tomorrow_schedule_events
    (id, owner_id, title, start_at, end_at, all_day, location, repeat_rule, reminders_json, created_at, updated_at, deleted_at,
     source_kind, source_basis, source_conversation_id, source_message_id, source_turn_id, task_id, project_id, event_id)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,NULL,?,?,?,?,?,?,?,?)`)
    .run(id, scheduleOwnerKey(actor), value.title, value.start, value.end || null, value.allDay ? 1 : 0,
      value.location || null, value.repeat || null, JSON.stringify(value.reminders || []), at, at,
      value.sourceKind || null, value.sourceBasis || null, value.sourceConversationId || null, value.sourceMessageId || null,
      value.sourceTurnId || null, value.taskId || null, value.projectId || null, value.eventId || null);
  return getScheduleEvent(actor, id);
}

const COLUMN_OF = Object.freeze({
  title: 'title', start: 'start_at', end: 'end_at', allDay: 'all_day',
  location: 'location', repeat: 'repeat_rule', reminders: 'reminders_json',
});

// patch 已由 L4 归一（camelCase）；只写出现过的列。
export function updateScheduleEvent(actor, id, patch = {}, { now = Date.now() } = {}) {
  const db = ensureSqlite();
  const owner = scheduleOwnerKey(actor);
  return withTx(db, () => {
    const current = db.prepare('SELECT * FROM tomorrow_schedule_events WHERE id = ? AND owner_id IS ? AND deleted_at IS NULL')
      .get(String(id || ''), owner);
    if (!current) return { ok: false, code: 'not_found' };
    const assignments = [];
    const params = [];
    for (const [key, column] of Object.entries(COLUMN_OF)) {
      if (!Object.hasOwn(patch, key)) continue;
      let value;
      if (key === 'allDay') value = patch.allDay ? 1 : 0;
      else if (key === 'reminders') value = JSON.stringify(patch.reminders || []);
      else value = patch[key] === undefined ? null : patch[key];
      assignments.push(column + ' = ?');
      params.push(value);
    }
    if (!assignments.length) return { ok: true, changed: false, event: eventView(current) };
    assignments.push('updated_at = ?');
    params.push(stamp(now));
    db.prepare('UPDATE tomorrow_schedule_events SET ' + assignments.join(', ') + ' WHERE id = ? AND owner_id IS ?')
      .run(...params, current.id, owner);
    return { ok: true, changed: true, event: getScheduleEvent(actor, current.id) };
  });
}

// 软删：deleted_at 置位；重复删除返回 not_found。
export function softDeleteScheduleEvent(actor, id, { now = Date.now() } = {}) {
  const db = ensureSqlite();
  const owner = scheduleOwnerKey(actor);
  const current = db.prepare('SELECT id FROM tomorrow_schedule_events WHERE id = ? AND owner_id IS ? AND deleted_at IS NULL')
    .get(String(id || ''), owner);
  if (!current) return { ok: false, code: 'not_found' };
  db.prepare('UPDATE tomorrow_schedule_events SET deleted_at = ?, updated_at = ? WHERE id = ? AND owner_id IS ?')
    .run(stamp(now), stamp(now), current.id, owner);
  return { ok: true, removed: true, id: current.id };
}
