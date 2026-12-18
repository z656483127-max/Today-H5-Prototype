// calendarKernel.test.mjs —— Phase 1 日历/提醒确定性内核验收（migration 059 + eventStore 乐观锁 + calendarKernel.js）。
// 覆盖（对应 task-28 + task-33 要求）：
//   · migration 059：version 列（INTEGER NOT NULL DEFAULT 1）、旧行升级取 1、down 在 down/ 且可回滚；
//   · eventStore：eventView.version（含无 version 列回退 1）、update/softDelete 可选 expectedVersion、冲突不写、成功 version+1；
//   · create：成功写后回读 version=1；同 key 重放只产生一条（replay true，start 已过期也原样重放）；同 key 不同参数 409；
//   · 校验：缺时间 TIME_MISSING / 过去 TIME_IN_PAST（含 start===now）/ 全天提前提醒 ALL_DAY_REMINDER_BEFORE_DAY_START /
//     end<start / 全天非当地 00:00 / REMINDER_TOO_MANY / REMINDER_OUT_OF_RANGE / REMINDER_FIRE_TIME_PAST（B1），
//     拒绝时不写日程也不产生事件行；失败也入账（failed）并可原样重放；
//   · B1：create 全部提醒 fireAt 必须 > now；update 仅 patch 触及 start/startAt/reminders/allDay 时按合并最终态校验；
//   · B2：timeContract 为唯一时间裁决——原始 start/end/now/timeZone 先裁决，非法日期不滚动、斜杠拒绝、小数秒/多时区
//     （America/New_York naive/纯日期/allDay/now）/宿主 TZ 无关；update/cancel 同样严格；超大有限 now → NOW_INVALID；
//   · B3：pending 记录超过 TTL（30s）→ 收敛 unknown/OPERATION_EXPIRED，不重试/不重复写；未过期才 OPERATION_PENDING
//     retryable:true；create/update/cancel/getCalendarOperation 全路径覆盖；同 opId 新 key → OPERATION_CONFLICT；
//   · update：正确 expectedVersion 原 ID 保持、version+1；错误 expectedVersion 409 且不改数据；只改 title 的过期日程允许；
//     全天切换与提醒最终态校验（normalize 后再过 timeContract）；
//   · cancel：软删后 scheduleEventState.state=deleted、同 id get 404、再删 404；错误版本 409；同 key 重放不重复删/不重复 +1；
//   · owner 隔离：其他 actor 的 id 不得读写/取消/查账本；同幂等键按 actor 独立；
//   · findCalendarTargets：返回全部候选、不自动猜第一条、无副作用、排序/大小写/空查询/删除后不可见；
//   · executeCalendarActions：部分成功（前者保留、后者失败）、只重试失败项不重复前者（同 key 重放验证）、未知项、全失败、空批、
//     动作组合（update→cancel→stale update）、批级派生键、信封错误；
//   · Phase 1.5B（复审修订 B1）：token = SHA-256(canonical identity(内容+规范化显式项级 ownOperationId/ownKey))，无 occurrence；
//     身份完全相同的重复项（同内容同显式键/都无键）批预检整批拒绝 DUPLICATE_ITEM_IDENTITY（零业务写/零账本）；重复同内容动作须给不同项级键；
//     同顶层 key 重排全部 replay；部分失败后同 key 仅修失败项（成功项自动回放/失败项新 token 执行）；显式键与同内容隐式混用稳定；
//     显式项级键优先；仅顶层 operationId 模式重排稳定；跨 owner 隔离；
//   · UNKNOWN：写入抛错 / 写后抛错（实际已写）/ 回读抛错 / 回读不一致 / 账本未能记录成功（pending）→ UNKNOWN 不自动重试、
//     同 key 重试不重复写（注入 deps 验证 store 调用次数与行数）；账本不可用 → STORAGE_ERROR；getCalendarOperation 返回状态/结果；
//   · 旧库/手工建表无 version 列兼容：eventView 读 1；update/softDelete 不传 expectedVersion 保持旧行为；传 expectedVersion
//     不引用不存在的列（version_unavailable）。
//   · Phase 1.5B 时区持久化（migration 061）：time_zone 列（TEXT NOT NULL DEFAULT 'Asia/Shanghai'）自动应用/登记/旧库升级/
//     down 事务化（BEGIN…COMMIT，保留 060 触发器）/remigrate；create 落库 timeZone（缺省上海/显式 NY）；eventView/list/
//     occurrenceView 带 timeZone；update 未传 timeZone 沿用 current.timeZone（NY naive/allDay/reminders 按 NY 校验、不落成上海）；
//     显式同一时区允许并写回；显式不同时区必须同时提供 start/allDay 否则 TIMEZONE_CHANGE_REQUIRES_TIME；旧表无 time_zone
//     列兼容（默认时区走旧行为/显式非默认时区安全拒绝）。
// 隔离：STORE_DATA_DIR 指向 mkdtemp 临时目录（不碰仓库 data/ 与生产数据）；不启 HTTP、不联网、不调模型。
// 注意：本文件最后一条测试会临时 DROP 再恢复临时库上的 version 列（模拟手工旧表），所以必须保持在文件末尾。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'calendar-kernel-'));
const STORE_DIR = path.join(TMP, 'store');
const MIGRATIONS_DIR = path.join(ROOT, 'server', 'data', 'migrations');
const DOWN_PATH = path.join(MIGRATIONS_DIR, 'down', '059_schedule_event_version.down.sql');
const DOWN_PATH_061 = path.join(MIGRATIONS_DIR, 'down', '061_schedule_event_timezone.down.sql');

// 账号模式（owner 分区）下验证隔离；demo 模式（owner=NULL）的旧路径由现有 calendar-events 测试覆盖。
Object.assign(process.env, {
  STORE_BACKEND: 'sqlite',
  STORE_DATA_DIR: STORE_DIR,
  LEGACY_STORE_DIR: path.join(TMP, 'legacy'),
  TOMORROW_AUTHN_ENABLED: '1',
  TOMORROW_CANDIDATE_PIPELINE_ENABLED: '0',
  SCHEDULER_ENABLED: '0',
});
// sqlite.js / collect.js 在模块加载时用 process.cwd() 定位 migrations/fixtures；从任意目录执行测试都固定到仓库根。
if (process.cwd() !== ROOT) process.chdir(ROOT);
fs.mkdirSync(STORE_DIR, { recursive: true });

const kernel = await import('./calendarKernel.js');
const ledger = await import('./operationLedger.js');
const store = await import('../calendar/eventStore.js');
const contract = await import('../calendar/eventContract.js');
const timeContract = await import('../calendar/timeContract.js');
const { ensureSqlite } = await import('../../store/sqlite.js');
const { DatabaseSync } = process.getBuiltinModule('node:sqlite');

const {
  getCalendarItem, listCalendarItems, findCalendarTargets,
  ERROR_CODES, CALENDAR_ACTIONS, CALENDAR_OPERATION_KINDS, PENDING_TTL_MS,
} = kernel;

// 固定 now：2026-12-17 12:00:00 Asia/Shanghai = 2026-12-17T04:00:00Z。
const NOW = '2026-12-17T04:00:00.000Z';
const NOW_MS = Date.parse(NOW);
const at = (seconds) => new Date(Date.parse(NOW) + seconds * 1000).toISOString();
const atMs = (seconds) => NOW_MS + seconds * 1000;
const clockAt = (seconds) => () => atMs(seconds);
const clockFixed = (ms) => () => ms;
// 测试默认可信执行时钟 = NOW（Phase 1.5A：合法性与 TTL 只看 deps.clock；input.now 仅业务参考）。
// 所有 kernel 调用经下面的包装器自动注入默认 clock；需要自定义/推进时钟的测试显式传 deps.clock（优先于默认值）。
const defaultClock = () => NOW_MS;
function hasClockSpec(deps) {
  if (!deps || typeof deps !== 'object') return false;
  if (typeof deps.clock === 'function') return true;
  if (deps.clock && typeof deps.clock === 'object') return true;
  if (typeof deps.now === 'function') return true;
  return false;
}
function callWithDefaultClock(fn, input, depsOverride) {
  if (depsOverride !== undefined) {
    if (hasClockSpec(depsOverride)) return fn(input, depsOverride);
    return fn(input, { ...(depsOverride || {}), clock: defaultClock });
  }
  const embedded = input && typeof input === 'object' && input.deps !== undefined ? input.deps : undefined;
  if (embedded !== undefined) {
    if (hasClockSpec(embedded)) return fn(input);
    return fn(input, { ...(embedded || {}), clock: defaultClock });
  }
  return fn({ ...(input || {}), deps: { clock: defaultClock } });
}
const rawCreateCalendarItem = kernel.createCalendarItem;
const rawUpdateCalendarItem = kernel.updateCalendarItem;
const rawCancelCalendarItem = kernel.cancelCalendarItem;
const rawGetCalendarOperation = kernel.getCalendarOperation;
const rawExecuteCalendarActions = kernel.executeCalendarActions;
const rawReconcileCalendarOperation = kernel.reconcileCalendarOperation;
const createCalendarItem = (input, depsOverride) => callWithDefaultClock(rawCreateCalendarItem, input, depsOverride);
const updateCalendarItem = (input, depsOverride) => callWithDefaultClock(rawUpdateCalendarItem, input, depsOverride);
const cancelCalendarItem = (input, depsOverride) => callWithDefaultClock(rawCancelCalendarItem, input, depsOverride);
const getCalendarOperation = (input, depsOverride) => callWithDefaultClock(rawGetCalendarOperation, input, depsOverride);
const executeCalendarActions = (input, depsOverride) => callWithDefaultClock(rawExecuteCalendarActions, input, depsOverride);
const reconcileCalendarOperation = (input, depsOverride) => callWithDefaultClock(rawReconcileCalendarOperation, input, depsOverride);
const START = '2026-12-20T09:00:00+08:00';
const START_ISO = '2026-12-20T01:00:00.000Z';
const END = '2026-12-20T10:00:00+08:00';
const END_ISO = '2026-12-20T02:00:00.000Z';

// 先触发 ensureSqlite()：migrate() 自动应用 058/059；后续可直接查原始表核对落库事实。
ensureSqlite();

const db = () => ensureSqlite();
const rawRow = (id) => db().prepare('SELECT * FROM tomorrow_schedule_events WHERE id = ?').get(id);
const countAll = (actor) => db().prepare('SELECT COUNT(*) AS c FROM tomorrow_schedule_events WHERE owner_id IS ?').get(actor).c;
const countTitle = (actor, title) => db().prepare('SELECT COUNT(*) AS c FROM tomorrow_schedule_events WHERE owner_id IS ? AND title = ?').get(actor, title).c;
const ledgerRow = (opId) => db().prepare('SELECT * FROM tomorrow_operation_ledger WHERE id = ?').get(opId);
const ledgerCount = () => db().prepare('SELECT COUNT(*) AS c FROM tomorrow_operation_ledger').get().c;
const ledgerCountFor = (actor) => db().prepare('SELECT COUNT(*) AS c FROM tomorrow_operation_ledger WHERE owner_id = ?').get(actor).c;
const effectRow = (opId) => db().prepare('SELECT * FROM tomorrow_calendar_operation_effects WHERE operation_id = ?').get(opId);
const effectCount = () => db().prepare('SELECT COUNT(*) AS c FROM tomorrow_calendar_operation_effects').get().c;
// 某 owner 的 effect 数（effect 表无 owner 列：按 entity_id join schedule_events 的 owner_id；软删/物理删前均统计行）。
const effectCountFor = (actor) => db().prepare(`SELECT COUNT(*) AS c FROM tomorrow_calendar_operation_effects e
  JOIN tomorrow_schedule_events s ON s.id = e.entity_id WHERE s.owner_id = ?`).get(actor).c;
const verificationRow = (opId) => db().prepare('SELECT * FROM tomorrow_operation_verifications WHERE operation_id = ?').get(opId);
const verificationCount = () => db().prepare('SELECT COUNT(*) AS c FROM tomorrow_operation_verifications').get().c;
const verificationCountFor = (opId) => db().prepare('SELECT COUNT(*) AS c FROM tomorrow_operation_verifications WHERE operation_id = ?').get(opId).c;
// ===== Phase 1.5B（复审修订 B1）：批内稳定 token（测试侧独立实现，与 kernel 同口径）=====
// token = SHA-256(canonical JSON(identity)) 的 64 位 hex（**无 occurrence**）。
// identity 字段（含规范化显式项级键 ownOperationId/ownKey）：create {action,input,timeZone(effective),ownOperationId,ownKey}；
// update {action,id,patch,expectedVersion,timeZone(effective),ownOperationId,ownKey}；cancel {action,id,expectedVersion,ownOperationId,ownKey}。
// now/referenceNow/deps/pendingTtlMs 等非身份字段不进入 identity；身份完全相同的重复项由 kernel 批预检整批拒绝（DUPLICATE_ITEM_IDENTITY）。
function canonicalForToken(value) {
  if (value === null) return null;
  const type = typeof value;
  if (type === 'string' || type === 'boolean') return value;
  if (type === 'number') return Number.isFinite(value) ? value : null;
  if (type === 'bigint') return value.toString();
  if (Array.isArray(value)) return value.map((item) => (item === undefined ? null : canonicalForToken(item)));
  if (type === 'object') {
    if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.toISOString() : null;
    const out = {};
    for (const key of Object.keys(value).sort()) {
      const item = value[key];
      if (item === undefined || typeof item === 'function' || typeof item === 'symbol') continue;
      out[key] = canonicalForToken(item);
    }
    return out;
  }
  return null;
}
function hashTimeZoneForToken(timeZone) {
  if (timeZone === undefined || timeZone === null) return timeContract.DEFAULT_TIME_ZONE;
  if (typeof timeZone === 'string') return timeZone.trim() || timeContract.DEFAULT_TIME_ZONE;
  return timeZone;
}
function batchTokenIdentity(actionKind, rawAction, effectiveTimeZone) {
  const ownOperationId = typeof rawAction.operationId === 'string' && rawAction.operationId.trim().length > 0 ? rawAction.operationId : null;
  const ownKey = typeof rawAction.idempotencyKey === 'string' && rawAction.idempotencyKey.trim().length > 0 ? rawAction.idempotencyKey : null;
  const own = { ownOperationId, ownKey };
  if (actionKind === 'create') {
    return {
      action: 'create',
      input: rawAction.input === undefined ? null : rawAction.input,
      timeZone: hashTimeZoneForToken(effectiveTimeZone),
      ...own,
    };
  }
  if (actionKind === 'update') {
    return {
      action: 'update',
      id: rawAction.id === undefined ? null : rawAction.id,
      patch: rawAction.patch === undefined ? null : rawAction.patch,
      expectedVersion: rawAction.expectedVersion === undefined ? null : rawAction.expectedVersion,
      timeZone: hashTimeZoneForToken(effectiveTimeZone),
      ...own,
    };
  }
  return {
    action: 'cancel',
    id: rawAction.id === undefined ? null : rawAction.id,
    expectedVersion: rawAction.expectedVersion === undefined ? null : rawAction.expectedVersion,
    ...own,
  };
}
function batchTokensFor(actions, batchTimeZone) {
  return actions.map((rawAction) => {
    if (!rawAction || typeof rawAction !== 'object' || Array.isArray(rawAction)) return null;
    const rawKind = typeof rawAction.action === 'string' ? rawAction.action.trim().toLowerCase() : '';
    const actionKind = rawKind === 'delete' ? 'cancel' : rawKind;
    if (actionKind !== 'create' && actionKind !== 'update' && actionKind !== 'cancel') return null;
    const effectiveTz = rawAction.timeZone !== undefined ? rawAction.timeZone : batchTimeZone;
    const identity = batchTokenIdentity(actionKind, rawAction, effectiveTz);
    return createHash('sha256').update(JSON.stringify(canonicalForToken(identity))).digest('hex');
  });
}
const actorScopedBatchPrefixForTest = (actor, key) => 'op-' + createHash('sha256').update(String(actor) + '\u0000' + String(key)).digest('hex').slice(0, 32);
// 只传顶层 idempotencyKey 时：opId = actor-scoped 前缀 + ':' + token；itemKey = `${key}:${token}`。
const expectedBatchOpId = (actor, key, token) => actorScopedBatchPrefixForTest(actor, key) + ':' + token;
const expectedBatchItemKey = (key, token) => key + ':' + token;
const expectedTopOpBatchId = (topOpId, token) => String(topOpId) + ':' + token;

// 统一的写操作调用器：每个 tag 派生唯一 operationId / idempotencyKey（可被 extra 覆盖）。
const createItem = (actor, tag, input, extra = {}) => createCalendarItem({
  actor, operationId: 'op-' + tag, idempotencyKey: 'key-' + tag, input, now: NOW, ...extra,
});
const updateItem = (actor, tag, id, patch, expectedVersion, extra = {}) => updateCalendarItem({
  actor, operationId: 'op-' + tag, idempotencyKey: 'key-' + tag, id, patch, expectedVersion, now: NOW, ...extra,
});
const cancelItem = (actor, tag, id, expectedVersion, extra = {}) => cancelCalendarItem({
  actor, operationId: 'op-' + tag, idempotencyKey: 'key-' + tag, id, expectedVersion, now: NOW, ...extra,
});

const FAILURE_KEYS = ['code', 'message', 'ok', 'retryable', 'status'];
function assertFailure(res, code, status) {
  assert.ok(res && typeof res === 'object', '失败返回必须是对象');
  assert.equal(res.ok, false, '应失败但返回 ok=true：' + JSON.stringify(res && res.receipt));
  assert.equal(res.code, code, '错误码不符：' + JSON.stringify(res));
  if (status !== undefined) assert.equal(res.status, status, 'status 不符：' + JSON.stringify(res));
  assert.equal(typeof res.message, 'string');
  assert.ok(res.message.length > 0, 'message 必须非空');
  assert.equal(typeof res.retryable, 'boolean');
  assert.deepEqual(Object.keys(res).sort(), FAILURE_KEYS, '单条失败返回形状必须固定为 5 键');
  return res;
}
function assertSuccessKeys(res, keys) {
  assert.equal(res.ok, true, '应成功：' + JSON.stringify(res));
  assert.deepEqual(Object.keys(res).sort(), [...keys].sort());
}

test.after(() => {
  try { globalThis.__todaySqlite?.close?.(); } catch { /* ignore */ }
  delete globalThis.__todaySqlite;
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* ignore */ }
});

// ==================== 0. migration 059 / down ====================

test('迁移 059：version 列（INTEGER NOT NULL DEFAULT 1）自动应用并登记；旧库 053+057 升级后旧行 version=1；down 在 down/ 且可回滚', () => {
  const live = db();
  const cols = live.prepare("SELECT name, type, \"notnull\", dflt_value FROM pragma_table_info('tomorrow_schedule_events')").all();
  const version = cols.find((c) => c.name === 'version');
  assert.ok(version, 'tomorrow_schedule_events 缺 version 列');
  assert.equal(String(version.type).toUpperCase(), 'INTEGER');
  assert.equal(Number(version.notnull), 1, 'version 必须 NOT NULL');
  assert.equal(String(version.dflt_value), '1', 'version 默认值必须为 1');

  const files = fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
  assert.ok(files.includes('059_schedule_event_version.sql'));
  const versions = live.prepare('SELECT version FROM schema_migrations ORDER BY version').all().map((r) => r.version);
  assert.ok(versions.includes('059_schedule_event_version.sql'), '059 必须记入 schema_migrations');
  assert.equal(versions.length, files.length, '所有迁移文件（含 059）均已登记');

  // down 必须放 down/ 子目录（根目录 *.sql 会被 migrate 当正向迁移执行）。
  assert.ok(fs.existsSync(DOWN_PATH), '缺 down 文件');
  assert.ok(!fs.existsSync(path.join(MIGRATIONS_DIR, '059_schedule_event_version.down.sql')), 'down 不能放迁移根目录');
  const downSql = fs.readFileSync(DOWN_PATH, 'utf8');
  assert.match(downSql, /DELETE FROM schema_migrations WHERE version = '059_schedule_event_version\.sql'/);

  // 旧库（只应用 053+057 的手工临时库）→ 059 只加列：旧行保留且 version 默认 1 → down 删列并清登记（行保留）。
  const scratch = new DatabaseSync(':memory:');
  try {
    scratch.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, '053_schedule_events.sql'), 'utf8'));
    scratch.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, '057_schedule_events_source.sql'), 'utf8'));
    scratch.prepare('INSERT INTO tomorrow_schedule_events(id, title, start_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run('legacy-1', '旧库已有日程', START_ISO, NOW, NOW);
    scratch.exec('CREATE TABLE schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL)');
    scratch.prepare('INSERT INTO schema_migrations(version, applied_at) VALUES (?, ?)').run('059_schedule_event_version.sql', NOW);
    scratch.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, '059_schedule_event_version.sql'), 'utf8'));
    const oldRow = scratch.prepare('SELECT * FROM tomorrow_schedule_events WHERE id = ?').get('legacy-1');
    assert.equal(oldRow.title, '旧库已有日程');
    assert.equal(oldRow.version, 1, '旧行升级后 version 默认 1');

    scratch.exec(downSql);
    const afterCols = scratch.prepare("SELECT name FROM pragma_table_info('tomorrow_schedule_events')").all().map((c) => c.name);
    assert.ok(!afterCols.includes('version'), 'down 后 version 列应移除');
    assert.equal(scratch.prepare('SELECT COUNT(*) AS c FROM tomorrow_schedule_events').get().c, 1, 'down 不得丢日程行');
    assert.equal(scratch.prepare("SELECT COUNT(*) AS c FROM schema_migrations WHERE version = '059_schedule_event_version.sql'").get().c, 0, 'down 必须清迁移登记');
  } finally {
    scratch.close();
  }
});

test('迁移 061：time_zone 列（TEXT NOT NULL DEFAULT Asia/Shanghai）自动应用并登记；旧库 053+057+059+060 升级旧行取默认；down 事务化删列+清登记且保留 060 触发器；可 remigrate', () => {
  const live = db();
  const cols = live.prepare("SELECT name, type, \"notnull\", dflt_value FROM pragma_table_info('tomorrow_schedule_events')").all();
  const timeZone = cols.find((c) => c.name === 'time_zone');
  assert.ok(timeZone, 'tomorrow_schedule_events 缺 time_zone 列');
  assert.equal(String(timeZone.type).toUpperCase(), 'TEXT');
  assert.equal(Number(timeZone.notnull), 1, 'time_zone 必须 NOT NULL');
  assert.ok(String(timeZone.dflt_value).includes('Asia/Shanghai'), 'time_zone 默认值必须为 Asia/Shanghai，实际 ' + String(timeZone.dflt_value));

  const files = fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
  assert.ok(files.includes('061_schedule_event_timezone.sql'));
  const versions = live.prepare('SELECT version FROM schema_migrations ORDER BY version').all().map((r) => r.version);
  assert.ok(versions.includes('061_schedule_event_timezone.sql'), '061 必须记入 schema_migrations');
  assert.equal(versions.length, files.length, '所有迁移文件（含 061）均已登记');

  // down 必须放 down/ 子目录；整段 BEGIN…COMMIT；只 DROP time_zone 列 + 清 061 登记，不删 060 触发器/表。
  assert.ok(fs.existsSync(DOWN_PATH_061), '缺 061 down 文件');
  assert.ok(!fs.existsSync(path.join(MIGRATIONS_DIR, '061_schedule_event_timezone.down.sql')), '061 down 不能放迁移根目录');
  const downSql = fs.readFileSync(DOWN_PATH_061, 'utf8');
  const downBody = downSql.replace(/--[^\n]*/g, '').trim();
  assert.match(downBody, /^BEGIN;/, 'down 必须以 BEGIN; 开始');
  assert.match(downBody, /COMMIT;$/, 'down 必须以 COMMIT; 结束');
  assert.match(downBody, /ALTER TABLE tomorrow_schedule_events DROP COLUMN time_zone;/);
  assert.match(downBody, /DELETE FROM schema_migrations WHERE version = '061_schedule_event_timezone\.sql';/);
  assert.ok(!/DROP\s+(?:TRIGGER|TABLE|INDEX)/i.test(downBody), '061 down 不得删除 060 的触发器/表/索引');
  assert.ok(!/DROP COLUMN (?:version|operation_id|operation_action)/.test(downBody), '061 down 只删 time_zone 列');

  // 旧库（只应用 053+057+059+060，无 time_zone）写入旧行 → 061 升级 → 旧行取默认；down 保留行/触发器；remigrate 可回填。
  const scratch = new DatabaseSync(':memory:');
  try {
    const before061 = ['053_schedule_events.sql', '057_schedule_events_source.sql', '059_schedule_event_version.sql', '060_operation_effects.sql'];
    for (const file of before061) scratch.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8'));
    scratch.exec('CREATE TABLE schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL)');
    for (const file of before061) scratch.prepare('INSERT INTO schema_migrations(version, applied_at) VALUES (?, ?)').run(file, NOW);
    scratch.prepare('INSERT INTO tomorrow_schedule_events(id, title, start_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run('legacy-tz-1', '旧库已有日程', START_ISO, NOW, NOW);
    const beforeCols = scratch.prepare("SELECT name FROM pragma_table_info('tomorrow_schedule_events')").all().map((c) => c.name);
    assert.ok(!beforeCols.includes('time_zone'), '测试前提：旧库无 time_zone 列');
    assert.equal(scratch.prepare("SELECT COUNT(*) AS c FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'tomorrow_schedule_events'").get().c, 2, '测试前提：060 两个触发器已存在');

    scratch.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, '061_schedule_event_timezone.sql'), 'utf8'));
    scratch.prepare('INSERT INTO schema_migrations(version, applied_at) VALUES (?, ?)').run('061_schedule_event_timezone.sql', NOW);
    const oldRow = scratch.prepare('SELECT * FROM tomorrow_schedule_events WHERE id = ?').get('legacy-tz-1');
    assert.equal(oldRow.title, '旧库已有日程');
    assert.equal(oldRow.time_zone, 'Asia/Shanghai', '旧行升级后 time_zone 默认 Asia/Shanghai');
    assert.equal(oldRow.version, 1, '旧行 version 仍为 1（059 不受影响）');

    // down：事务化删列 + 清 061 登记；日程行、059/060 列/表/触发器全部保留。
    scratch.exec(downSql);
    const afterCols = scratch.prepare("SELECT name FROM pragma_table_info('tomorrow_schedule_events')").all().map((c) => c.name);
    assert.ok(!afterCols.includes('time_zone'), 'down 后 time_zone 列应移除');
    assert.ok(afterCols.includes('version') && afterCols.includes('operation_id') && afterCols.includes('operation_action'), 'down 不得动 059/060 列');
    assert.equal(scratch.prepare('SELECT COUNT(*) AS c FROM tomorrow_schedule_events').get().c, 1, 'down 不得丢日程行');
    assert.equal(scratch.prepare("SELECT COUNT(*) AS c FROM schema_migrations WHERE version = '061_schedule_event_timezone.sql'").get().c, 0, 'down 必须清 061 登记');
    assert.equal(scratch.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c, before061.length, '只清 061，其余迁移登记保留');
    assert.equal(scratch.prepare("SELECT COUNT(*) AS c FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'tomorrow_schedule_events'").get().c, 2, '060 触发器不依赖 time_zone，down 后原样保留');
    assert.equal(scratch.prepare("SELECT COUNT(*) AS c FROM sqlite_master WHERE type = 'table' AND name = 'tomorrow_calendar_operation_effects'").get().c, 1, '060 effect 表保留');
    assert.equal(scratch.prepare('SELECT title FROM tomorrow_schedule_events WHERE id = ?').get('legacy-tz-1').title, '旧库已有日程');

    // remigrate：再次应用 061（先删登记再执行迁移，模拟迁移器重放）→ 列回来、旧行回填默认、可再登记。
    scratch.prepare("DELETE FROM schema_migrations WHERE version = '061_schedule_event_timezone.sql'").run();
    scratch.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, '061_schedule_event_timezone.sql'), 'utf8'));
    scratch.prepare('INSERT INTO schema_migrations(version, applied_at) VALUES (?, ?)').run('061_schedule_event_timezone.sql', NOW);
    assert.equal(scratch.prepare('SELECT time_zone FROM tomorrow_schedule_events WHERE id = ?').get('legacy-tz-1').time_zone, 'Asia/Shanghai', 'remigrate 后旧行回填默认时区');
    assert.equal(scratch.prepare("SELECT COUNT(*) AS c FROM schema_migrations WHERE version = '061_schedule_event_timezone.sql'").get().c, 1);

    // 原子性：down 的 DDL+DELETE 在同一事务内，ROLLBACK 后列与登记完整保留（失败可恢复/重跑）。
    scratch.exec('BEGIN; ALTER TABLE tomorrow_schedule_events DROP COLUMN time_zone; DELETE FROM schema_migrations WHERE version = \'061_schedule_event_timezone.sql\'; ROLLBACK;');
    const rolledBackCols = scratch.prepare("SELECT name FROM pragma_table_info('tomorrow_schedule_events')").all().map((c) => c.name);
    assert.ok(rolledBackCols.includes('time_zone'), 'ROLLBACK 后 time_zone 列仍在（DDL 可事务化）');
    assert.equal(scratch.prepare("SELECT COUNT(*) AS c FROM schema_migrations WHERE version = '061_schedule_event_timezone.sql'").get().c, 1, 'ROLLBACK 后 061 登记仍保留');
  } finally {
    scratch.close();
  }
});

// ==================== 1. eventStore 乐观锁（直接调用，不经 kernel） ====================

test('eventStore 乐观锁：eventView 读 version（缺列回退 1）；不传 expectedVersion 保持旧行为且版本 +1；传则比对、冲突不写、成功 +1；软删同理', () => {
  const actor = 'store-version-owner';
  // eventView 回退：手工行无 version 列 → 1；有值则原样。
  const bare = contract.eventView({ id: 'legacy-x', title: '旧行', start_at: START_ISO, reminders_json: '[]' });
  assert.equal(bare.version, 1);
  assert.equal(contract.eventView({ ...{ id: 'x', title: 't', start_at: START_ISO, reminders_json: '[]' }, version: 7 }).version, 7);
  assert.equal(contract.eventView({ id: 'y', title: 't', start_at: START_ISO, reminders_json: '[]', version: 0 }).version, 1);

  // insert：version=1。
  const ev = store.insertScheduleEvent(actor, { title: '旧式日程', start: START_ISO, end: null, allDay: false, reminders: [] }, { now: NOW });
  assert.equal(ev.version, 1);
  assert.equal(rawRow(ev.id).version, 1);

  // 不传 expectedVersion：旧调用方语义不变（无冲突校验，照常成功）；有 version 列时成功写入仍 +1（旧写不绕过 CAS）。
  const legacyUpdate = store.updateScheduleEvent(actor, ev.id, { title: '旧式改' }, { now: at(1) });
  assert.equal(legacyUpdate.ok, true);
  assert.equal(legacyUpdate.changed, true);
  assert.equal(legacyUpdate.event.title, '旧式改');
  assert.equal(legacyUpdate.event.version, 2);
  assert.equal(legacyUpdate.event.updatedAt, at(1));
  assert.equal(rawRow(ev.id).version, 2);

  // 传正确 expectedVersion：成功 version+1。
  const casUpdate = store.updateScheduleEvent(actor, ev.id, { title: '带版本改', reminders: [15] }, { now: at(2), expectedVersion: 2 });
  assert.equal(casUpdate.ok, true);
  assert.equal(casUpdate.changed, true);
  assert.equal(casUpdate.event.version, 3);
  assert.equal(casUpdate.version, 3);
  assert.equal(casUpdate.event.title, '带版本改');
  assert.deepEqual(casUpdate.event.reminders, [15]);
  assert.equal(rawRow(ev.id).version, 3);

  // 错误 expectedVersion：version_conflict 且不改数据（标题/版本/updatedAt 均不动）。
  const before = rawRow(ev.id);
  const conflict = store.updateScheduleEvent(actor, ev.id, { title: '覆盖' }, { now: at(3), expectedVersion: 2 });
  assert.deepEqual(conflict, { ok: false, code: 'version_conflict', currentVersion: 3 });
  const afterConflict = rawRow(ev.id);
  assert.equal(afterConflict.title, '带版本改');
  assert.equal(afterConflict.version, 3);
  assert.equal(afterConflict.updated_at, before.updated_at);
  assert.equal(afterConflict.reminders_json, before.reminders_json);

  // 不存在的 id → not_found；已删 → not_found。
  assert.equal(store.updateScheduleEvent(actor, 'cal-nope', { title: 'x' }, { expectedVersion: 1 }).code, 'not_found');

  // 软删：错误 expectedVersion 不写；正确则 version+1 且 state=deleted。
  const delConflict = store.softDeleteScheduleEvent(actor, ev.id, { now: at(4), expectedVersion: 2 });
  assert.deepEqual(delConflict, { ok: false, code: 'version_conflict', currentVersion: 3 });
  assert.equal(store.scheduleEventState(actor, ev.id).state, 'active');
  assert.equal(rawRow(ev.id).version, 3);

  const del = store.softDeleteScheduleEvent(actor, ev.id, { now: at(5), expectedVersion: 3 });
  assert.equal(del.ok, true);
  assert.equal(del.removed, true);
  assert.equal(del.id, ev.id);
  assert.equal(del.version, 4);
  const state = store.scheduleEventState(actor, ev.id);
  assert.equal(state.state, 'deleted');
  assert.equal(state.event.version, 4);
  assert.equal(state.event.title, '带版本改');
  assert.equal(state.deletedAt, at(5));
  assert.equal(store.getScheduleEvent(actor, ev.id), null);
  // 重复删除 → not_found；删后更新 → not_found。
  assert.equal(store.softDeleteScheduleEvent(actor, ev.id, { expectedVersion: 4 }).code, 'not_found');
  assert.equal(store.updateScheduleEvent(actor, ev.id, { title: 'x' }, { expectedVersion: 4 }).code, 'not_found');
});

// ==================== 2. create：成功回读 / 重放 / 冲突 ====================

test('create：成功写后回读版本 1（reminders 对象归一为数字数组）；同 key 重放只产生一条 replay=true（start 过期也原样重放）；同 key 不同参数 409', () => {
  const actor = 'kernel-create-owner';
  const input = {
    title: '  周会  ', start: START, end: END,
    reminders: [{ minutesBefore: 15 }, 0],
    location: ' 3 楼会议室 ',
  };
  const created = createItem(actor, 't2-create', input);
  assertSuccessKeys(created, ['ok', 'status', 'receipt', 'event', 'replay']);
  assert.equal(created.status, 'succeeded');
  assert.equal(created.replay, false);

  const { receipt, event } = created;
  assert.match(event.id, /^cal-/);
  assert.equal(receipt.operationId, 'op-t2-create');
  assert.equal(receipt.action, CALENDAR_ACTIONS.CREATE);
  assert.equal(receipt.entityId, event.id);
  assert.equal(receipt.version, 1);
  assert.equal(receipt.state, 'succeeded');
  assert.equal(receipt.at, NOW);
  assert.equal(receipt.title, '周会');
  assert.equal(receipt.start, START_ISO);
  assert.equal(receipt.end, END_ISO);
  assert.equal(receipt.allDay, false);
  assert.deepEqual(receipt.reminders, [0, 15]);

  // 写后回读事实：event / 原始行 / scheduleEventState 三处版本均为 1，字段落库正确。
  assert.equal(event.version, 1);
  assert.equal(event.title, '周会');
  assert.equal(event.start, START_ISO);
  assert.equal(event.end, END_ISO);
  assert.equal(event.allDay, false);
  assert.equal(event.location, '3 楼会议室');
  assert.deepEqual(event.reminders, [0, 15]);
  assert.equal(event.createdAt, NOW);
  assert.equal(event.updatedAt, NOW);
  const row = rawRow(event.id);
  assert.equal(row.version, 1);
  assert.equal(row.owner_id, actor);
  assert.equal(row.title, '周会');
  assert.equal(row.start_at, START_ISO);
  assert.equal(row.reminders_json, '[0,15]');
  assert.equal(store.scheduleEventState(actor, event.id).state, 'active');
  assert.equal(store.scheduleEventState(actor, event.id).event.version, 1);

  // get / list 读回。
  const got = getCalendarItem({ actor, id: event.id });
  assertSuccessKeys(got, ['ok', 'status', 'event']);
  assert.equal(got.status, 'ok');
  assert.deepEqual(got.event, event);
  const listed = listCalendarItems({ actor });
  assertSuccessKeys(listed, ['ok', 'status', 'items', 'total']);
  assert.equal(listed.total, 1);
  assert.deepEqual(listed.items, [event]);

  // 账本记录：succeeded，result 存完整成功响应，可回读 receipt。
  const op = getCalendarOperation({ actor, operationId: 'op-t2-create' });
  assert.equal(op.ok, true);
  assert.equal(op.status, 'succeeded');
  assert.equal(op.operationId, 'op-t2-create');
  assert.deepEqual(op.receipt, receipt);
  assert.equal(op.result.ok, true);
  assert.equal(op.result.replay, false);
  assert.equal(op.record.status, 'succeeded');
  assert.equal(op.record.kind, CALENDAR_OPERATION_KINDS.create);
  assert.equal(op.record.idempotencyKey, 'key-t2-create');
  assert.equal(op.record.ownerId, actor);
  assert.equal(op.record.attempts, 1);
  assert.equal(op.record.createdAt, NOW);
  assert.equal(op.record.updatedAt, NOW);
  assert.match(op.record.requestHash, /^[0-9a-f]{64}$/);
  assert.equal(ledgerRow('op-t2-create').status, 'succeeded');
  // 不存在的 operation / 缺参 → 404 / 400（固定 5 键失败形状）。
  assertFailure(getCalendarOperation({ actor, operationId: 'op-t2-does-not-exist' }), 'NOT_FOUND', 404);
  assertFailure(getCalendarOperation({ actor }), 'INVALID_INPUT', 400);
  assertFailure(getCalendarOperation({ operationId: 'op-t2-create' }), 'INVALID_INPUT', 400);

  // 重放：相同 key/op/参数再次调用 —— 即使 now 已晚于 start（原本会 TIME_IN_PAST）也直接返回原结果；账本零写、事件零新增。
  const replay = createItem(actor, 't2-create', input, { now: '2026-12-21T00:00:00.000Z' });
  assertSuccessKeys(replay, ['ok', 'status', 'receipt', 'event', 'replay']);
  assert.equal(replay.replay, true);
  assert.equal(replay.status, 'succeeded');
  assert.deepEqual(replay.receipt, receipt);
  assert.deepEqual(replay.event, event);
  assert.equal(countAll(actor), 1);
  assert.equal(countTitle(actor, '周会'), 1);
  assert.equal(ledgerRow('op-t2-create').attempts, 1);
  assert.equal(ledgerRow('op-t2-create').updated_at, NOW);

  // 同 key 不同参数（同 opId）：409 IDEMPOTENCY_CONFLICT，不新增、不改原事件。
  const changed = createItem(actor, 't2-create', { ...input, title: '周会（改名）' });
  assertFailure(changed, 'IDEMPOTENCY_CONFLICT', 409);
  assert.equal(changed.retryable, false);
  assert.equal(countAll(actor), 1);
  assert.equal(rawRow(event.id).title, '周会');
  // 同 key 不同 opId：同样 IDEMPOTENCY_CONFLICT。
  const otherOp = createCalendarItem({ actor, operationId: 'op-t2-create-other', idempotencyKey: 'key-t2-create', input, now: NOW });
  assertFailure(otherOp, 'IDEMPOTENCY_CONFLICT', 409);
  assert.equal(countAll(actor), 1);
  // 同 opId 不同 key：OPERATION_CONFLICT，不新增。
  const otherKey = createCalendarItem({ actor, operationId: 'op-t2-create', idempotencyKey: 'key-t2-create-other', input, now: NOW });
  assertFailure(otherKey, 'OPERATION_CONFLICT', 409);
  assert.equal(countAll(actor), 1);
  assert.equal(db().prepare('SELECT COUNT(*) AS c FROM tomorrow_operation_ledger WHERE owner_id = ?').get(actor).c, 1, '冲突不产生新账本行');
});

// ==================== 3. 校验失败：不写库、错误码透传、失败入账可重放 ====================

test('校验失败不写库：TIME_MISSING / TIME_IN_PAST / ALL_DAY_REMINDER_BEFORE_DAY_START / END_BEFORE_START / ALL_DAY_TIME_INVALID / REMINDER_* / REMINDER_FIRE_TIME_PAST 等透传；失败入账 failed 且同 key 重放原失败', () => {
  const actor = 'kernel-validate-owner';
  const cases = [
    ['missing', { title: '缺时间' }, 'TIME_MISSING'],
    ['blank', { title: '空白时间', start: '   ' }, 'TIME_MISSING'],
    ['missing-alias', { title: '缺时间2', startAt: undefined }, 'TIME_MISSING'],
    ['past', { title: '过去', start: '2026-12-16T09:00:00+08:00' }, 'TIME_IN_PAST'],
    ['past-local', { title: '过去本地', start: '2026-12-17T11:59' }, 'TIME_IN_PAST'],
    // start === now 已按新版 timeContract 契约拒绝（严格未来；无提醒也拒绝，先于 fireAt 判定）。
    ['start-equal-now', { title: '等于现在', start: '2026-12-17T12:00:00+08:00' }, 'TIME_IN_PAST'],
    ['start-equal-now-reminder', { title: '等于现在带提醒', start: '2026-12-17T12:00:00+08:00', reminders: [0] }, 'TIME_IN_PAST'],
    ['end-before', { title: '逆序', start: START, end: '2026-12-20T08:00:00+08:00' }, 'END_BEFORE_START'],
    ['allday-reminder', { title: '全天提前', start: '2026-12-20', allDay: true, reminders: [10] }, 'ALL_DAY_REMINDER_BEFORE_DAY_START'],
    ['allday-reminder-object', { title: '全天提前对象', start: '2026-12-20', allDay: true, reminders: [{ minutesBefore: 5 }] }, 'ALL_DAY_REMINDER_BEFORE_DAY_START'],
    ['allday-midnight', { title: '全天非零点', start: '2026-12-20T09:00', allDay: true }, 'ALL_DAY_TIME_INVALID'],
    // reminders 上限/范围与 timeContract 新码对齐：>5 → TOO_MANY；<0 或 >10080 → OUT_OF_RANGE；非整数 → INVALID。
    ['negative-reminder', { title: '负提醒', start: START, reminders: [-5] }, 'REMINDER_OUT_OF_RANGE'],
    ['object-negative-reminder', { title: '对象负提醒', start: START, reminders: [{ minutesBefore: -1 }] }, 'REMINDER_OUT_OF_RANGE'],
    ['fractional-reminder', { title: '小数提醒', start: START, reminders: [1.5] }, 'REMINDER_INVALID'],
    ['over-max-reminder', { title: '超上限提醒', start: START, reminders: [10081] }, 'REMINDER_OUT_OF_RANGE'],
    ['too-many-reminders', { title: '太多提醒', start: START, reminders: [0, 1, 2, 3, 4, 5] }, 'REMINDER_TOO_MANY'],
    ['bad-start', { title: '坏时间', start: '明天早上九点' }, 'TIME_INVALID'],
    ['unknown-field', { title: '多字段', start: START, color: 'red' }, 'INVALID_INPUT'],
    ['bad-title', { title: '   ', start: START }, 'INVALID_INPUT'],
    ['bad-reminders-type', { title: '提醒类型', start: START, reminders: '10' }, 'REMINDER_INVALID'],
    // B1：create 的每个 fireAt 必须 > now（fireAt <= now 含等于 → REMINDER_FIRE_TIME_PAST）。
    // now=04:00Z；start=12:10+08=04:10Z；[60]→03:10Z、[10]→04:00Z（等于）、[9,10]→[9]04:01Z ok 但 [10] 已过。
    ['fire-past', { title: '提醒已过', start: '2026-12-17T12:10:00+08:00', reminders: [60] }, 'REMINDER_FIRE_TIME_PAST'],
    ['fire-equal-now', { title: '提醒等于现在', start: '2026-12-17T12:10:00+08:00', reminders: [10] }, 'REMINDER_FIRE_TIME_PAST'],
    ['fire-multi-mixed', { title: '多提醒其一已过', start: '2026-12-17T12:10:00+08:00', reminders: [9, 10] }, 'REMINDER_FIRE_TIME_PAST'],
  ];
  for (const [tag, input, code] of cases) {
    const res = createItem(actor, 't3-' + tag, input);
    assertFailure(res, code, 400);
    assert.equal(res.retryable, false);
    // 失败也入账：getCalendarOperation 返回 failed + 原失败结果。
    const op = getCalendarOperation({ actor, operationId: 'op-t3-' + tag });
    assert.equal(op.ok, true);
    assert.equal(op.status, 'failed');
    assert.equal(op.receipt, null);
    assert.equal(op.result.code, code);
    assert.equal(op.record.status, 'failed');
    assert.equal(op.record.errorCode, code);
    assert.equal(op.record.kind, CALENDAR_OPERATION_KINDS.create);
  }
  // 一条日程都没写（连软删行也没有）；list 为空。
  assert.equal(countAll(actor), 0, '校验失败不得写 tomorrow_schedule_events');
  assert.equal(listCalendarItems({ actor }).total, 0);

  // 失败结果重放：同 key 同参数再调 → 返回原失败（不新增账本、不写库）。
  const before = ledgerRow('op-t3-missing');
  const replayFail = createItem(actor, 't3-missing', { title: '缺时间' });
  assertFailure(replayFail, 'TIME_MISSING', 400);
  assert.equal(countAll(actor), 0);
  const after = ledgerRow('op-t3-missing');
  assert.equal(after.attempts, before.attempts);
  assert.equal(after.updated_at, before.updated_at);
  // 同 key 换成合法参数 → 409 IDEMPOTENCY_CONFLICT（不会偷偷把失败键改写成成功）。
  assertFailure(createItem(actor, 't3-missing', { title: '改好了', start: START }), 'IDEMPOTENCY_CONFLICT', 409);
  assert.equal(countAll(actor), 0);

  // 正例：全天 + 0 分钟提醒允许（start 12-19T16:00Z > now，fireAt=start > now）；
  // 重复提醒经 normalizeReminders 幂等去重后按最终态校验；reminders {minutesBefore} 归一。
  const allDay = createItem(actor, 't3-allday-ok', { title: '全天可提醒', start: '2026-12-20', allDay: true, reminders: [0] });
  assert.equal(allDay.ok, true);
  assert.equal(allDay.event.allDay, true);
  assert.equal(allDay.event.start, '2026-12-19T16:00:00.000Z');
  assert.deepEqual(allDay.event.reminders, [0]);
  assert.equal(allDay.event.version, 1);
  const dedup = createItem(actor, 't3-dedup', { title: '去重', start: START, reminders: [10, 10, 0] });
  assert.equal(dedup.ok, true);
  assert.deepEqual(dedup.event.reminders, [0, 10], '最终落库 reminders 为归一后的数字数组');
  assert.equal(rawRow(dedup.event.id).reminders_json, '[0,10]');
  // 新建显式 end:null 等价于不设结束时间（归一前宽容剥离；最终落库 end=null）。
  const noEnd = createItem(actor, 't3-end-null', { title: '无结束时间', start: START, end: null });
  assert.equal(noEnd.ok, true);
  assert.equal(noEnd.event.end, null);
  assert.equal(rawRow(noEnd.event.id).end_at, null);
  assert.equal(noEnd.event.version, 1);
  assert.equal(countAll(actor), 3);
});

// ==================== 4. update：版本 CAS / 字段生效 / 时间契约最终态 ====================

test('update：正确 expectedVersion 原 ID 保持且 version+1；错误版本 409 不改数据；重放不再 +1；过期日程只改 title 允许；全天切换按最终提醒校验', () => {
  const actor = 'kernel-update-owner';
  const base = createItem(actor, 't4-create', { title: '待改日程', start: START, end: END, reminders: [10] });
  assert.equal(base.ok, true);
  const id = base.receipt.entityId;
  assert.equal(base.event.version, 1);

  // 正确版本：title / end / reminders（对象归一）生效，原 ID 保持，version 1→2。
  const updated = updateItem(actor, 't4-upd1', id, { title: ' 已改日程 ', end: '2026-12-20T10:30:00+08:00', reminders: [{ minutesBefore: 30 }, 5] }, 1);
  assertSuccessKeys(updated, ['ok', 'status', 'receipt', 'event', 'replay']);
  assert.equal(updated.status, 'succeeded');
  assert.equal(updated.replay, false);
  assert.equal(updated.receipt.operationId, 'op-t4-upd1');
  assert.equal(updated.receipt.action, CALENDAR_ACTIONS.UPDATE);
  assert.equal(updated.receipt.entityId, id);
  assert.equal(updated.receipt.version, 2);
  assert.equal(updated.receipt.state, 'succeeded');
  assert.equal(updated.receipt.at, NOW);
  assert.deepEqual(updated.receipt.changedFields, ['title', 'end', 'reminders']);
  assert.equal(updated.event.id, id, '原 ID 保持不变');
  assert.equal(updated.event.version, 2);
  assert.equal(updated.event.title, '已改日程');
  assert.equal(updated.event.start, START_ISO);
  assert.equal(updated.event.end, '2026-12-20T02:30:00.000Z');
  assert.deepEqual(updated.event.reminders, [5, 30]);
  assert.equal(updated.event.createdAt, NOW);
  assert.equal(updated.event.updatedAt, NOW);
  assert.equal(rawRow(id).version, 2);
  assert.equal(rawRow(id).reminders_json, '[5,30]');
  assert.equal(countAll(actor), 1, 'update 不新增行');
  assert.deepEqual(getCalendarItem({ actor, id }).event, updated.event);
  assert.equal(listCalendarItems({ actor }).total, 1);

  // 同 key 重放：原结果、不再 +1（即使 expectedVersion 已陈旧）。
  const replay = updateItem(actor, 't4-upd1', id, { title: ' 已改日程 ', end: '2026-12-20T10:30:00+08:00', reminders: [{ minutesBefore: 30 }, 5] }, 1, { now: at(60) });
  assert.equal(replay.ok, true);
  assert.equal(replay.replay, true);
  assert.equal(replay.receipt.version, 2);
  assert.deepEqual(replay.event, updated.event);
  assert.equal(rawRow(id).version, 2);
  assert.equal(rawRow(id).updated_at, NOW);

  // 错误 expectedVersion（陈旧 1）：409 VERSION_CONFLICT，数据/版本/updatedAt 全不动；失败入账 failed。
  const snapshot = rawRow(id);
  const stale = updateItem(actor, 't4-stale', id, { title: '陈旧覆盖' }, 1, { now: at(5) });
  assertFailure(stale, 'VERSION_CONFLICT', 409);
  assert.equal(stale.retryable, false);
  const afterStale = rawRow(id);
  assert.equal(afterStale.title, '已改日程');
  assert.equal(afterStale.version, 2);
  assert.equal(afterStale.updated_at, snapshot.updated_at);
  assert.deepEqual(afterStale, snapshot);
  const staleOp = getCalendarOperation({ actor, operationId: 'op-t4-stale' });
  assert.equal(staleOp.status, 'failed');
  assert.equal(staleOp.result.code, 'VERSION_CONFLICT');

  // 时间校验：start 改成过去 → TIME_IN_PAST 且不改数据；end 早于最终 start → END_BEFORE_START。
  assertFailure(updateItem(actor, 't4-past', id, { start: '2026-12-16T09:00:00+08:00', end: '2026-12-16T10:00:00+08:00' }, 2, { now: at(6) }), 'TIME_IN_PAST', 400);
  assertFailure(updateItem(actor, 't4-end', id, { end: '2026-12-20T08:00:00+08:00' }, 2, { now: at(6) }), 'END_BEFORE_START', 400);
  assert.deepEqual(rawRow(id), snapshot, '校验失败不改数据');

  // 缺少 / 非法 expectedVersion → 400 INVALID_EXPECTED_VERSION，不写数据。
  const noVersion = updateCalendarItem({ actor, operationId: 'op-t4-nover', idempotencyKey: 'key-t4-nover', id, patch: { title: 'x' }, now: NOW });
  assertFailure(noVersion, 'INVALID_EXPECTED_VERSION', 400);
  assertFailure(updateItem(actor, 't4-badver', id, { title: 'x' }, 0), 'INVALID_EXPECTED_VERSION', 400);
  assert.deepEqual(rawRow(id), snapshot);

  // 不存在的 id → NOT_FOUND。
  assertFailure(updateItem(actor, 't4-missing', 'cal-not-exists', { title: 'x' }, 1), 'NOT_FOUND', 404);

  // 合法改 start（同时改 end 保持 end>=start）：version 2→3。
  // 用可信时钟 deps.clock 推进到 at(10)：event updatedAt / receipt.at / ledger complete 均取该执行时刻。
  const moved = updateItem(actor, 't4-move', id, { start: '2026-12-21T14:00:00+08:00', end: '2026-12-21T15:00:00+08:00' }, 2, { deps: { clock: clockAt(10) } });
  assert.equal(moved.ok, true);
  assert.equal(moved.receipt.version, 3);
  assert.equal(moved.event.start, '2026-12-21T06:00:00.000Z');
  assert.equal(moved.event.end, '2026-12-21T07:00:00.000Z');
  assert.equal(moved.event.updatedAt, at(10));
  assert.deepEqual(moved.receipt.changedFields, ['start', 'end']);

  // 已过期的日程只改 title：timeContract 允许（不重验旧 start）。
  const oldEv = store.insertScheduleEvent(actor, { title: '早已过期', start: '2026-12-10T09:00:00+08:00', end: null, allDay: false, reminders: [] }, { now: NOW });
  assert.equal(oldEv.version, 1);
  const oldTitle = updateItem(actor, 't4-old-title', oldEv.id, { title: '过期也能改名' }, 1);
  assert.equal(oldTitle.ok, true);
  assert.equal(oldTitle.event.title, '过期也能改名');
  assert.equal(oldTitle.event.version, 2);
  // 但给过期日程改 start 为过去值仍拒绝。
  assertFailure(updateItem(actor, 't4-old-start', oldEv.id, { start: '2026-12-11T09:00:00+08:00' }, 2), 'TIME_IN_PAST', 400);
  assert.equal(rawRow(oldEv.id).version, 2);

  // 全天切换：现有 reminders 非 0 时切 allDay=true 必须拒绝；同一 patch 把 reminders 改成 [0] 才允许；allDay 下再设 >0 拒绝。
  const midnight = createItem(actor, 't4-midnight', { title: '零点日程', start: '2026-12-20T00:00:00+08:00', reminders: [10] });
  const mid = midnight.receipt.entityId;
  assert.equal(midnight.event.start, '2026-12-19T16:00:00.000Z');
  assertFailure(updateItem(actor, 't4-allday-bad', mid, { allDay: true }, 1), 'ALL_DAY_REMINDER_BEFORE_DAY_START', 400);
  assert.equal(rawRow(mid).all_day, 0);
  assert.equal(rawRow(mid).version, 1);
  const toAllDay = updateItem(actor, 't4-allday-ok', mid, { allDay: true, reminders: [0] }, 1);
  assert.equal(toAllDay.ok, true);
  assert.equal(toAllDay.event.allDay, true);
  assert.deepEqual(toAllDay.event.reminders, [0]);
  assert.equal(toAllDay.event.version, 2);
  assertFailure(updateItem(actor, 't4-allday-add', mid, { reminders: [5] }, 2), 'ALL_DAY_REMINDER_BEFORE_DAY_START', 400);
  assert.deepEqual(rawRow(mid).reminders_json, '[0]');
  // 非零点日程切 allDay=true → ALL_DAY_TIME_INVALID。
  assertFailure(updateItem(actor, 't4-allday-time', id, { allDay: true, reminders: [0] }, 3), 'ALL_DAY_TIME_INVALID', 400);
  assert.equal(rawRow(id).all_day, 0);
});

// ==================== 5. cancel：软删 / 404 / 重放不重复删 ====================

test('cancel：正确版本软删后 state=deleted、同 id get 404、再删 404；错误版本 409 不删；同 key 重放返回原成功且不重复 +1', () => {
  const actor = 'kernel-cancel-owner';
  const created = createItem(actor, 't5-create', { title: '待取消日程', start: START });
  const id = created.receipt.entityId;
  assert.equal(created.event.version, 1);

  // 错误 expectedVersion → 409，仍 active，版本不变。
  const badVer = cancelItem(actor, 't5-badver', id, 2);
  assertFailure(badVer, 'VERSION_CONFLICT', 409);
  assert.equal(store.scheduleEventState(actor, id).state, 'active');
  assert.equal(rawRow(id).version, 1);
  assert.equal(rawRow(id).deleted_at, null);
  assert.equal(getCalendarItem({ actor, id }).ok, true);

  // 正确 expectedVersion → 软删成功：version 2，receipt action=cancel，无 event 字段。
  const cancelled = cancelItem(actor, 't5-cancel', id, 1);
  assertSuccessKeys(cancelled, ['ok', 'status', 'receipt', 'replay']);
  assert.equal(cancelled.status, 'succeeded');
  assert.equal(cancelled.replay, false);
  assert.equal('event' in cancelled, false, 'cancel 不返回 event（实体已软删）');
  assert.equal(cancelled.receipt.operationId, 'op-t5-cancel');
  assert.equal(cancelled.receipt.action, CALENDAR_ACTIONS.CANCEL);
  assert.equal(cancelled.receipt.entityId, id);
  assert.equal(cancelled.receipt.version, 2);
  assert.equal(cancelled.receipt.state, 'succeeded');
  assert.equal(cancelled.receipt.at, NOW);
  assert.equal(cancelled.receipt.title, '待取消日程');
  assert.equal(cancelled.receipt.deletedAt, NOW);

  // 权威源回读：state=deleted、版本 2；get / list / getScheduleEvent 均不可见；原始行仍在（软删）。
  const state = store.scheduleEventState(actor, id);
  assert.equal(state.state, 'deleted');
  assert.equal(state.event.version, 2);
  assert.equal(state.deletedAt, NOW);
  assert.equal(store.getScheduleEvent(actor, id), null);
  assert.equal(rawRow(id).deleted_at, NOW);
  assert.equal(rawRow(id).version, 2);
  assert.equal(countAll(actor), 1, '软删保留行，不物理删除');
  assertFailure(getCalendarItem({ actor, id }), 'NOT_FOUND', 404);
  assert.equal(listCalendarItems({ actor }).total, 0);
  const op = getCalendarOperation({ actor, operationId: 'op-t5-cancel' });
  assert.equal(op.status, 'succeeded');
  assert.equal(op.record.result.receipt.entityId, id);
  assert.equal(op.record.result.receipt.version, 2);
  assert.equal(op.record.result.replay, false);

  // 同 key 重放：返回原成功（replay true），状态仍 deleted、版本仍 2（不重复 +1），账本不重写。
  const replay = cancelItem(actor, 't5-cancel', id, 1, { now: at(30) });
  assertSuccessKeys(replay, ['ok', 'status', 'receipt', 'replay']);
  assert.equal(replay.replay, true);
  assert.deepEqual(replay.receipt, cancelled.receipt);
  assert.equal(rawRow(id).version, 2);
  assert.equal(rawRow(id).deleted_at, NOW);
  assert.equal(ledgerRow('op-t5-cancel').updated_at, NOW);
  assert.equal(ledgerRow('op-t5-cancel').attempts, 1);

  // 再删（新 key/op，expectedVersion 2）→ 404 NOT_FOUND；版本/删除时间都不变。
  assertFailure(cancelItem(actor, 't5-cancel-again', id, 2, { now: at(40) }), 'NOT_FOUND', 404);
  assert.equal(rawRow(id).version, 2);
  assert.equal(rawRow(id).deleted_at, NOW);
  // 已删后 update → 404。
  assertFailure(updateItem(actor, 't5-upd-deleted', id, { title: 'x' }, 2), 'NOT_FOUND', 404);
  // 不存在的 id → 404。
  assertFailure(cancelItem(actor, 't5-missing', 'cal-not-exists', 1), 'NOT_FOUND', 404);
  // 缺 expectedVersion → 400。
  assertFailure(cancelCalendarItem({ actor, operationId: 'op-t5-nover', idempotencyKey: 'key-t5-nover', id, now: NOW }), 'INVALID_EXPECTED_VERSION', 400);
});

// ==================== 6. owner 隔离 ====================

test('owner 隔离：其他 actor 的 id 不得读/列/查候选/改/删/查账本；同幂等键按 actor 各自独立', () => {
  const a = 'kernel-iso-a';
  const b = 'kernel-iso-b';
  const createdA = createItem(a, 't6-a-create', { title: 'A 的私密日程', start: START });
  assert.equal(createdA.ok, true);
  const idA = createdA.receipt.entityId;

  // B 读：get 404 / list 空 / 候选空。
  assertFailure(getCalendarItem({ actor: b, id: idA }), 'NOT_FOUND', 404);
  assert.equal(listCalendarItems({ actor: b }).total, 0);
  const targetsB = findCalendarTargets({ actor: b, titleQuery: 'A 的' });
  assert.equal(targetsB.ok, true);
  assert.equal(targetsB.total, 0);
  assert.deepEqual(targetsB.items, []);

  // B 改 / 删 A 的 id：404，且 A 的事件不受影响。
  const updB = updateItem(b, 't6-b-upd', idA, { title: '越权改名' }, 1);
  assertFailure(updB, 'NOT_FOUND', 404);
  assertFailure(cancelItem(b, 't6-b-cancel', idA, 1), 'NOT_FOUND', 404);
  const rowA = rawRow(idA);
  assert.equal(rowA.owner_id, a);
  assert.equal(rowA.title, 'A 的私密日程');
  assert.equal(rowA.version, 1);
  assert.equal(rowA.deleted_at, null);
  assert.equal(store.scheduleEventState(a, idA).state, 'active');

  // B 查 A 的账本记录：NOT_FOUND（ledger owner 隔离）。
  assertFailure(getCalendarOperation({ actor: b, operationId: 'op-t6-a-create' }), 'NOT_FOUND', 404);
  // A 自己可查。
  assert.equal(getCalendarOperation({ actor: a, operationId: 'op-t6-a-create' }).status, 'succeeded');

  // B 用与 A 相同的 idempotencyKey（不同 owner、不同 operationId）→ 各自独立成功，互不覆盖。
  const createdB = createCalendarItem({ actor: b, operationId: 'op-t6-b-create', idempotencyKey: 'key-t6-a-create', input: { title: 'B 的日程', start: START }, now: NOW });
  assert.equal(createdB.ok, true, '不同 owner 可复用同一幂等键');
  assert.notEqual(createdB.receipt.entityId, idA);
  assert.equal(createdB.event.version, 1);
  assert.equal(listCalendarItems({ actor: a }).total, 1);
  assert.equal(listCalendarItems({ actor: b }).total, 1);
  // 各自账本行 owner 正确。
  assert.equal(ledgerRow('op-t6-a-create').owner_id, a);
  assert.equal(ledgerRow('op-t6-b-create').owner_id, b);
  assert.equal(ledgerRow('op-t6-a-create').idempotency_key, 'key-t6-a-create');
  assert.equal(ledgerRow('op-t6-b-create').idempotency_key, 'key-t6-a-create');

  // A 仍可正常改自己的事件（sanity：隔离没误伤 owner 自身）。
  const updA = updateItem(a, 't6-a-upd', idA, { title: 'A 自己改' }, 1);
  assert.equal(updA.ok, true);
  assert.equal(updA.event.version, 2);
  assert.equal(rawRow(idA).title, 'A 自己改');
});

// ==================== 7. findCalendarTargets ====================

test('findCalendarTargets：返回全部候选不自动猜第一条（精确>前缀>包含）；无副作用；空查询返回全部；删除后不可见；非字符串 400', () => {
  const actor = 'kernel-targets-owner';
  const mk = (tag, title, start) => createItem(actor, tag, { title, start });
  const e1 = mk('t7-e1', '项目评审会', '2026-12-20T09:00:00+08:00');
  const e2 = mk('t7-e2', '项目评审会（二）', '2026-12-21T09:00:00+08:00');
  const e3 = mk('t7-e3', '周会', '2026-12-20T14:00:00+08:00');
  const e4 = mk('t7-e4', '评审准备', '2026-12-19T09:00:00+08:00');
  const e5 = mk('t7-e5', '评审', '2026-12-22T09:00:00+08:00');
  const e6 = mk('t7-e6', 'Weekly Sync', '2026-12-23T09:00:00+08:00');
  for (const e of [e1, e2, e3, e4, e5, e6]) assert.equal(e.ok, true);
  assert.equal(listCalendarItems({ actor }).total, 6);

  const ledgerBefore = ledgerCount();
  const eventsBefore = countAll(actor);
  const targets = findCalendarTargets({ actor, titleQuery: '评审' });
  assertSuccessKeys(targets, ['ok', 'status', 'items', 'total', 'ambiguous', 'query', 'truncated']);
  assert.equal(targets.status, 'ok');
  assert.equal(targets.query, '评审');
  assert.equal(targets.truncated, false, '候选数远小于扫描上限 500 → 未截断');
  assert.equal(targets.total, 4, '必须返回全部 4 个候选，而不是第一条');
  assert.equal(targets.ambiguous, true);
  assert.deepEqual(targets.items.map((item) => item.title), ['评审', '评审准备', '项目评审会', '项目评审会（二）'], '精确 > 前缀 > 包含，再按 start 升序');
  assert.deepEqual(targets.items.map((item) => item.id), [e5.event.id, e4.event.id, e1.event.id, e2.event.id]);
  // 候选是完整 eventView（带 version），没有任何「已选定目标」字段。
  for (const item of targets.items) {
    assert.equal(item.version, 1);
    assert.match(item.id, /^cal-/);
  }
  for (const forbidden of ['targetId', 'target', 'selected', 'chosen', 'resolved', 'entityId', 'picked']) {
    assert.equal(Object.hasOwn(targets, forbidden), false, '不得自动选定/猜测目标字段：' + forbidden);
    for (const item of targets.items) assert.equal(Object.hasOwn(item, forbidden), false);
  }
  // 只读：不写事件、不写账本、不产生 operation。
  assert.equal(ledgerCount(), ledgerBefore);
  assert.equal(countAll(actor), eventsBefore);
  assert.equal(ledgerRow('op-t7-e1').attempts, 1);

  // 大小写不敏感子串。
  const weekly = findCalendarTargets({ actor, titleQuery: 'weekly' });
  assert.equal(weekly.total, 1);
  assert.equal(weekly.items[0].id, e6.event.id);
  assert.equal(weekly.ambiguous, false);
  // 单候选也是列表返回（不替调用方决定执行）。
  const single = findCalendarTargets({ actor, titleQuery: '周会' });
  assert.equal(single.total, 1);
  assert.equal(single.items[0].id, e3.event.id);
  assert.equal(single.ambiguous, false);
  // 无匹配。
  const none = findCalendarTargets({ actor, titleQuery: '根本不存在的标题' });
  assert.equal(none.ok, true);
  assert.equal(none.total, 0);
  assert.deepEqual(none.items, []);
  assert.equal(none.ambiguous, false);
  // 空/缺省查询 → 全部 active 候选（仍只是候选列表）。
  const all = findCalendarTargets({ actor });
  assert.equal(all.total, 6);
  assert.equal(all.ambiguous, true);
  assert.equal(findCalendarTargets({ actor, titleQuery: '   ' }).total, 6);

  // 删除后不再出现在候选里。
  const del = cancelItem(actor, 't7-del', e3.event.id, 1);
  assert.equal(del.ok, true);
  assert.equal(findCalendarTargets({ actor, titleQuery: '周会' }).total, 0);
  assert.equal(findCalendarTargets({ actor }).total, 5);

  // 入参错误。
  assertFailure(findCalendarTargets({ actor, titleQuery: 123 }), 'INVALID_INPUT', 400);
  assertFailure(findCalendarTargets({ titleQuery: '评审' }), 'INVALID_INPUT', 400);
  assertFailure(listCalendarItems({}), 'INVALID_INPUT', 400);
  assertFailure(getCalendarItem({ actor, id: '' }), 'INVALID_INPUT', 400);

  // truncated：扫描达到 store 上限（500 行）→ true（可能还有未扫描候选；调用方不得当作完整清单）。
  const rows500 = Array.from({ length: 500 }, (_, i) => ({ id: 'fake-' + i, title: '候选 ' + i, start: '2027-01-01T00:00:00.000Z', version: 1, reminders: [] }));
  const capped = findCalendarTargets({ actor, titleQuery: '候选' }, { store: { listScheduleEvents: () => rows500 } });
  assertSuccessKeys(capped, ['ok', 'status', 'items', 'total', 'ambiguous', 'query', 'truncated']);
  assert.equal(capped.total, 500);
  assert.equal(capped.truncated, true);
  assert.equal(capped.ambiguous, true);
  const cappedFiltered = findCalendarTargets({ actor, titleQuery: '候选 499' }, { store: { listScheduleEvents: () => rows500 } });
  assert.equal(cappedFiltered.total, 1);
  assert.equal(cappedFiltered.truncated, true, '即使过滤后只剩 1 条，扫描达到上限仍标 truncated');
});

// ==================== 8. executeCalendarActions：部分成功 / 重试 / 未知 / 组合 ====================

test('executeCalendarActions：两项中前者成功后者失败 → 前者保留、后者失败；重试仅失败项（显式项级键）不重复前者；同 key 重放已成功项 replay=true', () => {
  const actor = 'kernel-batch-owner';
  const good = { action: 'create', operationId: 'op-t8-b1', idempotencyKey: 'key-t8-b1', input: { title: '批量一', start: '2026-12-21T09:00:00+08:00' } };
  const bad = { action: 'create', operationId: 'op-t8-b2', idempotencyKey: 'key-t8-b2', input: { title: '批量二' } };
  const first = executeCalendarActions({ actor, actions: [good, bad], now: NOW });
  assert.equal(first.ok, false);
  assert.equal(first.status, 'partial');
  assert.equal(first.code, 'PARTIAL_FAILURE');
  assert.equal(first.retryable, false);
  assert.equal(first.receipt.state, 'partial');
  assert.equal(first.receipt.partial, true);
  assert.equal(first.receipt.total, 2);
  assert.equal(first.receipt.succeeded, 1);
  assert.equal(first.receipt.failed, 1);
  assert.equal(first.receipt.unknown, 0);
  assert.equal(first.receipt.at, NOW);
  assert.deepEqual(first.receipt.items.map((item) => [item.ok, item.operationId]), [[true, 'op-t8-b1'], [false, 'op-t8-b2']]);
  assert.equal(first.items.length, 2);
  assert.equal(first.replay, false);

  // 前者（item[0]）成功回执。
  assertSuccessKeys(first.items[0], ['ok', 'status', 'receipt', 'event', 'replay']);
  assert.equal(first.items[0].replay, false);
  assert.equal(first.items[0].receipt.operationId, 'op-t8-b1');
  assert.equal(first.items[0].receipt.entityId, first.receipt.items[0].entityId);
  assert.equal(first.items[0].receipt.version, 1);
  assert.equal(first.items[0].event.title, '批量一');
  const entity1 = first.items[0].receipt.entityId;
  // 后者（item[1]）失败：固定 5 键，TIME_MISSING。
  assertFailure(first.items[1], 'TIME_MISSING', 400);
  assert.equal(first.receipt.items[1].code, 'TIME_MISSING');

  // 副作用事实：前者已落库且只一条；后者没有落库；前者的账本 succeeded、后者 failed。
  assert.equal(countTitle(actor, '批量一'), 1);
  assert.equal(countTitle(actor, '批量二'), 0);
  assert.equal(countAll(actor), 1);
  assert.equal(getCalendarOperation({ actor, operationId: 'op-t8-b1' }).status, 'succeeded');
  assert.equal(getCalendarOperation({ actor, operationId: 'op-t8-b2' }).status, 'failed');
  assert.equal(ledgerRow('op-t8-b2').error_code, 'TIME_MISSING');

  // 显式项级键场景：只重试失败项时把失败项修正后换新 key/op；已成功项原样带相同 key/op（replay，不重复写）。
  const fixedBad = { action: 'create', operationId: 'op-t8-b2-fixed', idempotencyKey: 'key-t8-b2-fixed', input: { title: '批量二', start: '2026-12-21T10:00:00+08:00' } };
  const second = executeCalendarActions({ actor, actions: [good, fixedBad], now: at(5) });
  assertSuccessKeys(second, ['ok', 'status', 'receipt', 'items', 'replay']);
  assert.equal(second.status, 'succeeded');
  assert.equal(second.replay, false);
  assert.equal(second.receipt.state, 'succeeded');
  assert.equal(second.receipt.partial, false);
  assert.equal(second.receipt.succeeded, 2);
  assert.equal(second.receipt.failed, 0);
  assert.equal(second.receipt.unknown, 0);
  assert.equal(second.items[0].ok, true);
  assert.equal(second.items[0].replay, true, '已成功项走同 key 重放，不重复写');
  assert.equal(second.items[0].receipt.entityId, entity1);
  assert.equal(second.items[0].receipt.at, NOW, '重放回执保留原时间');
  assert.equal(second.items[1].ok, true);
  assert.equal(second.items[1].replay, false);
  assert.equal(second.items[1].receipt.operationId, 'op-t8-b2-fixed');
  assert.equal(second.items[1].receipt.version, 1);
  assert.equal(second.items[1].event.title, '批量二');
  assert.equal(countTitle(actor, '批量一'), 1, '前者没有被重复创建');
  assert.equal(countTitle(actor, '批量二'), 1);
  assert.equal(countAll(actor), 2);
  assert.equal(ledgerRow('op-t8-b1').attempts, 1, '前者账本未重写');
  assert.equal(ledgerRow('op-t8-b1').updated_at, NOW);

  // 再次提交最原始的两项（good + 原始 bad）：两项都是账本重放（前者成功、后者失败），零新增写入。
  const third = executeCalendarActions({ actor, actions: [good, bad], now: at(9) });
  assert.equal(third.ok, false);
  assert.equal(third.status, 'partial');
  assert.equal(third.items[0].ok, true);
  assert.equal(third.items[0].replay, true);
  assert.equal(third.items[0].receipt.entityId, entity1);
  assertFailure(third.items[1], 'TIME_MISSING', 400);
  assert.equal(countAll(actor), 2);
  assert.equal(countTitle(actor, '批量一'), 1);

  // 组合动作：update → cancel → 再 update（已删 → 404）→ 对另一条已改事件用陈旧版本 update（409）；成功项保留，失败项明确。
  const base = createItem(actor, 't8-e3', { title: '批量三', start: '2026-12-22T09:00:00+08:00' });
  const id3 = base.receipt.entityId;
  const base4 = createItem(actor, 't8-e4', { title: '批量四', start: '2026-12-22T11:00:00+08:00' });
  const id4 = base4.receipt.entityId;
  assert.equal(updateItem(actor, 't8-e4-pre', id4, { title: '批量四改' }, 1).event.version, 2);
  const mixed = executeCalendarActions({
    actor,
    actions: [
      { action: 'update', operationId: 'op-t8-u3', idempotencyKey: 'key-t8-u3', id: id3, expectedVersion: 1, patch: { title: '批量三改' } },
      { action: 'cancel', operationId: 'op-t8-c3', idempotencyKey: 'key-t8-c3', id: id3, expectedVersion: 2 },
      { action: 'update', operationId: 'op-t8-u3-deleted', idempotencyKey: 'key-t8-u3-deleted', id: id3, expectedVersion: 1, patch: { title: '已删覆盖' } },
      { action: 'update', operationId: 'op-t8-u4-stale', idempotencyKey: 'key-t8-u4-stale', id: id4, expectedVersion: 1, patch: { title: '陈旧覆盖' } },
    ],
    now: NOW,
  });
  assert.equal(mixed.ok, false);
  assert.equal(mixed.status, 'partial');
  assert.equal(mixed.code, 'PARTIAL_FAILURE');
  assert.equal(mixed.receipt.succeeded, 2);
  assert.equal(mixed.receipt.failed, 2);
  assert.equal(mixed.receipt.unknown, 0);
  assert.equal(mixed.items[0].ok, true);
  assert.equal(mixed.items[0].receipt.action, 'update');
  assert.equal(mixed.items[0].receipt.version, 2);
  assert.equal(mixed.items[1].ok, true);
  assert.equal(mixed.items[1].receipt.action, 'cancel');
  assert.equal(mixed.items[1].receipt.version, 3);
  assertFailure(mixed.items[2], 'NOT_FOUND', 404);
  assertFailure(mixed.items[3], 'VERSION_CONFLICT', 409);
  const state3 = store.scheduleEventState(actor, id3);
  assert.equal(state3.state, 'deleted', '前两项成功保留（已取消），不被后两项失败回滚');
  assert.equal(state3.event.version, 3);
  assert.equal(state3.event.title, '批量三改');
  assert.equal(getCalendarItem({ actor, id: id3 }).code, 'NOT_FOUND');
  // 第 4 项陈旧版本失败不改另一条事件（仍 active、version 2、标题保持上一次成功值）。
  const state4 = store.scheduleEventState(actor, id4);
  assert.equal(state4.state, 'active');
  assert.equal(state4.event.version, 2);
  assert.equal(state4.event.title, '批量四改');

  // 全部已知失败：BATCH_FAILED；不含未知项时 partial=false。
  const failedAll = executeCalendarActions({
    actor: 'kernel-batch-allfail',
    actions: [
      { action: 'create', operationId: 'op-t8-af1', idempotencyKey: 'key-t8-af1', input: { title: '全败一' } },
      { action: 'explode', operationId: 'op-t8-af2', idempotencyKey: 'key-t8-af2', input: { title: '全败二' } },
    ],
    now: NOW,
  });
  assert.equal(failedAll.ok, false);
  assert.equal(failedAll.status, 'failed');
  assert.equal(failedAll.code, 'BATCH_FAILED');
  assert.equal(failedAll.retryable, false);
  assert.equal(failedAll.receipt.state, 'failed');
  assert.equal(failedAll.receipt.partial, false);
  assert.equal(failedAll.receipt.succeeded, 0);
  assert.equal(failedAll.receipt.failed, 2);
  assert.equal(failedAll.receipt.unknown, 0);
  assertFailure(failedAll.items[0], 'TIME_MISSING', 400);
  assertFailure(failedAll.items[1], 'INVALID_INPUT', 400);
  assert.equal(countAll('kernel-batch-allfail'), 0);
});

test('executeCalendarActions：含未知项 → 聚合 unknown（partial=true）；同 key 重试不重复写成功项/不重复触发失败项；空批/信封错误/批级派生键', () => {
  // —— 含未知项（注入 insert 对特定标题抛错）——
  const actor = 'kernel-batch-unknown';
  let throws = 0;
  const deps = {
    store: {
      insertScheduleEvent: (act, value, opts) => {
        if (value.title === '批量炸') { throws += 1; throw new Error('boom'); }
        return store.insertScheduleEvent(act, value, opts);
      },
    },
  };
  const actions = [
    { action: 'create', operationId: 'op-t9-u1', idempotencyKey: 'key-t9-u1', input: { title: '批量成功', start: '2026-12-21T09:00:00+08:00' } },
    { action: 'create', operationId: 'op-t9-u2', idempotencyKey: 'key-t9-u2', input: { title: '批量炸', start: '2026-12-21T10:00:00+08:00' } },
  ];
  const first = executeCalendarActions({ actor, actions, now: NOW, deps });
  assert.equal(first.ok, false);
  assert.equal(first.status, 'unknown');
  assert.equal(first.code, 'OPERATION_UNKNOWN');
  assert.equal(first.retryable, false);
  assert.equal(first.receipt.state, 'unknown');
  assert.equal(first.receipt.partial, true);
  assert.equal(first.receipt.succeeded, 1);
  assert.equal(first.receipt.failed, 0);
  assert.equal(first.receipt.unknown, 1);
  assert.equal(first.items[0].ok, true);
  assert.equal(first.items[0].event.title, '批量成功');
  assertFailure(first.items[1], 'OPERATION_UNKNOWN', 409);
  assert.equal(first.items[1].retryable, false);
  assert.equal(throws, 1, '未知项只尝试写入一次');
  assert.equal(countTitle(actor, '批量成功'), 1);
  assert.equal(countTitle(actor, '批量炸'), 0);
  assert.equal(getCalendarOperation({ actor, operationId: 'op-t9-u1' }).status, 'succeeded');
  const unknownOp = getCalendarOperation({ actor, operationId: 'op-t9-u2' });
  assert.equal(unknownOp.status, 'unknown');
  assert.equal(unknownOp.receipt, null);
  assert.equal(unknownOp.record.errorCode, 'WRITE_THREW');
  assert.match(unknownOp.record.errorMessage, /boom/);

  // 整批原样重试（同 key/同 op/同参数）：成功项 replay=true；未知项直接重放 unknown（不再调用 store），零新增写入。
  const second = executeCalendarActions({ actor, actions, now: at(10), deps });
  assert.equal(second.ok, false);
  assert.equal(second.status, 'unknown');
  assert.equal(second.receipt.succeeded, 1);
  assert.equal(second.receipt.unknown, 1);
  assert.equal(second.items[0].ok, true);
  assert.equal(second.items[0].replay, true);
  assert.equal(second.items[0].receipt.entityId, first.items[0].receipt.entityId);
  assertFailure(second.items[1], 'OPERATION_UNKNOWN', 409);
  assert.equal(throws, 1, '重放 unknown 不得再次调用写入');
  assert.equal(countTitle(actor, '批量成功'), 1);
  assert.equal(countTitle(actor, '批量炸'), 0);

  // —— 空批 ——
  const empty = executeCalendarActions({ actor: 'kernel-batch-empty', actions: [], now: NOW });
  assertSuccessKeys(empty, ['ok', 'status', 'receipt', 'items', 'replay']);
  assert.equal(empty.status, 'succeeded');
  assert.equal(empty.replay, false);
  assert.deepEqual(empty.items, []);
  assert.equal(empty.receipt.total, 0);
  assert.equal(empty.receipt.succeeded, 0);
  assert.equal(empty.receipt.partial, false);
  assert.equal(empty.receipt.state, 'succeeded');

  // —— 批级信封错误：严格 5 键失败形状，不执行任何项 ——
  assertFailure(executeCalendarActions({ actor: 'kernel-batch-env', actions: 'not-array', now: NOW }), 'INVALID_INPUT', 400);
  assertFailure(executeCalendarActions({ actions: [], now: NOW }), 'INVALID_INPUT', 400);
  assertFailure(executeCalendarActions({ actor: 'kernel-batch-env', actions: [], now: 'not-a-time' }), 'NOW_INVALID', 400);
  const nullAction = executeCalendarActions({ actor: 'kernel-batch-env', actions: [null], now: NOW });
  assert.equal(nullAction.ok, false);
  assert.equal(nullAction.status, 'failed');
  assert.equal(nullAction.code, 'BATCH_FAILED');
  assertFailure(nullAction.items[0], 'INVALID_INPUT', 400);

  // —— 缺键项：不生成账本行、不写事件；其余项照常 ——
  const noKey = executeCalendarActions({ actor: 'kernel-batch-nokey', actions: [{ action: 'create', input: { title: '无键', start: START } }], now: NOW });
  assert.equal(noKey.ok, false);
  assert.equal(noKey.status, 'failed');
  assert.equal(noKey.code, 'BATCH_FAILED');
  assertFailure(noKey.items[0], 'INVALID_INPUT', 400);
  assert.equal(countAll('kernel-batch-nokey'), 0);
  assert.equal(db().prepare('SELECT COUNT(*) AS c FROM tomorrow_operation_ledger WHERE owner_id = ?').get('kernel-batch-nokey').c, 0, '缺键项不写账本');

  // —— 批级派生键（Phase 1.5B）：顶层 operationId/idempotencyKey → 每项 `${顶层}:${token}`（内容稳定 token，非 index）；整批可重放 ——
  const derivedActor = 'kernel-batch-derived';
  const derivedCall = {
    actor: derivedActor,
    operationId: 'op-t9-batch',
    idempotencyKey: 'key-t9-batch',
    actions: [
      { action: 'create', input: { title: '派生一', start: '2026-12-23T09:00:00+08:00' } },
      { action: 'create', input: { title: '派生二', start: '2026-12-23T10:00:00+08:00' } },
    ],
    now: NOW,
  };
  const derivedTokens = batchTokensFor(derivedCall.actions);
  const derivedOp0 = expectedTopOpBatchId('op-t9-batch', derivedTokens[0]);
  const derivedOp1 = expectedTopOpBatchId('op-t9-batch', derivedTokens[1]);
  assert.match(derivedOp0, /^op-t9-batch:[0-9a-f]{64}$/);
  assert.match(derivedOp1, /^op-t9-batch:[0-9a-f]{64}$/);
  assert.notEqual(derivedOp0, derivedOp1, '不同内容得到不同 token');
  const derived1 = executeCalendarActions(derivedCall);
  assertSuccessKeys(derived1, ['ok', 'status', 'receipt', 'items', 'replay']);
  assert.equal(derived1.status, 'succeeded');
  assert.equal(derived1.replay, false);
  assert.equal(derived1.items[0].receipt.operationId, derivedOp0);
  assert.equal(derived1.items[1].receipt.operationId, derivedOp1);
  assert.equal(ledgerRow(derivedOp0).idempotency_key, expectedBatchItemKey('key-t9-batch', derivedTokens[0]));
  assert.equal(ledgerRow(derivedOp1).idempotency_key, expectedBatchItemKey('key-t9-batch', derivedTokens[1]));
  assert.equal(countTitle(derivedActor, '派生一'), 1);
  assert.equal(countTitle(derivedActor, '派生二'), 1);
  const derived2 = executeCalendarActions({ ...derivedCall, now: at(20) });
  assert.equal(derived2.ok, true);
  assert.equal(derived2.status, 'succeeded');
  assert.equal(derived2.replay, true, '全部项均为重放时批级 replay=true');
  assert.equal(derived2.items[0].replay, true);
  assert.equal(derived2.items[1].replay, true);
  assert.equal(derived2.items[0].receipt.entityId, derived1.items[0].receipt.entityId);
  assert.equal(derived2.items[1].receipt.entityId, derived1.items[1].receipt.entityId);
  assert.equal(countAll(derivedActor), 2, '整批重放不重复创建');
  assert.equal(ledgerRow(derivedOp0).attempts, 1);
  assert.equal(ledgerRow(derivedOp1).attempts, 1);
});

// ==================== 9. UNKNOWN / 注入依赖 / 不重复写 / 账本异常 ====================

test('UNKNOWN（注入 deps）：写入抛错 / 写后抛错（实际已写）/ 回读抛错 / 回读不一致 → OPERATION_UNKNOWN 409 不自动重试；同 key 重试不重复写；deps 不参与请求指纹', () => {
  // (a) 写入抛错：标 unknown；同 key 重试直接 replay unknown（连真实 store 都不碰）；deps 改变不影响重放。
  {
    const actor = 'kernel-unknown-write';
    let insertCalls = 0;
    const deps = { store: { insertScheduleEvent: () => { insertCalls += 1; throw new Error('disk on fire'); } } };
    const req = { actor, operationId: 'op-t10a', idempotencyKey: 'key-t10a', input: { title: '写失败', start: START }, now: NOW };
    const r1 = createCalendarItem(req, deps);
    assertFailure(r1, 'OPERATION_UNKNOWN', 409);
    assert.equal(r1.retryable, false);
    assert.match(r1.message, /disk on fire/);
    assert.equal(insertCalls, 1);
    assert.equal(countAll(actor), 0, '写入抛错时尚未落库（真实库未写）');
    const op = getCalendarOperation({ actor, operationId: 'op-t10a' });
    assert.equal(op.ok, true);
    assert.equal(op.status, 'unknown');
    assert.equal(op.receipt, null);
    assert.equal(op.result.code, 'OPERATION_UNKNOWN');
    assert.equal(op.record.status, 'unknown');
    assert.equal(op.record.errorCode, 'WRITE_THREW');
    assert.equal(op.record.errorMessage.includes('disk on fire'), true);
    // 同 key 同参数重试（改用真实 deps）：仍 replay unknown，不重试写入。
    const r2 = createItem(actor, 't10a', { title: '写失败', start: START });
    assertFailure(r2, 'OPERATION_UNKNOWN', 409);
    assert.equal(insertCalls, 1, 'unknown 是终态：不重新调用 store');
    assert.equal(countAll(actor), 0, '不重试、不写库');
    assert.equal(ledgerRow('op-t10a').attempts, 1);
  }

  // (b) 写后抛错：真实写入已发生，但调用方拿不到 id → UNKNOWN；同 key 重试不再写（行数仍 1），实际行可被读回。
  {
    const actor = 'kernel-unknown-afterwrite';
    let calls = 0;
    let writtenId = null;
    const deps = {
      store: {
        insertScheduleEvent: (act, value, opts) => {
          calls += 1;
          const ev = store.insertScheduleEvent(act, value, opts);
          writtenId = ev.id;
          throw new Error('connection lost after write');
        },
      },
    };
    const r1 = createItem(actor, 't10b', { title: '写后失联', start: START, reminders: [{ minutesBefore: 5 }] }, { deps });
    assertFailure(r1, 'OPERATION_UNKNOWN', 409);
    assert.equal(r1.retryable, false);
    assert.equal(calls, 1);
    assert.match(writtenId, /^cal-/);
    assert.equal(countTitle(actor, '写后失联'), 1, '实际写入已发生（这就是必须标 UNKNOWN 而非 FAILED 的原因）');
    const op = getCalendarOperation({ actor, operationId: 'op-t10b' });
    assert.equal(op.status, 'unknown');
    assert.equal(op.record.errorCode, 'WRITE_THREW');
    // 实际存在且版本 1（对账可发现）；但账本 unknown 绝不自动重试。
    const actual = getCalendarItem({ actor, id: writtenId });
    assert.equal(actual.ok, true);
    assert.equal(actual.event.version, 1);
    assert.deepEqual(actual.event.reminders, [5]);
    const r2 = createItem(actor, 't10b', { title: '写后失联', start: START, reminders: [{ minutesBefore: 5 }] });
    assertFailure(r2, 'OPERATION_UNKNOWN', 409);
    assert.equal(calls, 1, '重放 unknown 不再调用写入');
    assert.equal(countAll(actor), 1, '不产生第二条');
    assert.equal(listCalendarItems({ actor }).total, 1);
    assert.equal(getCalendarOperation({ actor, operationId: 'op-t10b' }).status, 'unknown');
  }

  // (c) 写后回读抛错：已写但无法确认 → unknown；重试不重复写。
  {
    const actor = 'kernel-unknown-readback';
    const deps = { store: { scheduleEventState: () => { throw new Error('readback down'); } } };
    const r1 = createItem(actor, 't10c', { title: '回读抛错', start: START }, { deps });
    assertFailure(r1, 'OPERATION_UNKNOWN', 409);
    assert.match(r1.message, /readback down/);
    assert.equal(countTitle(actor, '回读抛错'), 1);
    const op = getCalendarOperation({ actor, operationId: 'op-t10c' });
    assert.equal(op.status, 'unknown');
    assert.equal(op.record.errorCode, 'READBACK_THREW');
    const r2 = createItem(actor, 't10c', { title: '回读抛错', start: START });
    assertFailure(r2, 'OPERATION_UNKNOWN', 409);
    assert.equal(countAll(actor), 1, '回读失败后重试不得重复写');
  }

  // (d) 回读不一致（字段被改写）：标 unknown，不谎报成功；重试不重复写。
  {
    const actor = 'kernel-unknown-mismatch';
    const deps = {
      store: {
        scheduleEventState: (act, id) => {
          const state = store.scheduleEventState(act, id);
          return state && state.event ? { ...state, event: { ...state.event, title: state.event.title + '（被改）' } } : state;
        },
      },
    };
    const r1 = createItem(actor, 't10d', { title: '回读不一致', start: START }, { deps });
    assertFailure(r1, 'OPERATION_UNKNOWN', 409);
    assert.match(r1.message, /title/);
    assert.equal(countTitle(actor, '回读不一致'), 1);
    assert.equal(getCalendarOperation({ actor, operationId: 'op-t10d' }).record.errorCode, 'READBACK_MISMATCH');
    const r2 = createItem(actor, 't10d', { title: '回读不一致', start: START });
    assertFailure(r2, 'OPERATION_UNKNOWN', 409);
    assert.equal(countAll(actor), 1);
  }

  // (e) 更新写后抛错：真实 update 已生效（version 1→2），调用方得 UNKNOWN；同 key 重试不再调用 update（版本保持 2，不重复 +1）。
  {
    const actor = 'kernel-unknown-update';
    const base = createItem(actor, 't10e-create', { title: '更新前', start: START });
    const id = base.receipt.entityId;
    let updCalls = 0;
    const deps = {
      store: {
        updateScheduleEvent: (act, evId, patch, opts) => {
          updCalls += 1;
          store.updateScheduleEvent(act, evId, patch, opts);
          throw new Error('lost after update');
        },
      },
    };
    const r1 = updateItem(actor, 't10e-update', id, { title: '更新后' }, 1, { deps });
    assertFailure(r1, 'OPERATION_UNKNOWN', 409);
    assert.equal(updCalls, 1);
    assert.equal(rawRow(id).title, '更新后');
    assert.equal(rawRow(id).version, 2, '真实更新生效 version 1→2');
    const op = getCalendarOperation({ actor, operationId: 'op-t10e-update' });
    assert.equal(op.status, 'unknown');
    assert.equal(op.record.errorCode, 'WRITE_THREW');
    const r2 = updateItem(actor, 't10e-update', id, { title: '更新后' }, 1);
    assertFailure(r2, 'OPERATION_UNKNOWN', 409);
    assert.equal(updCalls, 1, '重放 unknown 不再调用 update');
    assert.equal(rawRow(id).version, 2, '不重复 +1');
    assert.equal(countAll(actor), 1);
    // 对账后可用新 key + 当前版本 2 正常更新。
    const reconciled = updateItem(actor, 't10e-update-reconcile', id, { title: '对账后更新' }, 2);
    assert.equal(reconciled.ok, true);
    assert.equal(reconciled.event.version, 3);
  }

  // (f) 账本无法记录成功终态：业务已写但记录停在 pending → 返回 UNKNOWN；同 key 重试得 OPERATION_PENDING（retryable:true），不再写。
  {
    const actor = 'kernel-unknown-ledger';
    let insertCalls = 0;
    const deps = {
      store: {
        insertScheduleEvent: (act, value, opts) => { insertCalls += 1; return store.insertScheduleEvent(act, value, opts); },
      },
      ledger: { completeOperation: () => ({ ok: false, code: 'storage_busy', message: 'ledger busy' }) },
    };
    const r1 = createItem(actor, 't10f', { title: '账本失败', start: START }, { deps });
    assertFailure(r1, 'OPERATION_UNKNOWN', 409);
    assert.equal(insertCalls, 1);
    assert.equal(countTitle(actor, '账本失败'), 1);
  const pendingOp = getCalendarOperation({ actor, operationId: 'op-t10f', now: NOW });
    assert.equal(pendingOp.ok, true);
    assert.equal(pendingOp.status, 'pending');
    assert.equal(pendingOp.receipt, null);
    assert.equal(pendingOp.result, null);
    const r2 = createItem(actor, 't10f', { title: '账本失败', start: START });
    assertFailure(r2, 'OPERATION_PENDING', 409);
    assert.equal(r2.retryable, true, 'pending 可稍后查询/重试（只读账本，不重复写）');
    assert.equal(insertCalls, 1, 'pending 重放不得再次写库');
    assert.equal(countAll(actor), 1);
  }

  // (g) 账本写入前不可用：尚未产生副作用 → STORAGE_ERROR 503 retryable:true。
  {
    const actor = 'kernel-ledger-down';
    const deps = { ledger: { beginOperation: () => { throw new Error('ledger down'); } } };
    const r = createItem(actor, 't10g', { title: '账本不可用', start: START }, { deps });
    assertFailure(r, 'STORAGE_ERROR', 503);
    assert.equal(r.retryable, true);
    assert.equal(countAll(actor), 0);
    assert.equal(db().prepare('SELECT COUNT(*) AS c FROM tomorrow_operation_ledger WHERE owner_id = ?').get(actor).c, 0);
  }
});

// ==================== 10. B1：过去 fireAt（create 全部提醒；update 仅触及 start/reminders/allDay） ====================

test('B1 update：仅 patch 触及 start/startAt/reminders/allDay 时按合并最终态校验 fireAt；title/location/end/清空提醒不受过去 fireAt 影响；start===now 拒绝', () => {
  const actor = 'kernel-b1-update-owner';
  // 临界正例：now=04:00Z；start=12:10+08=04:10Z；提前 9 分钟 → fireAt=04:01Z > now 允许。
  const near = createItem(actor, 't13-near', { title: '临界提醒', start: '2026-12-17T12:10:00+08:00', reminders: [9] });
  assert.equal(near.ok, true, JSON.stringify(near));
  assert.equal(near.event.start, '2026-12-17T04:10:00.000Z');
  assert.deepEqual(near.event.reminders, [9]);
  const nearId = near.receipt.entityId;
  // 触及 reminders：fireAt === now（提前 10 分钟 → 04:00Z）→ 拒绝；fireAt < now（提前 60 分钟 → 03:10Z）→ 拒绝；不写库。
  assertFailure(updateItem(actor, 't13-eq', nearId, { reminders: [10] }, 1), 'REMINDER_FIRE_TIME_PAST', 400);
  assertFailure(updateItem(actor, 't13-past', nearId, { reminders: [60] }, 1), 'REMINDER_FIRE_TIME_PAST', 400);
  assert.equal(rawRow(nearId).version, 1);
  assert.equal(rawRow(nearId).reminders_json, '[9]');
  // 合法：reminders [9,0] → fireAt 04:01Z / 04:10Z 均 > now → version 2。
  const nearOk = updateItem(actor, 't13-ok', nearId, { reminders: [9, 0] }, 1);
  assert.equal(nearOk.ok, true, JSON.stringify(nearOk));
  assert.deepEqual(nearOk.event.reminders, [0, 9]);
  assert.equal(nearOk.receipt.version, 2);
  assert.deepEqual(nearOk.receipt.changedFields, ['reminders']);

  // 触及 start：沿用 existing reminders 重算 fireAt。evA start=12-20 09:00+08，reminders [10]。
  const evA = createItem(actor, 't13-a', { title: '改期触发提醒校验', start: '2026-12-20T09:00:00+08:00', reminders: [10] });
  const idA = evA.receipt.entityId;
  // 新 start=12-17 12:05+08=04:05Z > now，但 existing 提前 10 分钟 → fireAt=03:55Z <= now → REMINDER_FIRE_TIME_PAST。
  assertFailure(updateItem(actor, 't13-a-fire', idA, { start: '2026-12-17T12:05:00+08:00' }, 1), 'REMINDER_FIRE_TIME_PAST', 400);
  assert.equal(rawRow(idA).version, 1);
  assert.equal(rawRow(idA).start_at, '2026-12-20T01:00:00.000Z');
  // 同一 patch 同时改 start 与 reminders：新 start=04:10Z，reminders [9] → fireAt=04:01Z > now → 允许（version 2）。
  const aOk = updateItem(actor, 't13-a-ok', idA, { start: '2026-12-17T12:10:00+08:00', reminders: [9] }, 1);
  assert.equal(aOk.ok, true, JSON.stringify(aOk));
  assert.equal(aOk.event.start, '2026-12-17T04:10:00.000Z');
  assert.deepEqual(aOk.event.reminders, [9]);
  assert.equal(aOk.receipt.version, 2);
  // 新 start 恰好等于 now → TIME_IN_PAST（先于 fireAt 判定）。
  assertFailure(updateItem(actor, 't13-a-eq', idA, { start: '2026-12-17T12:00:00+08:00' }, 2), 'TIME_IN_PAST', 400);
  // 新 start=04:09Z > now，但 existing 提醒 9 分钟 → fireAt=04:00Z === now → REMINDER_FIRE_TIME_PAST。
  assertFailure(updateItem(actor, 't13-a-start-fire', idA, { start: '2026-12-17T12:09:00+08:00' }, 2), 'REMINDER_FIRE_TIME_PAST', 400);
  assert.equal(rawRow(idA).version, 2);
  assert.equal(rawRow(idA).start_at, '2026-12-17T04:10:00.000Z');
  // 别名 startAt/endAt：翻译成 canonical start/end 后同样先过 timeContract 裁决（新 start=04:20Z；existing 提醒 9 → fireAt 04:11Z > now）。
  const aAlias = updateItem(actor, 't13-a-alias', idA, { startAt: '2026-12-17T12:20:00+08:00', endAt: '2026-12-17T13:00:00+08:00' }, 2);
  assert.equal(aAlias.ok, true, JSON.stringify(aAlias));
  assert.equal(aAlias.event.start, '2026-12-17T04:20:00.000Z');
  assert.equal(aAlias.event.end, '2026-12-17T05:00:00.000Z');
  assert.equal(aAlias.receipt.version, 3);
  assert.deepEqual(aAlias.receipt.changedFields, ['start', 'end']);

  // 已过期事件带 reminders [0]：仅 title/location/end 不触发 fireAt 校验（逐项允许）。
  const past = store.insertScheduleEvent(actor, { title: '过期带提醒', start: '2026-12-10T09:00:00+08:00', end: null, allDay: false, reminders: [0] }, { now: NOW });
  assert.equal(past.version, 1);
  assert.equal(updateItem(actor, 't13-b-title', past.id, { title: '过期改名' }, 1).event.version, 2);
  assert.equal(updateItem(actor, 't13-b-loc', past.id, { location: '线上' }, 2).event.version, 3);
  const endUpdated = updateItem(actor, 't13-b-end', past.id, { end: '2026-12-10T10:00:00+08:00' }, 3);
  assert.equal(endUpdated.ok, true, JSON.stringify(endUpdated));
  assert.equal(endUpdated.event.end, '2026-12-10T02:00:00.000Z');
  assert.equal(endUpdated.event.version, 4);
  // 触及 reminders：已有 [0] 的 fireAt 在过去 → 即使重设为相同 [0] 也拒绝；版本/数据不动。
  assertFailure(updateItem(actor, 't13-b-past', past.id, { reminders: [0] }, 4), 'REMINDER_FIRE_TIME_PAST', 400);
  assert.equal(rawRow(past.id).version, 4);
  assert.equal(rawRow(past.id).reminders_json, '[0]');
  // 清空提醒（最终 reminders 为空 → 无 fireAt）→ 允许。
  const cleared = updateItem(actor, 't13-b-clear', past.id, { reminders: [] }, 4);
  assert.equal(cleared.ok, true, JSON.stringify(cleared));
  assert.deepEqual(cleared.event.reminders, []);
  assert.equal(cleared.receipt.version, 5);
  // 清空后再加回 [0]：start 仍在过去 → fireAt 过去 → 拒绝。
  assertFailure(updateItem(actor, 't13-b-again', past.id, { reminders: [0] }, 5), 'REMINDER_FIRE_TIME_PAST', 400);
  assert.equal(rawRow(past.id).version, 5);

  // 已过期全天事件（已有 [0]）：patch 触及 allDay → 最终 reminders [0] 的 fireAt 在过去 → 拒绝；
  // 清空 reminders 允许；之后 allDay:true（无提醒）允许。
  // 直接走 store 预置过期行：start 用 ISO Z 的上海当地 00:00（2026-12-09T16:00:00Z = 上海 12-10 00:00）。
  const pastAllDay = store.insertScheduleEvent(actor, { title: '过期全天', start: '2026-12-09T16:00:00.000Z', end: null, allDay: true, reminders: [0] }, { now: NOW });
  assert.equal(pastAllDay.start, '2026-12-09T16:00:00.000Z');
  assert.equal(pastAllDay.version, 1);
  assertFailure(updateItem(actor, 't13-c-allday', pastAllDay.id, { allDay: false }, 1), 'REMINDER_FIRE_TIME_PAST', 400);
  assert.equal(rawRow(pastAllDay.id).all_day, 1);
  assert.equal(rawRow(pastAllDay.id).version, 1);
  const pcClear = updateItem(actor, 't13-c-clear', pastAllDay.id, { reminders: [] }, 1);
  assert.equal(pcClear.ok, true, JSON.stringify(pcClear));
  assert.equal(pcClear.receipt.version, 2);
  assert.deepEqual(pcClear.event.reminders, []);
  const pcAll = updateItem(actor, 't13-c-alltrue', pastAllDay.id, { allDay: true }, 2);
  assert.equal(pcAll.ok, true, JSON.stringify(pcAll));
  assert.equal(pcAll.event.allDay, true);
  assert.equal(pcAll.receipt.version, 3);

  // update 的 reminders 上限/范围/类型错误码与 timeContract 对齐（先于写库/版本比对失败并原样透传）。
  const evD = createItem(actor, 't13-d', { title: '更新提醒校验', start: '2026-12-20T09:00:00+08:00', reminders: [9] });
  const idD = evD.receipt.entityId;
  assertFailure(updateItem(actor, 't13-d-many', idD, { reminders: [1, 2, 3, 4, 5, 6] }, 1), 'REMINDER_TOO_MANY', 400);
  assertFailure(updateItem(actor, 't13-d-range', idD, { reminders: [10081] }, 1), 'REMINDER_OUT_OF_RANGE', 400);
  assertFailure(updateItem(actor, 't13-d-neg', idD, { reminders: [-1] }, 1), 'REMINDER_OUT_OF_RANGE', 400);
  assertFailure(updateItem(actor, 't13-d-frac', idD, { reminders: [1.5] }, 1), 'REMINDER_INVALID', 400);
  assert.equal(rawRow(idD).version, 1);
  assert.equal(rawRow(idD).reminders_json, '[9]');
  // 重复值按契约幂等去重（[15,15] → [15]）；15 分钟提前量在 12-20 09:00 的事件上 fireAt 仍远晚于 now → 允许。
  const dedupPatch = updateItem(actor, 't13-d-dedup', idD, { reminders: [15, 15] }, 1);
  assert.equal(dedupPatch.ok, true, JSON.stringify(dedupPatch));
  assert.deepEqual(dedupPatch.event.reminders, [15]);
  assert.equal(dedupPatch.receipt.version, 2);
});

// ==================== 11. B2：timeContract 唯一时间裁决（原始时间先裁决） ====================

test('B2 create：非法日期不滚动、斜杠/超长小数秒拒绝、小数秒按 timeZone 确定性接受、start===now 拒绝；非法/超大 now → NOW_INVALID 且不写账本；update/cancel 同样 NOW_INVALID', () => {
  const actor = 'kernel-b2-create-owner';
  // 非法日历日期：旧流程会先被 eventContract/Date.parse 滚成 3/2；现在 timeContract 对原始值直接 TIME_INVALID。
  for (const [tag, input] of [
    ['bad-local-date', { title: '非法本地日期', start: '2027-02-30T09:00' }],
    ['bad-date-only', { title: '非法纯日期', start: '2027-02-30' }],
    ['bad-offset-date', { title: '非法带偏移', start: '2027-02-30T09:00:00+08:00' }],
    ['bad-end-date', { title: '非法结束日期', start: '2027-03-01T09:00:00+08:00', end: '2027-02-30T10:00:00+08:00' }],
    ['bad-end-local', { title: '非法本地结束', start: '2027-03-01T09:00:00+08:00', end: '2027-03-01T25:00' }],
  ]) {
    assertFailure(createItem(actor, 't14-' + tag, input), 'TIME_INVALID', 400);
  }
  // 斜杠 / 非契约格式：拒绝（不再走宿主 TZ 的 Date.parse 兜底）。
  for (const [tag, start] of [['slash', '2027/03/01 09:00'], ['slash-us', '03/01/2027 09:00'], ['slash-date', '2027/03/01']]) {
    assertFailure(createItem(actor, 't14-' + tag, { title: '斜杠格式', start }), 'TIME_INVALID', 400);
  }
  // 小数秒按 timeContract 契约在 timeZone 内确定性解析（naive / 带偏移 / 1 位小数；>9 位拒绝）。
  const frac = createItem(actor, 't14-frac', { title: '小数秒', start: '2027-03-01T09:00:00.123' });
  assert.equal(frac.ok, true, JSON.stringify(frac));
  assert.equal(frac.event.start, '2027-03-01T01:00:00.123Z');
  assert.equal(frac.receipt.start, '2027-03-01T01:00:00.123Z');
  const frac2 = createItem(actor, 't14-frac2', { title: '小数秒带偏移', start: '2027-03-01T09:00:00.123456+08:00' });
  assert.equal(frac2.ok, true, JSON.stringify(frac2));
  assert.equal(frac2.event.start, '2027-03-01T01:00:00.123Z');
  const frac3 = createItem(actor, 't14-frac3', { title: '小数秒一位', start: '2027-03-01T09:00:00.5' });
  assert.equal(frac3.ok, true, JSON.stringify(frac3));
  assert.equal(frac3.event.start, '2027-03-01T01:00:00.500Z');
  assertFailure(createItem(actor, 't14-frac-too-long', { title: '小数秒超长', start: '2027-03-01T09:00:00.1234567890+08:00' }), 'TIME_INVALID', 400);
  // start === now 拒绝（无提醒/有提醒均 TIME_IN_PAST，start 检查先于 fireAt）；now+1ms 且 [0] 提醒允许。
  assertFailure(createItem(actor, 't14-now-eq', { title: '等于 now', start: '2026-12-17T12:00:00+08:00' }), 'TIME_IN_PAST', 400);
  assertFailure(createItem(actor, 't14-now-eq-rem', { title: '等于 now 带提醒', start: '2026-12-17T12:00:00+08:00', reminders: [0] }), 'TIME_IN_PAST', 400);
  const oneMs = createItem(actor, 't14-one-ms', { title: '晚 1ms', start: '2026-12-17T12:00:00.001+08:00', reminders: [0] });
  assert.equal(oneMs.ok, true, JSON.stringify(oneMs));
  assert.equal(oneMs.event.start, '2026-12-17T04:00:00.001Z');
  assert.equal(oneMs.receipt.start, '2026-12-17T04:00:00.001Z');
  // 非法/超大 now → NOW_INVALID 400（不是 UNKNOWN），且在 begin 之前拒绝：不写账本、不写日程。
  const badNows = [
    ['huge', 1e20], ['over-range', 8640000000000001], ['neg-over-range', -8640000000000001],
    ['nan', NaN], ['pos-inf', Infinity], ['neg-inf', -Infinity],
    ['bad-date-now', '2027-02-30T09:00'], ['slash-now', '2027/03/01 09:00'], ['huge-string', '9'.repeat(30)],
    ['bool', true], ['object', {}],
  ];
  const ledgerBefore = ledgerCount();
  const eventsBefore = countAll(actor);
  for (const [tag, now] of badNows) {
    const res = createItem(actor, 't14-now-' + tag, { title: 'now 非法', start: START }, { now });
    assertFailure(res, 'NOW_INVALID', 400);
    assert.equal(res.retryable, false);
  }
  assert.equal(ledgerCount(), ledgerBefore, 'NOW_INVALID 必须在 begin 之前拒绝：不产生账本行');
  assert.equal(countAll(actor), eventsBefore, 'NOW_INVALID 不写日程');
  assertFailure(getCalendarOperation({ actor, operationId: 'op-t14-now-huge' }), 'NOT_FOUND', 404);
  // timeZone 非法 → TIMEZONE_INVALID 400（resolveNowInstant 先校验时区；不是 NOW_INVALID；不写账本/不写日程）。
  for (const [tag, tz] of [['str', 'Mars/Phobos'], ['num', 123]]) {
    assertFailure(createItem(actor, 't14-badtz-' + tag, { title: '坏时区', start: START }, { timeZone: tz }), 'TIMEZONE_INVALID', 400);
  }
  assert.equal(ledgerCount(), ledgerBefore, 'TIMEZONE_INVALID 不写账本');
  assert.equal(countAll(actor), eventsBefore, 'TIMEZONE_INVALID 不写日程');
  // update / cancel 的 now 同样严格：超大/非法 → NOW_INVALID，不改数据、不写账本。
  const evId = frac.receipt.entityId;
  const snapshot = rawRow(evId);
  for (const [tag, now] of [['huge', 1e20], ['bad-date', '2027-02-30T09:00'], ['slash', '2027/03/01 09:00']]) {
    const ledgerNow = ledgerCount();
    assertFailure(updateItem(actor, 't14-upd-now-' + tag, evId, { title: '不应改' }, 1, { now }), 'NOW_INVALID', 400);
    assertFailure(cancelItem(actor, 't14-cancel-now-' + tag, evId, 1, { now }), 'NOW_INVALID', 400);
    assert.equal(ledgerCount(), ledgerNow, 'update/cancel NOW_INVALID 不写账本: ' + tag);
  }
  assert.deepEqual(rawRow(evId), snapshot, 'NOW_INVALID 的 update/cancel 不改数据');
  assert.equal(store.scheduleEventState(actor, evId).state, 'active');
  // update / cancel 的 timeZone 非法同样 TIMEZONE_INVALID（不写账本/不改数据）。
  const ledgerTz = ledgerCount();
  assertFailure(updateItem(actor, 't14-upd-badtz', evId, { title: '不应改' }, 1, { timeZone: 'Mars/Phobos' }), 'TIMEZONE_INVALID', 400);
  assertFailure(cancelItem(actor, 't14-cancel-badtz', evId, 1, { timeZone: 'Mars/Phobos' }), 'TIMEZONE_INVALID', 400);
  assert.equal(ledgerCount(), ledgerTz, 'update/cancel TIMEZONE_INVALID 不写账本');
  assert.deepEqual(rawRow(evId), snapshot);
  // 有效新建：frac / frac2 / frac3 / oneMs = 4；其余全失败。
  assert.equal(countAll(actor), 4);
  assert.equal(listCalendarItems({ actor }).total, 4);
});

test('B2 America/New_York：naive/纯日期/allDay/now 按显式 timeZone 解析（不静默套上海）；update 同样；start===now 拒绝', () => {
  const actor = 'kernel-b2-ny-owner';
  const TZ_NY = 'America/New_York';
  // NY 2027-03-01 09:00 EST（UTC-5）→ 14:00Z；不传 timeZone 的同一 naive 字符串按默认上海 → 01:00Z。
  const ny = createItem(actor, 't15-ny-naive', { title: 'NY 会议', start: '2027-03-01T09:00', end: '2027-03-01T10:30' }, { timeZone: TZ_NY });
  assert.equal(ny.ok, true, JSON.stringify(ny));
  assert.equal(ny.event.start, '2027-03-01T14:00:00.000Z');
  assert.equal(ny.event.end, '2027-03-01T15:30:00.000Z');
  assert.equal(ny.receipt.start, '2027-03-01T14:00:00.000Z');
  const sh = createItem(actor, 't15-sh-naive', { title: '上海会议', start: '2027-03-01T09:00', end: '2027-03-01T10:30' });
  assert.equal(sh.ok, true, JSON.stringify(sh));
  assert.equal(sh.event.start, '2027-03-01T01:00:00.000Z');
  assert.equal(sh.event.end, '2027-03-01T02:30:00.000Z');
  // 纯日期 + allDay 在 NY：当地 00:00 EST = 05:00Z；同一纯日期在上海 = 前一日 16:00Z。
  const nyAllDay = createItem(actor, 't15-ny-allday', { title: 'NY 全天', start: '2027-03-01', allDay: true, reminders: [0] }, { timeZone: TZ_NY });
  assert.equal(nyAllDay.ok, true, JSON.stringify(nyAllDay));
  assert.equal(nyAllDay.event.start, '2027-03-01T05:00:00.000Z');
  assert.equal(nyAllDay.event.allDay, true);
  assert.deepEqual(nyAllDay.event.reminders, [0]);
  const shAllDay = createItem(actor, 't15-sh-allday', { title: '上海全天', start: '2027-03-01', allDay: true, reminders: [0] });
  assert.equal(shAllDay.ok, true, JSON.stringify(shAllDay));
  assert.equal(shAllDay.event.start, '2027-02-28T16:00:00.000Z');
  // 带 +08:00 偏移的午夜在 NY 是前一日 11:00 → 不是当地 00:00 → ALL_DAY_TIME_INVALID（timeZone 作用于 allDay 判定）。
  assertFailure(createItem(actor, 't15-ny-allday-bad', { title: '错位全天', start: '2027-03-01T00:00:00+08:00', allDay: true }, { timeZone: TZ_NY }), 'ALL_DAY_TIME_INVALID', 400);
  // NY naive 全天非零点 → ALL_DAY_TIME_INVALID；正确的 NY 当地 00:00 naive 才允许。
  assertFailure(createItem(actor, 't15-ny-allday-0900', { title: 'NY 非零点', start: '2027-03-01T09:00', allDay: true }, { timeZone: TZ_NY }), 'ALL_DAY_TIME_INVALID', 400);
  // Phase 1.5A 双时钟：start/fireAt 合法性只看可信执行时钟 deps.clock；input.now/referenceNow 仅是业务参考（不决定合法性）。
  // 可信时钟 = 2027-03-01T14:00:00Z（= NY 09:00 EST），start=14:00Z === 执行时钟 → TIME_IN_PAST。
  // 同时故意传更早的 input.now='2027-03-01T08:00' NY（13:00Z）：若参考 now 决定合法性就会被误放行；实际仍按可信时钟拒绝。
  assertFailure(createItem(actor, 't15-ny-now-eq', { title: '等于执行时钟', start: '2027-03-01T14:00:00Z' }, { now: '2027-03-01T08:00', timeZone: TZ_NY, deps: { clock: clockFixed(Date.parse('2027-03-01T14:00:00Z')) } }), 'TIME_IN_PAST', 400);
  // 可信时钟 = 13:59Z < start 14:00Z → 允许（无提醒）。同时故意传更晚的 input.now='2027-03-01T10:00' NY（15:00Z）：
  // 若参考 now 决定合法性就会被误判为过去；实际按可信时钟放行。
  const nyNowOk = createItem(actor, 't15-ny-now-ok', { title: '晚于可信时钟', start: '2027-03-01T14:00:00Z' }, { now: '2027-03-01T10:00', timeZone: TZ_NY, deps: { clock: clockFixed(Date.parse('2027-03-01T13:59:00Z')) } });
  assert.equal(nyNowOk.ok, true, JSON.stringify(nyNowOk));
  assert.equal(nyNowOk.event.start, '2027-03-01T14:00:00.000Z');
  // 可信时钟 === start 且提醒 [0]：start 检查先于 fireAt → TIME_IN_PAST。
  assertFailure(createItem(actor, 't15-ny-now-rem-eq', { title: '执行时钟等于 start 带提醒', start: '2027-03-01T14:00:00Z', reminders: [0] }, { timeZone: TZ_NY, deps: { clock: clockFixed(Date.parse('2027-03-01T14:00:00Z')) } }), 'TIME_IN_PAST', 400);

  // update：NY naive 新 start/end 落库为 Z ISO；NY now 参与 start<=now 判定；错误时区 allDay 拒绝。
  const id = ny.receipt.entityId;
  const moved = updateItem(actor, 't15-move', id, { start: '2027-03-02T09:00', end: '2027-03-02T10:30' }, 1, { timeZone: TZ_NY });
  assert.equal(moved.ok, true, JSON.stringify(moved));
  assert.equal(moved.event.start, '2027-03-02T14:00:00.000Z');
  assert.equal(moved.event.end, '2027-03-02T15:30:00.000Z');
  assert.equal(moved.receipt.version, 2);
  // 新 start=2027-03-02T09:00 NY=14:00Z === 可信执行时钟 2027-03-02T14:00:00Z → TIME_IN_PAST；数据不动。
  // 故意传更早参考 now='2027-03-02T08:00' NY（13:00Z）证明参考 now 不决定合法性。
  assertFailure(updateItem(actor, 't15-eq', id, { start: '2027-03-02T09:00' }, 2, { now: '2027-03-02T08:00', timeZone: TZ_NY, deps: { clock: clockFixed(Date.parse('2027-03-02T14:00:00Z')) } }), 'TIME_IN_PAST', 400);
  assert.equal(rawRow(id).version, 2);
  assert.equal(rawRow(id).start_at, '2027-03-02T14:00:00.000Z');
  // 小数秒 naive 在 NY：09:00:00.123 → 14:00:00.123Z（保留 ms）。
  const nyFrac = updateItem(actor, 't15-frac', id, { start: '2027-03-02T09:00:00.123' }, 2, { timeZone: TZ_NY });
  assert.equal(nyFrac.ok, true, JSON.stringify(nyFrac));
  assert.equal(nyFrac.event.start, '2027-03-02T14:00:00.123Z');
  assert.equal(nyFrac.event.end, '2027-03-02T15:30:00.000Z');
  assert.equal(nyFrac.receipt.version, 3);
  // NY allDay 更新：纯日期 start + allDay:true 在 NY 合法（当地 00:00 → 05:00Z）；换成上海时区同毫秒不是当地 00:00 → 拒绝。
  const nyAllDay2 = createItem(actor, 't15-ny-ad2', { title: 'NY 全天待改', start: '2027-03-05T05:00:00Z', allDay: true }, { timeZone: TZ_NY });
  assert.equal(nyAllDay2.ok, true, JSON.stringify(nyAllDay2));
  const adId = nyAllDay2.receipt.entityId;
  const adMoved = updateItem(actor, 't15-ad-move', adId, { start: '2027-03-06', allDay: true }, 1, { timeZone: TZ_NY });
  assert.equal(adMoved.ok, true, JSON.stringify(adMoved));
  assert.equal(adMoved.event.start, '2027-03-06T05:00:00.000Z');
  assert.equal(adMoved.event.allDay, true);
  assert.equal(adMoved.receipt.version, 2);
  assertFailure(updateItem(actor, 't15-ad-sh', adId, { start: '2027-03-07T05:00:00Z', allDay: true }, 2, { timeZone: 'Asia/Shanghai' }), 'ALL_DAY_TIME_INVALID', 400);
  assert.equal(rawRow(adId).version, 2);
});

test('B2 宿主时区无关：TZ=UTC / America/New_York / Asia/Shanghai / Pacific/Kiritimati 下 create/update（默认上海 naive 小数秒 + NY naive）结果完全一致', () => {
  const kernelUrl = pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'execution', 'calendarKernel.js')).href;
  // operationId 是全局主键：每个 TZ 子进程用各自的 tag 派生唯一 opId/key（同一 actor 也会按 TZ 不同而不同）。
  const script = [
    'import { createCalendarItem, updateCalendarItem } from ' + JSON.stringify(kernelUrl) + ';',
    'const tag = process.env.TZ.replace(/[^A-Za-z0-9]+/g, "-");',
    'const actor = "kernel-tz-" + tag;',
    'const trustedClock = () => Date.parse("2026-12-17T04:00:00.000Z");',
    'const created = createCalendarItem({ actor, operationId: "op-t16-" + tag, idempotencyKey: "key-t16-" + tag, now: "2026-12-17T12:00:00", input: { title: "TZ 默认时区", start: "2027-03-01T09:00:00.123", reminders: [1] } }, { clock: trustedClock });',
    'const ny = createCalendarItem({ actor: actor + "-ny", operationId: "op-t16-ny-" + tag, idempotencyKey: "key-t16-ny-" + tag, now: "2026-12-17T12:00:00", timeZone: "America/New_York", input: { title: "TZ NY", start: "2027-03-02T09:00", allDay: false } }, { clock: trustedClock });',
    'const updated = updateCalendarItem({ actor, id: created.receipt.entityId, patch: { start: "2027-03-03T09:00:00.123" }, expectedVersion: 1, operationId: "op-t16-u-" + tag, idempotencyKey: "key-t16-u-" + tag, now: "2026-12-17T12:00:00" }, { clock: trustedClock });',
    'const hostNaive = new Date("2027-03-01T09:00:00").toISOString();',
    'process.stdout.write(JSON.stringify({ created, ny, updated, hostNaive }));',
  ].join('\n');
  const hostNaiveByTz = {
    'UTC': '2027-03-01T09:00:00.000Z',
    'America/New_York': '2027-03-01T14:00:00.000Z',
    'Asia/Shanghai': '2027-03-01T01:00:00.000Z',
    'Pacific/Kiritimati': '2027-02-28T19:00:00.000Z',
  };
  for (const [tz, expectedHostNaive] of Object.entries(hostNaiveByTz)) {
    const stdout = execFileSync(process.execPath, ['--no-warnings', '--input-type=module', '-e', script], {
      cwd: ROOT,
      env: { ...process.env, TZ: tz },
      encoding: 'utf8',
      timeout: 60000,
      windowsHide: true,
    });
    const out = JSON.parse(stdout);
    assert.equal(out.hostNaive, expectedHostNaive, 'TZ=' + tz + ' 的 host-local Date 解析确实随环境变化（证明 TZ 生效）');
    assert.equal(out.created.ok, true, 'TZ=' + tz + ' created: ' + JSON.stringify(out.created));
    assert.equal(out.created.event.start, '2027-03-01T01:00:00.123Z', 'TZ=' + tz + ' 默认上海 naive 小数秒');
    assert.equal(out.created.receipt.start, '2027-03-01T01:00:00.123Z', 'TZ=' + tz);
    assert.equal(out.created.event.timeZone, 'Asia/Shanghai', 'TZ=' + tz + ' 缺省 timeZone 持久化为 Asia/Shanghai');
    assert.equal(out.created.receipt.timeZone, 'Asia/Shanghai', 'TZ=' + tz);
    assert.equal(out.ny.ok, true, 'TZ=' + tz + ' ny: ' + JSON.stringify(out.ny));
    assert.equal(out.ny.event.start, '2027-03-02T14:00:00.000Z', 'TZ=' + tz + ' NY naive');
    assert.equal(out.ny.event.timeZone, 'America/New_York', 'TZ=' + tz + ' 显式 NY timeZone 持久化');
    assert.equal(out.ny.receipt.timeZone, 'America/New_York', 'TZ=' + tz);
    assert.equal(out.updated.ok, true, 'TZ=' + tz + ' updated: ' + JSON.stringify(out.updated));
    assert.equal(out.updated.event.start, '2027-03-03T01:00:00.123Z', 'TZ=' + tz + ' update 默认上海 naive 小数秒');
    assert.equal(out.updated.event.timeZone, 'Asia/Shanghai', 'TZ=' + tz + ' update 未传 timeZone 保留既有默认时区');
    assert.equal(out.updated.receipt.version, 2, 'TZ=' + tz);
  }
});

// ==================== 11b. Phase 1.5B：时区持久化（migration 061） ====================

test('P1.5B 时区持久化：create 落库 time_zone（默认上海 / 显式 NY）；eventView/list/occurrenceView 带 timeZone；update 未传 timeZone 沿用当前时区（NY naive/allDay/reminders 按 NY 解析、不落成上海）', () => {
  const actor = 'kernel-tz-persist-owner';
  const TZ_NY = 'America/New_York';
  const TZ_SH = 'Asia/Shanghai';

  // 缺省 timeZone → 默认 Asia/Shanghai（显式落库，不依赖列默认）。
  const sh = createItem(actor, 'tz-sh', { title: '默认上海', start: '2027-03-01T09:00', reminders: [10] });
  assert.equal(sh.ok, true, JSON.stringify(sh));
  assert.equal(sh.event.timeZone, TZ_SH);
  assert.equal(sh.receipt.timeZone, TZ_SH);
  assert.equal(rawRow(sh.receipt.entityId).time_zone, TZ_SH);
  assert.equal(sh.event.start, '2027-03-01T01:00:00.000Z');

  // 显式 NY 全天：纯日期按 NY 当地 00:00 = 05:00Z（EST，UTC-5）；[0] 提醒 fireAt=start 仍 > now。
  const nyAllDay = createItem(actor, 'tz-ny-allday', { title: 'NY 全天', start: '2027-03-01', allDay: true, reminders: [0] }, { timeZone: TZ_NY });
  assert.equal(nyAllDay.ok, true, JSON.stringify(nyAllDay));
  assert.equal(nyAllDay.event.timeZone, TZ_NY);
  assert.equal(nyAllDay.receipt.timeZone, TZ_NY);
  assert.equal(rawRow(nyAllDay.receipt.entityId).time_zone, TZ_NY);
  assert.equal(nyAllDay.event.start, '2027-03-01T05:00:00.000Z');
  assert.equal(nyAllDay.event.allDay, true);
  assert.deepEqual(nyAllDay.event.reminders, [0]);
  const nyAllDayId = nyAllDay.receipt.entityId;
  // 只改 reminders（不带 timeZone）→ 按当前 NY 校验，时间/时区均保留 NY。
  const nyAllDayRem = updateItem(actor, 'tz-ny-allday-rem', nyAllDayId, { reminders: [0] }, 1);
  assert.equal(nyAllDayRem.ok, true, JSON.stringify(nyAllDayRem));
  assert.equal(nyAllDayRem.event.timeZone, TZ_NY);
  assert.equal(rawRow(nyAllDayId).time_zone, TZ_NY);
  assert.deepEqual(nyAllDayRem.receipt.changedFields, ['reminders']);
  assert.equal(nyAllDayRem.event.start, '2027-03-01T05:00:00.000Z');
  // 只改 title（不带 timeZone）→ 仍保留 NY。
  const nyAllDayTitle = updateItem(actor, 'tz-ny-allday-title', nyAllDayId, { title: 'NY 全天改名' }, 2);
  assert.equal(nyAllDayTitle.ok, true, JSON.stringify(nyAllDayTitle));
  assert.equal(nyAllDayTitle.event.timeZone, TZ_NY);
  assert.equal(rawRow(nyAllDayId).time_zone, TZ_NY);

  // 显式 NY 定时：naive 09:00 EST → 14:00Z；end 10:30 → 15:30Z。
  const nyTimed = createItem(actor, 'tz-ny-timed', { title: 'NY 会议', start: '2027-03-02T09:00', end: '2027-03-02T10:30', reminders: [60] }, { timeZone: TZ_NY });
  assert.equal(nyTimed.ok, true, JSON.stringify(nyTimed));
  assert.equal(nyTimed.event.timeZone, TZ_NY);
  assert.equal(nyTimed.event.start, '2027-03-02T14:00:00.000Z');
  assert.equal(nyTimed.event.end, '2027-03-02T15:30:00.000Z');
  assert.equal(rawRow(nyTimed.receipt.entityId).time_zone, TZ_NY);
  const nyId = nyTimed.receipt.entityId;

  // kernel 亦容忍把时区放在 input 内（与 HTTP POST body 一致）：顶层缺省时以 input.timeZone 为生效时区并落库。
  const innerNy = createItem(actor, 'tz-inner-ny', { title: 'input 内时区', start: '2027-03-02T09:00', timeZone: TZ_NY });
  assert.equal(innerNy.ok, true, JSON.stringify(innerNy));
  assert.equal(innerNy.event.timeZone, TZ_NY);
  assert.equal(innerNy.event.start, '2027-03-02T14:00:00.000Z');
  assert.equal(rawRow(innerNy.receipt.entityId).time_zone, TZ_NY);
  // 顶层与 input 内同时提供且不一致 → INVALID_INPUT 400（begin 前拒绝，不写账本/不写库）。
  const ledgerBeforeConflict = ledgerCount();
  assertFailure(createItem(actor, 'tz-inner-conflict', { title: '时区冲突', start: '2027-03-02T09:00', timeZone: TZ_NY }, { timeZone: TZ_SH }), 'INVALID_INPUT', 400);
  assert.equal(ledgerCount(), ledgerBeforeConflict, 'timeZone 冲突在 begin 前拒绝');
  assert.equal(countTitle(actor, '时区冲突'), 0);

  // 读取路径：get / list / occurrenceView 都带 timeZone（旧事件默认上海）。
  assert.equal(getCalendarItem({ actor, id: nyId }).event.timeZone, TZ_NY);
  const listed = listCalendarItems({ actor });
  assert.equal(listed.items.find((e) => e.id === nyId).timeZone, TZ_NY);
  assert.equal(listed.items.find((e) => e.id === sh.receipt.entityId).timeZone, TZ_SH);
  const occ = contract.occurrenceView(nyTimed.event, { startMs: Date.parse(nyTimed.event.start), endMs: Date.parse(nyTimed.event.end), allDay: false, dayKey: '2027-03-02' });
  assert.equal(occ.timeZone, TZ_NY, 'occurrenceView 加性带 timeZone');
  assert.equal(contract.occurrenceView(sh.event, { startMs: sh.event.startMs ?? Date.parse(sh.event.start), dayKey: '2027-03-01' }).timeZone, TZ_SH);

  // 只改 reminders、不带 timeZone：按当前 NY 校验成功，不落成上海。
  const remOnly = updateItem(actor, 'tz-ny-rem', nyId, { reminders: [30, 5] }, 1);
  assert.equal(remOnly.ok, true, JSON.stringify(remOnly));
  assert.equal(remOnly.event.timeZone, TZ_NY);
  assert.equal(remOnly.receipt.timeZone, TZ_NY);
  assert.deepEqual(remOnly.event.reminders, [5, 30]);
  assert.equal(rawRow(nyId).time_zone, TZ_NY);
  assert.deepEqual(remOnly.receipt.changedFields, ['reminders']);
  assert.equal(remOnly.event.start, '2027-03-02T14:00:00.000Z');
  const replayOp = getCalendarOperation({ actor, operationId: 'op-tz-ny-rem' });
  assert.equal(replayOp.status, 'succeeded');
  assert.equal(replayOp.result.receipt.timeZone, TZ_NY);
  assert.equal(replayOp.result.event.timeZone, TZ_NY);

  // 只改 title、不带 timeZone：保留 NY。
  const titleOnly = updateItem(actor, 'tz-ny-title', nyId, { title: 'NY 改名' }, 2);
  assert.equal(titleOnly.ok, true, JSON.stringify(titleOnly));
  assert.equal(titleOnly.event.timeZone, TZ_NY);
  assert.equal(rawRow(nyId).time_zone, TZ_NY);

  // 不带 timeZone 改 start/end（naive）→ 必须按当前 NY 解析：09:00 EST → 14:00Z（不是上海 01:00Z）；仍保留 NY。
  const moved = updateItem(actor, 'tz-ny-move', nyId, { start: '2027-03-03T09:00', end: '2027-03-03T10:30' }, 3);
  assert.equal(moved.ok, true, JSON.stringify(moved));
  assert.equal(moved.event.start, '2027-03-03T14:00:00.000Z');
  assert.equal(moved.event.end, '2027-03-03T15:30:00.000Z');
  assert.equal(moved.event.timeZone, TZ_NY);
  assert.equal(rawRow(nyId).time_zone, TZ_NY);

  // 显式同一时区（与当前 NY 相同）只改 reminders：允许，写回同值；changedFields 含 timeZone（显式写列）。
  const sameTz = updateItem(actor, 'tz-ny-same', nyId, { reminders: [15] }, 4, { timeZone: TZ_NY });
  assert.equal(sameTz.ok, true, JSON.stringify(sameTz));
  assert.equal(sameTz.event.timeZone, TZ_NY);
  assert.deepEqual(sameTz.event.reminders, [15]);
  assert.equal(rawRow(nyId).time_zone, TZ_NY);
  assert.deepEqual(sameTz.receipt.changedFields, ['timeZone', 'reminders']);

  // 不带 timeZone 改 start 为纯日期 + allDay:true → 按 NY 当地 00:00（05:00Z）解析并校验；仍保留 NY。
  //（旧 end=2027-03-03T15:30Z 早于新 start → 同 patch 清空 end；旧提醒正数在 allDay 下非法 → 换成 [0]。）
  const nyDayMoved = updateItem(actor, 'tz-ny-day', nyId, { start: '2027-03-04', allDay: true, end: null, reminders: [0] }, 5);
  assert.equal(nyDayMoved.ok, true, JSON.stringify(nyDayMoved));
  assert.equal(nyDayMoved.event.start, '2027-03-04T05:00:00.000Z');
  assert.equal(nyDayMoved.event.end, null);
  assert.equal(nyDayMoved.event.allDay, true);
  assert.equal(nyDayMoved.event.timeZone, TZ_NY);
  assert.equal(rawRow(nyId).time_zone, TZ_NY);
  assert.deepEqual(nyDayMoved.receipt.changedFields, ['start', 'end', 'allDay', 'reminders']);

  // 显式同一时区 + 只改 title：allDay 最终态在 NY 仍合法（05:00Z 是 NY 当地 00:00）→ 允许。
  const sameTzTitle = updateItem(actor, 'tz-ny-same-title', nyId, { title: 'NY 全天最终' }, 6, { timeZone: TZ_NY });
  assert.equal(sameTzTitle.ok, true, JSON.stringify(sameTzTitle));
  assert.equal(sameTzTitle.event.timeZone, TZ_NY);
  assert.deepEqual(sameTzTitle.receipt.changedFields, ['title', 'timeZone']);
  assert.equal(rawRow(nyId).time_zone, TZ_NY);
  // kernel 亦容忍把 timeZone 放在 patch 内（与 HTTP PATCH body 一致）：与当前 NY 相同 → 允许；不算换时区。
  const patchTzSame = updateItem(actor, 'tz-ny-patchtz-same', nyId, { title: 'patch 内同时区', timeZone: TZ_NY }, 7);
  assert.equal(patchTzSame.ok, true, JSON.stringify(patchTzSame));
  assert.equal(patchTzSame.event.timeZone, TZ_NY);
  assert.equal(patchTzSame.event.title, 'patch 内同时区');
  assert.equal(rawRow(nyId).time_zone, TZ_NY);
});

test('P1.5B 换时区安全规则：显式不同 timeZone 且未触及 start/allDay → TIMEZONE_CHANGE_REQUIRES_TIME（不改数据）；触及 start/allDay → 按新时区校验并落库；allDay 不一致拒绝；CAS/非法时区不受影响', () => {
  const actor = 'kernel-tz-change-owner';
  const TZ_NY = 'America/New_York';
  const TZ_SH = 'Asia/Shanghai';
  const base = createItem(actor, 'tzc-base', { title: '上海定时', start: '2027-03-02T09:00', end: '2027-03-02T10:30', reminders: [60] });
  assert.equal(base.ok, true, JSON.stringify(base));
  assert.equal(base.event.timeZone, TZ_SH);
  assert.equal(base.receipt.timeZone, TZ_SH);
  assert.equal(rawRow(base.receipt.entityId).time_zone, TZ_SH);
  const id = base.receipt.entityId;
  const snap = rawRow(id);

  // 不同时区 + 只改 title / reminders / end（均未触及 start/allDay）→ 拒绝，不改数据/版本。
  for (const [tag, patch] of [
    ['title', { title: '不应改' }],
    ['reminders', { reminders: [30] }],
    ['end', { end: '2027-03-02T11:00:00+08:00' }],
  ]) {
    const r = updateItem(actor, 'tzc-bad-' + tag, id, patch, 1, { timeZone: TZ_NY });
    assertFailure(r, 'TIMEZONE_CHANGE_REQUIRES_TIME', 400);
    assert.equal(r.retryable, false);
    assert.deepEqual(rawRow(id), snap, '拒绝换时区不得改数据: ' + tag);
  }
  const failedOp = getCalendarOperation({ actor, operationId: 'op-tzc-bad-title' });
  assert.equal(failedOp.status, 'failed');
  assert.equal(failedOp.result.code, 'TIMEZONE_CHANGE_REQUIRES_TIME');

  // 显式不同时区 + start/end（按新时区 NY 解析）→ 允许换时区并落库；fireAt 重算仍 > now。
  const switched = updateItem(actor, 'tzc-switch-ny', id, { start: '2027-03-02T09:00', end: '2027-03-02T10:30' }, 1, { timeZone: TZ_NY });
  assert.equal(switched.ok, true, JSON.stringify(switched));
  assert.equal(switched.event.timeZone, TZ_NY);
  assert.equal(switched.receipt.timeZone, TZ_NY);
  assert.equal(switched.event.start, '2027-03-02T14:00:00.000Z');
  assert.equal(switched.event.end, '2027-03-02T15:30:00.000Z');
  assert.equal(switched.receipt.version, 2);
  assert.equal(rawRow(id).time_zone, TZ_NY);
  assert.deepEqual(switched.receipt.changedFields, ['start', 'end', 'timeZone']);
  const switchedOp = getCalendarOperation({ actor, operationId: 'op-tzc-switch-ny' });
  assert.equal(switchedOp.status, 'succeeded');
  assert.equal(switchedOp.result.receipt.timeZone, TZ_NY);

  // 换回上海：显式不同时区 + start/end → 按上海墙上时间解析（09:00 → 01:00Z）。
  const back = updateItem(actor, 'tzc-back-sh', id, { start: '2027-03-03T09:00', end: '2027-03-03T10:30' }, 2, { timeZone: TZ_SH });
  assert.equal(back.ok, true, JSON.stringify(back));
  assert.equal(back.event.timeZone, TZ_SH);
  assert.equal(back.event.start, '2027-03-03T01:00:00.000Z');
  assert.equal(rawRow(id).time_zone, TZ_SH);
  assert.equal(back.receipt.version, 3);

  // 几何巧合：上海定时 2027-03-02T05:00:00Z = NY 2027-03-02 00:00 EST。显式换 NY + 只改 allDay（触及 allDay，允许进入校验）。
  const five = createItem(actor, 'tzc-five', { title: '碰巧 NY 零点', start: '2027-03-02T05:00:00Z' });
  assert.equal(five.ok, true, JSON.stringify(five));
  assert.equal(five.event.timeZone, TZ_SH);
  const fiveId = five.receipt.entityId;
  const toNyDay = updateItem(actor, 'tzc-five-allday', fiveId, { allDay: true }, 1, { timeZone: TZ_NY });
  assert.equal(toNyDay.ok, true, JSON.stringify(toNyDay));
  assert.equal(toNyDay.event.timeZone, TZ_NY);
  assert.equal(toNyDay.event.allDay, true);
  assert.equal(toNyDay.event.start, '2027-03-02T05:00:00.000Z');
  assert.equal(rawRow(fiveId).time_zone, TZ_NY);
  assert.deepEqual(toNyDay.receipt.changedFields, ['allDay', 'timeZone']);

  // task-59（B2）：current allDay 已是 true，再提交 {allDay:true} 并非真实语义变化 → 不允许借此换时区：
  // TIMEZONE_CHANGE_REQUIRES_TIME（400），不改数据/版本（更早版本会进入校验报 ALL_DAY_TIME_INVALID）。
  const badDay = updateItem(actor, 'tzc-five-bad', fiveId, { allDay: true }, 2, { timeZone: TZ_SH });
  assertFailure(badDay, 'TIMEZONE_CHANGE_REQUIRES_TIME', 400);
  assert.equal(rawRow(fiveId).time_zone, TZ_NY);
  assert.equal(rawRow(fiveId).version, 2);
  assert.equal(rawRow(fiveId).start_at, '2027-03-02T05:00:00.000Z');

  // 显式换时区 + 新 start（纯日期按新时区 SH 解析为当地 00:00 → 前一日 16:00Z）+ allDay=true → 允许落库。
  const goodDay = updateItem(actor, 'tzc-five-good', fiveId, { start: '2027-03-03', allDay: true }, 2, { timeZone: TZ_SH });
  assert.equal(goodDay.ok, true, JSON.stringify(goodDay));
  assert.equal(goodDay.event.start, '2027-03-02T16:00:00.000Z');
  assert.equal(goodDay.event.timeZone, TZ_SH);
  assert.equal(goodDay.event.allDay, true);
  assert.equal(rawRow(fiveId).time_zone, TZ_SH);
  assert.equal(goodDay.receipt.version, 3);
  assert.deepEqual(goodDay.receipt.changedFields, ['start', 'allDay', 'timeZone']);

  // 换时区不绕过时间规则：新 start 过去 → TIME_IN_PAST，不改数据。
  assertFailure(updateItem(actor, 'tzc-past', fiveId, { start: '2026-12-16T09:00' }, 3, { timeZone: TZ_NY }), 'TIME_IN_PAST', 400);
  assert.equal(rawRow(fiveId).time_zone, TZ_SH);
  assert.equal(rawRow(fiveId).version, 3);
  // 换时区请求同样受 CAS 保护：陈旧 expectedVersion → 409 VERSION_CONFLICT，不改时区/版本。
  assertFailure(updateItem(actor, 'tzc-stale', fiveId, { start: '2027-03-04', allDay: true }, 1, { timeZone: TZ_NY }), 'VERSION_CONFLICT', 409);
  assert.equal(rawRow(fiveId).time_zone, TZ_SH);
  assert.equal(rawRow(fiveId).version, 3);
  assert.equal(rawRow(fiveId).start_at, '2027-03-02T16:00:00.000Z');
  // 非法时区（显式）→ TIMEZONE_INVALID 400，不改数据、不写账本。
  const ledgerBefore = ledgerCount();
  assertFailure(updateItem(actor, 'tzc-badtz', fiveId, { title: '不应改' }, 3, { timeZone: 'Mars/Phobos' }), 'TIMEZONE_INVALID', 400);
  assert.equal(ledgerCount(), ledgerBefore, 'TIMEZONE_INVALID 在 begin 前拒绝，不写账本');
  assert.equal(rawRow(fiveId).version, 3);
  assert.equal(rawRow(fiveId).title, '碰巧 NY 零点');
  // 顶层 input.timeZone 与 patch.timeZone 同时提供且不一致 → INVALID_INPUT 400，不改数据。
  assertFailure(updateItem(actor, 'tzc-conflict', fiveId, { start: '2027-03-04', allDay: true, timeZone: TZ_NY }, 3, { timeZone: TZ_SH }), 'INVALID_INPUT', 400);
  assert.equal(rawRow(fiveId).version, 3);
  assert.equal(rawRow(fiveId).time_zone, TZ_SH);
});

test('P1.5B 旧事件时区兼容：legacy 直写/缺 time_zone 无值或非法 → eventView 回落 Asia/Shanghai；kernel update 未传 timeZone 按上海校验并保留默认', () => {
  const actor = 'kernel-tz-legacy-owner';
  const TZ_SH = 'Asia/Shanghai';
  // 纯 eventView 回落：缺列（undefined）/ null / 空串 / 非 IANA 脏值 → 默认上海；合法值原样。
  const baseRow = { id: 'legacy-tz', title: '旧行', start_at: START_ISO, reminders_json: '[]' };
  assert.equal(contract.eventView(baseRow).timeZone, TZ_SH);
  assert.equal(contract.eventView({ ...baseRow, id: 'x', time_zone: null }).timeZone, TZ_SH);
  assert.equal(contract.eventView({ ...baseRow, id: 'y', time_zone: '  ' }).timeZone, TZ_SH);
  assert.equal(contract.eventView({ ...baseRow, id: 'z', time_zone: 'Mars/Olympus' }).timeZone, TZ_SH);
  assert.equal(contract.eventView({ ...baseRow, id: 'w', time_zone: 'America/New_York' }).timeZone, 'America/New_York');
  assert.equal(contract.eventView({ ...baseRow, id: 'v', time_zone: '  America/New_York  ' }).timeZone, 'America/New_York');
  assert.equal(contract.eventView(null), null);

  // legacy 直写（不传 timeZone）→ 迁移后的表落默认值；eventView 读出默认。
  const legacy = store.insertScheduleEvent(actor, { title: 'legacy 无时区', start: START_ISO, end: null, allDay: false, reminders: [10] }, { now: NOW });
  assert.equal(legacy.timeZone, TZ_SH);
  assert.equal(rawRow(legacy.id).time_zone, TZ_SH);
  // kernel 未传 timeZone 更新该旧事件：按当前（默认上海）解析 naive start 09:00 → 01:00Z（不是 NY 14:00Z），时区保持上海。
  const upd = updateItem(actor, 'tz-legacy-upd', legacy.id, { start: '2027-03-02T09:00' }, 1);
  assert.equal(upd.ok, true, JSON.stringify(upd));
  assert.equal(upd.event.timeZone, TZ_SH);
  assert.equal(upd.event.start, '2027-03-02T01:00:00.000Z');
  assert.equal(rawRow(legacy.id).time_zone, TZ_SH);
  assert.equal(upd.receipt.timeZone, TZ_SH);
  // legacy 直写显式时区也支持（写入有效值）。
  const directNy = store.insertScheduleEvent(actor, { title: 'legacy 显式 NY', start: START_ISO, end: null, allDay: false, reminders: [], timeZone: 'America/New_York' }, { now: NOW });
  assert.equal(directNy.timeZone, 'America/New_York');
  assert.equal(rawRow(directNy.id).time_zone, 'America/New_York');
  assert.throws(() => store.insertScheduleEvent(actor, { title: 'legacy 坏时区', start: START_ISO, end: null, allDay: false, reminders: [], timeZone: 'Mars/Olympus' }, { now: NOW }), /invalid_time_zone/);
});

test('P1.5B 复审修复（task-58）：patch.timeZone null/空白/未定义统一视为未提供（从 safePatch 剔除、不触发换时区、不写 time_zone）；顶层 timeZone null/空白同理；真正非法非空仍 TIMEZONE_INVALID；显式不同时区规则不变', () => {
  const actor = 'kernel-tz-null-owner';
  const TZ_SH = 'Asia/Shanghai';
  const TZ_NY = 'America/New_York';

  // ===== 上海（默认时区）事件 =====
  const sh = createItem(actor, 'tzn-sh', { title: 'SH null 时区', start: '2027-03-02T09:00', reminders: [60] });
  assert.equal(sh.ok, true, JSON.stringify(sh));
  assert.equal(sh.event.timeZone, TZ_SH);
  const shId = sh.receipt.entityId;
  // patch.timeZone:null → 未提供：只改 title 成功；不写 timeZone、不报 TIMEZONE_INVALID。
  const shNull = updateItem(actor, 'tzn-sh-null', shId, { title: 'SH null 改', timeZone: null }, 1);
  assert.equal(shNull.ok, true, JSON.stringify(shNull));
  assert.equal(shNull.event.timeZone, TZ_SH);
  assert.equal(shNull.event.title, 'SH null 改');
  assert.equal(rawRow(shId).time_zone, TZ_SH);
  assert.deepEqual(shNull.receipt.changedFields, ['title']);
  assert.equal(shNull.receipt.version, 2);
  // patch.timeZone:'   ' → 未提供：只改 title 成功；changedFields 不含 timeZone。
  const shBlank = updateItem(actor, 'tzn-sh-blank', shId, { title: 'SH 空白改', timeZone: '   ' }, 2);
  assert.equal(shBlank.ok, true, JSON.stringify(shBlank));
  assert.equal(shBlank.event.timeZone, TZ_SH);
  assert.equal(shBlank.event.title, 'SH 空白改');
  assert.deepEqual(shBlank.receipt.changedFields, ['title']);
  assert.equal(rawRow(shId).time_zone, TZ_SH);
  assert.equal(shBlank.receipt.version, 3);
  // patch.timeZone:'' + reminders → 未提供：reminders 正常校验/写入，time_zone 不变。
  const shEmptyRem = updateItem(actor, 'tzn-sh-empty', shId, { reminders: [30], timeZone: '' }, 3);
  assert.equal(shEmptyRem.ok, true, JSON.stringify(shEmptyRem));
  assert.equal(shEmptyRem.event.timeZone, TZ_SH);
  assert.deepEqual(shEmptyRem.event.reminders, [30]);
  assert.deepEqual(shEmptyRem.receipt.changedFields, ['reminders']);
  assert.equal(rawRow(shId).time_zone, TZ_SH);
  assert.equal(shEmptyRem.receipt.version, 4);
  // 只有 null/空白/空串 timeZone 的 patch → 视为未提供 → 无有效字段 → PATCH_INVALID 400；不写库。
  for (const [tag, tz] of [['null', null], ['blank', '   '], ['empty', '']]) {
    const beforeRow = rawRow(shId);
    assertFailure(updateItem(actor, 'tzn-sh-only-' + tag, shId, { timeZone: tz }, 4), 'PATCH_INVALID', 400);
    assert.deepEqual(rawRow(shId), beforeRow, '只有空值 timeZone 的 patch 不写库: ' + tag);
  }
  // 顶层 input.timeZone:null / 空白 / 空串 → 未提供 → 沿用当前 SH；不写 timeZone。
  let shVer = 4;
  for (const [tag, tz] of [['null', null], ['blank', '   '], ['empty', '']]) {
    const r = updateItem(actor, 'tzn-sh-top-' + tag, shId, { title: 'SH 顶层 ' + tag }, shVer, { timeZone: tz });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.event.timeZone, TZ_SH);
    assert.deepEqual(r.receipt.changedFields, ['title']);
    assert.equal(rawRow(shId).time_zone, TZ_SH);
    shVer += 1;
  }
  // 真正非法非空 patch.timeZone（字符串/数字/对象/布尔）仍 TIMEZONE_INVALID 400，且在 begin 前拒绝（不写账本）。
  let ledgerBefore = ledgerCount();
  for (const tz of ['Mars/Phobos', 123, {}, true]) {
    assertFailure(updateItem(actor, 'tzn-sh-badtz-' + String(tz), shId, { title: '不应改', timeZone: tz }, shVer), 'TIMEZONE_INVALID', 400);
  }
  assert.equal(ledgerCount(), ledgerBefore, '非法非空 patch.timeZone 在 begin 前拒绝');
  assert.equal(rawRow(shId).version, shVer);
  assert.equal(rawRow(shId).time_zone, TZ_SH);
  // 显式不同时区 + 未触及 start/allDay → 仍 TIMEZONE_CHANGE_REQUIRES_TIME。
  assertFailure(updateItem(actor, 'tzn-sh-chg', shId, { title: '不应改' }, shVer, { timeZone: TZ_NY }), 'TIMEZONE_CHANGE_REQUIRES_TIME', 400);
  assert.equal(rawRow(shId).version, shVer);
  // 显式不同时区 + start（naive 按新时区 NY 解析）→ 仍允许并落库 NY。
  const shToNy = updateItem(actor, 'tzn-sh-to-ny', shId, { start: '2027-03-03T09:00' }, shVer, { timeZone: TZ_NY });
  assert.equal(shToNy.ok, true, JSON.stringify(shToNy));
  assert.equal(shToNy.event.timeZone, TZ_NY);
  assert.equal(shToNy.event.start, '2027-03-03T14:00:00.000Z');
  assert.deepEqual(shToNy.event.reminders, [30]);
  assert.deepEqual(shToNy.receipt.changedFields, ['start', 'timeZone']);
  assert.equal(rawRow(shId).time_zone, TZ_NY);
  assert.equal(rawRow(shId).version, shVer + 1);

  // ===== NY（非默认时区）事件 =====
  const ny = createItem(actor, 'tzn-ny', { title: 'NY null 时区', start: '2027-03-02T09:00', reminders: [60] }, { timeZone: TZ_NY });
  assert.equal(ny.ok, true, JSON.stringify(ny));
  assert.equal(ny.event.timeZone, TZ_NY);
  assert.equal(ny.event.start, '2027-03-02T14:00:00.000Z');
  const nyId = ny.receipt.entityId;
  // 顶层 timeZone:null（未提供）+ patch.timeZone:'America/New_York'（与当前相同）→ 不算换时区；显式同值可写回。
  const nyPatchTz = updateItem(actor, 'tzn-ny-patchtz', nyId, { title: 'NY 顶层 null + patch 同时区', timeZone: TZ_NY }, 1, { timeZone: null });
  assert.equal(nyPatchTz.ok, true, JSON.stringify(nyPatchTz));
  assert.equal(nyPatchTz.event.timeZone, TZ_NY);
  assert.equal(nyPatchTz.event.title, 'NY 顶层 null + patch 同时区');
  assert.deepEqual(nyPatchTz.receipt.changedFields, ['title', 'timeZone']);
  assert.equal(rawRow(nyId).time_zone, TZ_NY);
  assert.equal(nyPatchTz.receipt.version, 2);
  // patch.timeZone:null → 未提供：改 title 成功；time_zone 保持 NY、不触发换时区、不报 TIMEZONE_INVALID。
  const nyNull = updateItem(actor, 'tzn-ny-null', nyId, { title: 'NY null 改', timeZone: null }, 2);
  assert.equal(nyNull.ok, true, JSON.stringify(nyNull));
  assert.equal(nyNull.event.timeZone, TZ_NY);
  assert.equal(nyNull.event.title, 'NY null 改');
  assert.deepEqual(nyNull.receipt.changedFields, ['title']);
  assert.equal(rawRow(nyId).time_zone, TZ_NY);
  assert.equal(nyNull.receipt.version, 3);
  // patch.timeZone:'   ' + reminders → 未提供：按当前 NY 校验成功（fireAt 13:30Z > now）；time_zone 仍 NY。
  const nyBlankRem = updateItem(actor, 'tzn-ny-blank', nyId, { reminders: [30], timeZone: '   ' }, 3);
  assert.equal(nyBlankRem.ok, true, JSON.stringify(nyBlankRem));
  assert.equal(nyBlankRem.event.timeZone, TZ_NY);
  assert.deepEqual(nyBlankRem.event.reminders, [30]);
  assert.deepEqual(nyBlankRem.receipt.changedFields, ['reminders']);
  assert.equal(rawRow(nyId).time_zone, TZ_NY);
  assert.equal(nyBlankRem.receipt.version, 4);
  // patch.timeZone:'' + naive start → 视为未提供 → 仍按当前 NY 解析（09:00 → 14:00Z），不落成上海 01:00Z；不重写 time_zone。
  const nyEmptyStart = updateItem(actor, 'tzn-ny-empty-start', nyId, { start: '2027-03-03T09:00', timeZone: '' }, 4);
  assert.equal(nyEmptyStart.ok, true, JSON.stringify(nyEmptyStart));
  assert.equal(nyEmptyStart.event.timeZone, TZ_NY);
  assert.equal(nyEmptyStart.event.start, '2027-03-03T14:00:00.000Z');
  assert.deepEqual(nyEmptyStart.receipt.changedFields, ['start']);
  assert.equal(rawRow(nyId).time_zone, TZ_NY);
  assert.equal(nyEmptyStart.receipt.version, 5);
  // 顶层 input.timeZone:null / 空白 / 空串 → 未提供 → 沿用当前 NY（不报错、不落成上海、不写 timeZone）。
  let nyVer = 5;
  for (const [tag, tz] of [['null', null], ['blank', '   '], ['empty', '']]) {
    const r = updateItem(actor, 'tzn-ny-top-' + tag, nyId, { title: 'NY 顶层 ' + tag }, nyVer, { timeZone: tz });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.event.timeZone, TZ_NY);
    assert.deepEqual(r.receipt.changedFields, ['title']);
    assert.equal(rawRow(nyId).time_zone, TZ_NY);
    nyVer += 1;
  }
  // 顶层 null（未提供）+ patch.timeZone:'Asia/Shanghai'（显式不同）+ 未触及 start/allDay → 仍受换时区规则约束。
  assertFailure(updateItem(actor, 'tzn-ny-null-top-diff', nyId, { title: '不应改', timeZone: TZ_SH }, nyVer, { timeZone: null }), 'TIMEZONE_CHANGE_REQUIRES_TIME', 400);
  assert.equal(rawRow(nyId).version, nyVer);
  assert.equal(rawRow(nyId).time_zone, TZ_NY);
  // 只有空值 patch.timeZone（无其他字段）→ 视为未提供 → PATCH_INVALID 400；不写时区/版本。
  for (const [tag, tz] of [['null', null], ['blank', '   '], ['empty', '']]) {
    const beforeRow = rawRow(nyId);
    assertFailure(updateItem(actor, 'tzn-ny-only-' + tag, nyId, { timeZone: tz }, nyVer), 'PATCH_INVALID', 400);
    assert.deepEqual(rawRow(nyId), beforeRow, '只有空值 timeZone 的 patch 不写库: ' + tag);
  }
  // 真正非法非空 patch.timeZone 在 NY 事件上仍 TIMEZONE_INVALID（begin 前拒绝、不写账本、不改数据）。
  ledgerBefore = ledgerCount();
  for (const tz of ['Mars/Phobos', 'Not/AZone', 123, {}, true, []]) {
    assertFailure(updateItem(actor, 'tzn-ny-badtz-' + String(tz), nyId, { title: '不应改', timeZone: tz }, nyVer), 'TIMEZONE_INVALID', 400);
  }
  assert.equal(ledgerCount(), ledgerBefore, 'NY 事件非法非空 patch.timeZone 在 begin 前拒绝');
  assert.equal(rawRow(nyId).version, nyVer);
  assert.equal(rawRow(nyId).time_zone, TZ_NY);
  // 显式不同时区 + start（naive 按 SH 解析）→ 仍允许并落库 SH；旧提醒 [30] fireAt 仍 > now。
  const nyToSh = updateItem(actor, 'tzn-ny-to-sh', nyId, { start: '2027-03-04T09:00' }, nyVer, { timeZone: TZ_SH });
  assert.equal(nyToSh.ok, true, JSON.stringify(nyToSh));
  assert.equal(nyToSh.event.timeZone, TZ_SH);
  assert.equal(nyToSh.event.start, '2027-03-04T01:00:00.000Z');
  assert.deepEqual(nyToSh.receipt.changedFields, ['start', 'timeZone']);
  assert.equal(rawRow(nyId).time_zone, TZ_SH);
  assert.equal(rawRow(nyId).version, nyVer + 1);
});

test('P1.5B 复审修复（task-59 B2）：换时区必须提供 start 或 allDay 值真实变化 —— no-op {allDay:false} 在 current=false 时拒绝；current true→false 可换区并重验；显式换区+start 仍成功', () => {
  const actor = 'kernel-tz-b2-owner';
  const TZ_SH = 'Asia/Shanghai';
  const TZ_NY = 'America/New_York';

  // SH 定时事件（current allDay=false）：{allDay:false}+不同时区（无 start）是 no-op 绕过 → TIMEZONE_CHANGE_REQUIRES_TIME 零写。
  const sh = createItem(actor, 'b2-sh', { title: 'B2 SH 定时', start: '2027-03-02T09:00', end: '2027-03-02T10:30', reminders: [60] });
  assert.equal(sh.ok, true, JSON.stringify(sh));
  const shId = sh.receipt.entityId;
  const shSnap = rawRow(shId);
  for (const [tag, patch] of [
    ['allDay-false', { allDay: false }],
    ['allDay-false-title', { allDay: false, title: '不应改' }],
    ['allDay-false-reminders', { allDay: false, reminders: [30] }],
  ]) {
    const r = updateItem(actor, 'b2-sh-noop-' + tag, shId, patch, 1, { timeZone: TZ_NY });
    assertFailure(r, 'TIMEZONE_CHANGE_REQUIRES_TIME', 400);
    assert.deepEqual(rawRow(shId), shSnap, 'no-op allDay:false 不得借此换时区: ' + tag);
  }
  const noopOp = getCalendarOperation({ actor, operationId: 'op-b2-sh-noop-allDay-false' });
  assert.equal(noopOp.status, 'failed');
  assert.equal(noopOp.result.code, 'TIMEZONE_CHANGE_REQUIRES_TIME');
  // 显式不同时区 + allDay 真改变（false→true）→ 放行进入校验；但 start=01:00Z 在 NY 不是当地 00:00 → ALL_DAY_TIME_INVALID（不是换区被拒码）。
  assertFailure(updateItem(actor, 'b2-sh-allDay-true', shId, { allDay: true }, 1, { timeZone: TZ_NY }), 'ALL_DAY_TIME_INVALID', 400);
  assert.deepEqual(rawRow(shId), shSnap);
  // 显式换区 + start（同时给出 allDay:false 也无妨，因为有 start）：仍成功；NY 09:00–10:30 → 14:00Z–15:30Z。
  const switched = updateItem(actor, 'b2-sh-switch', shId, { start: '2027-03-02T09:00', end: '2027-03-02T10:30', allDay: false }, 1, { timeZone: TZ_NY });
  assert.equal(switched.ok, true, JSON.stringify(switched));
  assert.equal(switched.event.timeZone, TZ_NY);
  assert.equal(switched.event.start, '2027-03-02T14:00:00.000Z');
  assert.equal(switched.event.end, '2027-03-02T15:30:00.000Z');
  assert.equal(switched.event.allDay, false);
  assert.equal(rawRow(shId).time_zone, TZ_NY);
  assert.deepEqual(switched.receipt.changedFields, ['start', 'end', 'allDay', 'timeZone']);

  // NY 定时事件（current allDay=false）：{allDay:false} 换 SH → 同样 no-op 拒绝；同区 {allDay:false} 不属于换区 → 允许。
  const nyTimed = createItem(actor, 'b2-ny-timed', { title: 'B2 NY 定时', start: '2027-03-02T09:00', reminders: [60] }, { timeZone: TZ_NY });
  assert.equal(nyTimed.ok, true, JSON.stringify(nyTimed));
  assert.equal(nyTimed.event.start, '2027-03-02T14:00:00.000Z');
  const nyTimedId = nyTimed.receipt.entityId;
  const nyTimedSnap = rawRow(nyTimedId);
  assertFailure(updateItem(actor, 'b2-ny-noop', nyTimedId, { allDay: false }, 1, { timeZone: TZ_SH }), 'TIMEZONE_CHANGE_REQUIRES_TIME', 400);
  assert.deepEqual(rawRow(nyTimedId), nyTimedSnap);
  const sameTz = updateItem(actor, 'b2-ny-same', nyTimedId, { allDay: false }, 1, { timeZone: TZ_NY });
  assert.equal(sameTz.ok, true, JSON.stringify(sameTz));
  assert.equal(sameTz.event.timeZone, TZ_NY);
  assert.deepEqual(sameTz.receipt.changedFields, ['allDay', 'timeZone']);
  assert.equal(sameTz.receipt.version, 2);

  // 当前 NY allDay=true → 提交 {allDay:false} 换到 SH：真实语义变化 → 允许；allDay=false 无午夜约束，start 瞬时保持 05:00Z；
  // 最终提醒 [0] fireAt=start 仍 > now → 通过（重验）。
  const nyDay = createItem(actor, 'b2-ny-day', { title: 'B2 NY 全天', start: '2027-03-05', allDay: true, reminders: [0] }, { timeZone: TZ_NY });
  assert.equal(nyDay.ok, true, JSON.stringify(nyDay));
  const nyDayId = nyDay.receipt.entityId;
  assert.equal(nyDay.event.start, '2027-03-05T05:00:00.000Z');
  const toTimed = updateItem(actor, 'b2-ny-day-to-timed', nyDayId, { allDay: false }, 1, { timeZone: TZ_SH });
  assert.equal(toTimed.ok, true, JSON.stringify(toTimed));
  assert.equal(toTimed.event.timeZone, TZ_SH);
  assert.equal(toTimed.event.allDay, false);
  assert.equal(toTimed.event.start, '2027-03-05T05:00:00.000Z', 'allDay=false 只换时区语义，不改 start 瞬时');
  assert.equal(rawRow(nyDayId).time_zone, TZ_SH);
  assert.equal(rawRow(nyDayId).all_day, 0);
  assert.deepEqual(toTimed.receipt.changedFields, ['allDay', 'timeZone']);
  assert.equal(toTimed.receipt.version, 2);

  // 重验：过期全天 + [0] 提醒（SH）。提交 {allDay:false} 去解锁换区（NY）→ allDay 真变化放行到时间校验，
  // 但最终态 fireAt=start 已过 → REMINDER_FIRE_TIME_PAST，不改数据（时区不换、allDay 不变）。
  const pastDay = store.insertScheduleEvent(actor, {
    title: 'B2 过期全天', start: '2026-12-15T16:00:00.000Z', end: null, allDay: true, reminders: [0], timeZone: TZ_SH,
  }, { now: NOW });
  const pastSnap = rawRow(pastDay.id);
  assertFailure(updateItem(actor, 'b2-past-allday', pastDay.id, { allDay: false }, 1, { timeZone: TZ_NY }), 'REMINDER_FIRE_TIME_PAST', 400);
  assert.deepEqual(rawRow(pastDay.id), pastSnap, '重验失败不得换时区/改 allDay');
  assert.equal(rawRow(pastDay.id).time_zone, TZ_SH);
  assert.equal(rawRow(pastDay.id).all_day, 1);
});

test('P1.5B 收窄（task-59 B3）：禁止非默认时区 + repeat（create/update/旧脏数据冻结）；上海 repeat 正常；清 repeat 或改回上海可解除', () => {
  const actor = 'kernel-tz-b3-owner';
  const TZ_SH = 'Asia/Shanghai';
  const TZ_NY = 'America/New_York';

  // —— eventContract 纯契约 ——
  const nyDraft = contract.normalizeEventInput({ title: 'NY 重复', start: '2027-03-02T09:00', timeZone: TZ_NY, repeat: 'FREQ=DAILY;COUNT=2' });
  assert.equal(nyDraft.ok, false);
  assert.equal(nyDraft.code, 'TIMEZONE_RECURRENCE_UNSUPPORTED');
  assert.match(nyDraft.message, /非默认时区/);
  assert.match(nyDraft.message, /repeat/);
  assert.match(nyDraft.message, /Asia\/Shanghai/);
  const shDraft = contract.normalizeEventInput({ title: 'SH 重复', start: '2027-03-02T09:00', repeat: 'FREQ=DAILY;COUNT=2' });
  assert.equal(shDraft.ok, true, JSON.stringify(shDraft));
  assert.equal(shDraft.value.timeZone, TZ_SH);
  assert.equal(shDraft.value.repeat, 'FREQ=DAILY;COUNT=2');
  const nyPlain = contract.normalizeEventInput({ title: 'NY 非重复', start: '2027-03-02T09:00', timeZone: TZ_NY });
  assert.equal(nyPlain.ok, true, JSON.stringify(nyPlain));
  assert.equal(nyPlain.value.timeZone, TZ_NY);
  assert.equal(nyPlain.value.repeat, null);
  const mixedPatch = contract.normalizeEventPatch({ timeZone: TZ_NY, repeat: 'FREQ=WEEKLY;COUNT=2', start: '2027-03-02T09:00' });
  assert.equal(mixedPatch.ok, false);
  assert.equal(mixedPatch.code, 'TIMEZONE_RECURRENCE_UNSUPPORTED');
  assert.equal(contract.normalizeEventPatch({ repeat: 'FREQ=WEEKLY;COUNT=2' }).ok, true, '仅 repeat 的 patch 交由调用方按合并最终态判定');
  assert.equal(contract.normalizeEventPatch({ timeZone: TZ_SH, repeat: 'FREQ=WEEKLY;COUNT=2' }).ok, true, '上海 + repeat 合法');

  // —— kernel create：NY + repeat 拒绝（零业务写/零 effect/失败入账）；上海 repeat 与 NY 非重复正常 ——
  const effectsBefore = effectCountFor(actor);
  assertFailure(createItem(actor, 'b3-ny-repeat', { title: 'NY 周会', start: '2027-03-02T09:00', repeat: 'FREQ=WEEKLY;COUNT=2' }, { timeZone: TZ_NY }), 'TIMEZONE_RECURRENCE_UNSUPPORTED', 400);
  assert.equal(countTitle(actor, 'NY 周会'), 0, 'NY + repeat create 不写行');
  assert.equal(effectCountFor(actor), effectsBefore, 'NY + repeat create 零 effect');
  const failedOp = getCalendarOperation({ actor, operationId: 'op-b3-ny-repeat' });
  assert.equal(failedOp.status, 'failed');
  assert.equal(failedOp.result.code, 'TIMEZONE_RECURRENCE_UNSUPPORTED');

  const shRep = createItem(actor, 'b3-sh-repeat', { title: 'SH 周会', start: '2027-03-02T09:00', repeat: 'FREQ=WEEKLY;COUNT=2', reminders: [30] });
  assert.equal(shRep.ok, true, JSON.stringify(shRep));
  assert.equal(shRep.event.timeZone, TZ_SH);
  assert.equal(shRep.event.repeat, 'FREQ=WEEKLY;COUNT=2');
  assert.equal(rawRow(shRep.receipt.entityId).repeat_rule, 'FREQ=WEEKLY;COUNT=2');
  assert.equal(rawRow(shRep.receipt.entityId).time_zone, TZ_SH);
  const ny = createItem(actor, 'b3-ny-plain', { title: 'NY 非重复', start: '2027-03-02T09:00', reminders: [30] }, { timeZone: TZ_NY });
  assert.equal(ny.ok, true, JSON.stringify(ny));
  const nyId = ny.receipt.entityId;
  assert.equal(rawRow(nyId).repeat_rule, null);
  assert.equal(rawRow(nyId).time_zone, TZ_NY);
  // NY 非重复：不传 tz 改 title 仍正常（task-58 回归）。
  const nyTitle = updateItem(actor, 'b3-ny-title', nyId, { title: 'NY 非重复改名' }, 1);
  assert.equal(nyTitle.ok, true, JSON.stringify(nyTitle));
  assert.equal(nyTitle.event.timeZone, TZ_NY);
  assert.equal(rawRow(nyId).version, 2);

  // —— kernel update：给 NY 事件加 repeat（含显式同时区）→ TIMEZONE_RECURRENCE_UNSUPPORTED 零写 ——
  const nySnap = rawRow(nyId);
  for (const [tag, patch, extra] of [
    ['add-repeat', { repeat: 'FREQ=DAILY;COUNT=2' }, {}],
    ['add-repeat-title', { title: '不应改', repeat: 'FREQ=DAILY;COUNT=2' }, {}],
    ['explicit-same-tz-repeat', { repeat: 'FREQ=DAILY;COUNT=2' }, { timeZone: TZ_NY }],
  ]) {
    const r = updateItem(actor, 'b3-ny-' + tag, nyId, patch, 2, extra);
    assertFailure(r, 'TIMEZONE_RECURRENCE_UNSUPPORTED', 400);
    assert.deepEqual(rawRow(nyId), nySnap, 'NY 加 repeat 不得写入: ' + tag);
  }
  // 上海重复事件改成 NY（显式换区 + start）→ 最终 NY + 继承 repeat → 拒绝；不改数据。
  const shRepId = shRep.receipt.entityId;
  const shRepSnap = rawRow(shRepId);
  assertFailure(updateItem(actor, 'b3-shrep-to-ny', shRepId, { start: '2027-03-03T09:00' }, 1, { timeZone: TZ_NY }), 'TIMEZONE_RECURRENCE_UNSUPPORTED', 400);
  assert.deepEqual(rawRow(shRepId), shRepSnap);
  // 上海重复事件改 repeat 仍正常。
  const shRepEdit = updateItem(actor, 'b3-shrep-edit', shRepId, { repeat: 'FREQ=DAILY;COUNT=3' }, 1);
  assert.equal(shRepEdit.ok, true, JSON.stringify(shRepEdit));
  assert.equal(shRepEdit.event.repeat, 'FREQ=DAILY;COUNT=3');
  assert.equal(rawRow(shRepId).repeat_rule, 'FREQ=DAILY;COUNT=3');
  assert.equal(rawRow(shRepId).time_zone, TZ_SH);
  // NY 非重复 + 显式改回上海 + start + repeat → 最终上海重复合法 → 允许落库。
  const toShRep = updateItem(actor, 'b3-ny-to-sh-repeat', nyId, { start: '2027-03-03T09:00', repeat: 'FREQ=DAILY;COUNT=2' }, 2, { timeZone: TZ_SH });
  assert.equal(toShRep.ok, true, JSON.stringify(toShRep));
  assert.equal(toShRep.event.timeZone, TZ_SH);
  assert.equal(toShRep.event.start, '2027-03-03T01:00:00.000Z');
  assert.equal(toShRep.event.repeat, 'FREQ=DAILY;COUNT=2');
  assert.equal(rawRow(nyId).time_zone, TZ_SH);
  assert.equal(rawRow(nyId).repeat_rule, 'FREQ=DAILY;COUNT=2');
  assert.equal(rawRow(nyId).version, 3);

  // —— 旧非默认重复事件（旧脏数据）：冻结策略 ——
  const live = db();
  const insertLegacySql = `INSERT INTO tomorrow_schedule_events (id, owner_id, title, start_at, end_at, all_day, location, repeat_rule, reminders_json, created_at, updated_at, time_zone, version)
    VALUES (?, ?, ?, ?, NULL, 0, NULL, ?, '[]', ?, ?, ?, 1)`;
  live.prepare(insertLegacySql).run('legacy-ny-recurring-1', actor, '旧 NY 重复一', '2027-03-02T14:00:00.000Z', 'FREQ=DAILY;COUNT=2', NOW, NOW, TZ_NY);
  live.prepare(insertLegacySql).run('legacy-ny-recurring-2', actor, '旧 NY 重复二', '2027-03-04T14:00:00.000Z', 'FREQ=WEEKLY;COUNT=2', NOW, NOW, TZ_NY);
  const legacy = getCalendarItem({ actor, id: 'legacy-ny-recurring-1' });
  assert.equal(legacy.ok, true, JSON.stringify(legacy));
  assert.equal(legacy.event.timeZone, TZ_NY);
  assert.equal(legacy.event.repeat, 'FREQ=DAILY;COUNT=2');
  const legacySnap = rawRow('legacy-ny-recurring-1');
  // 任何保留「NY + repeat」组合的更新（title/reminders/start/同值 repeat/no-op allDay）→ 拒绝，零写。
  for (const [tag, patch] of [
    ['title', { title: '不应改' }],
    ['reminders', { reminders: [30] }],
    ['start', { start: '2027-03-03T09:00' }],
    ['repeat-same', { repeat: 'FREQ=DAILY;COUNT=2' }],
    ['allDay-false', { allDay: false }],
  ]) {
    const r = updateItem(actor, 'b3-legacy-' + tag, 'legacy-ny-recurring-1', patch, 1);
    assertFailure(r, 'TIMEZONE_RECURRENCE_UNSUPPORTED', 400);
    assert.deepEqual(rawRow('legacy-ny-recurring-1'), legacySnap, '旧非默认重复事件保留组合的更新必须零写: ' + tag);
  }
  // 解除方式 1：清空 repeat（保持 NY）→ 允许；之后可按 NY 非重复继续更新。
  const cleared = updateItem(actor, 'b3-legacy-clear', 'legacy-ny-recurring-1', { repeat: null }, 1);
  assert.equal(cleared.ok, true, JSON.stringify(cleared));
  assert.equal(cleared.event.repeat, null);
  assert.equal(cleared.event.timeZone, TZ_NY);
  assert.equal(rawRow('legacy-ny-recurring-1').repeat_rule, null);
  assert.equal(rawRow('legacy-ny-recurring-1').time_zone, TZ_NY);
  assert.equal(cleared.receipt.version, 2);
  const afterClear = updateItem(actor, 'b3-legacy-after-clear', 'legacy-ny-recurring-1', { title: '旧 NY 重复一（已解除）', reminders: [30] }, 2);
  assert.equal(afterClear.ok, true, JSON.stringify(afterClear));
  assert.equal(afterClear.event.timeZone, TZ_NY);
  assert.equal(afterClear.event.repeat, null);
  assert.equal(afterClear.receipt.version, 3);
  // 解除方式 2：按换时区规则显式改回上海 + start（保留 repeat）→ 最终上海重复合法；start 按上海解析。
  const movedSh = updateItem(actor, 'b3-legacy-to-sh', 'legacy-ny-recurring-2', { start: '2027-03-05T09:00' }, 1, { timeZone: TZ_SH });
  assert.equal(movedSh.ok, true, JSON.stringify(movedSh));
  assert.equal(movedSh.event.timeZone, TZ_SH);
  assert.equal(movedSh.event.start, '2027-03-05T01:00:00.000Z');
  assert.equal(movedSh.event.repeat, 'FREQ=WEEKLY;COUNT=2');
  assert.equal(rawRow('legacy-ny-recurring-2').time_zone, TZ_SH);
  assert.equal(rawRow('legacy-ny-recurring-2').repeat_rule, 'FREQ=WEEKLY;COUNT=2');
});

// ==================== 12. B3：pending TTL 收敛（create / update / cancel / getCalendarOperation） ====================

test('B3 pending TTL（create）：未过期 OPERATION_PENDING retryable:true；超过 TTL → 收敛 unknown/OPERATION_EXPIRED、不重复写；同 opId 新 key → OPERATION_CONFLICT', () => {
  assert.equal(PENDING_TTL_MS, 30000, '默认 pending TTL 30s');
  const actor = 'kernel-ttl-create-owner';
  let insertCalls = 0;
  let completeFails = true;
  const deps = {
    store: { insertScheduleEvent: (act, value, opts) => { insertCalls += 1; return store.insertScheduleEvent(act, value, opts); } },
    ledger: { completeOperation: (req) => { if (completeFails) return { ok: false, code: 'storage_busy', message: 'ledger busy' }; return ledger.completeOperation(req); } },
  };
  // 首调：真实写入发生（行已落库、version 1），但账本无法记录成功终态 → 记录停在 pending，返回 UNKNOWN。
  const r1 = createItem(actor, 't18a', { title: 'TTL 创建', start: START }, { deps });
  assertFailure(r1, 'OPERATION_UNKNOWN', 409);
  assert.equal(r1.retryable, false);
  assert.equal(insertCalls, 1);
  assert.equal(countTitle(actor, 'TTL 创建'), 1);
  assert.equal(ledgerRow('op-t18a').status, 'pending');
  const firstRow = db().prepare("SELECT * FROM tomorrow_schedule_events WHERE owner_id = ? AND title = 'TTL 创建'").get(actor);
  assert.equal(firstRow.version, 1, 'TTL 首调真实写入的行 version=1');
  completeFails = false;
  // 账本恢复可写后：TTL 内（可信 age=10s）查询仍 pending、不改账本。
  // 故意传未来 input.now=at(1000)：Phase 1.5A 下 input.now 不参与 TTL，不得提前收敛。
  const fresh = getCalendarOperation({ actor, operationId: 'op-t18a', now: at(1000) }, { clock: clockAt(10) });
  assert.equal(fresh.ok, true);
  assert.equal(fresh.status, 'pending');
  assert.equal(fresh.receipt, null);
  assert.equal(fresh.record.status, 'pending');
  assert.equal(fresh.verification, null, '未核实过 verification=null');
  assert.equal(ledgerRow('op-t18a').status, 'pending');
  // 同 opId 新 key → OPERATION_CONFLICT（不执行、不重复写）。
  const otherKey = createCalendarItem({ actor, operationId: 'op-t18a', idempotencyKey: 'key-t18a-other', input: { title: 'TTL 创建', start: START }, now: NOW, deps });
  assertFailure(otherKey, 'OPERATION_CONFLICT', 409);
  assert.equal(insertCalls, 1);
  // 同 key 同参数、恰好 TTL 边界（可信 age=30000ms，未「超过」）→ OPERATION_PENDING retryable:true，不重复写。
  // 同时传未来 input.now=at(1000)：参考 now 不能把 pending 提前判过期。
  const atBoundary = createItem(actor, 't18a', { title: 'TTL 创建', start: START }, { now: at(1000), deps: { ...deps, clock: clockAt(30) } });
  assertFailure(atBoundary, 'OPERATION_PENDING', 409);
  assert.equal(atBoundary.retryable, true);
  assert.equal(insertCalls, 1);
  assert.equal(ledgerRow('op-t18a').status, 'pending');
  // 超过 TTL 1ms（可信 age=30001ms）→ 收敛：completeOperation(unknown, OPERATION_EXPIRED)；返回 OPERATION_UNKNOWN retryable:false；不调用 store。
  // 故意传旧 input.now=NOW（参考时间停在起点）：旧 now 不能延后过期；TTL 只信可信时钟。
  const expired = createItem(actor, 't18a', { title: 'TTL 创建', start: START }, { now: NOW, deps: { ...deps, clock: clockAt(30.001) } });
  assertFailure(expired, 'OPERATION_UNKNOWN', 409);
  assert.equal(expired.retryable, false);
  assert.match(expired.message, /TTL|OPERATION_EXPIRED/);
  assert.equal(insertCalls, 1, '过期收敛不得再次写库');
  assert.equal(countAll(actor), 1);
  const row = ledgerRow('op-t18a');
  assert.equal(row.status, 'unknown');
  assert.equal(row.error_code, 'OPERATION_EXPIRED');
  assert.equal(row.attempts, 1);
  // getCalendarOperation → unknown + OPERATION_EXPIRED；无 receipt/result 成功内容。
  const op = getCalendarOperation({ actor, operationId: 'op-t18a', now: NOW }, { clock: clockAt(60) });
  assert.equal(op.ok, true);
  assert.equal(op.status, 'unknown');
  assert.equal(op.receipt, null);
  assert.equal(op.record.status, 'unknown');
  assert.equal(op.record.errorCode, 'OPERATION_EXPIRED');
  assert.equal(op.verification, null, '仅收敛未核实 → verification 仍为 null');
  // 收敛后：同 key 重放 unknown；同 opId 新 key → OPERATION_CONFLICT；均不再写。
  assertFailure(createItem(actor, 't18a', { title: 'TTL 创建', start: START }, { deps: { ...deps, clock: clockAt(90) } }), 'OPERATION_UNKNOWN', 409);
  assertFailure(createCalendarItem({ actor, operationId: 'op-t18a', idempotencyKey: 'key-t18a-new2', input: { title: 'TTL 创建', start: START } }, { ...deps, clock: clockAt(90) }), 'OPERATION_CONFLICT', 409);
  assert.equal(insertCalls, 1);
  assert.equal(countAll(actor), 1);
  assert.equal(getCalendarItem({ actor, id: ensureSqlite().prepare("SELECT id FROM tomorrow_schedule_events WHERE owner_id=? AND title='TTL 创建'").get(actor).id }).event.version, 1, '真实行仍是首次写入的 version 1');
});

test('B3 pending TTL（update / cancel）：业务写已生效但账本 pending → TTL 内 OPERATION_PENDING、超时收敛 unknown 且不重复写/不重复 +1；getCalendarOperation 对 pending 同样收敛', () => {
  const actor = 'kernel-ttl-mutate-owner';
  // —— update ——
  const base = createItem(actor, 't18b-base', { title: 'TTL 更新前', start: START });
  assert.equal(base.ok, true);
  const id = base.receipt.entityId;
  let updateCalls = 0;
  let completeFails = true;
  const updDeps = {
    store: { updateScheduleEvent: (act, evId, patch, opts) => { updateCalls += 1; return store.updateScheduleEvent(act, evId, patch, opts); } },
    ledger: { completeOperation: (req) => { if (completeFails) return { ok: false, code: 'storage_busy', message: 'ledger busy' }; return ledger.completeOperation(req); } },
  };
  const u1 = updateItem(actor, 't18b-upd', id, { title: 'TTL 更新后' }, 1, { deps: updDeps });
  assertFailure(u1, 'OPERATION_UNKNOWN', 409);
  assert.equal(updateCalls, 1);
  assert.equal(rawRow(id).title, 'TTL 更新后');
  assert.equal(rawRow(id).version, 2, '真实更新已生效 version 1→2');
  assert.equal(ledgerRow('op-t18b-upd').status, 'pending');
  completeFails = false;
  // 未过期：getCalendarOperation → pending；retry 同 key → OPERATION_PENDING retryable:true，不重写。
  const opPending = getCalendarOperation({ actor, operationId: 'op-t18b-upd' }, { clock: clockAt(10) });
  assert.equal(opPending.status, 'pending');
  assert.equal(opPending.record.status, 'pending');
  assert.equal(ledgerRow('op-t18b-upd').status, 'pending', '未过期不得改账本');
  const uPending = updateItem(actor, 't18b-upd', id, { title: 'TTL 更新后' }, 1, { deps: { ...updDeps, clock: clockAt(10) } });
  assertFailure(uPending, 'OPERATION_PENDING', 409);
  assert.equal(uPending.retryable, true);
  assert.equal(updateCalls, 1);
  assert.equal(rawRow(id).version, 2);
  // 超过 TTL → 收敛 unknown；不重复 update、不重复 +1。
  const uExpired = updateItem(actor, 't18b-upd', id, { title: 'TTL 更新后' }, 1, { deps: { ...updDeps, clock: clockAt(31) } });
  assertFailure(uExpired, 'OPERATION_UNKNOWN', 409);
  assert.equal(uExpired.retryable, false);
  assert.equal(updateCalls, 1, '过期收敛不得再次 update');
  assert.equal(rawRow(id).version, 2, '不重复 +1');
  const opU = getCalendarOperation({ actor, operationId: 'op-t18b-upd' }, { clock: clockAt(60) });
  assert.equal(opU.status, 'unknown');
  assert.equal(opU.receipt, null);
  assert.equal(opU.record.status, 'unknown');
  assert.equal(opU.record.errorCode, 'OPERATION_EXPIRED');
  // 同 key 重放 unknown；对账后用新 key + 当前版本 2 正常更新 → version 3。
  assertFailure(updateItem(actor, 't18b-upd', id, { title: 'TTL 更新后' }, 1, { deps: { clock: clockAt(90) } }), 'OPERATION_UNKNOWN', 409);
  const reconciled = updateItem(actor, 't18b-upd-reconcile', id, { title: '对账后更新' }, 2);
  assert.equal(reconciled.ok, true, JSON.stringify(reconciled));
  assert.equal(reconciled.event.version, 3);
  assert.equal(reconciled.event.title, '对账后更新');

  // —— cancel ——（真实软删 version 3→4 已生效，账本停在 pending）
  let deleteCalls = 0;
  let completeFails2 = true;
  const cDeps = {
    store: { softDeleteScheduleEvent: (act, evId, opts) => { deleteCalls += 1; return store.softDeleteScheduleEvent(act, evId, opts); } },
    ledger: { completeOperation: (req) => { if (completeFails2) return { ok: false, code: 'storage_busy', message: 'ledger busy' }; return ledger.completeOperation(req); } },
  };
  const c1 = cancelItem(actor, 't18b-cancel', id, 3, { deps: cDeps });
  assertFailure(c1, 'OPERATION_UNKNOWN', 409);
  assert.equal(deleteCalls, 1);
  assert.equal(store.scheduleEventState(actor, id).state, 'deleted');
  assert.equal(rawRow(id).version, 4);
  assert.equal(ledgerRow('op-t18b-cancel').status, 'pending');
  // 未过期：get → pending；retry → OPERATION_PENDING retryable:true；不重复删。
  const cFresh = getCalendarOperation({ actor, operationId: 'op-t18b-cancel' }, { clock: clockAt(5) });
  assert.equal(cFresh.status, 'pending');
  completeFails2 = false;
  const cPending = cancelItem(actor, 't18b-cancel', id, 3, { deps: { ...cDeps, clock: clockAt(10) } });
  assertFailure(cPending, 'OPERATION_PENDING', 409);
  assert.equal(cPending.retryable, true);
  assert.equal(deleteCalls, 1);
  assert.equal(rawRow(id).version, 4);
  // 超过 TTL → 收敛 unknown；不重复软删、不重复 +1。
  const cExpired = cancelItem(actor, 't18b-cancel', id, 3, { deps: { ...cDeps, clock: clockAt(31) } });
  assertFailure(cExpired, 'OPERATION_UNKNOWN', 409);
  assert.equal(cExpired.retryable, false);
  assert.equal(deleteCalls, 1, '过期收敛不得再次软删');
  assert.equal(rawRow(id).version, 4, '不重复 +1');
  assert.equal(store.scheduleEventState(actor, id).state, 'deleted');
  const opC = getCalendarOperation({ actor, operationId: 'op-t18b-cancel' }, { clock: clockAt(60) });
  assert.equal(opC.status, 'unknown');
  assert.equal(opC.record.status, 'unknown');
  assert.equal(opC.record.errorCode, 'OPERATION_EXPIRED');
  assert.equal(opC.receipt, null);
  assertFailure(cancelItem(actor, 't18b-cancel', id, 3, { deps: { ...cDeps, clock: clockAt(90) } }), 'OPERATION_UNKNOWN', 409);
  assert.equal(deleteCalls, 1);
});

test('B3 getCalendarOperation：直接 pending 记录未过期返回 pending，超过 TTL 收敛 unknown（OPERATION_EXPIRED 落账）；同 opId 新 key/同 key 新 opId 均拒绝且不写', () => {
  const actor = 'kernel-ttl-get-owner';
  const begun = ledger.beginOperation({ actor, operationId: 'op-t18c-orphan', idempotencyKey: 'key-t18c-orphan', kind: 'calendar.create', requestHash: 'a'.repeat(64), now: NOW });
  assert.equal(begun.ok, true);
  assert.equal(begun.status, 'started');
  assert.equal(countAll(actor), 0);
  // 未过期：只读返回 pending，不改账本。
  const fresh = getCalendarOperation({ actor, operationId: 'op-t18c-orphan', now: at(1000) }, { clock: clockAt(10) });
  assert.equal(fresh.ok, true);
  assert.equal(fresh.status, 'pending');
  assert.equal(fresh.receipt, null);
  assert.equal(fresh.result, null);
  assert.equal(fresh.record.status, 'pending');
  assert.equal(fresh.verification, null);
  assert.equal(ledgerRow('op-t18c-orphan').status, 'pending', '未过期不得改账本');
  const before = ledgerRow('op-t18c-orphan');
  // 超过 TTL：getCalendarOperation 自行收敛 → completeOperation(unknown, OPERATION_EXPIRED) 并重读，返回 unknown。
  const expired = getCalendarOperation({ actor, operationId: 'op-t18c-orphan', now: NOW }, { clock: clockAt(31) });
  assert.equal(expired.ok, true);
  assert.equal(expired.status, 'unknown');
  assert.equal(expired.receipt, null);
  assert.equal(expired.result.code, 'OPERATION_UNKNOWN');
  assert.equal(expired.result.cause, 'OPERATION_EXPIRED');
  assert.equal(expired.record.status, 'unknown');
  assert.equal(expired.record.errorCode, 'OPERATION_EXPIRED');
  assert.match(expired.record.errorMessage, /TTL|OPERATION_EXPIRED/);
  assert.equal(expired.verification, null);
  const after = ledgerRow('op-t18c-orphan');
  assert.equal(after.status, 'unknown');
  assert.equal(after.error_code, 'OPERATION_EXPIRED');
  assert.equal(after.attempts, before.attempts, '收敛不改 attempts');
  // 再次 get → 直接 unknown。
  assert.equal(getCalendarOperation({ actor, operationId: 'op-t18c-orphan' }, { clock: clockAt(60) }).status, 'unknown');
  // 同 opId 新 key / 同 key 新 opId 的 kernel 写请求 → 拒绝且不写库。
  assertFailure(createCalendarItem({ actor, operationId: 'op-t18c-orphan', idempotencyKey: 'key-t18c-other', input: { title: '孤儿重试', start: START } }, { clock: clockAt(60) }), 'OPERATION_CONFLICT', 409);
  assertFailure(createCalendarItem({ actor, operationId: 'op-t18c-other', idempotencyKey: 'key-t18c-orphan', input: { title: '孤儿重试', start: START } }, { clock: clockAt(60) }), 'IDEMPOTENCY_CONFLICT', 409);
  assert.equal(countAll(actor), 0, '孤儿 pending 收敛不得产生任何日程');
  // Phase 1.5A：请求 input.pendingTtlMs 不再生效（被忽略）；仅服务端/测试 deps.pendingTtlMs 可覆盖 TTL。
  const begun2 = ledger.beginOperation({ actor, operationId: 'op-t18c-short', idempotencyKey: 'key-t18c-short', kind: 'calendar.update', requestHash: 'b'.repeat(64), now: NOW });
  assert.equal(begun2.ok, true);
  assert.equal(getCalendarOperation({ actor, operationId: 'op-t18c-short', pendingTtlMs: 1 }, { clock: clockAt(10) }).status, 'pending', 'input.pendingTtlMs 被忽略：默认 30s 下 age=10s 仍 pending');
  assert.equal(ledgerRow('op-t18c-short').status, 'pending');
  assert.equal(getCalendarOperation({ actor, operationId: 'op-t18c-short' }, { clock: clockAt(5), pendingTtlMs: 5000 }).status, 'pending', 'deps.pendingTtlMs=5000：age===TTL 不算超过');
  const shortExpired = getCalendarOperation({ actor, operationId: 'op-t18c-short' }, { clock: clockAt(5.001), pendingTtlMs: 5000 });
  assert.equal(shortExpired.status, 'unknown');
  assert.equal(shortExpired.record.errorCode, 'OPERATION_EXPIRED');
});

// ==================== 13. batch 顶层单 key 派生 ====================

test('batch 顶层键派生（Phase 1.5B 稳定 token）：顶层 key → actor前缀:<token> + <key>:<token>；顶层 operationId → <opId>:<token> + <opId>:<token>:key；项自带键优先；整批重放零新增', () => {
  const actor = 'kernel-batch-singlekey-owner';
  const onlyKeyActions = [
    { action: 'create', input: { title: '单键一', start: '2026-12-23T09:00:00+08:00' } },
    { action: 'create', input: { title: '单键二', start: '2026-12-23T10:00:00+08:00' } },
  ];
  const onlyKeyTokens = batchTokensFor(onlyKeyActions);
  const onlyKey = executeCalendarActions({ actor, idempotencyKey: 'only-top-key', actions: onlyKeyActions, now: NOW });
  assertSuccessKeys(onlyKey, ['ok', 'status', 'receipt', 'items', 'replay']);
  assert.equal(onlyKey.status, 'succeeded');
  assert.equal(onlyKey.replay, false);
  // B4 + 1.5B：派生 operationId = actor-scoped 前缀（sha256(actor+'\0'+key).slice(0,32)）+ ':' + 内容稳定 token；
  // itemKey（owner 级 UNIQUE）= `<顶层key>:<token>`（不再含 index）。
  const derived0 = expectedBatchOpId(actor, 'only-top-key', onlyKeyTokens[0]);
  const derived1 = expectedBatchOpId(actor, 'only-top-key', onlyKeyTokens[1]);
  assert.match(derived0, /^op-[0-9a-f]{32}:[0-9a-f]{64}$/);
  assert.match(derived1, /^op-[0-9a-f]{32}:[0-9a-f]{64}$/);
  assert.notEqual(derived0, derived1);
  assert.equal(onlyKey.items[0].receipt.operationId, derived0);
  assert.equal(onlyKey.items[1].receipt.operationId, derived1);
  assert.equal(onlyKey.receipt.items[0].operationId, derived0);
  assert.equal(onlyKey.receipt.items[1].operationId, derived1);
  assert.equal(ledgerRow(derived0).idempotency_key, expectedBatchItemKey('only-top-key', onlyKeyTokens[0]));
  assert.equal(ledgerRow(derived1).idempotency_key, expectedBatchItemKey('only-top-key', onlyKeyTokens[1]));
  assert.equal(ledgerRow(derived0).status, 'succeeded');
  assert.equal(countAll(actor), 2);
  // 同顶层 idempotencyKey 整批重放 → 全部 replay=true、零新增。
  const onlyKeyReplay = executeCalendarActions({ actor, idempotencyKey: 'only-top-key', actions: onlyKeyActions, now: at(10) });
  assert.equal(onlyKeyReplay.ok, true);
  assert.equal(onlyKeyReplay.status, 'succeeded');
  assert.equal(onlyKeyReplay.replay, true);
  assert.equal(onlyKeyReplay.items[0].replay, true);
  assert.equal(onlyKeyReplay.items[1].replay, true);
  assert.equal(onlyKeyReplay.items[0].receipt.entityId, onlyKey.items[0].receipt.entityId);
  assert.equal(onlyKeyReplay.items[1].receipt.entityId, onlyKey.items[1].receipt.entityId);
  assert.equal(countAll(actor), 2, '整批重放不重复创建');
  assert.equal(ledgerRow(derived0).attempts, 1);

  // 只传顶层 operationId → `<opId>:<token>` / `<opId>:<token>:key`。
  const actor2 = 'kernel-batch-onlyop-owner';
  const onlyOpActions = [{ action: 'create', input: { title: '单操作一', start: '2026-12-23T09:00:00+08:00' } }];
  const onlyOpToken = batchTokensFor(onlyOpActions)[0];
  const onlyOpId = expectedTopOpBatchId('only-top-op', onlyOpToken);
  const onlyOp = executeCalendarActions({ actor: actor2, operationId: 'only-top-op', actions: onlyOpActions, now: NOW });
  assert.equal(onlyOp.ok, true, JSON.stringify(onlyOp));
  assert.equal(onlyOp.items[0].receipt.operationId, onlyOpId);
  assert.match(onlyOpId, /^only-top-op:[0-9a-f]{64}$/);
  assert.equal(ledgerRow(onlyOpId).idempotency_key, onlyOpId + ':key');
  assert.equal(countAll(actor2), 1);
  const onlyOpReplay = executeCalendarActions({ actor: actor2, operationId: 'only-top-op', actions: onlyOpActions, now: at(10) });
  assert.equal(onlyOpReplay.ok, true);
  assert.equal(onlyOpReplay.replay, true);
  assert.equal(onlyOpReplay.items[0].receipt.entityId, onlyOp.items[0].receipt.entityId);
  assert.equal(countAll(actor2), 1);

  // 项自带 operationId/idempotencyKey 优先于顶层派生。
  const own = executeCalendarActions({
    actor: actor2, operationId: 'only-top-op', idempotencyKey: 'another-top-key',
    actions: [{ action: 'create', operationId: 'own-op', idempotencyKey: 'own-key', input: { title: '自带键', start: '2026-12-23T11:00:00+08:00' } }],
    now: NOW,
  });
  assert.equal(own.ok, true, JSON.stringify(own));
  assert.equal(own.items[0].receipt.operationId, 'own-op');
  assert.equal(ledgerRow('own-op').idempotency_key, 'own-key');
  assert.equal(countAll(actor2), 2);
});

// ==================== 14. B4：batch 顶层 idempotencyKey 派生 operationId 必须混入 actor ====================

test('B4 + Phase 1.5B：不同 owner 同顶层 idempotencyKey 各自成功（派生 operationId 含 actor 指纹 + 内容 token、itemKey 仍 owner 级）；失败记录占位不阻塞他人；同 owner 重放零重复写', () => {
  const key = 'shared-top-key-b4';
  const ownerA = 'kernel-b4-owner-a';
  const ownerB = 'kernel-b4-owner-b';
  const actionsFor = (label) => [
    { action: 'create', input: { title: label + '一', start: '2026-12-23T09:00:00+08:00' } },
    { action: 'create', input: { title: label + '二', start: '2026-12-23T10:00:00+08:00' } },
  ];
  const tokensA = batchTokensFor(actionsFor('A'));
  const tokensB = batchTokensFor(actionsFor('B'));
  const opA0 = expectedBatchOpId(ownerA, key, tokensA[0]);
  const opA1 = expectedBatchOpId(ownerA, key, tokensA[1]);
  const opB0 = expectedBatchOpId(ownerB, key, tokensB[0]);
  const opB1 = expectedBatchOpId(ownerB, key, tokensB[1]);
  assert.match(opA0, /^op-[0-9a-f]{32}:[0-9a-f]{64}$/);
  assert.match(opB0, /^op-[0-9a-f]{32}:[0-9a-f]{64}$/);
  assert.notEqual(opA0, opB0, '不同 owner 同顶层 key 派生的 operationId 必不同（不再撞全局 PK）');
  assert.notEqual(opA0, 'op-' + key + ':0', '不得再用不含 owner 的旧 index 派生公式');

  // owner A 先提交成功。
  const a1 = executeCalendarActions({ actor: ownerA, idempotencyKey: key, actions: actionsFor('A'), now: NOW });
  assertSuccessKeys(a1, ['ok', 'status', 'receipt', 'items', 'replay']);
  assert.equal(a1.status, 'succeeded');
  assert.equal(a1.items[0].receipt.operationId, opA0);
  assert.equal(a1.items[1].receipt.operationId, opA1);
  assert.equal(a1.receipt.items[0].operationId, opA0);
  assert.equal(a1.receipt.items[1].operationId, opA1);
  // owner B 用【同一顶层 idempotencyKey】提交：不 OPERATION_CONFLICT、不重放 A 的结果；各自独立成功。
  const b1 = executeCalendarActions({ actor: ownerB, idempotencyKey: key, actions: actionsFor('B'), now: NOW });
  assert.equal(b1.ok, true, JSON.stringify(b1));
  assert.equal(b1.status, 'succeeded');
  assert.equal(b1.replay, false);
  assert.equal(b1.items[0].receipt.operationId, opB0);
  assert.equal(b1.items[1].receipt.operationId, opB1);
  assert.notEqual(b1.items[0].receipt.entityId, a1.items[0].receipt.entityId);
  assert.notEqual(b1.items[0].receipt.entityId, a1.items[1].receipt.entityId);
  assert.equal(countAll(ownerA), 2);
  assert.equal(countAll(ownerB), 2);
  // 账本：operationId 全局唯一且各归其主；itemKey 仍是 owner 级 `${key}:${token}`（不同 owner 可相同）。
  assert.equal(ledgerRow(opA0).owner_id, ownerA);
  assert.equal(ledgerRow(opA0).idempotency_key, expectedBatchItemKey(key, tokensA[0]));
  assert.equal(ledgerRow(opA1).idempotency_key, expectedBatchItemKey(key, tokensA[1]));
  assert.equal(ledgerRow(opB0).owner_id, ownerB);
  assert.equal(ledgerRow(opB0).idempotency_key, expectedBatchItemKey(key, tokensB[0]));
  assert.equal(ledgerRow(opB1).idempotency_key, expectedBatchItemKey(key, tokensB[1]));
  assert.equal(ledgerRow(opB0).status, 'succeeded');
  // 账本 owner 隔离：B 查 A 的派生 operationId → NOT_FOUND；A 也查不到 B。
  assertFailure(getCalendarOperation({ actor: ownerB, operationId: opA0 }), 'NOT_FOUND', 404);
  assertFailure(getCalendarOperation({ actor: ownerA, operationId: opB0 }), 'NOT_FOUND', 404);
  assert.equal(getCalendarOperation({ actor: ownerA, operationId: opA0 }).status, 'succeeded');
  assert.equal(getCalendarOperation({ actor: ownerB, operationId: opB0 }).status, 'succeeded');

  // 同 owner 重放零重复写：A 再次提交相同顶层 key → 全部 replay=true、entityId 不变、零新增、账本 attempts/updatedAt 不变。
  const aReplay = executeCalendarActions({ actor: ownerA, idempotencyKey: key, actions: actionsFor('A'), now: at(10) });
  assert.equal(aReplay.ok, true);
  assert.equal(aReplay.status, 'succeeded');
  assert.equal(aReplay.replay, true);
  assert.equal(aReplay.items[0].replay, true);
  assert.equal(aReplay.items[1].replay, true);
  assert.equal(aReplay.items[0].receipt.entityId, a1.items[0].receipt.entityId);
  assert.equal(countAll(ownerA), 2, '同 owner 重放不重复创建');
  assert.equal(ledgerRow(opA0).attempts, 1);
  assert.equal(ledgerRow(opA0).updated_at, NOW);
  // B 重放同样零新增，不影响 A。
  const bReplay = executeCalendarActions({ actor: ownerB, idempotencyKey: key, actions: actionsFor('B'), now: at(10) });
  assert.equal(bReplay.ok, true);
  assert.equal(bReplay.replay, true);
  assert.equal(bReplay.items[0].receipt.entityId, b1.items[0].receipt.entityId);
  assert.equal(countAll(ownerB), 2);
  assert.equal(countAll(ownerA), 2);

  // —— 某 owner 的失败记录占位不阻塞其他 owner（含「先失败占位」「先成功后被他人失败」两种顺序）——
  const key2 = 'shared-top-key-fail-b4';
  const ownerC = 'kernel-b4-owner-c';
  const ownerD = 'kernel-b4-owner-d';
  const tokensC = batchTokensFor([{ action: 'create', input: { title: 'C 失败占位' } }]);
  const tokensD = batchTokensFor([{ action: 'create', input: { title: 'D 成功', start: '2026-12-23T11:00:00+08:00' } }]);
  const opC0 = expectedBatchOpId(ownerC, key2, tokensC[0]);
  const opD0 = expectedBatchOpId(ownerD, key2, tokensD[0]);
  // C 整批失败（缺 start → TIME_MISSING）：账本落 failed 终态占位（owner C、opId=opC0、key=`${key2}:${token}`）。
  const cFail = executeCalendarActions({ actor: ownerC, idempotencyKey: key2, actions: [{ action: 'create', input: { title: 'C 失败占位' } }], now: NOW });
  assert.equal(cFail.ok, false);
  assert.equal(cFail.status, 'failed');
  assert.equal(cFail.code, 'BATCH_FAILED');
  assertFailure(cFail.items[0], 'TIME_MISSING', 400);
  assert.equal(cFail.receipt.items[0].operationId, opC0);
  assert.equal(ledgerRow(opC0).status, 'failed');
  assert.equal(ledgerRow(opC0).owner_id, ownerC);
  assert.equal(ledgerRow(opC0).idempotency_key, expectedBatchItemKey(key2, tokensC[0]));
  assert.equal(countAll(ownerC), 0);
  // D 用同一顶层 key 正常提交 → 派生 operationId 不同，不受 C 的失败占位影响，独立成功（不是 OPERATION_CONFLICT/不是重放失败）。
  const dOk = executeCalendarActions({ actor: ownerD, idempotencyKey: key2, actions: [{ action: 'create', input: { title: 'D 成功', start: '2026-12-23T11:00:00+08:00' } }], now: NOW });
  assert.equal(dOk.ok, true, JSON.stringify(dOk));
  assert.equal(dOk.status, 'succeeded');
  assert.equal(dOk.items[0].receipt.operationId, opD0);
  assert.notEqual(opD0, opC0);
  assert.equal(countAll(ownerD), 1);
  assert.equal(countTitle(ownerD, 'D 成功'), 1);
  assert.equal(ledgerRow(opC0).status, 'failed', 'C 的失败占位记录保持原样，不被 D 改动');
  // C 重放同 key → 原失败占位重放（不写库、不变成成功）；D 重放 → 原成功 replay，均互不影响。
  const cReplay = executeCalendarActions({ actor: ownerC, idempotencyKey: key2, actions: [{ action: 'create', input: { title: 'C 失败占位' } }], now: at(10) });
  assert.equal(cReplay.ok, false);
  assert.equal(cReplay.status, 'failed');
  assertFailure(cReplay.items[0], 'TIME_MISSING', 400);
  assert.equal(countAll(ownerC), 0);
  const dReplay = executeCalendarActions({ actor: ownerD, idempotencyKey: key2, actions: [{ action: 'create', input: { title: 'D 成功', start: '2026-12-23T11:00:00+08:00' } }], now: at(10) });
  assert.equal(dReplay.ok, true);
  assert.equal(dReplay.replay, true);
  assert.equal(dReplay.items[0].receipt.entityId, dOk.items[0].receipt.entityId);
  assert.equal(countAll(ownerD), 1);
  // 反向顺序：E 先成功；F 之后用同顶层 key 整批失败 → 仍能写自己的 failed 记录（不撞 E 的 operationId、不 OPERATION_CONFLICT）。
  const key3 = 'shared-top-key-reverse-b4';
  const ownerE = 'kernel-b4-owner-e';
  const ownerF = 'kernel-b4-owner-f';
  const eAction = [{ action: 'create', input: { title: 'E 先成功', start: '2026-12-23T12:00:00+08:00' } }];
  const fAction = [{ action: 'create', input: { title: 'F 后失败' } }];
  const eOpId = expectedBatchOpId(ownerE, key3, batchTokensFor(eAction)[0]);
  const fOpId = expectedBatchOpId(ownerF, key3, batchTokensFor(fAction)[0]);
  const eOk = executeCalendarActions({ actor: ownerE, idempotencyKey: key3, actions: [{ action: 'create', input: { title: 'E 先成功', start: '2026-12-23T12:00:00+08:00' } }], now: NOW });
  assert.equal(eOk.ok, true, JSON.stringify(eOk));
  const fFail = executeCalendarActions({ actor: ownerF, idempotencyKey: key3, actions: [{ action: 'create', input: { title: 'F 后失败' } }], now: NOW });
  assert.equal(fFail.ok, false);
  assert.equal(fFail.status, 'failed');
  assert.equal(fFail.code, 'BATCH_FAILED', 'F 失败原因是自身校验 TIME_MISSING，而不是 OPERATION_CONFLICT');
  assertFailure(fFail.items[0], 'TIME_MISSING', 400);
  assert.equal(ledgerRow(fOpId).owner_id, ownerF);
  assert.equal(ledgerRow(fOpId).status, 'failed');
  assert.equal(ledgerRow(eOpId).status, 'succeeded');
  assert.equal(countAll(ownerE), 1);
  assert.equal(countAll(ownerF), 0);
});

// ==================== 15. B3 补：replayPendingRecord 在 complete 非 ok 后重读；getCalendarOperation 非法 now/timeZone 不静默回落 ====================

test('B3 补：replayPendingRecord 在 completeOperation 返回非 ok 后重读账本——并发已完成 succeeded/failed 时按真实终态重放（不误报 UNKNOWN）；仍 pending 则保守 UNKNOWN 且不重写', () => {
  // —— 并发已完成 succeeded：terminal_conflict → 重读 succeeded → 返回成功 + replay:true，不触碰 store ——
  const actor = 'kernel-b3-reread-owner';
  let insertCalls = 0;
  const failDeps = {
    store: { insertScheduleEvent: (act, value, opts) => { insertCalls += 1; return store.insertScheduleEvent(act, value, opts); } },
    ledger: { completeOperation: () => ({ ok: false, code: 'storage_busy', message: 'ledger busy' }) },
  };
  const r1 = createItem(actor, 't20a', { title: '并发落账', start: START }, { deps: failDeps });
  assertFailure(r1, 'OPERATION_UNKNOWN', 409);
  assert.equal(insertCalls, 1);
  assert.equal(ledgerRow('op-t20a').status, 'pending');
  const firstRow = db().prepare("SELECT * FROM tomorrow_schedule_events WHERE owner_id = ? AND title = '并发落账'").get(actor);
  assert.equal(firstRow.version, 1);
  const externalPayload = {
    ok: true,
    status: 'succeeded',
    receipt: { operationId: 'op-t20a', action: 'create', entityId: firstRow.id, version: 1, state: 'succeeded', at: NOW, title: '并发落账', start: firstRow.start_at, end: null, allDay: false, reminders: [] },
    event: { id: firstRow.id, title: '并发落账', start: firstRow.start_at, end: null, allDay: false, location: null, repeat: null, reminders: [], recurring: false, createdAt: NOW, updatedAt: NOW, version: 1 },
    replay: false,
  };
  let simulated = false;
  const raceDeps = {
    store: { insertScheduleEvent: () => { throw new Error('must not write on replay'); } },
    ledger: {
      completeOperation: (req) => {
        if (!simulated && req.status === 'unknown') {
          simulated = true;
          // 模拟另一执行者抢先落成 succeeded：真实写入账本终态；本调用返回 terminal_conflict。
          const landed = ledger.completeOperation({ ...req, status: 'succeeded', result: externalPayload, error: undefined });
          assert.equal(landed.ok, true, '模拟并发成功落账应成功');
          return { ok: false, code: 'terminal_conflict', currentStatus: 'succeeded', record: ledger.getOperation(req.actor, req.operationId) };
        }
        return ledger.completeOperation(req);
      },
    },
  };
  const replay = createItem(actor, 't20a', { title: '并发落账', start: START }, { now: NOW, deps: { ...raceDeps, clock: clockAt(31) } });
  assert.equal(replay.ok, true, '并发已完成 succeeded 时不得误报 UNKNOWN：' + JSON.stringify(replay));
  assert.equal(replay.status, 'succeeded');
  assert.equal(replay.replay, true);
  assert.deepEqual(replay.receipt, externalPayload.receipt);
  assert.equal(replay.event.id, firstRow.id);
  assert.equal(simulated, true);
  assert.equal(insertCalls, 1, '并发重放不得重复写');
  assert.equal(countAll(actor), 1);
  assert.equal(ledgerRow('op-t20a').status, 'succeeded');
  // 已 succeeded 后再重试 → 直接 replay succeeded（不再走 pending 收敛）；零新增。
  const replay2 = createItem(actor, 't20a', { title: '并发落账', start: START }, { deps: { clock: clockAt(90) } });
  assert.equal(replay2.ok, true);
  assert.equal(replay2.replay, true);
  assert.equal(replay2.receipt.entityId, firstRow.id);
  assert.equal(countAll(actor), 1);

  // —— 并发已完成 failed：terminal_conflict → 重读 failed → 返回原失败（不误报 UNKNOWN、不重新写）——
  const actor2 = 'kernel-b3-reread-failed-owner';
  const fDeps = { ledger: { completeOperation: () => ({ ok: false, code: 'storage_busy', message: 'ledger busy' }) } };
  const f1 = createItem(actor2, 't20b', { title: '并发失败落账', start: START }, { deps: fDeps });
  assertFailure(f1, 'OPERATION_UNKNOWN', 409);
  assert.equal(countAll(actor2), 1, '首次调用真实写入已发生');
  assert.equal(ledgerRow('op-t20b').status, 'pending');
  const externalFailure = { ok: false, code: 'TIME_IN_PAST', message: '并发执行者判定失败', status: 400, retryable: false };
  let simulated2 = false;
  const raceDeps2 = {
    store: { insertScheduleEvent: () => { throw new Error('must not write on replay'); } },
    ledger: {
      completeOperation: (req) => {
        if (!simulated2 && req.status === 'unknown') {
          simulated2 = true;
          const landed = ledger.completeOperation({ ...req, status: 'failed', result: externalFailure, error: { code: externalFailure.code, message: externalFailure.message } });
          assert.equal(landed.ok, true, '模拟并发失败落账应成功');
          return { ok: false, code: 'terminal_conflict', currentStatus: 'failed', record: ledger.getOperation(req.actor, req.operationId) };
        }
        return ledger.completeOperation(req);
      },
    },
  };
  const fReplay = createItem(actor2, 't20b', { title: '并发失败落账', start: START }, { now: NOW, deps: { ...raceDeps2, clock: clockAt(31) } });
  assertFailure(fReplay, 'TIME_IN_PAST', 400);
  assert.equal(fReplay.message, '并发执行者判定失败');
  assert.equal(simulated2, true);
  assert.equal(countAll(actor2), 1, '重放并发 failed 不得重新写');
  assert.equal(ledgerRow('op-t20b').status, 'failed');
  // 已 failed 后再重试 → 直接重放原失败。
  const fReplay2 = createItem(actor2, 't20b', { title: '并发失败落账', start: START }, { deps: { clock: clockAt(60) } });
  assertFailure(fReplay2, 'TIME_IN_PAST', 400);
  assert.equal(fReplay2.message, '并发执行者判定失败');
  assert.equal(countAll(actor2), 1);

  // —— complete 非 ok 且重读仍 pending：保守返回 UNKNOWN，不重新执行；之后真实收敛仍可收尾为 unknown ——
  const actor3 = 'kernel-b3-reread-stillpending-owner';
  let insertCalls3 = 0;
  const pDeps = {
    store: { insertScheduleEvent: (act, value, opts) => { insertCalls3 += 1; return store.insertScheduleEvent(act, value, opts); } },
    ledger: { completeOperation: () => ({ ok: false, code: 'storage_busy', message: 'ledger busy' }) },
  };
  const p1 = createItem(actor3, 't20c', { title: '仍 pending', start: START }, { deps: pDeps });
  assertFailure(p1, 'OPERATION_UNKNOWN', 409);
  assert.equal(ledgerRow('op-t20c').status, 'pending');
  const p2 = createItem(actor3, 't20c', { title: '仍 pending', start: START }, { deps: { ...pDeps, clock: clockAt(31) } });
  assertFailure(p2, 'OPERATION_UNKNOWN', 409);
  assert.equal(p2.retryable, false);
  assert.equal(insertCalls3, 1, '仍 pending 的过期重试不得重复写');
  assert.equal(countAll(actor3), 1);
  assert.equal(ledgerRow('op-t20c').status, 'pending', '账本写失败时记录保持 pending（未伪造成终态）');
  // 账本恢复后：getCalendarOperation 过期 now 收敛为 unknown（OPERATION_EXPIRED），kernel 再重试 → 重放 unknown。
  const conv = getCalendarOperation({ actor: actor3, operationId: 'op-t20c', now: NOW }, { clock: clockAt(60) });
  assert.equal(conv.status, 'unknown');
  assert.equal(conv.record.errorCode, 'OPERATION_EXPIRED');
  assert.equal(ledgerRow('op-t20c').status, 'unknown');
  assertFailure(createItem(actor3, 't20c', { title: '仍 pending', start: START }, { deps: { clock: clockAt(90) } }), 'OPERATION_UNKNOWN', 409);
  assert.equal(insertCalls3, 1);
  assert.equal(countAll(actor3), 1);
});

test('B3 补 + Phase 1.5A：getCalendarOperation 的 TTL/过期只用可信执行时钟——input.now/timeZone/pendingTtlMs 一律忽略（不提前/不延后过期、不触发 400）；默认系统时钟兜底', () => {
  const actor = 'kernel-b3-get-invalid-now-owner';
  const begun = ledger.beginOperation({ actor, operationId: 'op-t21-pending', idempotencyKey: 'key-t21-pending', kind: 'calendar.create', requestHash: 'c'.repeat(64), now: NOW });
  assert.equal(begun.ok, true);
  assert.equal(begun.status, 'started');
  // 坏/极端 input.now、非法 timeZone、input.pendingTtlMs：在 getCalendarOperation 中全部被忽略（不 400、不影响 TTL、不触发收敛）。
  const ignoredInputs = [
    ['bad-string', { now: 'not-a-time' }],
    ['bad-date', { now: '2027-02-30T09:00' }],
    ['slash', { now: '2027/03/01 09:00' }],
    ['huge', { now: 1e20 }],
    ['old-now', { now: NOW }],
    ['future-now', { now: at(1000) }],
    ['tz-invalid', { timeZone: 'Mars/Phobos' }],
    ['tz-number', { timeZone: 123 }],
    ['input-ttl-small', { pendingTtlMs: 1 }],
    ['input-ttl-future', { pendingTtlMs: 999999, now: at(1000) }],
  ];
  for (const [tag, extra] of ignoredInputs) {
    const res = getCalendarOperation({ actor, operationId: 'op-t21-pending', ...extra }, { clock: clockAt(10) });
    assert.equal(res.ok, true, 'input 非法/极端值应被忽略（TTL 只看可信 clock）: ' + tag);
    assert.equal(res.status, 'pending', '可信 age=10s ≤ 30s 必须保持 pending: ' + tag);
    assert.equal(res.verification, null);
    assert.equal(ledgerRow('op-t21-pending').status, 'pending', '不得触发收敛: ' + tag);
  }
  // 可信 age 超过 TTL（即使 input.now 停在起点、input 传未来 pendingTtlMs、timeZone 非法）→ 收敛 unknown 并落账。
  const expired = getCalendarOperation({ actor, operationId: 'op-t21-pending', now: NOW, pendingTtlMs: 999999, timeZone: 'Mars/Phobos' }, { clock: clockAt(31) });
  assert.equal(expired.ok, true);
  assert.equal(expired.status, 'unknown');
  assert.equal(expired.record.status, 'unknown');
  assert.equal(expired.record.errorCode, 'OPERATION_EXPIRED');
  assert.equal(expired.verification, null);
  assert.equal(ledgerRow('op-t21-pending').status, 'unknown');
  // 已终态记录 + 任意 input.now/timeZone/pendingTtlMs：照常返回 unknown（不被输入左右）。
  for (const extra of [{ now: 'bad' }, { timeZone: 'Mars/Phobos' }, { pendingTtlMs: 1 }]) {
    const res = getCalendarOperation({ actor, operationId: 'op-t21-pending', ...extra }, { clock: clockAt(60) });
    assert.equal(res.ok, true);
    assert.equal(res.status, 'unknown');
  }
  // 不存在的记录仍 NOT_FOUND（不受 input 影响）。
  assertFailure(getCalendarOperation({ actor, operationId: 'op-t21-none', now: 'bad' }, { clock: clockAt(60) }), 'NOT_FOUND', 404);
  // 默认生产时钟（未注入 deps.clock）：使用真实系统 Date.now() 计龄；input.now 不能把它留住。
  const realOldIso = new Date(Date.now() - 60_000).toISOString();
  const begun2 = ledger.beginOperation({ actor, operationId: 'op-t21-realclock', idempotencyKey: 'key-t21-realclock', kind: 'calendar.create', requestHash: 'd'.repeat(64), now: realOldIso });
  assert.equal(begun2.ok, true);
  // 用 raw（不经默认测试 clock 包装器）以验证生产默认 deps.clock 缺省时走系统 Date.now()。
  const real = rawGetCalendarOperation({ actor, operationId: 'op-t21-realclock', now: NOW });
  assert.equal(real.ok, true);
  assert.equal(real.status, 'unknown');
  assert.equal(real.record.errorCode, 'OPERATION_EXPIRED');
});

// ==================== 15b. Phase 1.5A：双时钟 / 写前新鲜复核 / 原子凭证 effect / UNKNOWN 核实 ====================

test('P1.5A 双时钟：input.now/referenceNow 仅是业务参考（不决定 start 合法性、账本/事件时间戳、receipt.at、TTL）；deps.clock 函数/{nowMs}/旧 deps.now 注入生效；坏时钟 fail-closed', () => {
  const actor = 'kernel-p15-clock-owner';
  // 可信 clock=NOW(04:00Z)；故意传未来 input.now=12:30+08(04:30Z)：若参考 now 决定合法性会把 start 04:10Z 误判为过去；实际按可信 clock 允许。
  const c1 = createItem(actor, 'p15-clock-ok', { title: '参考 now 偏晚', start: '2026-12-17T12:10:00+08:00', reminders: [9] }, { now: '2026-12-17T12:30:00+08:00' });
  assert.equal(c1.ok, true, JSON.stringify(c1));
  assert.equal(c1.receipt.at, NOW, 'receipt.at = 可信执行时钟');
  assert.equal(c1.event.createdAt, NOW);
  assert.equal(c1.event.updatedAt, NOW);
  assert.equal(c1.event.start, '2026-12-17T04:10:00.000Z');
  assert.equal(ledgerRow('op-p15-clock-ok').created_at, NOW);
  assert.equal(ledgerRow('op-p15-clock-ok').updated_at, NOW);
  assert.equal(effectRow('op-p15-clock-ok').created_at, NOW);
  assert.equal(rawRow(c1.receipt.entityId).operation_id, 'op-p15-clock-ok');
  assert.equal(rawRow(c1.receipt.entityId).operation_action, 'create');
  // 可信 clock=NOW；故意传旧 input.now=2020-01-01（参考认为 start 是未来），但 start 03:50Z 已早于可信 clock → TIME_IN_PAST。
  const c2 = createItem(actor, 'p15-clock-past', { title: '参考 now 偏旧', start: '2026-12-17T11:50:00+08:00' }, { now: '2020-01-01T00:00:00.000Z' });
  assertFailure(c2, 'TIME_IN_PAST', 400);
  assert.equal(countAll(actor), 1, '失败不写库');
  assert.equal(effectRow('op-p15-clock-past'), undefined);
  assert.equal(ledgerRow('op-p15-clock-past').status, 'failed');
  // referenceNow 别名同语义：偏晚参考不阻止合法创建（start 04:20Z > 可信 clock 04:00Z）。
  const c3 = createItem(actor, 'p15-ref-ok', { title: 'referenceNow 偏晚', start: '2026-12-17T12:20:00+08:00' }, { referenceNow: '2026-12-17T12:59:00+08:00' });
  assert.equal(c3.ok, true, JSON.stringify(c3));
  assert.equal(c3.receipt.at, NOW);
  // 非法业务参考（referenceNow）仍 NOW_INVALID 400，且在 begin 前拒绝、不写账本。
  const ledgerBeforeBadRef = ledgerCount();
  assertFailure(createItem(actor, 'p15-ref-bad', { title: '坏参考', start: START }, { referenceNow: '2027-02-30T09:00' }), 'NOW_INVALID', 400);
  assert.equal(ledgerCount(), ledgerBeforeBadRef, '非法业务参考在 begin 前拒绝，不写账本');
  // 非法 input.now 同样在 begin 前 NOW_INVALID（兼容旧行为）；但它只是参考形状非法，与执行时钟无关。
  assertFailure(createItem(actor, 'p15-now-bad', { title: '坏 now', start: START }, { now: 1e20 }), 'NOW_INVALID', 400);
  assert.equal(ledgerCount(), ledgerBeforeBadRef);
  // 无业务参考 now 时，timeZone 仍单独校验：非法 → TIMEZONE_INVALID 400（begin 前拒绝，不写账本）。
  assertFailure(createItem(actor, 'p15-tz-bad', { title: '坏时区', start: START }, { now: undefined, timeZone: 'Mars/Phobos' }), 'TIMEZONE_INVALID', 400);
  assert.equal(ledgerCount(), ledgerBeforeBadRef);
  // deps.clock 三种注入形式等价：函数 / {nowMs} / 旧 deps.now 函数（都只作可信时钟）。
  const cFn = createItem(actor, 'p15-ck-fn', { title: 'clock 函数', start: START }, { deps: { clock: clockAt(5) } });
  assert.equal(cFn.ok, true, JSON.stringify(cFn));
  assert.equal(cFn.receipt.at, at(5));
  assert.equal(cFn.event.createdAt, at(5));
  assert.equal(ledgerRow('op-p15-ck-fn').created_at, at(5));
  assert.equal(effectRow('op-p15-ck-fn').created_at, at(5));
  const cObj = createItem(actor, 'p15-ck-obj', { title: 'clock 对象', start: START }, { deps: { clock: { nowMs: () => atMs(6) } } });
  assert.equal(cObj.ok, true, JSON.stringify(cObj));
  assert.equal(cObj.receipt.at, at(6));
  assert.equal(cObj.event.updatedAt, at(6));
  const cNow = createItem(actor, 'p15-ck-oldnow', { title: '旧 deps.now', start: START }, { deps: { now: clockAt(7) } });
  assert.equal(cNow.ok, true, JSON.stringify(cNow));
  assert.equal(cNow.receipt.at, at(7));
  assert.equal(ledgerRow('op-p15-ck-oldnow').created_at, at(7));
  // 可信 clock 非法/抛错 → STORAGE_ERROR 503 retryable:true（不写账本/不写日程；不回落 input.now）。
  const ledgerBeforeClock = ledgerCount();
  const badClock = createItem(actor, 'p15-ck-bad', { title: '坏时钟', start: START }, { deps: { clock: () => NaN } });
  assertFailure(badClock, 'STORAGE_ERROR', 503);
  assert.equal(badClock.retryable, true);
  const throwClock = createItem(actor, 'p15-ck-throw', { title: '抛错时钟', start: START }, { deps: { clock: () => { throw new Error('clock down'); } } });
  assertFailure(throwClock, 'STORAGE_ERROR', 503);
  assert.equal(throwClock.retryable, true);
  assert.equal(ledgerCount(), ledgerBeforeClock, '坏时钟在 begin 前拒绝，不写账本');
  // c1/c3/cFn/cObj/cNow 共 5 条成功写入、5 条 effect；c2 失败仅账本 failed。
  assert.equal(countAll(actor), 5);
  assert.equal(effectCountFor(actor), 5);
});

test('P1.5A 原子凭证：create/update/cancel 同 SQL 写 operation_id/action 并由 060 触发器生成 effect；回读一致才成功；legacy 写不产生 effect、不改写 provenance', () => {
  const actor = 'kernel-p15-effect-owner';
  // legacy 直接写（不传 operation）：不产生 effect、operation_id/action 保持 NULL。
  const legacy = store.insertScheduleEvent(actor, { title: 'legacy', start: START_ISO, end: null, allDay: false, reminders: [] }, { now: NOW });
  assert.equal(rawRow(legacy.id).operation_id, null);
  assert.equal(rawRow(legacy.id).operation_action, null);
  assert.equal(store.getScheduleOperationEffect('op-none'), null);
  assert.equal(store.getScheduleOperationEffect(''), null);
  assert.equal(effectCountFor(actor), 0, 'legacy insert 不产生 effect');
  // create：clock at(1)（exec1=exec2）；事件/effect/ledger/receipt 时间统一可信时钟。
  const created = createItem(actor, 'p15-e-create', { title: '凭证创建', start: START, reminders: [5] }, { deps: { clock: clockAt(1) } });
  assert.equal(created.ok, true, JSON.stringify(created));
  const id = created.receipt.entityId;
  const rowC = rawRow(id);
  assert.equal(rowC.operation_id, 'op-p15-e-create');
  assert.equal(rowC.operation_action, 'create');
  assert.equal(rowC.version, 1);
  assert.equal(rowC.created_at, at(1));
  assert.equal(rowC.updated_at, at(1));
  assert.equal(created.event.createdAt, at(1));
  assert.equal(created.event.updatedAt, at(1));
  assert.equal(created.receipt.at, at(1));
  assert.equal(ledgerRow('op-p15-e-create').created_at, at(1));
  assert.equal(ledgerRow('op-p15-e-create').updated_at, at(1));
  assert.deepEqual({ ...effectRow('op-p15-e-create') }, { operation_id: 'op-p15-e-create', entity_id: id, action: 'create', resulting_version: 1, created_at: at(1) });
  assert.deepEqual(store.getScheduleOperationEffect('op-p15-e-create'), { operationId: 'op-p15-e-create', entityId: id, action: 'create', resultingVersion: 1, createdAt: at(1) });
  assert.equal(effectCountFor(actor), 1);
  // update：同一条 UPDATE SET operation_id/action；新 effect action=update, resulting_version=2；旧 create effect 保留。
  const updated = updateItem(actor, 'p15-e-update', id, { title: '凭证更新', reminders: [6] }, 1, { deps: { clock: clockAt(2) } });
  assert.equal(updated.ok, true, JSON.stringify(updated));
  const rowU = rawRow(id);
  assert.equal(rowU.operation_id, 'op-p15-e-update');
  assert.equal(rowU.operation_action, 'update');
  assert.equal(rowU.version, 2);
  assert.equal(rowU.updated_at, at(2));
  assert.equal(updated.event.updatedAt, at(2));
  assert.equal(updated.receipt.at, at(2));
  assert.deepEqual({ ...effectRow('op-p15-e-update') }, { operation_id: 'op-p15-e-update', entity_id: id, action: 'update', resulting_version: 2, created_at: at(2) });
  assert.deepEqual({ ...effectRow('op-p15-e-create') }, { operation_id: 'op-p15-e-create', entity_id: id, action: 'create', resulting_version: 1, created_at: at(1) }, '旧 effect 不随后续写删除/改变');
  assert.equal(store.getScheduleOperationEffect('op-p15-e-create').resultingVersion, 1);
  // cancel：同一 UPDATE SET deleted_at/version/operation_id/action=cancel → effect action=cancel, resulting_version=3。
  const cancelled = cancelItem(actor, 'p15-e-cancel', id, 2, { deps: { clock: clockAt(3) } });
  assert.equal(cancelled.ok, true, JSON.stringify(cancelled));
  const rowD = rawRow(id);
  assert.equal(rowD.operation_id, 'op-p15-e-cancel');
  assert.equal(rowD.operation_action, 'cancel');
  assert.equal(rowD.version, 3);
  assert.equal(rowD.deleted_at, at(3));
  assert.deepEqual({ ...effectRow('op-p15-e-cancel') }, { operation_id: 'op-p15-e-cancel', entity_id: id, action: 'cancel', resulting_version: 3, created_at: at(3) });
  assert.equal(cancelled.receipt.deletedAt, at(3));
  assert.equal(cancelled.receipt.at, at(3));
  assert.equal(effectCountFor(actor), 3, 'create/update/cancel 各一条 effect；legacy insert 零 effect');

  // legacy update/delete（不传 operation）：不改写 provenance、不触发 AFTER UPDATE OF operation_id、不产生新 effect。
  const legacyEv = store.insertScheduleEvent(actor, { title: 'legacy 被 kernel 改前', start: START_ISO, end: null, allDay: false, reminders: [] }, { now: NOW });
  const seed = updateItem(actor, 'p15-e-seed', legacyEv.id, { title: 'kernel 打标' }, 1, { deps: { clock: clockAt(4) } });
  assert.equal(seed.ok, true, JSON.stringify(seed));
  assert.equal(rawRow(legacyEv.id).operation_id, 'op-p15-e-seed');
  assert.equal(rawRow(legacyEv.id).version, 2);
  const effectsAfterSeed = effectCountFor(actor);
  assert.equal(effectsAfterSeed, 4);
  const legacyUpd = store.updateScheduleEvent(actor, legacyEv.id, { title: 'legacy 再改' }, { now: at(5) });
  assert.equal(legacyUpd.ok, true);
  assert.equal(legacyUpd.event.title, 'legacy 再改');
  assert.equal(legacyUpd.event.version, 3);
  assert.equal(rawRow(legacyEv.id).operation_id, 'op-p15-e-seed', 'legacy update 不改写/不清空 provenance');
  assert.equal(rawRow(legacyEv.id).operation_action, 'update', 'seed 是 kernel update → provenance action=update；legacy update 不改写');
  assert.equal(effectCountFor(actor), effectsAfterSeed, 'legacy update 不触发 effect（SET 无 operation_id）');
  const legacyDel = store.softDeleteScheduleEvent(actor, legacyEv.id, { now: at(6) });
  assert.equal(legacyDel.ok, true);
  assert.equal(rawRow(legacyEv.id).operation_id, 'op-p15-e-seed');
  assert.equal(rawRow(legacyEv.id).operation_action, 'update');
  assert.equal(effectCountFor(actor), effectsAfterSeed, 'legacy delete 不触发 effect');
  assert.equal(effectRow('op-p15-e-seed').resulting_version, 2, 'seed 是 update → 凭证 resulting_version=2，legacy 后续 update 不改写它');
  // 直接 eventStore 传入错误/缺失 action：invalid_operation；不写库不产生 effect。
  assert.throws(() => store.insertScheduleEvent(actor, { title: 'x', start: START_ISO, allDay: false, reminders: [] }, { now: NOW, operation: { id: 'op-bad', action: 'update' } }), /invalid_operation_action/);
  assert.throws(() => store.insertScheduleEvent(actor, { title: 'x', start: START_ISO, allDay: false, reminders: [] }, { now: NOW, operation: { id: '  ', action: 'create' } }), /invalid_operation_id/);
  assert.equal(store.updateScheduleEvent(actor, id, { title: 'x' }, { now: NOW, operation: { id: 'op-bad', action: 'create' } }).code, 'invalid_operation');
  assert.equal(store.softDeleteScheduleEvent(actor, legacyEv.id, { now: NOW, operation: { id: 'op-bad', action: 'update' } }).code, 'invalid_operation');
  assert.equal(effectRow('op-bad'), undefined);
});

test('P1.5A 写前新鲜可信时钟复核：exec1 通过但 exec2 已过期（迟到执行）→ TIME_IN_PAST / REMINDER_FIRE_TIME_PAST，不写库/不产生 effect，ledger 记 failed（updatedAt=exec2）', () => {
  const actor = 'kernel-p15-late-owner';
  const seqClock = (...values) => { let i = 0; return () => values[Math.min(i += 1, values.length) - 1]; };
  const at0411 = Date.parse('2026-12-17T04:11:00.000Z');
  const at0406 = Date.parse('2026-12-17T04:06:00.000Z');
  // create 迟到（start 已过）：exec1=04:00 通过；exec2=04:11 → start 04:10 <= 04:11 → TIME_IN_PAST。
  const c1 = createItem(actor, 'p15-late-create', { title: '迟到创建', start: '2026-12-17T12:10:00+08:00' }, { deps: { clock: seqClock(NOW_MS, at0411) } });
  assertFailure(c1, 'TIME_IN_PAST', 400);
  assert.equal(countAll(actor), 0);
  assert.equal(effectRow('op-p15-late-create'), undefined);
  const l1 = ledgerRow('op-p15-late-create');
  assert.equal(l1.status, 'failed');
  assert.equal(l1.error_code, 'TIME_IN_PAST');
  assert.equal(l1.created_at, NOW, 'begin 用 exec1');
  assert.equal(l1.updated_at, '2026-12-17T04:11:00.000Z', '失败落账 updatedAt 用新鲜 exec2');
  // create 迟到（fireAt 已过）：start 04:15 > exec2 04:06，但 reminders [10] → fireAt 04:05 <= 04:06 → REMINDER_FIRE_TIME_PAST。
  const c2 = createItem(actor, 'p15-late-fire', { title: '迟到提醒', start: '2026-12-17T12:15:00+08:00', reminders: [10] }, { deps: { clock: seqClock(NOW_MS, at0406) } });
  assertFailure(c2, 'REMINDER_FIRE_TIME_PAST', 400);
  assert.equal(countAll(actor), 0);
  assert.equal(effectRow('op-p15-late-fire'), undefined);
  assert.equal(ledgerRow('op-p15-late-fire').status, 'failed');
  assert.equal(ledgerRow('op-p15-late-fire').error_code, 'REMINDER_FIRE_TIME_PAST');
  // 正常事件（clock NOW）：start 04:20Z reminders [10] → fireAt 04:10Z 未来；version 1。
  const base = createItem(actor, 'p15-late-base', { title: '基线事件', start: '2026-12-17T12:20:00+08:00', reminders: [10] });
  assert.equal(base.ok, true, JSON.stringify(base));
  const id = base.receipt.entityId;
  const before = { ...rawRow(id) };
  // update 迟到（新 start 已过）：exec1=04:00 通过（新 start 04:15>04:00, existing [10] fireAt 04:05>04:00）；exec2=04:16 → TIME_IN_PAST。
  const u1 = updateItem(actor, 'p15-late-upd-start', id, { start: '2026-12-17T12:15:00+08:00' }, 1, { deps: { clock: seqClock(NOW_MS, Date.parse('2026-12-17T04:16:00.000Z')) } });
  assertFailure(u1, 'TIME_IN_PAST', 400);
  assert.deepEqual({ ...rawRow(id) }, before, '迟到 update 不写库（版本/字段不变）');
  assert.equal(effectRow('op-p15-late-upd-start'), undefined);
  assert.equal(ledgerRow('op-p15-late-upd-start').status, 'failed');
  assert.equal(ledgerRow('op-p15-late-upd-start').error_code, 'TIME_IN_PAST');
  // update 迟到（fireAt 已过）：patch reminders [18] → 新 fireAt=04:02；exec1=04:00 通过；exec2=04:03 → REMINDER_FIRE_TIME_PAST（start 04:20 仍 > 04:03）。
  const u2 = updateItem(actor, 'p15-late-upd-fire', id, { reminders: [18] }, 1, { deps: { clock: seqClock(NOW_MS, Date.parse('2026-12-17T04:03:00.000Z')) } });
  assertFailure(u2, 'REMINDER_FIRE_TIME_PAST', 400);
  assert.deepEqual({ ...rawRow(id) }, before);
  assert.equal(effectRow('op-p15-late-upd-fire'), undefined);
  assert.equal(ledgerRow('op-p15-late-upd-fire').status, 'failed');
  // 新鲜时钟正常（两值相同）：同样的 update 成功（证明失败只因迟到 exec2）。
  const uOk = updateItem(actor, 'p15-late-upd-ok', id, { reminders: [18] }, 1, { deps: { clock: seqClock(NOW_MS, NOW_MS) } });
  assert.equal(uOk.ok, true, JSON.stringify(uOk));
  assert.equal(uOk.event.version, 2);
  assert.equal(effectRow('op-p15-late-upd-ok').resulting_version, 2);
});

test('P1.5A effect 回读：缺失/不一致 → UNKNOWN（不谎报成功）；真实 effect 存在时 reconcile 仍 confirmed_committed；有行无凭证（legacy 写）不推断已提交', () => {
  const actor = 'kernel-p15-readback-owner';
  // (a) effect 回读缺失（注入 getScheduleOperationEffect 返回 null）→ UNKNOWN；真实 DB 有 event+effect；reconcile（默认 deps）→ committed。
  const missDeps = { store: { getScheduleOperationEffect: () => null } };
  const r1 = createItem(actor, 'p15-rb-missing', { title: '回读缺失', start: START }, { deps: missDeps });
  assertFailure(r1, 'OPERATION_UNKNOWN', 409);
  assert.equal(ledgerRow('op-p15-rb-missing').status, 'unknown');
  assert.equal(ledgerRow('op-p15-rb-missing').error_code, 'READBACK_EFFECT_MISSING');
  assert.equal(countAll(actor), 1);
  assert.equal(effectRow('op-p15-rb-missing').action, 'create', '真实 effect 存在（只是回读被注入失败）');
  const rcMiss = reconcileCalendarOperation({ actor, operationId: 'op-p15-rb-missing' });
  assert.equal(rcMiss.ok, true);
  assert.equal(rcMiss.status, 'unknown');
  assert.equal(rcMiss.verdict, 'confirmed_committed');
  assert.equal(rcMiss.verification.entityId, effectRow('op-p15-rb-missing').entity_id);
  // (b) effect 回读不一致（entityId 不符）→ UNKNOWN READBACK_EFFECT_MISMATCH。
  const wrongDeps = { store: { getScheduleOperationEffect: (opId) => ({ ...store.getScheduleOperationEffect(opId), entityId: 'cal-some-other' }) } };
  const r2 = createItem(actor, 'p15-rb-mismatch', { title: '回读不一致', start: START }, { deps: wrongDeps });
  assertFailure(r2, 'OPERATION_UNKNOWN', 409);
  assert.equal(ledgerRow('op-p15-rb-mismatch').error_code, 'READBACK_EFFECT_MISMATCH');
  assert.equal(countAll(actor), 2);
  assert.equal(reconcileCalendarOperation({ actor, operationId: 'op-p15-rb-mismatch' }).verdict, 'confirmed_committed');
  // (b2) effect 回读的 action / resultingVersion 不符同样 → UNKNOWN READBACK_EFFECT_MISMATCH。
  for (const [tag, mutate] of [
    ['action', (ef) => ({ ...ef, action: 'update' })],
    ['version', (ef) => ({ ...ef, resultingVersion: 9 })],
  ]) {
    const badDeps = { store: { getScheduleOperationEffect: (opId) => mutate(store.getScheduleOperationEffect(opId)) } };
    const rb = createItem(actor, 'p15-rb-' + tag, { title: '回读不符-' + tag, start: START }, { deps: badDeps });
    assertFailure(rb, 'OPERATION_UNKNOWN', 409);
    assert.equal(ledgerRow('op-p15-rb-' + tag).error_code, 'READBACK_EFFECT_MISMATCH', 'action/version 不符也必须 UNKNOWN: ' + tag);
    assert.equal(countAll(actor), 3 + (tag === 'action' ? 0 : 1));
    assert.equal(reconcileCalendarOperation({ actor, operationId: 'op-p15-rb-' + tag }).verdict, 'confirmed_committed', '真实 effect 存在 → reconcile committed: ' + tag);
  }
  // (c) 业务写成功但没有任何 effect（模拟绕过 provenance 的 legacy 写）：event 行存在且字段/版本都对，effect 缺失 → UNKNOWN；
  //     reconcile 不得凭同名/同 start/「现在能看到这条」推断已提交 → 无 effect → confirmed_not_committed。
  const legacyWriterDeps = { store: { insertScheduleEvent: (act, value, opts) => store.insertScheduleEvent(act, value, { now: opts.now }) } }; // 故意不传 operation
  const r3 = createItem(actor, 'p15-rb-noeffect', { title: '有行无凭证', start: START }, { deps: legacyWriterDeps });
  assertFailure(r3, 'OPERATION_UNKNOWN', 409);
  assert.equal(ledgerRow('op-p15-rb-noeffect').status, 'unknown');
  assert.equal(ledgerRow('op-p15-rb-noeffect').error_code, 'READBACK_EFFECT_MISSING');
  assert.equal(effectRow('op-p15-rb-noeffect'), undefined);
  const row3 = db().prepare("SELECT * FROM tomorrow_schedule_events WHERE owner_id = ? AND title = '有行无凭证'").get(actor);
  assert.ok(row3);
  assert.equal(row3.version, 1);
  assert.equal(row3.operation_id, null, 'legacy 写没有 provenance');
  const rcNoEff = reconcileCalendarOperation({ actor, operationId: 'op-p15-rb-noeffect' });
  assert.equal(rcNoEff.ok, true);
  assert.equal(rcNoEff.status, 'unknown');
  assert.equal(rcNoEff.verdict, 'confirmed_not_committed');
  assert.equal(rcNoEff.verification.entityId, null);
  assert.equal(rcNoEff.verification.resultingVersion, null);
  assert.equal(rcNoEff.verification.currentState, null);
  assert.equal(rcNoEff.verification.currentVersion, null);
  assert.equal(rcNoEff.verification.evidence.type, 'no_effect');
  assert.equal(countAll(actor), 5);
});

test('P1.5A reconcile unknown（有 effect）→ confirmed_committed：不写业务/不改 ledger；实体后改/后删/缺失仍 committed；getCalendarOperation 返回 verification 且 status 仍 unknown', () => {
  const actor = 'kernel-p15-rc-committed-owner';
  let insertCalls = 0;
  // 模拟写后崩溃：真实 insert（带 operation/effect）成功后抛错 → kernel unknown。
  const crashDeps = { store: { insertScheduleEvent: (act, value, opts) => { insertCalls += 1; store.insertScheduleEvent(act, value, opts); throw new Error('crash after write'); } } };
  const r = createItem(actor, 'p15-rc-c1', { title: '崩溃已写', start: START }, { deps: crashDeps });
  assertFailure(r, 'OPERATION_UNKNOWN', 409);
  assert.equal(insertCalls, 1);
  assert.equal(countAll(actor), 1);
  const ef = effectRow('op-p15-rc-c1');
  assert.ok(ef);
  assert.equal(ef.action, 'create');
  assert.equal(ef.resulting_version, 1);
  const id = ef.entity_id;
  const ledgerBefore = { ...ledgerRow('op-p15-rc-c1') };
  assert.equal(ledgerBefore.status, 'unknown');
  // reconcile 注入写 store / completeOperation 探针：任何写调用都直接抛错 → 证明 reconcile 只读业务 + 写 verification。
  let writeStoreCalls = 0;
  let completeCalls = 0;
  const probeDeps = {
    store: {
      insertScheduleEvent: () => { writeStoreCalls += 1; throw new Error('reconcile must not write event store'); },
      updateScheduleEvent: () => { writeStoreCalls += 1; throw new Error('reconcile must not write event store'); },
      softDeleteScheduleEvent: () => { writeStoreCalls += 1; throw new Error('reconcile must not write event store'); },
    },
    ledger: { completeOperation: () => { completeCalls += 1; throw new Error('reconcile must not complete ledger'); } },
  };
  const rc1 = reconcileCalendarOperation({ actor, operationId: 'op-p15-rc-c1' }, probeDeps);
  assert.equal(rc1.ok, true, JSON.stringify(rc1));
  assert.equal(rc1.status, 'unknown');
  assert.equal(rc1.verdict, 'confirmed_committed');
  assert.equal(writeStoreCalls, 0);
  assert.equal(completeCalls, 0);
  assert.equal(rc1.verification.verdict, 'confirmed_committed');
  assert.equal(rc1.verification.entityId, id);
  assert.equal(rc1.verification.resultingVersion, 1);
  assert.equal(rc1.verification.currentState, 'active');
  assert.equal(rc1.verification.currentVersion, 1);
  assert.equal(rc1.verification.verifiedAt, NOW);
  assert.equal(rc1.verification.id, 'op-p15-rc-c1');
  assert.equal(rc1.verification.actor, actor);
  assert.equal(rc1.verification.ownerId, actor);
  assert.equal(rc1.verification.evidence.type, 'operation_effect');
  assert.equal(rc1.verification.evidence.source, 'tomorrow_calendar_operation_effects');
  assert.deepEqual(rc1.verification.evidence.effect, { entityId: id, action: 'create', resultingVersion: 1, createdAt: NOW });
  assert.equal(rc1.verification.evidence.currentChanged, false);
  assert.equal(rc1.verification.evidence.entityMissing, false);
  assert.deepEqual({ ...ledgerRow('op-p15-rc-c1') }, ledgerBefore, 'reconcile 不得改写 ledger（status/result/error/updatedAt/attempts 全不变）');
  assert.equal(countAll(actor), 1, '不重建/不新增事件');
  // getCalendarOperation：status 仍 unknown（不伪装 succeeded），verification = 最新核实。
  const g1 = getCalendarOperation({ actor, operationId: 'op-p15-rc-c1' });
  assert.equal(g1.ok, true);
  assert.equal(g1.status, 'unknown');
  assert.equal(g1.receipt, null);
  assert.equal(g1.record.status, 'unknown');
  assert.equal(g1.verification.verdict, 'confirmed_committed');
  assert.equal(g1.verification.entityId, id);
  // 实体后改（新 op，version 2）：旧 op 仍 committed，currentState active / currentVersion 2 / resultingVersion 1 / currentChanged true。
  const upd = updateItem(actor, 'p15-rc-c1-u', id, { title: '后续更新' }, 1);
  assert.equal(upd.ok, true, JSON.stringify(upd));
  assert.equal(upd.event.version, 2);
  const ledgerSnap2 = { ...ledgerRow('op-p15-rc-c1') };
  const rc2 = reconcileCalendarOperation({ actor, operationId: 'op-p15-rc-c1' }, { ...probeDeps, clock: clockAt(10) });
  assert.equal(rc2.ok, true);
  assert.equal(rc2.verdict, 'confirmed_committed');
  assert.equal(rc2.verification.resultingVersion, 1);
  assert.equal(rc2.verification.currentState, 'active');
  assert.equal(rc2.verification.currentVersion, 2);
  assert.equal(rc2.verification.verifiedAt, at(10));
  assert.equal(rc2.verification.evidence.currentChanged, true);
  assert.equal(rc2.verification.evidence.entityMissing, false);
  assert.match(rc2.verification.evidence.note, /后续已被修改/);
  assert.deepEqual({ ...ledgerRow('op-p15-rc-c1') }, ledgerSnap2, '再次 reconcile 仍不改 ledger');
  assert.equal(verificationCountFor('op-p15-rc-c1'), 1, '同一 operation 复核覆盖为最新一条（不新增历史行）');
  // 实体后删（新 op cancel，version 3，deleted）：旧 op 仍 committed，currentState deleted / currentVersion 3。
  const del = cancelItem(actor, 'p15-rc-c1-d', id, 2);
  assert.equal(del.ok, true, JSON.stringify(del));
  assert.equal(rawRow(id).version, 3);
  const rc3 = reconcileCalendarOperation({ actor, operationId: 'op-p15-rc-c1' }, { ...probeDeps, clock: clockAt(20) });
  assert.equal(rc3.verdict, 'confirmed_committed');
  assert.equal(rc3.verification.currentState, 'deleted');
  assert.equal(rc3.verification.currentVersion, 3);
  assert.equal(rc3.verification.resultingVersion, 1);
  assert.equal(rc3.verification.evidence.currentChanged, true);
  assert.equal(rc3.verification.evidence.entityMissing, false);
  // 实体缺失（直接物理删除行，effect 仍在）：仍 committed，currentState missing / currentVersion null / entityMissing true。
  db().prepare('DELETE FROM tomorrow_schedule_events WHERE id = ?').run(id);
  assert.ok(effectRow('op-p15-rc-c1'), 'effect 不随实体物理删除消失');
  const rc4 = reconcileCalendarOperation({ actor, operationId: 'op-p15-rc-c1' }, { ...probeDeps, clock: clockAt(30) });
  assert.equal(rc4.ok, true);
  assert.equal(rc4.verdict, 'confirmed_committed');
  assert.equal(rc4.verification.entityId, id);
  assert.equal(rc4.verification.currentState, 'missing');
  assert.equal(rc4.verification.currentVersion, null);
  assert.equal(rc4.verification.evidence.entityMissing, true);
  assert.equal(rc4.verification.evidence.currentChanged, false);
  assert.equal(writeStoreCalls, 0);
  assert.equal(completeCalls, 0);
  assert.equal(getCalendarOperation({ actor, operationId: 'op-p15-rc-c1' }).verification.verdict, 'confirmed_committed');
  assertFailure(reconcileCalendarOperation({ actor: 'kernel-p15-rc-other', operationId: 'op-p15-rc-c1' }), 'NOT_FOUND', 404);
  assertFailure(getCalendarOperation({ actor: 'kernel-p15-rc-other', operationId: 'op-p15-rc-c1' }), 'NOT_FOUND', 404);
  assert.equal(verificationCountFor('op-p15-rc-c1'), 1);
});

test('P1.5A reconcile：无 effect 的 unknown → confirmed_not_committed；pending 未到期不判、过期收敛后按 effect 判；迟到 effect 覆盖为 confirmed_committed；非 unknown 不产生核实', () => {
  const actor = 'kernel-p15-rc-pending-owner';
  // —— 无 effect 的 unknown（写入前抛错，未产生任何业务写）→ not_committed ——
  const failDeps = { store: { insertScheduleEvent: () => { throw new Error('boom before write'); } } };
  const r1 = createItem(actor, 'p15-rc-n1', { title: '未写', start: START }, { deps: failDeps });
  assertFailure(r1, 'OPERATION_UNKNOWN', 409);
  assert.equal(effectRow('op-p15-rc-n1'), undefined);
  assert.equal(countAll(actor), 0);
  const ledgerSnap = { ...ledgerRow('op-p15-rc-n1') };
  let writeCalls = 0;
  let completeCalls = 0;
  const probeDeps = {
    store: {
      insertScheduleEvent: () => { writeCalls += 1; throw new Error('no write'); },
      updateScheduleEvent: () => { writeCalls += 1; throw new Error('no write'); },
      softDeleteScheduleEvent: () => { writeCalls += 1; throw new Error('no write'); },
    },
    ledger: { completeOperation: () => { completeCalls += 1; throw new Error('no complete'); } },
  };
  const rc1 = reconcileCalendarOperation({ actor, operationId: 'op-p15-rc-n1' }, probeDeps);
  assert.equal(rc1.ok, true, JSON.stringify(rc1));
  assert.equal(rc1.status, 'unknown');
  assert.equal(rc1.verdict, 'confirmed_not_committed');
  assert.equal(rc1.verification.verdict, 'confirmed_not_committed');
  assert.equal(rc1.verification.entityId, null);
  assert.equal(rc1.verification.resultingVersion, null);
  assert.equal(rc1.verification.currentState, null);
  assert.equal(rc1.verification.currentVersion, null);
  assert.equal(rc1.verification.verifiedAt, NOW);
  assert.equal(rc1.verification.evidence.type, 'no_effect');
  assert.equal(rc1.verification.evidence.source, 'tomorrow_calendar_operation_effects');
  assert.equal(writeCalls, 0);
  assert.equal(completeCalls, 0);
  assert.deepEqual({ ...ledgerRow('op-p15-rc-n1') }, ledgerSnap, 'not_committed 不改 ledger');
  assert.equal(getCalendarOperation({ actor, operationId: 'op-p15-rc-n1' }).verification.verdict, 'confirmed_not_committed');
  assert.equal(getCalendarOperation({ actor, operationId: 'op-p15-rc-n1' }).status, 'unknown');
  // —— 迟到 effect：模拟原慢执行在核实后补齐提交（同 opId 的合法业务写 + effect）→ 再次 reconcile 改判 committed 并覆盖 verification ——
  const lateRow = store.insertScheduleEvent(actor, { title: '未写', start: START_ISO, end: null, allDay: false, reminders: [] }, { now: at(5), operation: { id: 'op-p15-rc-n1', action: 'create' } });
  assert.ok(lateRow);
  assert.ok(effectRow('op-p15-rc-n1'));
  const rc2 = reconcileCalendarOperation({ actor, operationId: 'op-p15-rc-n1' }, { ...probeDeps, clock: clockAt(10) });
  assert.equal(rc2.ok, true);
  assert.equal(rc2.verdict, 'confirmed_committed');
  assert.equal(rc2.verification.entityId, lateRow.id);
  assert.equal(rc2.verification.resultingVersion, 1);
  assert.equal(rc2.verification.currentState, 'active');
  assert.equal(rc2.verification.currentVersion, 1);
  assert.equal(rc2.verification.verifiedAt, at(10));
  assert.equal(verificationCountFor('op-p15-rc-n1'), 1, '覆盖为最新核实（一 op 一行，无旧历史）');
  assert.equal(ledgerRow('op-p15-rc-n1').status, 'unknown', 'ledger 仍 unknown');
  assert.deepEqual({ ...ledgerRow('op-p15-rc-n1') }, ledgerSnap, '迟到 effect 改判也不改写 ledger');
  assert.equal(getCalendarOperation({ actor, operationId: 'op-p15-rc-n1' }).verification.verdict, 'confirmed_committed');
  // 同 key 再调 kernel：仍 unknown 重放（不执行迟到写/不重复建），事件仅 1 行。
  assertFailure(createItem(actor, 'p15-rc-n1', { title: '未写', start: START }, { deps: probeDeps }), 'OPERATION_UNKNOWN', 409);
  assert.equal(writeCalls, 0);
  assert.equal(countAll(actor), 1);

  // —— pending 未到期：reconcile 返回 OPERATION_PENDING（不判 not_committed/不写核实/不改 ledger）；即便 effect 已存在也不提前判 committed ——
  let insertCalls = 0;
  let completeFails = true;
  const pendDeps = {
    store: { insertScheduleEvent: (act, value, opts) => { insertCalls += 1; return store.insertScheduleEvent(act, value, opts); } },
    ledger: { completeOperation: (req) => { if (completeFails) return { ok: false, code: 'storage_busy', message: 'busy' }; return ledger.completeOperation(req); } },
  };
  const p1 = createItem(actor, 'p15-rc-p1', { title: 'pending 有 effect', start: START }, { deps: pendDeps });
  assertFailure(p1, 'OPERATION_UNKNOWN', 409);
  assert.equal(ledgerRow('op-p15-rc-p1').status, 'pending');
  assert.ok(effectRow('op-p15-rc-p1'), '业务写+effect 已发生，账本 pending');
  const pendingSnap = { ...ledgerRow('op-p15-rc-p1') };
  const rcPending = reconcileCalendarOperation({ actor, operationId: 'op-p15-rc-p1', now: at(1000), pendingTtlMs: 1 }, { clock: clockAt(10), ...probeDeps });
  assertFailure(rcPending, 'OPERATION_PENDING', 409);
  assert.equal(rcPending.retryable, true);
  assert.equal(ledgerRow('op-p15-rc-p1').status, 'pending', '未到期不收敛');
  assert.deepEqual({ ...ledgerRow('op-p15-rc-p1') }, pendingSnap);
  assert.equal(verificationRow('op-p15-rc-p1'), undefined, 'pending 未到期不写核实');
  assert.equal(writeCalls, 0);
  assert.equal(completeCalls, 0);
  // 到期后 reconcile：先用可信时钟收敛 pending→unknown（真实 completeOperation），再按 effect 判 committed。
  completeFails = false;
  const rcExpired = reconcileCalendarOperation({ actor, operationId: 'op-p15-rc-p1', now: NOW }, { clock: clockAt(31) });
  assert.equal(rcExpired.ok, true, JSON.stringify(rcExpired));
  assert.equal(rcExpired.status, 'unknown');
  assert.equal(rcExpired.verdict, 'confirmed_committed');
  const pRow = ledgerRow('op-p15-rc-p1');
  assert.equal(pRow.status, 'unknown');
  assert.equal(pRow.error_code, 'OPERATION_EXPIRED');
  assert.equal(pRow.updated_at, at(31), 'pending→unknown 用可信时钟 at(31)');
  assert.equal(pRow.attempts, pendingSnap.attempts);
  assert.equal(rcExpired.verification.entityId, effectRow('op-p15-rc-p1').entity_id);
  assert.equal(rcExpired.verification.currentState, 'active');
  assert.equal(insertCalls, 1, 'reconcile 不重新执行写入');
  assert.equal(countTitle(actor, 'pending 有 effect'), 1);
  assertFailure(createItem(actor, 'p15-rc-p1', { title: 'pending 有 effect', start: START }, { deps: { clock: clockAt(60) } }), 'OPERATION_UNKNOWN', 409);
  assert.equal(insertCalls, 1);
  assert.equal(countTitle(actor, 'pending 有 effect'), 1);
  const gP = getCalendarOperation({ actor, operationId: 'op-p15-rc-p1' }, { clock: clockAt(60) });
  assert.equal(gP.status, 'unknown');
  assert.equal(gP.verification.verdict, 'confirmed_committed');

  // —— pending 无 effect（写入前抛错 + 账本 complete 失败）：未到期不判；到期收敛 unknown 后 → not_committed ——
  let p2Insert = 0;
  let p2CompleteFails = true;
  const p2Deps = {
    store: { insertScheduleEvent: () => { p2Insert += 1; throw new Error('boom'); } },
    ledger: { completeOperation: (req) => { if (p2CompleteFails) return { ok: false, code: 'storage_busy', message: 'busy' }; return ledger.completeOperation(req); } },
  };
  const p2 = createItem(actor, 'p15-rc-p2', { title: 'pending 无 effect', start: START }, { deps: p2Deps });
  assertFailure(p2, 'OPERATION_UNKNOWN', 409);
  assert.equal(ledgerRow('op-p15-rc-p2').status, 'pending');
  assert.equal(effectRow('op-p15-rc-p2'), undefined);
  assertFailure(reconcileCalendarOperation({ actor, operationId: 'op-p15-rc-p2' }, { clock: clockAt(10) }), 'OPERATION_PENDING', 409);
  assert.equal(verificationRow('op-p15-rc-p2'), undefined);
  p2CompleteFails = false;
  const rcP2 = reconcileCalendarOperation({ actor, operationId: 'op-p15-rc-p2' }, { clock: clockAt(31) });
  assert.equal(rcP2.ok, true);
  assert.equal(rcP2.status, 'unknown');
  assert.equal(rcP2.verdict, 'confirmed_not_committed');
  assert.equal(ledgerRow('op-p15-rc-p2').status, 'unknown');
  assert.equal(ledgerRow('op-p15-rc-p2').error_code, 'OPERATION_EXPIRED');
  assert.equal(p2Insert, 1);
  assert.equal(countAll(actor), 2, '仅迟到补齐的 lateRow 与 p1 的事件存在；p2 无事件');

  // —— 非 unknown（succeeded / failed）：reconcile 不产生新核实、不读 effect 判提交；返回当前 ledger 视图 ——
  const actor2 = 'kernel-p15-rc-nonunknown-owner';
  const succ = createItem(actor2, 'p15-rc-s', { title: '成功不核实', start: START });
  assert.equal(succ.ok, true);
  const vBefore2 = verificationCount();
  const rcSucc = reconcileCalendarOperation({ actor: actor2, operationId: 'op-p15-rc-s' });
  assert.equal(rcSucc.ok, true);
  assert.equal(rcSucc.status, 'succeeded');
  assert.equal(rcSucc.verdict, null);
  assert.equal(rcSucc.verification, null);
  assert.equal(verificationCount(), vBefore2, '非 unknown 不写核实');
  const bad = createItem(actor2, 'p15-rc-f', { title: '失败不核实' });
  assertFailure(bad, 'TIME_MISSING', 400);
  const rcFail = reconcileCalendarOperation({ actor: actor2, operationId: 'op-p15-rc-f' });
  assert.equal(rcFail.ok, true);
  assert.equal(rcFail.status, 'failed');
  assert.equal(rcFail.verdict, null);
  assert.equal(rcFail.verification, null);
  assert.equal(verificationRow('op-p15-rc-f'), undefined);
  assert.equal(verificationCount(), vBefore2);
  // 跨 owner / 不存在 → NOT_FOUND 404，不泄漏、不写核实。
  assertFailure(reconcileCalendarOperation({ actor: 'kernel-p15-rc-intruder', operationId: 'op-p15-rc-n1' }), 'NOT_FOUND', 404);
  assertFailure(reconcileCalendarOperation({ actor, operationId: 'op-p15-rc-nope' }), 'NOT_FOUND', 404);
  assert.equal(verificationCount(), vBefore2);
});

test('P1.5A reconcile 边界：update/cancel 写后崩溃的 effect 核实（action/resultingVersion/currentState 正确）；effect 读失败/核实保存失败 fail-closed；未核实 getCalendarOperation.verification=null；跨 owner 404', () => {
  const actor = 'kernel-p15-rc-mut-owner';
  const base = createItem(actor, 'p15-rcm-create', { title: 'mut', start: START });
  assert.equal(base.ok, true);
  const id = base.receipt.entityId;
  // update 写后崩溃（真实 update + effect 已提交，kernel unknown）→ reconcile committed action=update / resultingVersion=2。
  const updCrash = { store: { updateScheduleEvent: (act, evId, patch, opts) => { store.updateScheduleEvent(act, evId, patch, opts); throw new Error('crash after update'); } } };
  const u = updateItem(actor, 'p15-rcm-upd', id, { title: 'mut改' }, 1, { deps: updCrash });
  assertFailure(u, 'OPERATION_UNKNOWN', 409);
  assert.equal(rawRow(id).version, 2);
  assert.equal(effectRow('op-p15-rcm-upd').action, 'update');
  assert.equal(effectRow('op-p15-rcm-upd').resulting_version, 2);
  assert.equal(getCalendarOperation({ actor, operationId: 'op-p15-rcm-upd' }).verification, null, '核实前 verification=null');
  const rcU = reconcileCalendarOperation({ actor, operationId: 'op-p15-rcm-upd' });
  assert.equal(rcU.ok, true);
  assert.equal(rcU.status, 'unknown');
  assert.equal(rcU.verdict, 'confirmed_committed');
  assert.equal(rcU.verification.entityId, id);
  assert.equal(rcU.verification.resultingVersion, 2);
  assert.equal(rcU.verification.currentState, 'active');
  assert.equal(rcU.verification.currentVersion, 2);
  assert.equal(rcU.verification.evidence.effect.action, 'update');
  assert.equal(ledgerRow('op-p15-rcm-upd').status, 'unknown');
  // cancel 写后崩溃（真实 softDelete + effect 已提交，kernel unknown）→ reconcile committed action=cancel / resultingVersion=3 / currentState deleted。
  const delCrash = { store: { softDeleteScheduleEvent: (act, evId, opts) => { store.softDeleteScheduleEvent(act, evId, opts); throw new Error('crash after delete'); } } };
  const d = cancelItem(actor, 'p15-rcm-cancel', id, 2, { deps: delCrash });
  assertFailure(d, 'OPERATION_UNKNOWN', 409);
  assert.equal(rawRow(id).version, 3);
  assert.equal(rawRow(id).deleted_at, NOW);
  assert.equal(effectRow('op-p15-rcm-cancel').action, 'cancel');
  assert.equal(effectRow('op-p15-rcm-cancel').resulting_version, 3);
  const rcD = reconcileCalendarOperation({ actor, operationId: 'op-p15-rcm-cancel' });
  assert.equal(rcD.ok, true);
  assert.equal(rcD.status, 'unknown');
  assert.equal(rcD.verdict, 'confirmed_committed');
  assert.equal(rcD.verification.entityId, id);
  assert.equal(rcD.verification.resultingVersion, 3);
  assert.equal(rcD.verification.currentState, 'deleted');
  assert.equal(rcD.verification.currentVersion, 3);
  assert.equal(rcD.verification.evidence.effect.action, 'cancel');
  assert.equal(ledgerRow('op-p15-rcm-cancel').status, 'unknown');
  const g = getCalendarOperation({ actor, operationId: 'op-p15-rcm-cancel' });
  assert.equal(g.status, 'unknown');
  assert.equal(g.verification.verdict, 'confirmed_committed');

  // fail-closed：读 effect 抛错 → STORAGE_ERROR 503 retryable:true，不写核实、不改 ledger（不得凭读不到判 not_committed）。
  const actor2 = 'kernel-p15-rc-failclosed-owner';
  const failWrite = { store: { insertScheduleEvent: () => { throw new Error('boom'); } } };
  const x = createItem(actor2, 'p15-rcf-x', { title: 'failclosed', start: START }, { deps: failWrite });
  assertFailure(x, 'OPERATION_UNKNOWN', 409);
  assert.equal(ledgerRow('op-p15-rcf-x').status, 'unknown');
  assert.equal(effectRow('op-p15-rcf-x'), undefined);
  const xSnap = { ...ledgerRow('op-p15-rcf-x') };
  const effectThrows = { store: { getScheduleOperationEffect: () => { throw new Error('effect read down'); } } };
  const rcThrows = reconcileCalendarOperation({ actor: actor2, operationId: 'op-p15-rcf-x' }, effectThrows);
  assertFailure(rcThrows, 'STORAGE_ERROR', 503);
  assert.equal(rcThrows.retryable, true);
  assert.equal(verificationRow('op-p15-rcf-x'), undefined, 'effect 读失败不得写 not_committed 核实');
  assert.deepEqual({ ...ledgerRow('op-p15-rcf-x') }, xSnap);
  // 核实保存失败（storage_busy / 抛错）→ STORAGE_BUSY/STORAGE_ERROR 503 retryable:true；ledger 仍 unknown、不留核实。
  const saveBusy = { ledger: { saveOperationVerification: () => ({ ok: false, code: 'storage_busy' }) } };
  const rcBusy = reconcileCalendarOperation({ actor: actor2, operationId: 'op-p15-rcf-x' }, saveBusy);
  assertFailure(rcBusy, 'STORAGE_BUSY', 503);
  assert.equal(rcBusy.retryable, true);
  assert.equal(verificationRow('op-p15-rcf-x'), undefined);
  assert.deepEqual({ ...ledgerRow('op-p15-rcf-x') }, xSnap);
  const saveThrow = { ledger: { saveOperationVerification: () => { throw new Error('verify down'); } } };
  const rcSaveThrow = reconcileCalendarOperation({ actor: actor2, operationId: 'op-p15-rcf-x' }, saveThrow);
  assertFailure(rcSaveThrow, 'STORAGE_ERROR', 503);
  assert.equal(rcSaveThrow.retryable, true);
  assert.equal(verificationRow('op-p15-rcf-x'), undefined);
  // 读取 ledger 失败 → STORAGE_ERROR 503；不写核实。
  const rcLedgerThrow = reconcileCalendarOperation({ actor: actor2, operationId: 'op-p15-rcf-x' }, { ledger: { getOperation: () => { throw new Error('ledger read down'); } } });
  assertFailure(rcLedgerThrow, 'STORAGE_ERROR', 503);
  assert.equal(rcLedgerThrow.retryable, true);
  assert.equal(verificationRow('op-p15-rcf-x'), undefined);
  // 之后真实 reconcile 恢复正常 → not_committed 落账。
  const rcOk = reconcileCalendarOperation({ actor: actor2, operationId: 'op-p15-rcf-x' });
  assert.equal(rcOk.ok, true);
  assert.equal(rcOk.verdict, 'confirmed_not_committed');
  assert.equal(verificationRow('op-p15-rcf-x').verdict, 'confirmed_not_committed');
  // 跨 owner / 不存在：404 NOT_FOUND；不泄漏 effect/verification/currentState，也不写核实。
  const vBefore = verificationCount();
  assertFailure(reconcileCalendarOperation({ actor: 'kernel-p15-rc-intruder', operationId: 'op-p15-rcm-cancel' }), 'NOT_FOUND', 404);
  assertFailure(reconcileCalendarOperation({ actor: 'kernel-p15-rc-intruder', operationId: 'op-p15-rcf-x' }), 'NOT_FOUND', 404);
  assertFailure(reconcileCalendarOperation({ actor: 'kernel-p15-rc-intruder', operationId: 'op-does-not-exist' }), 'NOT_FOUND', 404);
  assertFailure(reconcileCalendarOperation({ actor: 'kernel-p15-rc-intruder' }), 'INVALID_INPUT', 400);
  assert.equal(verificationCount(), vBefore, '跨 owner/不存在不写核实');
  assert.equal(verificationCountFor('op-p15-rcf-x'), 1);
  // 原 owner 仍能读自己的核实；其他 owner getCalendarOperation → 404。
  assert.equal(getCalendarOperation({ actor: actor2, operationId: 'op-p15-rcf-x' }).verification.verdict, 'confirmed_not_committed');
  assertFailure(getCalendarOperation({ actor: 'kernel-p15-rc-intruder', operationId: 'op-p15-rcf-x' }), 'NOT_FOUND', 404);
});

test('P1.5A batch：聚合与每项的时间/凭证均用可信 deps.clock 与 operation={id,action}；每项派生 opId 各有 effect；input/pendingTtlMs 与 rawAction.now 不决定合法性', () => {
  const actor = 'kernel-p15-batch-owner';
  const key = 'p15-batch-key';
  // 可信 clock=at(12)（04:00:12Z）。第 3 项故意传 rawAction.now='2026-12-17T12:30+08'（04:30Z，晚于 start 04:10Z）：
  // 若 rawAction.now 决定合法性会把 start 误判为过去；实际按可信 clock 允许（04:10Z > 04:00:12Z）。
  // 顶层 input.now=at(9999) 也不影响 receipt.at / 账本 / 事件 / effect 时间（全部 at(12)）。
  const batchActions = [
    { action: 'create', input: { title: '批一', start: START } },
    { action: 'create', input: { title: '批二', start: START } },
    { action: 'create', input: { title: '批三', start: '2026-12-17T12:10:00+08:00' }, now: '2026-12-17T12:30:00+08:00' },
  ];
  const batchTokens = batchTokensFor(batchActions);
  const res = executeCalendarActions({
    actor,
    idempotencyKey: key,
    now: at(9999),
    pendingTtlMs: 1,
    actions: batchActions,
  }, { clock: clockAt(12) });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.status, 'succeeded');
  assert.equal(res.items.length, 3);
  assert.equal(res.receipt.at, at(12), '聚合 receipt.at 用可信 clock，不用 input.now');
  for (let i = 0; i < 3; i += 1) {
    const opId = expectedBatchOpId(actor, key, batchTokens[i]);
    assert.equal(res.items[i].ok, true, 'item ' + i + ': ' + JSON.stringify(res.items[i]));
    assert.equal(res.items[i].receipt.operationId, opId);
    assert.equal(res.items[i].receipt.at, at(12));
    assert.equal(res.items[i].event.createdAt, at(12));
    assert.equal(res.items[i].event.updatedAt, at(12));
    const ef = effectRow(opId);
    assert.ok(ef, 'item ' + i + ' 有原子凭证');
    assert.equal(ef.entity_id, res.items[i].receipt.entityId);
    assert.equal(ef.action, 'create');
    assert.equal(ef.resulting_version, 1);
    assert.equal(ef.created_at, at(12));
    assert.equal(rawRow(res.items[i].receipt.entityId).operation_id, opId);
    assert.equal(ledgerRow(opId).created_at, at(12));
    assert.equal(ledgerRow(opId).updated_at, at(12));
  }
  // 整批重放：零新增事件/effect，时间仍为原可信时刻。
  const replay = executeCalendarActions({
    actor, idempotencyKey: key, now: at(9999),
    actions: batchActions,
  }, { clock: clockAt(90) });
  assert.equal(replay.ok, true);
  assert.equal(replay.replay, true);
  assert.equal(countAll(actor), 3);
  assert.equal(effectCountFor(actor), 3);
  assert.equal(replay.receipt.at, at(90), '聚合 receipt.at = 本次批调用的可信时刻（重放不改写）；item 返回原落账 receipt.at');
  assert.equal(replay.items[0].receipt.at, at(12));
});

test('P1.5A batch pending TTL：项级重放按可信 clock 计龄（input.now / 顶层与项 pendingTtlMs 不生效）；超时按可信时钟收敛 unknown，不重复写', () => {
  const actor = 'kernel-p15-batch-ttl-owner';
  const key = 'p15-batch-ttl-key';
  const actionsRef = (extra) => [{ action: 'create', input: { title: '批 TTL', start: START }, ...extra }];
  let insertCalls = 0;
  let completeFails = true;
  const deps = {
    store: { insertScheduleEvent: (act, value, opts) => { insertCalls += 1; return store.insertScheduleEvent(act, value, opts); } },
    ledger: { completeOperation: (req) => { if (completeFails) return { ok: false, code: 'storage_busy', message: 'busy' }; return ledger.completeOperation(req); } },
  };
  // 首次批调用：业务写+effect 已发生，但账本 complete 失败 → 项账本停 pending，批聚合 unknown。
  const first = executeCalendarActions({ actor, idempotencyKey: key, actions: actionsRef({}) }, deps);
  assert.equal(first.ok, false);
  assert.equal(first.status, 'unknown');
  // 未知项提示：先对账、勿整批重试新键；重试保留同一顶层 key、成功项自动回放（不声称新 key 可安全重跑）。
  assert.match(first.message, /逐项对账/);
  assert.match(first.message, /保留同一顶层 key/);
  assert.match(first.message, /自动回放/);
  assert.match(first.message, /勿整批重试新键/);
  const opId = expectedBatchOpId(actor, key, batchTokensFor([{ action: 'create', input: { title: '批 TTL', start: START } }])[0]);
  assert.equal(first.items[0].code, 'OPERATION_UNKNOWN');
  assert.equal(ledgerRow(opId).status, 'pending');
  assert.equal(insertCalls, 1);
  assert.equal(countTitle(actor, '批 TTL'), 1);
  assert.equal(effectRow(opId).action, 'create');
  completeFails = false;
  // TTL 内（可信 age=10s）：input.now=at(9999) 未来、input.pendingTtlMs=1、项 now=at(9999)/项 pendingTtlMs=1 全部不生效 → 项仍 OPERATION_PENDING。
  // （项 now/pendingTtlMs 不在 requestHash/input 内 → 同 key 同 hash 命中 pending 重放，不重复写。）
  const second = executeCalendarActions(
    { actor, idempotencyKey: key, actions: actionsRef({ now: at(9999), pendingTtlMs: 1 }), now: at(9999), pendingTtlMs: 1 },
    { ...deps, clock: clockAt(10) },
  );
  assert.equal(second.ok, false);
  assert.equal(second.status, 'unknown');
  assert.equal(second.items[0].code, 'OPERATION_PENDING');
  assert.equal(second.items[0].retryable, true);
  assert.equal(ledgerRow(opId).status, 'pending', '未过期不改账本');
  assert.equal(insertCalls, 1);
  // 超时（可信 age=31s）：input.now=NOW 旧、pendingTtlMs=999999、项 now=NOW/pendingTtlMs=999999 都不生效 → 按可信 clock 过期 → 项 OPERATION_UNKNOWN。
  const third = executeCalendarActions(
    { actor, idempotencyKey: key, actions: actionsRef({ now: NOW, pendingTtlMs: 999999 }), now: NOW, pendingTtlMs: 999999 },
    { ...deps, clock: clockAt(31) },
  );
  assert.equal(third.ok, false);
  assert.equal(third.status, 'unknown');
  assert.equal(third.items[0].code, 'OPERATION_UNKNOWN');
  assert.equal(insertCalls, 1, '过期收敛不得重复写业务');
  assert.equal(countTitle(actor, '批 TTL'), 1);
  const row = ledgerRow(opId);
  assert.equal(row.status, 'unknown');
  assert.equal(row.error_code, 'OPERATION_EXPIRED');
  assert.equal(row.updated_at, at(31), '批项 pending→unknown 用可信时钟');
});

// ==================== 15b-2. Phase 1.5B：batch 稳定项目身份（内容 token）与部分失败重试 ====================

test('P1.5B 稳定 token 身份字段（复审修订）：create/update/cancel 与 requestHash 一致并纳入规范化 ownOperationId/ownKey（排除 now/referenceNow/pendingTtlMs/deps）；无 occurrence（同身份同 token）；重排稳定', () => {
  const START_T = '2026-12-24T09:00:00+08:00';
  // create：input + 有效 timeZone；now/referenceNow/pendingTtlMs 不参与。
  const cBase = { action: 'create', input: { title: 'token 稳定', start: START_T } };
  const c0 = batchTokensFor([cBase])[0];
  assert.match(c0, /^[0-9a-f]{64}$/);
  assert.equal(batchTokensFor([{ action: 'create', input: { start: START_T, title: 'token 稳定' } }])[0], c0, 'canonical JSON 键序无关');
  assert.equal(batchTokensFor([{ ...cBase, now: at(999), referenceNow: at(888), pendingTtlMs: 5 }])[0], c0, 'create token 忽略 now/referenceNow/pendingTtlMs');
  assert.notEqual(batchTokensFor([{ ...cBase, timeZone: 'America/New_York' }])[0], c0, 'create token 含有效 timeZone');
  assert.equal(batchTokensFor([cBase], 'America/New_York')[0], batchTokensFor([{ ...cBase, timeZone: 'America/New_York' }])[0], '项 timeZone 覆盖顶层时取 effective timeZone');
  // update：id + patch + expectedVersion + timeZone；now/pendingTtlMs 不参与。
  const uBase = { action: 'update', id: 'cal-token-u', patch: { title: '改', reminders: [5] }, expectedVersion: 2 };
  const u0 = batchTokensFor([uBase])[0];
  assert.equal(batchTokensFor([{ ...uBase, now: at(10), pendingTtlMs: 1 }])[0], u0, 'update token 忽略 now/pendingTtlMs');
  assert.notEqual(batchTokensFor([{ ...uBase, patch: { title: '改2' } }])[0], u0, 'update token 含 patch');
  assert.notEqual(batchTokensFor([{ ...uBase, id: 'cal-token-u2' }])[0], u0, 'update token 含 id');
  assert.notEqual(batchTokensFor([{ ...uBase, expectedVersion: 3 }])[0], u0, 'update token 含 expectedVersion');
  assert.notEqual(batchTokensFor([{ ...uBase, timeZone: 'America/New_York' }])[0], u0, 'update token 含 timeZone');
  // cancel：仅 id + expectedVersion；timeZone/now/pendingTtlMs 不参与。
  const dBase = { action: 'cancel', id: 'cal-token-d', expectedVersion: 4 };
  const d0 = batchTokensFor([dBase])[0];
  assert.equal(batchTokensFor([{ ...dBase, timeZone: 'America/New_York', now: at(10), pendingTtlMs: 1 }])[0], d0, 'cancel token 不含 timeZone/now/pendingTtlMs');
  assert.notEqual(batchTokensFor([{ ...dBase, expectedVersion: 5 }])[0], d0, 'cancel token 含 expectedVersion');
  assert.notEqual(batchTokensFor([{ ...dBase, id: 'cal-token-d2' }])[0], d0, 'cancel token 含 id');
  // delete 别名归一为 cancel 身份（与 cancel 同 token）。
  assert.equal(batchTokensFor([{ action: 'delete', id: 'cal-token-d', expectedVersion: 4 }])[0], d0);
  // 不同内容重排不改变各自 token；同内容且同显式键/都无键 = identity 相同 = token 相同（无 occurrence；kernel 批预检将整批拒绝）。
  const a = { action: 'create', input: { title: 'A', start: START_T } };
  const b = { action: 'create', input: { title: 'B', start: START_T } };
  const ab = batchTokensFor([a, b]);
  const ba = batchTokensFor([b, a]);
  assert.equal(ab[0], ba[1], '重排后 A 的 token 不变');
  assert.equal(ab[1], ba[0], '重排后 B 的 token 不变');
  assert.notEqual(ab[0], ab[1]);
  const dup = batchTokensFor([a, a]);
  assert.equal(dup[0], dup[1], '同内容且均无显式键 → identity 相同 → token 相同（无 occurrence；批预检拒绝）');
  assert.equal(dup[0], ab[0], '无 occurrence：token 与出现位置/次数无关');
  const mixed = batchTokensFor([a, b, a]);
  assert.equal(mixed[0], ab[0]);
  assert.equal(mixed[2], ab[0], '同内容无键项 token 相同（不再自动区分；重复身份须由调用方给唯一项级键）');
  assert.equal(mixed[1], ab[1]);
  // 显式项级键（规范化 nonEmptyString，否则 null）进入 identity：显式键项与同内容隐式项 token 不同，不再互相消耗。
  const withOwnOp = { ...a, operationId: 'op-token-a' };
  const withOwnKey = { ...a, idempotencyKey: 'key-token-a' };
  const withBoth = { ...a, operationId: 'op-token-a', idempotencyKey: 'key-token-a' };
  assert.notEqual(batchTokensFor([withOwnOp])[0], ab[0], 'ownOperationId 进入 identity');
  assert.notEqual(batchTokensFor([withOwnKey])[0], ab[0], 'ownKey 进入 identity');
  assert.notEqual(batchTokensFor([withBoth])[0], ab[0]);
  assert.notEqual(batchTokensFor([withOwnOp])[0], batchTokensFor([withOwnKey])[0]);
  assert.notEqual(batchTokensFor([withBoth])[0], batchTokensFor([withOwnOp])[0]);
  assert.equal(batchTokensFor([withOwnOp])[0], batchTokensFor([{ ...withOwnOp, now: at(5), pendingTtlMs: 9 }])[0], '显式键项同样忽略非身份字段');
  assert.equal(batchTokensFor([{ ...a, operationId: '   ', idempotencyKey: 123 }])[0], ab[0], '空白/非字符串显式键规范化为 null（同隐式身份）');
  const pair = batchTokensFor([withBoth, a]);
  assert.notEqual(pair[0], pair[1]);
  assert.equal(pair[0], batchTokensFor([withBoth])[0]);
  assert.equal(pair[1], ab[0]);
});

test('P1.5B 全批重排同顶层 key 全部 replay：create/update/cancel 混合、顶层 operationId 仅模式、显式项级键优先', () => {
  const actor = 'kernel-p15b-reorder-owner';
  const key = 'p15b-reorder-key';
  const baseU = createItem(actor, 'p15b-r-base-u', { title: '待更新', start: '2026-12-23T09:00:00+08:00' });
  const baseD = createItem(actor, 'p15b-r-base-d', { title: '待取消', start: '2026-12-23T10:00:00+08:00' });
  assert.equal(baseU.ok, true);
  assert.equal(baseD.ok, true);
  const idU = baseU.receipt.entityId;
  const idD = baseD.receipt.entityId;
  const actions = [
    { action: 'create', input: { title: '重排新建', start: '2026-12-23T11:00:00+08:00' } },
    { action: 'update', id: idU, patch: { title: '重排更新' }, expectedVersion: 1 },
    { action: 'cancel', id: idD, expectedVersion: 1 },
  ];
  const tokens = batchTokensFor(actions);
  const first = executeCalendarActions({ actor, idempotencyKey: key, actions, now: NOW });
  assert.equal(first.ok, true, JSON.stringify(first));
  const entityByAction = { create: first.items[0].receipt.entityId, update: first.items[1].receipt.entityId, cancel: first.items[2].receipt.entityId };
  assert.equal(first.items[1].receipt.version, 2);
  assert.equal(first.items[2].receipt.version, 2);
  assert.equal(rawRow(idD).deleted_at, NOW);
  assert.equal(effectRow(expectedBatchOpId(actor, key, tokens[0])).action, 'create');
  assert.equal(effectRow(expectedBatchOpId(actor, key, tokens[1])).action, 'update');
  assert.equal(effectRow(expectedBatchOpId(actor, key, tokens[2])).action, 'cancel');
  const ledgerBefore = ledgerCount();
  // 调整顺序（cancel → create → update）同顶层 key：每项 token 不变 → 全部 replay=true；不重复写/不重复 +1。
  const reordered = [actions[2], actions[0], actions[1]];
  const second = executeCalendarActions({ actor, idempotencyKey: key, actions: reordered, now: at(10) });
  assert.equal(second.ok, true, JSON.stringify(second));
  assert.equal(second.replay, true, '全部项 replay 时批级 replay=true');
  for (let i = 0; i < 3; i += 1) assert.equal(second.items[i].replay, true, 'reordered item ' + i);
  assert.equal(second.items[0].receipt.action, 'cancel');
  assert.equal(second.items[0].receipt.entityId, idD);
  assert.equal(second.items[1].receipt.entityId, entityByAction.create);
  assert.equal(second.items[2].receipt.entityId, idU);
  assert.equal(rawRow(idU).version, 2);
  assert.equal(rawRow(idD).version, 2);
  assert.equal(countTitle(actor, '重排新建'), 1);
  assert.equal(ledgerCount(), ledgerBefore, '重排重放零新增账本');
  for (const t of tokens) assert.equal(ledgerRow(expectedBatchOpId(actor, key, t)).attempts, 1);

  // 只传顶层 operationId 模式：重排仍稳定 → `${topOp}:${token}` / `${opId}:key`。
  const actor2 = 'kernel-p15b-topop-reorder-owner';
  const topOp = 'op-p15b-topop-reorder';
  const opActions = [
    { action: 'create', input: { title: 'topop-A', start: '2026-12-23T09:00:00+08:00' } },
    { action: 'create', input: { title: 'topop-B', start: '2026-12-23T10:00:00+08:00' } },
  ];
  const opTokens = batchTokensFor(opActions);
  const opIds = opTokens.map((t) => expectedTopOpBatchId(topOp, t));
  const opFirst = executeCalendarActions({ actor: actor2, operationId: topOp, actions: opActions, now: NOW });
  assert.equal(opFirst.ok, true, JSON.stringify(opFirst));
  assert.equal(opFirst.items[0].receipt.operationId, opIds[0]);
  assert.equal(opFirst.items[1].receipt.operationId, opIds[1]);
  assert.equal(ledgerRow(opIds[0]).idempotency_key, opIds[0] + ':key');
  const opEntityA = opFirst.items[0].receipt.entityId;
  const opEntityB = opFirst.items[1].receipt.entityId;
  const opSecond = executeCalendarActions({ actor: actor2, operationId: topOp, actions: [opActions[1], opActions[0]], now: at(10) });
  assert.equal(opSecond.ok, true, JSON.stringify(opSecond));
  assert.equal(opSecond.replay, true);
  assert.equal(opSecond.items[0].receipt.entityId, opEntityB);
  assert.equal(opSecond.items[1].receipt.entityId, opEntityA);
  assert.equal(countAll(actor2), 2);
  const ledgerAfterOp = ledgerCount();

  // 显式项级键优先：ownOp+ownKey / 仅 ownKey / 仅 ownOp，均可与顶层 key 混用；重排后仍全部 replay。
  const actor3 = 'kernel-p15b-explicit-priority-owner';
  const key3 = 'p15b-explicit-key';
  const expActions = [
    { action: 'create', operationId: 'op-p15b-own-both', idempotencyKey: 'key-p15b-own-both', input: { title: '显式两者', start: '2026-12-23T09:00:00+08:00' } },
    { action: 'create', idempotencyKey: 'key-p15b-own-key-only', input: { title: '仅显式 item key', start: '2026-12-23T10:00:00+08:00' } },
    { action: 'create', operationId: 'op-p15b-own-op-only', input: { title: '仅显式 item opId', start: '2026-12-23T11:00:00+08:00' } },
  ];
  const expTokens = batchTokensFor(expActions);
  const expResult = executeCalendarActions({ actor: actor3, idempotencyKey: key3, actions: expActions, now: NOW });
  assert.equal(expResult.ok, true, JSON.stringify(expResult));
  assert.equal(expResult.items[0].receipt.operationId, 'op-p15b-own-both');
  assert.equal(ledgerRow('op-p15b-own-both').idempotency_key, 'key-p15b-own-both');
  const expKeyOnlyOpId = expectedBatchOpId(actor3, key3, expTokens[1]);
  assert.equal(expResult.items[1].receipt.operationId, expKeyOnlyOpId);
  assert.equal(ledgerRow(expKeyOnlyOpId).idempotency_key, 'key-p15b-own-key-only', '项自带 idempotencyKey 优先于 topKey:token');
  assert.equal(expResult.items[2].receipt.operationId, 'op-p15b-own-op-only');
  assert.equal(ledgerRow('op-p15b-own-op-only').idempotency_key, expectedBatchItemKey(key3, expTokens[2]), '仅自带 opId 时 itemKey 仍由顶层 key + token 派生');
  const expReplay = executeCalendarActions({ actor: actor3, idempotencyKey: key3, actions: [expActions[2], expActions[0], expActions[1]], now: at(10) });
  assert.equal(expReplay.ok, true, JSON.stringify(expReplay));
  assert.equal(expReplay.replay, true);
  assert.equal(expReplay.items[0].receipt.entityId, expResult.items[2].receipt.entityId);
  assert.equal(expReplay.items[1].receipt.entityId, expResult.items[0].receipt.entityId);
  assert.equal(expReplay.items[2].receipt.entityId, expResult.items[1].receipt.entityId);
  assert.equal(countAll(actor3), 3);
  assert.equal(ledgerCount(), ledgerAfterOp + 3);
});

test('P1.5B 部分失败后保留同一顶层 key、仅修正失败项重试：成功项自动回放不重复、失败项新 token 成功；不冲突；含未改失败项重排匹配原结果', () => {
  const actor = 'kernel-p15b-partial-retry-owner';
  const key = 'p15b-partial-retry-key';
  const good = { action: 'create', input: { title: '成功保留项', start: '2026-12-23T09:00:00+08:00' } };
  const bad = { action: 'create', input: { title: '待修正项' } }; // 缺 start → TIME_MISSING
  const badFixed = { action: 'create', input: { title: '待修正项', start: '2026-12-23T10:00:00+08:00' } };
  const [tGood, tBad] = batchTokensFor([good, bad]);
  const goodOp = expectedBatchOpId(actor, key, tGood);
  const badOp = expectedBatchOpId(actor, key, tBad);
  const first = executeCalendarActions({ actor, idempotencyKey: key, actions: [good, bad], now: NOW });
  assert.equal(first.ok, false);
  assert.equal(first.status, 'partial');
  assert.equal(first.code, 'PARTIAL_FAILURE');
  assert.equal(first.items[0].ok, true);
  assert.equal(first.items[0].replay, false);
  assert.equal(first.items[0].receipt.operationId, goodOp);
  assertFailure(first.items[1], 'TIME_MISSING', 400);
  assert.equal(first.receipt.items[1].operationId, badOp);
  // 更新后的提示文案：明确保留同一顶层 key、仅修正失败项、成功项自动回放；不再声称「用新键重试」。
  assert.match(first.message, /同一顶层 key/);
  assert.match(first.message, /仅修正失败项/);
  assert.match(first.message, /自动回放/);
  assert.doesNotMatch(first.message, /用新键/);
  assert.match(first.message, /重复同内容动作/);
  assert.match(first.message, /项级 operationId 或 idempotencyKey/);
  assert.equal(countTitle(actor, '成功保留项'), 1);
  assert.equal(countTitle(actor, '待修正项'), 0);
  const goodEntity = first.items[0].receipt.entityId;
  const goodLedgerBefore = { ...ledgerRow(goodOp) };
  assert.equal(goodLedgerBefore.status, 'succeeded');
  assert.equal(ledgerRow(badOp).status, 'failed');

  // 同顶层 key，仅把失败项修正为 badFixed：good token 不变（replay），badFixed 新内容→新 token→新身份执行成功。
  const fixedTokens = batchTokensFor([good, badFixed]);
  assert.equal(fixedTokens[0], tGood, '未改的成功项 token 不变');
  assert.notEqual(fixedTokens[1], tBad, '修正后的失败项 token 变化');
  const fixedOp = expectedBatchOpId(actor, key, fixedTokens[1]);
  assert.notEqual(fixedOp, badOp);
  const second = executeCalendarActions({ actor, idempotencyKey: key, actions: [good, badFixed], now: at(10) });
  assert.equal(second.ok, true, JSON.stringify(second));
  assert.equal(second.status, 'succeeded');
  assert.equal(second.replay, false);
  assert.equal(second.items[0].replay, true, '成功项按稳定 token 自动回放');
  assert.equal(second.items[0].receipt.entityId, goodEntity);
  assert.equal(second.items[0].receipt.at, NOW, '回放保留原回执时间');
  assert.equal(second.items[1].ok, true);
  assert.equal(second.items[1].replay, false);
  assert.equal(second.items[1].receipt.operationId, fixedOp);
  assert.equal(second.items[1].event.title, '待修正项');
  // 不得出现 IDEMPOTENCY_CONFLICT / OPERATION_CONFLICT；成功项不重复、失败项只补一次。
  assert.equal(countTitle(actor, '成功保留项'), 1, '成功项没有重复创建');
  assert.equal(countTitle(actor, '待修正项'), 1, '失败项修正后创建一次');
  assert.equal(countAll(actor), 2);
  assert.deepEqual({ ...ledgerRow(goodOp) }, goodLedgerBefore, '成功项账本未被重写（attempts/updatedAt 不变）');
  assert.equal(ledgerRow(badOp).status, 'failed', '原失败记录保持（旧 token）');
  assert.equal(ledgerRow(badOp).attempts, 1);
  assert.equal(ledgerRow(fixedOp).status, 'succeeded');
  assert.equal(effectRow(fixedOp).action, 'create');
  assert.equal(effectRow(goodOp).action, 'create');

  // 同一顶层 key 再按新顺序 [badFixed, good] 重放：两项按各自 token 匹配原结果，全部 replay，零新增。
  const ledgerBeforeReplay = ledgerCount();
  const reorderedReplay = executeCalendarActions({ actor, idempotencyKey: key, actions: [badFixed, good], now: at(20) });
  assert.equal(reorderedReplay.ok, true, JSON.stringify(reorderedReplay));
  assert.equal(reorderedReplay.replay, true);
  assert.equal(reorderedReplay.items[0].replay, true);
  assert.equal(reorderedReplay.items[1].replay, true);
  assert.equal(reorderedReplay.items[0].receipt.entityId, second.items[1].receipt.entityId);
  assert.equal(reorderedReplay.items[1].receipt.entityId, goodEntity);
  assert.equal(countAll(actor), 2);
  assert.equal(ledgerCount(), ledgerBeforeReplay, '重排重放零新增账本');

  // 含未改失败项重排 [bad, good]：bad 仍按原 token replay 原 failed(TIME_MISSING)，good replay 成功；不新建/不重复。
  const stillFail = executeCalendarActions({ actor, idempotencyKey: key, actions: [bad, good], now: at(30) });
  assert.equal(stillFail.ok, false);
  assert.equal(stillFail.status, 'partial');
  assertFailure(stillFail.items[0], 'TIME_MISSING', 400);
  assert.equal(stillFail.receipt.items[0].operationId, badOp, '未改失败项仍匹配原失败 token');
  assert.equal(stillFail.items[1].replay, true);
  assert.equal(stillFail.items[1].receipt.entityId, goodEntity);
  assert.equal(countAll(actor), 2);
  assert.equal(countTitle(actor, '待修正项'), 1, '重排未改失败项不会重复创建已修正项');
  assert.equal(ledgerCount(), ledgerBeforeReplay);

  // 仅顶层 operationId 模式同样支持部分失败后同 topOp 修正重试（token 稳定、成功项 replay、失败项新 token）。
  const actor2 = 'kernel-p15b-partial-topop-owner';
  const topOp = 'op-p15b-partial-topop';
  const topGood = { action: 'create', input: { title: 'topOp 成功项', start: '2026-12-23T09:00:00+08:00' } };
  const topBad = { action: 'create', input: { title: 'topOp 待修正项' } };
  const topBadFixed = { action: 'create', input: { title: 'topOp 待修正项', start: '2026-12-23T10:00:00+08:00' } };
  const [tg, tb] = batchTokensFor([topGood, topBad]);
  const tf = batchTokensFor([topGood, topBadFixed])[1];
  const topFirst = executeCalendarActions({ actor: actor2, operationId: topOp, actions: [topGood, topBad], now: NOW });
  assert.equal(topFirst.status, 'partial');
  assert.equal(topFirst.items[0].receipt.operationId, expectedTopOpBatchId(topOp, tg));
  assert.equal(topFirst.receipt.items[1].operationId, expectedTopOpBatchId(topOp, tb));
  const topSecond = executeCalendarActions({ actor: actor2, operationId: topOp, actions: [topGood, topBadFixed], now: at(10) });
  assert.equal(topSecond.ok, true, JSON.stringify(topSecond));
  assert.equal(topSecond.items[0].replay, true);
  assert.equal(topSecond.items[0].receipt.entityId, topFirst.items[0].receipt.entityId);
  assert.equal(topSecond.items[1].replay, false);
  assert.equal(topSecond.items[1].receipt.operationId, expectedTopOpBatchId(topOp, tf));
  assert.equal(countAll(actor2), 2);
  assert.equal(ledgerRow(expectedTopOpBatchId(topOp, tf)).idempotency_key, expectedTopOpBatchId(topOp, tf) + ':key');

  // update 失败项同顶层 key 修正：成功 create 自动回放；失败 update 因内容（expectedVersion）变化得到新 token 成功执行，旧失败记录保留。
  const actor3 = 'kernel-p15b-partial-update-owner';
  const key3 = 'p15b-partial-update-key';
  const base3 = createItem(actor3, 'p15b-pu-base', { title: '待更新目标', start: '2026-12-23T09:00:00+08:00' });
  assert.equal(base3.ok, true);
  const id3 = base3.receipt.entityId;
  const okCreate = { action: 'create', input: { title: '更新重试伴随创建', start: '2026-12-23T10:00:00+08:00' } };
  const badUpd = { action: 'update', id: id3, patch: { title: '更新失败修正' }, expectedVersion: 99 };
  const fixedUpd = { ...badUpd, expectedVersion: 1 };
  const first3 = executeCalendarActions({ actor: actor3, idempotencyKey: key3, actions: [okCreate, badUpd], now: NOW });
  assert.equal(first3.status, 'partial');
  assert.equal(first3.items[0].ok, true);
  assertFailure(first3.items[1], 'VERSION_CONFLICT', 409);
  const badUpdOp = first3.receipt.items[1].operationId;
  const second3 = executeCalendarActions({ actor: actor3, idempotencyKey: key3, actions: [okCreate, fixedUpd], now: at(10) });
  assert.equal(second3.ok, true, JSON.stringify(second3));
  assert.equal(second3.items[0].replay, true);
  assert.equal(second3.items[0].receipt.entityId, first3.items[0].receipt.entityId);
  assert.equal(second3.items[1].replay, false);
  assert.notEqual(second3.items[1].receipt.operationId, badUpdOp);
  assert.equal(second3.items[1].receipt.version, 2);
  assert.equal(rawRow(id3).title, '更新失败修正');
  assert.equal(effectRow(second3.items[1].receipt.operationId).action, 'update');
  assert.equal(effectRow(second3.items[1].receipt.operationId).resulting_version, 2);
  assert.equal(countTitle(actor3, '更新重试伴随创建'), 1);
  assert.equal(ledgerRow(badUpdOp).status, 'failed');
  assert.equal(ledgerRow(second3.items[1].receipt.operationId).status, 'succeeded');
  assert.equal(ledgerRow(second3.items[1].receipt.operationId).idempotency_key, expectedBatchItemKey(key3, batchTokensFor([okCreate, fixedUpd])[1]));
});

test('P1.5B 复审 B1(a)：同内容「显式整键 A」+「隐式 X」→ identity 含 own keys 故不同；都成功、重排同一顶层 key 全部 replay 不重复/不冲突', () => {
  const actor = 'kernel-p15b1-a-owner';
  const key = 'p15b1-a-key';
  const content = { action: 'create', input: { title: '同内容显式与隐式', start: '2026-12-23T09:00:00+08:00' } };
  const explicitA = { ...content, operationId: 'op-p15b1-a-explicit', idempotencyKey: 'key-p15b1-a-explicit' };
  const implicitX = { ...content };
  const tokens = batchTokensFor([explicitA, implicitX]);
  assert.notEqual(tokens[0], tokens[1], '显式项级键进入 identity → 与同内容隐式项 token 不同');
  const xOpId = expectedBatchOpId(actor, key, tokens[1]);
  const xItemKey = expectedBatchItemKey(key, tokens[1]);
  const first = executeCalendarActions({ actor, idempotencyKey: key, actions: [explicitA, implicitX], now: NOW });
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(first.status, 'succeeded');
  assert.equal(first.items[0].receipt.operationId, 'op-p15b1-a-explicit');
  assert.equal(first.items[1].receipt.operationId, xOpId);
  const explicitEntity = first.items[0].receipt.entityId;
  const implicitEntity = first.items[1].receipt.entityId;
  assert.notEqual(explicitEntity, implicitEntity);
  assert.equal(ledgerRow('op-p15b1-a-explicit').idempotency_key, 'key-p15b1-a-explicit');
  assert.equal(ledgerRow(xOpId).idempotency_key, xItemKey);
  assert.equal(ledgerRow(xOpId).owner_id, actor);
  assert.equal(countTitle(actor, '同内容显式与隐式'), 2, '显式项与隐式项各创建一条');
  assert.equal(countAll(actor), 2);
  assert.equal(effectCountFor(actor), 2);
  // 重排 [隐式 X, 显式 A] 同顶层 key：显式键纳入 identity → 两项 token/身份稳定 → 全部 replay，不新建/不冲突/不重复。
  const ledgerBefore = ledgerCount();
  const reordered = executeCalendarActions({ actor, idempotencyKey: key, actions: [implicitX, explicitA], now: at(10) });
  assert.equal(reordered.ok, true, JSON.stringify(reordered));
  assert.equal(reordered.replay, true, '重排后全部 replay');
  assert.equal(reordered.items[0].replay, true);
  assert.equal(reordered.items[1].replay, true);
  assert.equal(reordered.items[0].receipt.operationId, xOpId);
  assert.equal(reordered.items[0].receipt.entityId, implicitEntity);
  assert.equal(reordered.items[1].receipt.operationId, 'op-p15b1-a-explicit');
  assert.equal(reordered.items[1].receipt.entityId, explicitEntity);
  assert.equal(countTitle(actor, '同内容显式与隐式'), 2, '旧实现会重复创建/冲突；修复后不重复');
  assert.equal(countAll(actor), 2);
  assert.equal(ledgerCount(), ledgerBefore, '重排重放零新增账本');
  assert.equal(ledgerRow(xOpId).attempts, 1);
  assert.equal(ledgerRow(xOpId).idempotency_key, xItemKey);
  assert.equal(ledgerRow('op-p15b1-a-explicit').attempts, 1);
});

test('P1.5B 复审 B1(b)：两个同内容仅 ownOperationId 的项（不同 ownOp）→ identity 不同；itemKey 由含 ownOp 的 token 稳定派生；重排 replay', () => {
  const actor = 'kernel-p15b1-b-owner';
  const key = 'p15b1-b-key';
  const content = { action: 'create', input: { title: '同内容仅 ownOp', start: '2026-12-23T09:00:00+08:00' } };
  const item1 = { ...content, operationId: 'op-p15b1-b-1' };
  const item2 = { ...content, operationId: 'op-p15b1-b-2' };
  const tokens = batchTokensFor([item1, item2]);
  assert.notEqual(tokens[0], tokens[1], 'ownOperationId 进入 identity → 两个同内容项 token 不同');
  assert.equal(tokens[0], batchTokensFor([item1])[0]);
  const key1 = expectedBatchItemKey(key, tokens[0]);
  const key2 = expectedBatchItemKey(key, tokens[1]);
  const first = executeCalendarActions({ actor, idempotencyKey: key, actions: [item1, item2], now: NOW });
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(first.items[0].receipt.operationId, 'op-p15b1-b-1');
  assert.equal(first.items[1].receipt.operationId, 'op-p15b1-b-2');
  const entity1 = first.items[0].receipt.entityId;
  const entity2 = first.items[1].receipt.entityId;
  assert.notEqual(entity1, entity2);
  assert.equal(ledgerRow('op-p15b1-b-1').idempotency_key, key1, '仅 ownOp 时 itemKey = topKey:token（token 含 ownOp）');
  assert.equal(ledgerRow('op-p15b1-b-2').idempotency_key, key2);
  assert.notEqual(key1, key2);
  assert.equal(countTitle(actor, '同内容仅 ownOp'), 2);
  const ledgerBefore = ledgerCount();
  const reordered = executeCalendarActions({ actor, idempotencyKey: key, actions: [item2, item1], now: at(10) });
  assert.equal(reordered.ok, true, JSON.stringify(reordered));
  assert.equal(reordered.replay, true);
  assert.equal(reordered.items[0].receipt.operationId, 'op-p15b1-b-2');
  assert.equal(reordered.items[0].receipt.entityId, entity2);
  assert.equal(reordered.items[1].receipt.operationId, 'op-p15b1-b-1');
  assert.equal(reordered.items[1].receipt.entityId, entity1);
  assert.equal(countAll(actor), 2);
  assert.equal(ledgerCount(), ledgerBefore);
  assert.equal(ledgerRow('op-p15b1-b-1').attempts, 1);
  assert.equal(ledgerRow('op-p15b1-b-1').idempotency_key, key1);
});

test('P1.5B 复审 B1(c)：两个同内容仅 ownKey 的项（不同 ownKey）→ identity 不同；opId 由含 ownKey 的 token 稳定派生；重排 replay', () => {
  const actor = 'kernel-p15b1-c-owner';
  const key = 'p15b1-c-key';
  const content = { action: 'create', input: { title: '同内容仅 ownKey', start: '2026-12-23T09:00:00+08:00' } };
  const item1 = { ...content, idempotencyKey: 'key-p15b1-c-1' };
  const item2 = { ...content, idempotencyKey: 'key-p15b1-c-2' };
  const tokens = batchTokensFor([item1, item2]);
  assert.notEqual(tokens[0], tokens[1], 'ownKey 进入 identity → 两个同内容项 token 不同');
  const op1 = expectedBatchOpId(actor, key, tokens[0]);
  const op2 = expectedBatchOpId(actor, key, tokens[1]);
  assert.notEqual(op1, op2);
  const first = executeCalendarActions({ actor, idempotencyKey: key, actions: [item1, item2], now: NOW });
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(first.items[0].receipt.operationId, op1, '仅 ownKey 时 opId = actor前缀:token（token 含 ownKey）');
  assert.equal(first.items[1].receipt.operationId, op2);
  const entity1 = first.items[0].receipt.entityId;
  const entity2 = first.items[1].receipt.entityId;
  assert.notEqual(entity1, entity2);
  assert.equal(ledgerRow(op1).idempotency_key, 'key-p15b1-c-1');
  assert.equal(ledgerRow(op2).idempotency_key, 'key-p15b1-c-2');
  assert.equal(countTitle(actor, '同内容仅 ownKey'), 2);
  const ledgerBefore = ledgerCount();
  const reordered = executeCalendarActions({ actor, idempotencyKey: key, actions: [item2, item1], now: at(10) });
  assert.equal(reordered.ok, true, JSON.stringify(reordered));
  assert.equal(reordered.replay, true);
  assert.equal(reordered.items[0].receipt.operationId, op2);
  assert.equal(reordered.items[0].receipt.entityId, entity2);
  assert.equal(reordered.items[1].receipt.operationId, op1);
  assert.equal(reordered.items[1].receipt.entityId, entity1);
  assert.equal(countAll(actor), 2);
  assert.equal(ledgerCount(), ledgerBefore);
  assert.equal(ledgerRow(op1).attempts, 1);
  assert.equal(ledgerRow(op1).idempotency_key, 'key-p15b1-c-1');
});

test('P1.5B 复审 B1(d)：重复身份（无键或同键同内容）整批预检拒绝 DUPLICATE_ITEM_IDENTITY——零业务写/零账本/零 effect；混合批中唯一项也不执行', () => {
  const content = { action: 'create', input: { title: '重复身份内容', start: '2026-12-23T09:00:00+08:00' } };
  const cases = [
    ['no-keys', [content, content]],
    ['same-both-keys', [
      { ...content, operationId: 'op-p15b1-d-same', idempotencyKey: 'key-p15b1-d-same' },
      { ...content, operationId: 'op-p15b1-d-same', idempotencyKey: 'key-p15b1-d-same' },
    ]],
    ['same-own-op', [
      { ...content, operationId: 'op-p15b1-d-op' },
      { ...content, operationId: 'op-p15b1-d-op' },
    ]],
    ['same-own-key', [
      { ...content, idempotencyKey: 'key-p15b1-d-key' },
      { ...content, idempotencyKey: 'key-p15b1-d-key' },
    ]],
    ['nonidentity-fields-differ', [content, { ...content, now: at(5), referenceNow: at(6), pendingTtlMs: 1 }]],
    ['mixed-with-unique', [
      { action: 'create', input: { title: '唯一项不应执行', start: '2026-12-23T10:00:00+08:00' } },
      { ...content, operationId: 'op-p15b1-d-op' },
      { ...content, operationId: 'op-p15b1-d-op' },
    ]],
  ];
  for (const [tag, actions] of cases) {
    const actor = 'kernel-p15b1-d-owner-' + tag;
    const key = 'p15b1-d-key-' + tag;
    const ledgerBefore = ledgerCount();
    const effectsBefore = effectCount();
    const res = executeCalendarActions({ actor, idempotencyKey: key, actions, now: NOW });
    assert.equal(res.ok, false, tag + ': ' + JSON.stringify(res).slice(0, 300));
    assert.equal(res.status, 'failed', tag);
    assert.equal(res.code, 'DUPLICATE_ITEM_IDENTITY', tag);
    assert.equal(res.code, ERROR_CODES.DUPLICATE_ITEM_IDENTITY, tag);
    assert.equal(res.retryable, false, tag);
    assert.equal(res.replay, false, tag);
    assert.ok(Array.isArray(res.items), tag);
    assert.equal(res.items.length, actions.length, tag);
    for (const item of res.items) assertFailure(item, 'DUPLICATE_ITEM_IDENTITY', 400);
    assert.equal(res.receipt.state, 'failed', tag);
    assert.equal(res.receipt.partial, false, tag);
    assert.equal(res.receipt.total, actions.length, tag);
    assert.equal(res.receipt.succeeded, 0, tag);
    assert.equal(res.receipt.failed, actions.length, tag);
    assert.equal(res.receipt.unknown, 0, tag);
    assert.match(res.message, /重复/, tag);
    assert.match(res.message, /项级 operationId 或 idempotencyKey/, tag);
    assert.equal(ledgerCount(), ledgerBefore, tag + ': 零账本写');
    assert.equal(ledgerCountFor(actor), 0, tag + ': 本 owner 零账本写');
    assert.equal(countAll(actor), 0, tag + ': 零业务写');
    assert.equal(effectCount(), effectsBefore, tag + ': 零 effect');
  }
  // 仅顶层 operationId 模式：重复身份同样整批拒绝、零写。
  {
    const actor = 'kernel-p15b1-d-owner-topop';
    const res = executeCalendarActions({ actor, operationId: 'op-p15b1-d-batch', actions: [content, content], now: NOW });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'DUPLICATE_ITEM_IDENTITY');
    assert.equal(res.items.length, 2);
    for (const item of res.items) {
      assertFailure(item, 'DUPLICATE_ITEM_IDENTITY', 400);
      assert.equal(item.receipt, undefined);
    }
    assert.equal(ledgerCountFor(actor), 0);
    assert.equal(countAll(actor), 0);
  }
  // 无顶层键、两个同显式整键同内容项：identity 完全相同 → 同样预检拒绝（不会走到单项冲突/部分写）。
  {
    const actor = 'kernel-p15b1-d-owner-notop';
    const sameFull = { ...content, operationId: 'op-p15b1-d-notop', idempotencyKey: 'key-p15b1-d-notop' };
    const res = executeCalendarActions({ actor, actions: [sameFull, sameFull], now: NOW });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'DUPLICATE_ITEM_IDENTITY');
    assert.equal(ledgerCountFor(actor), 0);
    assert.equal(countAll(actor), 0);
  }
});

test('P1.5B 复审 B1(e)：显式唯一键的两个同内容动作成功且重排 replay；跨 owner 同顶层 key 同内容仍独立', () => {
  const actor = 'kernel-p15b1-e-owner';
  const key = 'p15b1-e-key';
  const content = { action: 'create', input: { title: '同内容显式唯一键', start: '2026-12-23T09:00:00+08:00' } };
  const a1 = { ...content, operationId: 'op-p15b1-e-1', idempotencyKey: 'key-p15b1-e-1' };
  const a2 = { ...content, operationId: 'op-p15b1-e-2', idempotencyKey: 'key-p15b1-e-2' };
  const tokens = batchTokensFor([a1, a2]);
  assert.notEqual(tokens[0], tokens[1], '不同显式键 → identity/token 不同');
  const first = executeCalendarActions({ actor, idempotencyKey: key, actions: [a1, a2], now: NOW });
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(first.items[0].receipt.operationId, 'op-p15b1-e-1');
  assert.equal(first.items[1].receipt.operationId, 'op-p15b1-e-2');
  const entity1 = first.items[0].receipt.entityId;
  const entity2 = first.items[1].receipt.entityId;
  assert.notEqual(entity1, entity2);
  assert.equal(countTitle(actor, '同内容显式唯一键'), 2);
  assert.equal(ledgerRow('op-p15b1-e-1').idempotency_key, 'key-p15b1-e-1');
  assert.equal(ledgerRow('op-p15b1-e-2').idempotency_key, 'key-p15b1-e-2');
  const ledgerBefore = ledgerCount();
  const reordered = executeCalendarActions({ actor, idempotencyKey: key, actions: [a2, a1], now: at(10) });
  assert.equal(reordered.ok, true, JSON.stringify(reordered));
  assert.equal(reordered.replay, true);
  assert.equal(reordered.items[0].receipt.operationId, 'op-p15b1-e-2');
  assert.equal(reordered.items[0].receipt.entityId, entity2);
  assert.equal(reordered.items[1].receipt.operationId, 'op-p15b1-e-1');
  assert.equal(reordered.items[1].receipt.entityId, entity1);
  assert.equal(countAll(actor), 2);
  assert.equal(ledgerCount(), ledgerBefore);
  assert.equal(ledgerRow('op-p15b1-e-1').attempts, 1);
  assert.equal(ledgerRow('op-p15b1-e-2').attempts, 1);

  // 跨 owner：同顶层 key + 相同内容（每批仅一项）→ token 相同、itemKey 相同（owner 级唯一可同），但 opId 前缀含 actor → 不同且各自成功。
  const keyX = 'p15b1-cross-owner-key';
  const ownerA = 'kernel-p15b1-cross-owner-a';
  const ownerB = 'kernel-p15b1-cross-owner-b';
  const crossAction = { action: 'create', input: { title: '同内容跨 owner', start: '2026-12-23T11:00:00+08:00' } };
  const crossToken = batchTokensFor([crossAction])[0];
  const opA = expectedBatchOpId(ownerA, keyX, crossToken);
  const opB = expectedBatchOpId(ownerB, keyX, crossToken);
  assert.notEqual(opA, opB, '同内容同顶层 key 不同 owner 的 opId 仍不同（actor 指纹前缀）');
  const a = executeCalendarActions({ actor: ownerA, idempotencyKey: keyX, actions: [crossAction], now: NOW });
  const b = executeCalendarActions({ actor: ownerB, idempotencyKey: keyX, actions: [crossAction], now: NOW });
  assert.equal(a.ok, true, JSON.stringify(a));
  assert.equal(b.ok, true, JSON.stringify(b));
  assert.equal(a.items[0].receipt.operationId, opA);
  assert.equal(b.items[0].receipt.operationId, opB);
  assert.equal(ledgerRow(opA).idempotency_key, expectedBatchItemKey(keyX, crossToken));
  assert.equal(ledgerRow(opB).idempotency_key, expectedBatchItemKey(keyX, crossToken), 'itemKey 为 owner 级唯一，可相同');
  assert.equal(ledgerRow(opA).owner_id, ownerA);
  assert.equal(ledgerRow(opB).owner_id, ownerB);
  assert.equal(countTitle(ownerA, '同内容跨 owner'), 1);
  assert.equal(countTitle(ownerB, '同内容跨 owner'), 1);
  assertFailure(getCalendarOperation({ actor: ownerB, operationId: opA }), 'NOT_FOUND', 404);
  assertFailure(getCalendarOperation({ actor: ownerA, operationId: opB }), 'NOT_FOUND', 404);
});

// ==================== 15c. 复审 B5：effect 表缺失 / 060 半回滚 fail-closed ====================

test('复审 B5：060 半回滚（provenance 列在、effect 表缺失）→ 带 operation 写抛错并回滚业务行（create/update/cancel 无凭证行不提交）；getScheduleOperationEffect throw；reconcile STORAGE_ERROR 503 不写核实；恢复后正常', () => {
  const live = db();
  const actor = 'kernel-b5-halfrollback-owner';
  // 正常 schema 下准备：① 基线事件（update/cancel 目标）② 一个已 unknown 且无 effect 的账本记录（半回滚期间 reconcile 用）。
  const base = createItem(actor, 'b5-base', { title: 'B5 基线', start: START });
  assert.equal(base.ok, true, JSON.stringify(base));
  const baseId = base.receipt.entityId;
  const baseSnap = { ...rawRow(baseId) };
  const preUnknownDeps = { store: { insertScheduleEvent: () => { throw new Error('b5 no write'); } } };
  const preUnknown = createItem(actor, 'b5-unknown-seed', { title: 'B5 未提交', start: START }, { deps: preUnknownDeps });
  assertFailure(preUnknown, 'OPERATION_UNKNOWN', 409);
  assert.equal(ledgerRow('op-b5-unknown-seed').status, 'unknown');
  assert.equal(effectRow('op-b5-unknown-seed'), undefined);
  const preUnknownSnap = { ...ledgerRow('op-b5-unknown-seed') };
  assert.equal(effectRow('op-b5-base').action, 'create');
  const preVerificationCount = verificationCount();

  // 保存 060 基建 SQL（effect 表/索引/触发器），模拟半回滚：DROP triggers → DROP index → DROP TABLE effect。
  // 保留 operation_id/operation_action 列与 tomorrow_operation_verifications 表。
  const savedTable = live.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='tomorrow_calendar_operation_effects'").get().sql;
  const savedIndex = live.prepare("SELECT sql FROM sqlite_master WHERE type='index' AND name='idx_tomorrow_calendar_operation_effects_entity'").get().sql;
  const savedTriggers = live.prepare("SELECT name, sql FROM sqlite_master WHERE type='trigger' AND tbl_name='tomorrow_schedule_events' AND sql IS NOT NULL").all();
  assert.ok(savedTable && savedIndex && savedTriggers.length >= 2, '测试前提：060 表/索引/触发器齐备');
  let dropped = false;
  let halfUnknownOps = [];
  try {
    for (const trigger of savedTriggers) live.exec('DROP TRIGGER IF EXISTS "' + String(trigger.name).replace(/"/g, '""') + '"');
    live.exec('DROP INDEX IF EXISTS idx_tomorrow_calendar_operation_effects_entity');
    live.exec('DROP TABLE tomorrow_calendar_operation_effects');
    dropped = true;
    const cols = live.prepare("SELECT name FROM pragma_table_info('tomorrow_schedule_events')").all().map((r) => r.name);
    assert.ok(cols.includes('operation_id') && cols.includes('operation_action'), '半回滚前提：provenance 列仍在');
    assert.equal(live.prepare("SELECT COUNT(*) AS c FROM sqlite_master WHERE type='table' AND name='tomorrow_calendar_operation_effects'").get().c, 0, '测试前提：effect 表已缺失');
    assert.equal(live.prepare("SELECT COUNT(*) AS c FROM sqlite_master WHERE type='table' AND name='tomorrow_operation_verifications'").get().c, 1, '测试前提：verifications 表仍保留');

    // 1) getScheduleOperationEffect：provenance 列在而 effect 表缺失 → throw（绝不能返回 null 被当「无 effect」）。
    assert.throws(() => store.getScheduleOperationEffect('op-b5-base'), /operation_effect_table_missing/);
    assert.throws(() => store.getScheduleOperationEffect('op-b5-unknown-seed'), /operation_effect_table_missing/);

    // 2) create：带 operation 写入必须抛错并回滚，不得落无凭证业务行；kernel 返回 UNKNOWN。
    const c = createItem(actor, 'b5-create', { title: 'B5 半回滚新建', start: START });
    assertFailure(c, 'OPERATION_UNKNOWN', 409);
    assert.equal(countTitle(actor, 'B5 半回滚新建'), 0, 'create 必须回滚：不得存在无凭证业务行');
    assert.equal(ledgerRow('op-b5-create').status, 'unknown');
    assert.equal(ledgerRow('op-b5-create').error_code, 'WRITE_THREW');

    // 3) update：带 operation 的 UPDATE 必须回滚，基线行字段/版本/时间戳原样。
    const u = updateItem(actor, 'b5-update', baseId, { title: 'B5 半回滚更新' }, 1);
    assertFailure(u, 'OPERATION_UNKNOWN', 409);
    assert.deepEqual({ ...rawRow(baseId) }, baseSnap, 'update 必须回滚：基线行不得出现无凭证新版本');
    assert.equal(ledgerRow('op-b5-update').status, 'unknown');
    assert.equal(ledgerRow('op-b5-update').error_code, 'WRITE_THREW');

    // 4) cancel：带 operation 的软删必须回滚，基线行仍 active/version 1/未删除。
    const d = cancelItem(actor, 'b5-cancel', baseId, 1);
    assertFailure(d, 'OPERATION_UNKNOWN', 409);
    assert.deepEqual({ ...rawRow(baseId) }, baseSnap, 'cancel 必须回滚：不得软删出无凭证状态');
    assert.equal(store.scheduleEventState(actor, baseId).state, 'active');
    assert.equal(ledgerRow('op-b5-cancel').status, 'unknown');
    assert.equal(ledgerRow('op-b5-cancel').error_code, 'WRITE_THREW');

    // 5) reconcile：unknown 读 effect 时因缺表 throw → STORAGE_ERROR 503 retryable:true；不写 verification、不判 confirmed_not_committed。
    halfUnknownOps = [
      ['op-b5-unknown-seed', preUnknownSnap],
      ['op-b5-create', { ...ledgerRow('op-b5-create') }],
      ['op-b5-update', { ...ledgerRow('op-b5-update') }],
      ['op-b5-cancel', { ...ledgerRow('op-b5-cancel') }],
    ];
    for (const [opId, snap] of halfUnknownOps) {
      const rc = reconcileCalendarOperation({ actor, operationId: opId });
      assertFailure(rc, 'STORAGE_ERROR', 503);
      assert.equal(rc.retryable, true);
      assert.equal(verificationRow(opId), undefined, 'effect 表缺失时不得写核实（尤其不得 confirmed_not_committed）: ' + opId);
      assert.deepEqual({ ...ledgerRow(opId) }, snap, 'reconcile fail-closed 不改 ledger: ' + opId);
    }
    assert.equal(verificationCount(), preVerificationCount, '半回滚期间不新增任何 verification');
    // getCalendarOperation 仍可读 unknown 记录：verification 为 null，不伪造成 committed/not_committed。
    const g = getCalendarOperation({ actor, operationId: 'op-b5-create' });
    assert.equal(g.ok, true);
    assert.equal(g.status, 'unknown');
    assert.equal(g.verification, null);

    // 6) 直接 eventStore 写入同样抛错并回滚（不仅 kernel 捕获）。
    assert.throws(() => store.insertScheduleEvent(actor, { title: 'B5 直写', start: START_ISO, end: null, allDay: false, reminders: [] }, { now: NOW, operation: { id: 'op-b5-direct-insert', action: 'create' } }), /operation_effect_table_missing/);
    assert.equal(countTitle(actor, 'B5 直写'), 0);
    assert.throws(() => store.updateScheduleEvent(actor, baseId, { title: 'B5 直改' }, { now: NOW, expectedVersion: 1, operation: { id: 'op-b5-direct-update', action: 'update' } }), /operation_effect_table_missing/);
    assert.deepEqual({ ...rawRow(baseId) }, baseSnap, '直写 update 抛错后必须已回滚');
    assert.throws(() => store.softDeleteScheduleEvent(actor, baseId, { now: NOW, expectedVersion: 1, operation: { id: 'op-b5-direct-cancel', action: 'cancel' } }), /operation_effect_table_missing/);
    assert.deepEqual({ ...rawRow(baseId) }, baseSnap, '直写 cancel 抛错后必须已回滚');
  } finally {
    if (dropped) {
      // 恢复 060 基建：effect 表 → 索引 → 触发器（provenance 列未动）。
      live.exec(savedTable);
      live.exec(savedIndex);
      for (const trigger of savedTriggers) live.exec(trigger.sql);
    }
  }
  // 恢复后：表/索引/触发器回位；半回滚期间被回滚的 create/update/cancel 没有任何 effect 行，业务行无新增/无变化。
  assert.equal(store.getScheduleOperationEffect('op-b5-never'), null);
  assert.equal(countTitle(actor, 'B5 半回滚新建'), 0);
  assert.deepEqual({ ...rawRow(baseId) }, baseSnap);
  for (const opId of ['op-b5-create', 'op-b5-update', 'op-b5-cancel']) {
    assert.equal(effectRow(opId), undefined, '被回滚的写不得留下 effect: ' + opId);
  }
  // 恢复后再次 reconcile：业务确实未提交（无 effect）→ 现在可以如实判 confirmed_not_committed（补记核实，不改 ledger）。
  for (const [opId, snap] of halfUnknownOps) {
    const rc = reconcileCalendarOperation({ actor, operationId: opId });
    assert.equal(rc.ok, true, JSON.stringify(rc));
    assert.equal(rc.status, 'unknown');
    assert.equal(rc.verdict, 'confirmed_not_committed', '恢复后无 effect → not_committed: ' + opId);
    assert.equal(verificationRow(opId).verdict, 'confirmed_not_committed');
    assert.deepEqual({ ...ledgerRow(opId) }, snap, 'reconcile 仍不改 ledger: ' + opId);
  }
  // 恢复后正常写可用：create/update/cancel 重新产生真实 effect；触发器/兜底均回位。
  const fresh = createItem(actor, 'b5-after-create', { title: 'B5 恢复后新建', start: START });
  assert.equal(fresh.ok, true, JSON.stringify(fresh));
  assert.equal(effectRow('op-b5-after-create').action, 'create');
  const freshId = fresh.receipt.entityId;
  const freshUpd = updateItem(actor, 'b5-after-update', freshId, { title: 'B5 恢复后更新' }, 1);
  assert.equal(freshUpd.ok, true, JSON.stringify(freshUpd));
  assert.equal(effectRow('op-b5-after-update').action, 'update');
  assert.equal(effectRow('op-b5-after-update').resulting_version, 2);
  const freshDel = cancelItem(actor, 'b5-after-cancel', freshId, 2);
  assert.equal(freshDel.ok, true, JSON.stringify(freshDel));
  assert.equal(effectRow('op-b5-after-cancel').action, 'cancel');
  assert.equal(effectRow('op-b5-after-cancel').resulting_version, 3);
  const directAgain = store.insertScheduleEvent(actor, { title: 'B5 恢复后直写', start: START_ISO, end: null, allDay: false, reminders: [] }, { now: NOW, operation: { id: 'op-b5-after-direct', action: 'create' } });
  assert.equal(effectRow('op-b5-after-direct').entity_id, directAgain.id);
});

test('复审 B5：旧库无 provenance 列且无 effect 表 → getScheduleOperationEffect 返回 null 兼容；legacy 直接写仍工作；带 operation 写按旧拒绝逻辑不写库', () => {
  const live = db();
  const actor = 'kernel-b5-legacy-noprov-owner';
  const savedTable = live.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='tomorrow_calendar_operation_effects'").get().sql;
  const savedIndex = live.prepare("SELECT sql FROM sqlite_master WHERE type='index' AND name='idx_tomorrow_calendar_operation_effects_entity'").get().sql;
  const savedTriggers = live.prepare("SELECT name, sql FROM sqlite_master WHERE type='trigger' AND tbl_name='tomorrow_schedule_events' AND sql IS NOT NULL").all();
  let dropped = false;
  try {
    for (const trigger of savedTriggers) live.exec('DROP TRIGGER IF EXISTS "' + String(trigger.name).replace(/"/g, '""') + '"');
    live.exec('DROP INDEX IF EXISTS idx_tomorrow_calendar_operation_effects_entity');
    live.exec('DROP TABLE tomorrow_calendar_operation_effects');
    // 再移除 provenance 列，模拟未迁移 060 的旧库（verifications 表保留，不影响旧库兼容断言）。
    live.exec('ALTER TABLE tomorrow_schedule_events DROP COLUMN operation_id');
    live.exec('ALTER TABLE tomorrow_schedule_events DROP COLUMN operation_action');
    dropped = true;
    const cols = live.prepare("SELECT name FROM pragma_table_info('tomorrow_schedule_events')").all().map((r) => r.name);
    assert.equal(cols.includes('operation_id'), false, '测试前提：旧库无 operation_id 列');
    assert.equal(cols.includes('operation_action'), false, '测试前提：旧库无 operation_action 列');
    // 旧库（无 provenance 列 + 无 effect 表）：getScheduleOperationEffect 返回 null（兼容，不 throw）。
    assert.equal(store.getScheduleOperationEffect('op-b5-legacy-any'), null);
    assert.equal(store.getScheduleOperationEffect(''), null);
    // legacy 直接写（不传 operation）仍正常：不引用未迁移列。
    const legacy = store.insertScheduleEvent(actor, { title: 'B5 旧库 legacy', start: START_ISO, end: null, allDay: false, reminders: [] }, { now: NOW });
    assert.equal(legacy.version, 1);
    assert.equal(legacy.title, 'B5 旧库 legacy');
    const legacyUpd = store.updateScheduleEvent(actor, legacy.id, { title: 'B5 旧库 legacy 改' }, { now: at(1) });
    assert.equal(legacyUpd.ok, true);
    assert.equal(legacyUpd.event.title, 'B5 旧库 legacy 改');
    assert.equal(legacyUpd.event.version, 2);
    const legacyDel = store.softDeleteScheduleEvent(actor, legacy.id, { now: at(2) });
    assert.equal(legacyDel.ok, true);
    assert.equal(live.prepare('SELECT deleted_at FROM tomorrow_schedule_events WHERE id = ?').get(legacy.id).deleted_at, at(2));
    // 带 operation 的写入：provenance 列缺失 → 旧拒绝逻辑（不写库、不产生无凭证行）。
    assert.throws(() => store.insertScheduleEvent(actor, { title: 'B5 旧库带 op', start: START_ISO, end: null, allDay: false, reminders: [] }, { now: NOW, operation: { id: 'op-b5-legacy-op', action: 'create' } }), /operation_provenance_unavailable/);
    assert.equal(live.prepare("SELECT COUNT(*) AS c FROM tomorrow_schedule_events WHERE owner_id = ? AND title = 'B5 旧库带 op'").get(actor).c, 0);
    const ev = store.insertScheduleEvent(actor, { title: 'B5 旧库带 op 目标', start: START_ISO, end: null, allDay: false, reminders: [] }, { now: NOW });
    assert.equal(store.updateScheduleEvent(actor, ev.id, { title: '不应写' }, { now: at(3), operation: { id: 'op-b5-legacy-u', action: 'update' } }).code, 'provenance_unavailable');
    assert.equal(store.softDeleteScheduleEvent(actor, ev.id, { now: at(3), operation: { id: 'op-b5-legacy-d', action: 'cancel' } }).code, 'provenance_unavailable');
    assert.equal(live.prepare('SELECT title FROM tomorrow_schedule_events WHERE id = ?').get(ev.id).title, 'B5 旧库带 op 目标');
    assert.equal(live.prepare('SELECT deleted_at FROM tomorrow_schedule_events WHERE id = ?').get(ev.id).deleted_at, null);
  } finally {
    if (dropped) {
      // 恢复顺序：先补 provenance 列 → effect 表 → 索引 → 触发器（触发器引用这些列/表）。
      const cols = live.prepare("SELECT name FROM pragma_table_info('tomorrow_schedule_events')").all().map((r) => r.name);
      if (!cols.includes('operation_id')) live.exec('ALTER TABLE tomorrow_schedule_events ADD COLUMN operation_id TEXT');
      if (!cols.includes('operation_action')) live.exec('ALTER TABLE tomorrow_schedule_events ADD COLUMN operation_action TEXT');
      live.exec(savedTable);
      live.exec(savedIndex);
      for (const trigger of savedTriggers) live.exec(trigger.sql);
    }
  }
  // 恢复后：effect 表/触发器可用；新建带 operation 的写重新产生 effect。
  assert.equal(store.getScheduleOperationEffect('op-b5-never'), null);
  const row = store.insertScheduleEvent(actor, { title: 'B5 旧库恢复后', start: START_ISO, end: null, allDay: false, reminders: [] }, { now: NOW, operation: { id: 'op-b5-legacy-after', action: 'create' } });
  assert.equal(effectRow('op-b5-legacy-after').entity_id, row.id);
});

// ==================== 15c. 旧表无 time_zone 列兼容（会临时 DROP 列，测试后恢复；位于最末 version 测试之前） ====================

test('P1.5B 旧表无 time_zone 列兼容：不传/默认时区走旧行为并回落默认；显式非默认时区安全拒绝（insert throw time_zone_column_unavailable / update time_zone_unavailable / kernel UNKNOWN 不写行）；恢复列后正常', () => {
  const live = db();
  const actor = 'kernel-tz-oldtable-owner';
  let legacyId = null;
  let dropped = false;
  try {
    // 060 触发器只引用 NEW.version/operation_id/operation_action，不引用 time_zone → 可直接 DROP COLUMN time_zone。
    live.exec('ALTER TABLE tomorrow_schedule_events DROP COLUMN time_zone');
    dropped = true;
    const cols = live.prepare("SELECT name FROM pragma_table_info('tomorrow_schedule_events')").all().map((c) => c.name);
    assert.ok(!cols.includes('time_zone'), '测试前提：旧表无 time_zone 列');
    assert.equal(live.prepare("SELECT COUNT(*) AS c FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'tomorrow_schedule_events'").get().c, 2, '060 触发器仍在');

    // legacy 直写（不传 timeZone）→ 不引用缺列，成功；eventView 回落默认。
    const legacy = store.insertScheduleEvent(actor, { title: '无时区列 legacy', start: START_ISO, end: null, allDay: false, reminders: [] }, { now: NOW });
    legacyId = legacy.id;
    assert.equal(legacy.timeZone, 'Asia/Shanghai');
    const updTitle = store.updateScheduleEvent(actor, legacyId, { title: '无时区列 legacy 改' }, { now: at(1) });
    assert.equal(updTitle.ok, true);
    assert.equal(updTitle.event.timeZone, 'Asia/Shanghai');
    // 默认时区显式传（insert / update）→ 旧表缺列仍按旧行为允许（不引用缺列）；仅 timeZone 的 update 无赋值 → changed:false。
    const defInsert = store.insertScheduleEvent(actor, { title: '默认时区显式', start: START_ISO, end: null, allDay: false, reminders: [], timeZone: 'Asia/Shanghai' }, { now: NOW });
    assert.equal(defInsert.timeZone, 'Asia/Shanghai');
    const defUpdate = store.updateScheduleEvent(actor, legacyId, { timeZone: 'Asia/Shanghai' }, { now: at(2) });
    assert.equal(defUpdate.ok, true);
    assert.equal(defUpdate.changed, false, '旧表缺列 + 默认时区不产生赋值 → changed:false');

    // 显式非默认时区：insert throw（绝不静默落默认/丢时区）；update 返回 time_zone_unavailable，数据不动。
    assert.throws(() => store.insertScheduleEvent(actor, { title: '非默认时区旧表', start: START_ISO, end: null, allDay: false, reminders: [], timeZone: 'America/New_York' }, { now: NOW }), /time_zone_column_unavailable/);
    assert.equal(live.prepare("SELECT COUNT(*) AS c FROM tomorrow_schedule_events WHERE owner_id = ? AND title = '非默认时区旧表'").get(actor).c, 0, '显式非默认时区在缺列旧表上不得写入');
    const refused = store.updateScheduleEvent(actor, legacyId, { title: '不应写', timeZone: 'America/New_York' }, { now: at(3) });
    assert.deepEqual(refused, { ok: false, code: 'time_zone_unavailable' });
    assert.equal(live.prepare('SELECT title FROM tomorrow_schedule_events WHERE id = ?').get(legacyId).title, '无时区列 legacy 改');
    // 非法时区（即便缺列）先报 invalid_time_zone / throw invalid_time_zone。
    assert.equal(store.updateScheduleEvent(actor, legacyId, { timeZone: 'Mars/Olympus' }, { now: at(4) }).code, 'invalid_time_zone');
    assert.throws(() => store.insertScheduleEvent(actor, { title: '坏时区', start: START_ISO, end: null, allDay: false, reminders: [], timeZone: 'Mars/Olympus' }, { now: NOW }), /invalid_time_zone/);

    // kernel 在旧表（缺 time_zone 列）上：默认时区 create 仍成功（写默认意图 → 回读回落默认一致）；
    // 显式 NY create → 写入抛错 → UNKNOWN，且不落行（不静默落成默认时区）；未传 timeZone 的 update 正常。
    const kDef = createItem(actor, 'tz-oldtable-create', { title: '旧表默认时区 create', start: '2027-03-02T09:00' });
    assert.equal(kDef.ok, true, JSON.stringify(kDef));
    assert.equal(kDef.event.timeZone, 'Asia/Shanghai');
    assert.equal(kDef.receipt.timeZone, 'Asia/Shanghai');
    const kNy = createItem(actor, 'tz-oldtable-create-ny', { title: '旧表 NY create', start: '2027-03-02T09:00' }, { timeZone: 'America/New_York' });
    assertFailure(kNy, 'OPERATION_UNKNOWN', 409);
    assert.equal(countTitle(actor, '旧表 NY create'), 0, '显式非默认时区在缺列旧表上不得写入（不静默降级）');
    const kUpd = updateItem(actor, 'tz-oldtable-update', kDef.receipt.entityId, { title: '旧表默认时区 update' }, 1);
    assert.equal(kUpd.ok, true, JSON.stringify(kUpd));
    assert.equal(kUpd.event.timeZone, 'Asia/Shanghai');
  } finally {
    if (dropped) {
      const has = live.prepare("SELECT name FROM pragma_table_info('tomorrow_schedule_events')").all().some((c) => c.name === 'time_zone');
      if (!has) live.exec("ALTER TABLE tomorrow_schedule_events ADD COLUMN time_zone TEXT NOT NULL DEFAULT 'Asia/Shanghai'");
    }
  }
  // 恢复后：列存在；旧行取默认；NY 写入恢复正常。
  const restored = live.prepare("SELECT name FROM pragma_table_info('tomorrow_schedule_events')").all().map((c) => c.name);
  assert.ok(restored.includes('time_zone'), '旧表兼容测试后必须恢复 time_zone 列');
  assert.ok(legacyId, 'legacy 行应已创建');
  assert.equal(live.prepare('SELECT time_zone FROM tomorrow_schedule_events WHERE id = ?').get(legacyId).time_zone, 'Asia/Shanghai', '恢复列后旧行取默认 Asia/Shanghai');
  const nyAfter = createItem(actor, 'tz-oldtable-after', { title: '恢复后 NY', start: '2027-03-02T09:00' }, { timeZone: 'America/New_York' });
  assert.equal(nyAfter.ok, true, JSON.stringify(nyAfter));
  assert.equal(nyAfter.event.timeZone, 'America/New_York');
  assert.equal(rawRow(nyAfter.receipt.entityId).time_zone, 'America/New_York');
});

// ==================== 16. 旧库 / 手工建表无 version 列兼容（会临时 DROP 列，必须最后） ====================

test('手工旧表无 version 列兼容：eventView 读 1；update/softDelete 不传 expectedVersion 保持旧行为；传 expectedVersion 不引用缺失列（version_unavailable）', () => {
  const live = db();
  const actor = 'kernel-legacy-owner';

  // 先正常建两条，再 DROP version 列模拟手工建表且未经 059 的旧库（其余列/数据保留）。
  const a = store.insertScheduleEvent(actor, { title: '旧表日程一', start: START_ISO, end: null, allDay: false, reminders: [] }, { now: NOW });
  const b = store.insertScheduleEvent(actor, { title: '旧表日程二', start: START_ISO, end: null, allDay: false, reminders: [] }, { now: NOW });
  assert.equal(a.version, 1);
  // migration 060 的触发器引用 NEW.version；SQLite 不允许 DROP 仍被触发器引用的列。
  // 先保存并临时移除本表全部触发器，再模拟「手工建表无 version 列」；finally 恢复列后原样重建触发器。
  const savedTriggers = live.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'tomorrow_schedule_events' AND sql IS NOT NULL").all();
  for (const trigger of savedTriggers) live.exec('DROP TRIGGER IF EXISTS "' + String(trigger.name).replace(/"/g, '""') + '"');
  live.exec('ALTER TABLE tomorrow_schedule_events DROP COLUMN version');
  try {
    const raw = live.prepare('SELECT * FROM tomorrow_schedule_events WHERE id = ?').get(a.id);
    assert.equal(Object.hasOwn(raw, 'version'), false, '测试前提：旧表确实没有 version 列');
    assert.equal(contract.eventView(raw).version, 1, 'eventView 缺列回退 1');
    assert.equal(store.getScheduleEvent(actor, a.id).version, 1);
    assert.equal(store.listScheduleEvents(actor).every((ev) => ev.version === 1), true);
    assert.equal(store.scheduleEventState(actor, a.id).event.version, 1);

    // 不传 expectedVersion：旧行为（不引用 version 列）—— update / softDelete 照常成功。
    const upd = store.updateScheduleEvent(actor, a.id, { title: '旧表日程一改' }, { now: at(1) });
    assert.equal(upd.ok, true);
    assert.equal(upd.changed, true);
    assert.equal(upd.event.title, '旧表日程一改');
    assert.equal(upd.event.version, 1);
    assert.equal(upd.event.updatedAt, at(1));
    const del = store.softDeleteScheduleEvent(actor, a.id, { now: at(2) });
    assert.equal(del.ok, true);
    assert.equal(del.removed, true);
    assert.equal(del.id, a.id);
    const state = store.scheduleEventState(actor, a.id);
    assert.equal(state.state, 'deleted');
    assert.equal(state.event.version, 1);
    assert.equal(state.deletedAt, at(2));

    // 传 expectedVersion：无法比对版本 → version_unavailable，不写库。
    const conflictUpd = store.updateScheduleEvent(actor, b.id, { title: '不应写入' }, { expectedVersion: 1, now: at(3) });
    assert.equal(conflictUpd.ok, false);
    assert.equal(conflictUpd.code, 'version_unavailable');
    const conflictDel = store.softDeleteScheduleEvent(actor, b.id, { expectedVersion: 1, now: at(3) });
    assert.equal(conflictDel.ok, false);
    assert.equal(conflictDel.code, 'version_unavailable');
    assert.equal(store.getScheduleEvent(actor, b.id).title, '旧表日程二');
    assert.equal(store.scheduleEventState(actor, b.id).state, 'active');

    // kernel 在无 version 列的旧表上：create 回读 version 回退 1 仍能确认成功（插入不引用 version 列）。
    const created = createItem(actor, 't11-legacy-create', { title: '旧表上新建', start: START_ISO });
    assert.equal(created.ok, true, JSON.stringify(created));
    assert.equal(created.event.version, 1);
    assert.equal(rawRow(created.receipt.entityId).title, '旧表上新建');
    // 060 触发器在旧表模拟期间被暂存移除；eventStore 在同一写事务内 INSERT OR IGNORE 幂等兜底，保证业务行与 effect 仍原子成对。
    assert.equal(rawRow(created.receipt.entityId).operation_id, 'op-t11-legacy-create');
    assert.equal(rawRow(created.receipt.entityId).operation_action, 'create');
    const legacyEffect = effectRow('op-t11-legacy-create');
    assert.ok(legacyEffect, '旧表/触发器暂存期间的带 operation 写仍必须有 effect（同事务幂等兜底）');
    assert.equal(legacyEffect.entity_id, created.receipt.entityId);
    assert.equal(legacyEffect.action, 'create');
    assert.equal(legacyEffect.resulting_version, 1);
    assert.equal(legacyEffect.created_at, NOW);
    // 旧表上带 expectedVersion 的 update/cancel 无法做 CAS → 统一按版本冲突拒绝，不写库。
    assertFailure(updateItem(actor, 't11-legacy-update', created.receipt.entityId, { title: '旧表上改' }, 1), 'VERSION_CONFLICT', 409);
    assertFailure(cancelItem(actor, 't11-legacy-cancel', created.receipt.entityId, 1), 'VERSION_CONFLICT', 409);
    assert.equal(rawRow(created.receipt.entityId).title, '旧表上新建');
    assert.equal(store.scheduleEventState(actor, created.receipt.entityId).state, 'active');
  } finally {
    // 恢复临时库列（先恢复列，再重建引用 NEW.version 的 060 触发器），避免影响其他测试文件（本文件已到末尾）。
    const has = live.prepare("SELECT name FROM pragma_table_info('tomorrow_schedule_events')").all().some((c) => c.name === 'version');
    if (!has) live.exec('ALTER TABLE tomorrow_schedule_events ADD COLUMN version INTEGER NOT NULL DEFAULT 1');
    for (const trigger of savedTriggers) live.exec(trigger.sql);
  }
  const restoredTriggers = live.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'tomorrow_schedule_events'").all();
  assert.equal(restoredTriggers.length, savedTriggers.length, '旧表兼容测试后必须恢复 060 的触发器（insert/update effect）');
});
