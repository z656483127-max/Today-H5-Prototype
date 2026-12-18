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
//
// Phase 1.5A（migration 060）：原子操作凭证（provenance + effect）。
//   · insert/update/softDelete 可选 operation:{id, action}（insert 必须 action='create'；update='update'；softDelete='cancel'）。
//     传了 operation 时，在业务写同一条 SQL 里同时写 operation_id / operation_action（update/cancel 的 SET 必须显式出现
//     operation_id，AFTER UPDATE OF operation_id 触发器才会触发）；event 行 created_at/updated_at 用调用方给的 now（可信执行时钟）。
//   · 060 触发器在同一 SQL/事务内写 effect；eventStore 同事务对同一 (operationId,entityId,action,resultingVersion,createdAt) 再做 INSERT OR IGNORE 幂等兜底
//     （正常触发器先写入→忽略；触发器被暂存/缺失时补写，业务行与凭证不分离）。fail-closed（B5）：带 operation 的写入若 provenance 列在而 effect 表缺失
//     （060 半回滚）→ ensureOperationEffect 抛错，withTx 回滚业务写，不提交无凭证行；缺 provenance 列的旧库仍按旧拒绝逻辑
//     （insert throw operation_provenance_unavailable / update+softDelete {ok:false,code:'provenance_unavailable'}），不会写入。
//   · 旧调用不传 operation：行为与之前一致，不引用 operation_id/operation_action/version 等可能未迁移列，不产生 effect；旧行 provenance NULL；
//     legacy update 不改写 provenance 列、不触发 AFTER UPDATE OF operation_id；写后回读由 kernel 核对 entityId/action/resultingVersion，否则 UNKNOWN。
//   · getScheduleOperationEffect(opId)：effect 表存在→按 opId 读（无行/空 id→null）；缺表且 provenance 任一列存在→throw('operation_effect_table_missing')；仅旧库无 provenance 列→null 兼容。
import { randomUUID } from 'node:crypto';
import { ensureSqlite } from '../../store/sqlite.js';
import { authnEnabled } from '../authn/index.js';
import { EVENT_DEFAULT_TIME_ZONE, eventView, normalizeEventTimeZone } from '../calendar/eventContract.js';

export const SCHEDULE_EVENT_LIMIT = 500;
export const SCHEDULE_OPERATION_EFFECTS_TABLE = 'tomorrow_calendar_operation_effects';

const EFFECT_TABLE = SCHEDULE_OPERATION_EFFECTS_TABLE;
const VALID_OPERATION_ACTIONS = new Set(['create', 'update', 'cancel']);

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

// 表/列存在性（不缓存）：支持手工旧表/迁移尚未覆盖的兼容路径。
function tableColumnSet(db, table) {
  try { return new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((row) => row.name)); } catch { return new Set(); }
}

function hasTable(db, table) {
  try { return !!db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(table); } catch { return false; }
}

// operation 参数校验：undefined/null → null（legacy）；否则 {id,action} 必须合法且 action 与本次写动作一致。非法抛错。
function normalizeProvenance(operation, expectedAction) {
  if (operation === undefined || operation === null) return null;
  if (typeof operation !== 'object' || Array.isArray(operation)) throw new Error('invalid_operation');
  const id = typeof operation.id === 'string' ? operation.id : '';
  const action = typeof operation.action === 'string' ? operation.action : '';
  if (!id.trim()) throw new Error('invalid_operation_id');
  if (!VALID_OPERATION_ACTIONS.has(action) || action !== expectedAction) throw new Error('invalid_operation_action');
  return { id, action };
}

// 060 兼容兜底：业务写同事务内的 effect 幂等补写（INSERT OR IGNORE；正常触发器已先写同主键同值，被忽略）。
// Phase 1.5A 复审 B5（fail-closed）：带 operation 的写入路径只有在 provenance 列存在时才会调用这里；若此时 effect 表缺失
//（060 半回滚：列在而表没了），必须抛错让 withTx 回滚业务写——绝不提交「有业务行、无原子凭证」的半截状态。
function ensureOperationEffect(db, { operationId, entityId, action, resultingVersion, createdAt }) {
  if (!hasTable(db, EFFECT_TABLE)) throw new Error('operation_effect_table_missing');
  db.prepare(`INSERT OR IGNORE INTO ${EFFECT_TABLE}
    (operation_id, entity_id, action, resulting_version, created_at) VALUES (?, ?, ?, ?, ?)`)
    .run(operationId, entityId, action, resultingVersion, createdAt);
}

// 只读原子操作凭证：operationId → {operationId, entityId, action, resultingVersion, createdAt} 或 null。
// effect 表无 owner 列（全局按唯一 operationId）；调用方（kernel）必须先由 ledger 确认 owner 归属后再按 opId 读取，
// 不向跨 owner 请求暴露。无记录/入参非法 → null；存储故障向上抛出（fail-closed）。
// Phase 1.5A 复审 B5：若 schedule_events 已有 provenance 列（operation_id/operation_action）而 effect 表缺失（060 半回滚），
// 无法证明「无 effect」=「未提交」→ 必须 throw（kernel/reconcile 据此 fail-closed 为 STORAGE_ERROR 503，不判 not_committed）；
// 仅当旧库既无 provenance 列也无 effect 表（未迁移 060）时才返回 null 兼容旧表。
export function getScheduleOperationEffect(operationId) {
  const id = typeof operationId === 'string' ? operationId : '';
  if (!id.trim()) return null;
  const db = ensureSqlite();
  if (!hasTable(db, EFFECT_TABLE)) {
    const columns = tableColumnSet(db, 'tomorrow_schedule_events');
    // 任一 provenance 列存在都说明已进入 060 模式；缺 effect 表属半回滚/损坏，不能伪装成「无记录」。
    if (columns.has('operation_id') || columns.has('operation_action')) throw new Error('operation_effect_table_missing');
    return null;
  }
  const row = db.prepare(`SELECT operation_id, entity_id, action, resulting_version, created_at FROM ${EFFECT_TABLE} WHERE operation_id = ?`).get(id);
  if (!row) return null;
  return {
    operationId: row.operation_id,
    entityId: row.entity_id,
    action: row.action,
    resultingVersion: Number(row.resulting_version),
    createdAt: row.created_at,
  };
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

export function insertScheduleEvent(actor, value, { now = Date.now(), operation } = {}) {
  const db = ensureSqlite();
  const op = normalizeProvenance(operation, 'create');
  const columns = tableColumnSet(db, 'tomorrow_schedule_events');
  const versioned = columns.has('version');
  const provenance = columns.has('operation_id') && columns.has('operation_action');
  // Phase 1.5B 时区持久化（migration 061）：time_zone 列存在时显式写入（未给 timeZone 的 legacy 插入写默认
  // 'Asia/Shanghai'）；旧表无 time_zone 列时：默认时区走旧行为（不引用该列），显式非默认时区拒绝写入
  // （throw time_zone_column_unavailable，绝不静默落成默认时区/丢弃时区）。非法时区一律拒绝。
  const timeZoneColumn = columns.has('time_zone');
  const timeZoneResult = normalizeEventTimeZone(value.timeZone);
  if (!timeZoneResult.ok) throw new Error('invalid_time_zone');
  const timeZone = timeZoneResult.timeZone;
  if (!timeZoneColumn && timeZone !== EVENT_DEFAULT_TIME_ZONE) throw new Error('time_zone_column_unavailable');
  // 传了 operation 但表未迁移 060 的 provenance 列 → 拒绝写（不静默降级为 legacy 写，以免丢失原子凭证）。
  if (op && !provenance) throw new Error('operation_provenance_unavailable');
  const id = 'cal-' + randomUUID();
  const at = stamp(now);
  const fields = ['id', 'owner_id', 'title', 'start_at', 'end_at', 'all_day', 'location', 'repeat_rule', 'reminders_json',
    'created_at', 'updated_at', 'deleted_at', 'source_kind', 'source_basis', 'source_conversation_id', 'source_message_id',
    'source_turn_id', 'task_id', 'project_id', 'event_id'];
  const params = [id, scheduleOwnerKey(actor), value.title, value.start, value.end || null, value.allDay ? 1 : 0,
    value.location || null, value.repeat || null, JSON.stringify(value.reminders || []), at, at, null,
    value.sourceKind || null, value.sourceBasis || null, value.sourceConversationId || null, value.sourceMessageId || null,
    value.sourceTurnId || null, value.taskId || null, value.projectId || null, value.eventId || null];
  // 有 version 列时显式写 1（与默认一致；060 触发器读 NEW.version 得到 1）；旧表无该列则完全不引用。
  if (versioned) { fields.push('version'); params.push(1); }
  // time_zone 列存在才引用（旧表无列兼容）；未传 timeZone 时落默认值。
  if (timeZoneColumn) { fields.push('time_zone'); params.push(timeZone); }
  // 同一 SQL 写 provenance（触发 AFTER INSERT 的 060 触发器）。
  if (op) { fields.push('operation_id', 'operation_action'); params.push(op.id, op.action); }
  return withTx(db, () => {
    db.prepare(`INSERT INTO tomorrow_schedule_events (${fields.join(', ')}) VALUES (${fields.map(() => '?').join(', ')})`)
      .run(...params);
    if (op) ensureOperationEffect(db, { operationId: op.id, entityId: id, action: op.action, resultingVersion: 1, createdAt: at });
    return getScheduleEvent(actor, id);
  });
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
  let op;
  try { op = normalizeProvenance(options.operation, 'update'); }
  catch { return { ok: false, code: 'invalid_operation' }; }
  const columns = tableColumnSet(db, 'tomorrow_schedule_events');
  const versioned = columns.has('version');
  const provenance = columns.has('operation_id') && columns.has('operation_action');
  if (op && !provenance) return { ok: false, code: 'provenance_unavailable' };
  // Phase 1.5B 时区持久化：只在 patch.timeZone 提供时写 time_zone 列（未提供不改时区；旧 UI 零回归）。
  //   · 非法时区 → {ok:false, code:'invalid_time_zone'}（不写库）；
  //   · 旧表缺 time_zone 列：默认时区视为旧行为（不引用该列），显式非默认时区 → {ok:false, code:'time_zone_unavailable'}
  //     （安全拒绝，不静默丢弃时区/不落成默认时区）。
  let timeZoneAssignment;
  if (Object.hasOwn(patch, 'timeZone') && patch.timeZone !== undefined) {
    const timeZoneResult = normalizeEventTimeZone(patch.timeZone);
    if (!timeZoneResult.ok) return { ok: false, code: 'invalid_time_zone' };
    if (!columns.has('time_zone')) {
      if (timeZoneResult.timeZone !== EVENT_DEFAULT_TIME_ZONE) return { ok: false, code: 'time_zone_unavailable' };
    } else timeZoneAssignment = timeZoneResult.timeZone;
  }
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
    if (timeZoneAssignment !== undefined) {
      assignments.push('time_zone = ?');
      params.push(timeZoneAssignment);
    }
    if (!assignments.length) return { ok: true, changed: false, event: eventView(current), version: currentVersion };
    let nextVersion = currentVersion;
    if (versioned) {
      nextVersion = currentVersion + 1;
      assignments.push('version = ?');
      params.push(nextVersion);
    }
    const at = stamp(now);
    assignments.push('updated_at = ?');
    params.push(at);
    // Phase 1.5A：带 operation 时必须在同一 UPDATE 的 SET 中显式写 operation_id（AFTER UPDATE OF operation_id 触发条件）
    // 与 operation_action；旧调用（op=null）不引用这两列、不改写旧 provenance（legacy update 不触发 effect）。
    if (op) {
      assignments.push('operation_id = ?');
      params.push(op.id);
      assignments.push('operation_action = ?');
      params.push(op.action);
    }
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
    if (op) ensureOperationEffect(db, { operationId: op.id, entityId: current.id, action: op.action, resultingVersion: nextVersion, createdAt: at });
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
  let op;
  try { op = normalizeProvenance(options.operation, 'cancel'); }
  catch { return { ok: false, code: 'invalid_operation' }; }
  const versioned = hasVersionColumn(db);
  const provenance = tableColumnSet(db, 'tomorrow_schedule_events').has('operation_id')
    && tableColumnSet(db, 'tomorrow_schedule_events').has('operation_action');
  if (op && !provenance) return { ok: false, code: 'provenance_unavailable' };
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
    let opSql = '';
    // Phase 1.5A：取消（软删）同一 UPDATE 同时 SET operation_id + operation_action='cancel' 才会触发 effect。
    if (op) { opSql = ', operation_id = ?, operation_action = ?'; setParams.push(op.id, op.action); }
    const guard = versioned && expected.provided ? ' AND version = ?' : '';
    const guardParams = guard ? [expected.value] : [];
    const updated = db.prepare('UPDATE tomorrow_schedule_events SET deleted_at = ?, updated_at = ?' + versionSql + opSql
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
    if (op) ensureOperationEffect(db, { operationId: op.id, entityId: current.id, action: op.action, resultingVersion: nextVersion, createdAt: at });
    return { ok: true, removed: true, id: current.id, version: nextVersion, deletedAt: at };
  });
}
