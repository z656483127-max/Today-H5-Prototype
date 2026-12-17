// 日程存储（P0 日程/日历，2026-12-12）：tomorrow_schedule_events 单表。
// L3：只做持久化事实（增/删/改/查 + 软删），不做业务裁决——重复规则展开在 calendar/rrule.js（SC），
// 入参合法性在 calendar/eventContract.js（SC），HTTP 语义在 L4 application/scheduleEvents。
// owner 隔离沿用现有 SQLite 口径：demo 模式 owner_id 为 NULL，账号模式按 actor 分区。
//
// Phase 1 乐观锁（migration 059）：tomorrow_schedule_events.version INTEGER NOT NULL DEFAULT 1。
//   · insert：依赖列默认值 1；eventView 读出版本（缺列/旧行按 1）。
//   · update / softDelete：可选 options.expectedVersion。
//       - 不传：保持旧调用方语义（不比对、照常成功；若表有 version 列，成功写入仍 +1，保证版本单调、旧写不绕过 CAS）。
//       - 传：与当前 version 严格比对；不一致 → {ok:false, code:'version_conflict', currentVersion}，不写库；
//         成功时 version + 1（返回 event.version / result.version 为新版本）。
//       - 比对/递增均在 BEGIN IMMEDIATE 写事务内完成；UPDATE 另带 version = expectedVersion 守卫。
//   · 兼容手工建表没有 version 列的旧测试/旧库：只在 PRAGMA 确认列存在时才读写 version；无列时
//       - 不传 expectedVersion：行为与迁移前完全一致（不引用 version 列）；
//       - 传 expectedVersion：无法做版本比对 → {ok:false, code:'version_unavailable'}（不写库）。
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

// 旧库/手工建表兼容：每次写事务内用 PRAGMA 查列（不缓存，避免测试里手工 DROP COLUMN 后被旧缓存误导）。
function hasVersionColumn(db) {
  try {
    return db.prepare("SELECT name FROM pragma_table_info('tomorrow_schedule_events')").all().some((row) => row.name === 'version');
  } catch {
    return false;
  }
}

// 当前行版本：eventView 已统一处理「无 version 列/旧行 → 1」。
function versionOf(row) {
  return eventView(row).version;
}

// 非法 expectedVersion（非 undefined）不静默忽略：返回 version_conflict 由调用方决定；仅在值为 undefined 时视为未传。
function normalizeExpectedVersion(options) {
  const expectedVersion = options && typeof options === 'object' ? options.expectedVersion : undefined;
  if (expectedVersion === undefined) return { provided: false, value: undefined };
  return { provided: true, value: expectedVersion };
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
export function updateScheduleEvent(actor, id, patch = {}, options = {}) {
  const { now = Date.now() } = options || {};
  const expected = normalizeExpectedVersion(options);
  const db = ensureSqlite();
  const owner = scheduleOwnerKey(actor);
  const versioned = hasVersionColumn(db);
  return withTx(db, () => {
    const current = db.prepare('SELECT * FROM tomorrow_schedule_events WHERE id = ? AND owner_id IS ? AND deleted_at IS NULL')
      .get(String(id || ''), owner);
    if (!current) return { ok: false, code: 'not_found' };
    const currentVersion = versionOf(current);
    if (expected.provided) {
      if (!versioned) return { ok: false, code: 'version_unavailable' };
      if (currentVersion !== expected.value) return { ok: false, code: 'version_conflict', currentVersion };
    }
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
    if (!assignments.length) return { ok: true, changed: false, event: eventView(current), version: currentVersion };
    let nextVersion = currentVersion;
    if (versioned) {
      nextVersion = currentVersion + 1;
      assignments.push('version = ?');
      params.push(nextVersion);
    }
    assignments.push('updated_at = ?');
    params.push(stamp(now));
    // 传 expectedVersion 时在 UPDATE 谓词上再守一道（事务内读-判-写已原子，这里是防御性双保险）。
    const guard = versioned && expected.provided ? ' AND version = ?' : '';
    const guardParams = guard ? [expected.value] : [];
    const updated = db.prepare('UPDATE tomorrow_schedule_events SET ' + assignments.join(', ')
      + ' WHERE id = ? AND owner_id IS ? AND deleted_at IS NULL' + guard)
      .run(...params, current.id, owner, ...guardParams);
    if (Number(updated.changes) !== 1) {
      // 理论不可达（BEGIN IMMEDIATE 内）；防御性重读并保持同样语义。
      const latest = db.prepare('SELECT * FROM tomorrow_schedule_events WHERE id = ? AND owner_id IS ? AND deleted_at IS NULL')
        .get(current.id, owner);
      if (!latest) return { ok: false, code: 'not_found' };
      if (versioned && expected.provided && versionOf(latest) !== expected.value) {
        return { ok: false, code: 'version_conflict', currentVersion: versionOf(latest) };
      }
      return { ok: false, code: 'write_failed' };
    }
    return { ok: true, changed: true, event: getScheduleEvent(actor, current.id), version: nextVersion };
  });
}

// 软删：deleted_at 置位；重复删除返回 not_found。
// Phase 1：可选 options.expectedVersion（语义同 updateScheduleEvent）；成功时 version + 1。
export function softDeleteScheduleEvent(actor, id, options = {}) {
  const { now = Date.now() } = options || {};
  const expected = normalizeExpectedVersion(options);
  const db = ensureSqlite();
  const owner = scheduleOwnerKey(actor);
  const versioned = hasVersionColumn(db);
  return withTx(db, () => {
    const current = db.prepare('SELECT * FROM tomorrow_schedule_events WHERE id = ? AND owner_id IS ? AND deleted_at IS NULL')
      .get(String(id || ''), owner);
    if (!current) return { ok: false, code: 'not_found' };
    const currentVersion = versionOf(current);
    if (expected.provided) {
      if (!versioned) return { ok: false, code: 'version_unavailable' };
      if (currentVersion !== expected.value) return { ok: false, code: 'version_conflict', currentVersion };
    }
    const at = stamp(now);
    const nextVersion = versioned ? currentVersion + 1 : currentVersion;
    const versionSql = versioned ? ', version = ?' : '';
    const setParams = versioned ? [at, at, nextVersion] : [at, at];
    const guard = versioned && expected.provided ? ' AND version = ?' : '';
    const guardParams = guard ? [expected.value] : [];
    const updated = db.prepare('UPDATE tomorrow_schedule_events SET deleted_at = ?, updated_at = ?' + versionSql
      + ' WHERE id = ? AND owner_id IS ? AND deleted_at IS NULL' + guard)
      .run(...setParams, current.id, owner, ...guardParams);
    if (Number(updated.changes) !== 1) {
      const latest = db.prepare('SELECT * FROM tomorrow_schedule_events WHERE id = ? AND owner_id IS ? AND deleted_at IS NULL')
        .get(current.id, owner);
      if (!latest) return { ok: false, code: 'not_found' };
      if (versioned && expected.provided && versionOf(latest) !== expected.value) {
        return { ok: false, code: 'version_conflict', currentVersion: versionOf(latest) };
      }
      return { ok: false, code: 'write_failed' };
    }
    return { ok: true, removed: true, id: current.id, version: nextVersion, deletedAt: at };
  });
}
