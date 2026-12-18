// Phase2A Turn Engine 只读日程状态读取模型测试（2026-12-17）：
// 真实临时 SQLite（mkdtemp + STORE_DATA_DIR 隔离；全部迁移由 server/store/sqlite.js 首次 ensure 应用）
// ＋真实 calendar/eventStore 写入夹具；每次读取直调 readTurnScheduleState（不 mock 存储、不读生产 data/app.sqlite）。
// 覆盖：空库/默认参数、两 owner 隔离、soft-delete、start ASC、紧凑字段（reminders/timeZone/version/updatedAt）、
// limit/hasMore（含默认 50 与 51 条上界）、更新/软删后新鲜读取（无缓存、返回值不别名）、非法入参、读取失败不吞。
// 清理：test.after 关闭本进程 SQLite 单例并删除 mkdtemp 目录。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'turn-state-'));
// 必须在动态 import 之前固定隔离环境（server/store/sqlite.js 在模块加载时读取 STORE_DATA_DIR）。
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.LEGACY_STORE_DIR = path.join(dir, 'legacy');
process.env.P5_STORE_PATH = path.join(dir, 'p5.sqlite');
process.env.TOMORROW_AUTHN_ENABLED = '1'; // 账号模式：owner 按 actor 分区，才能验真实 actor 隔离
process.env.TOMORROW_AUTHN_DB = path.join(dir, 'authn.sqlite');
process.env.TOMORROW_DEMO_SESSION = '1';
process.env.TOMORROW_CALENDAR_EVENTS = '1';
process.env.SCHEDULER_ENABLED = '0';
process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED = '0';
process.env.P5_SESSION_SECRET = 'turn-state-test-secret';
delete process.env.TOMORROW_DEMO_ACTOR;
fs.mkdirSync(path.join(dir, 'store'), { recursive: true });
fs.mkdirSync(path.join(dir, 'legacy'), { recursive: true });

const { readTurnScheduleState } = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'readModels', 'turnState.js')).href);
const { insertScheduleEvent, updateScheduleEvent, softDeleteScheduleEvent } = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'calendar', 'eventStore.js')).href);
const { ensureSqlite } = await import(pathToFileURL(path.join(ROOT, 'server', 'store', 'sqlite.js')).href);

const TZ_SH = 'Asia/Shanghai';
const TZ_NY = 'America/New_York';
const READ_AT_MS = Date.parse('2026-12-17T08:00:00.000Z');
const READ_AT = '2026-12-17T08:00:00.000Z';
const EVENT_KEYS = ['id', 'title', 'start', 'end', 'allDay', 'timeZone', 'repeat', 'reminders', 'version', 'updatedAt'];
const RESPONSE_KEYS = ['ok', 'readAt', 'timeZone', 'events', 'hasMore', 'returned', 'limit'];
const rawRow = (id) => ensureSqlite().prepare('SELECT id, owner_id, title, start_at, end_at, all_day, repeat_rule, reminders_json, time_zone, version, updated_at, deleted_at FROM tomorrow_schedule_events WHERE id = ?').get(String(id));
const totalChanges = () => ensureSqlite().prepare('SELECT total_changes() AS n').get().n;
const seed = (actor, value, now) => insertScheduleEvent(actor, value, now === undefined ? undefined : { now });

test.after(() => {
  try { globalThis.__todaySqlite?.close?.(); } catch { /* ignore */ }
  delete globalThis.__todaySqlite;
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
});

test('空库：ok/readAt/timeZone/空 events/hasMore=false/returned=0/limit=50；缺省参数取当前时刻与 limit=50', () => {
  const result = readTurnScheduleState('owner-empty', { nowMs: READ_AT_MS });
  assert.deepEqual(result, { ok: true, readAt: READ_AT, timeZone: TZ_SH, events: [], hasMore: false, returned: 0, limit: 50 });
  assert.deepEqual(Object.keys(result), RESPONSE_KEYS);

  const before = Date.now();
  const defaults = readTurnScheduleState('owner-empty');
  const after = Date.now();
  assert.equal(defaults.ok, true);
  assert.equal(defaults.readAt, new Date(Date.parse(defaults.readAt)).toISOString(), 'readAt 是 ISO 字符串');
  const at = Date.parse(defaults.readAt);
  assert.ok(Number.isFinite(at) && at >= before && at <= after, '默认 nowMs 取调用时刻');
  assert.equal(defaults.timeZone, TZ_SH);
  assert.deepEqual(defaults.events, []);
  assert.equal(defaults.hasMore, false);
  assert.equal(defaults.returned, 0);
  assert.equal(defaults.limit, 50);
});

test('两 owner 隔离 + soft-delete 不返回 + start ASC + 紧凑字段（reminders/timeZone/repeat/version/updatedAt）准确 + 读取零写入', () => {
  const A = 'owner-alpha';
  const B = 'owner-beta';
  const t0 = Date.parse('2026-12-17T01:00:00.000Z');
  const t1 = Date.parse('2026-12-17T02:00:00.000Z');
  // A：先插晚的、再插早的、再插纽约时区的，验证读取按 start ASC 而非插入顺序；另插一条随后软删的。
  const aLate = seed(A, {
    title: 'A-评审', start: '2026-12-20T07:30:00.000Z', end: '2026-12-20T08:30:00.000Z',
    reminders: [30, 5], repeat: 'FREQ=WEEKLY;COUNT=2',
  }, t0);
  const aAllDay = seed(A, { title: 'A-全天', start: '2026-12-18T16:00:00.000Z', allDay: true }, t0 + 1000);
  const aNy = seed(A, {
    title: 'A-NY', start: '2026-12-21T14:00:00.000Z', end: '2026-12-21T15:30:00.000Z',
    timeZone: TZ_NY, reminders: [15],
  }, t0 + 2000);
  const aDeleted = seed(A, { title: 'A-已删', start: '2026-12-17T00:00:00.000Z', reminders: [10] }, t0 + 3000);
  // B：活跃一条（start 比 A 任何一条都早）+ 软删一条，验证 A 的读取不会混入他人事件。
  const bActive = seed(B, { title: 'B-私有-最早', start: '2026-12-17T01:00:00.000Z' }, t1);
  const bDeleted = seed(B, { title: 'B-已删', start: '2026-12-17T02:00:00.000Z' }, t1 + 1000);
  assert.deepEqual([softDeleteScheduleEvent(A, aDeleted.id, { now: t1 + 2000, expectedVersion: 1 }).removed], [true]);
  assert.deepEqual([softDeleteScheduleEvent(B, bDeleted.id, { now: t1 + 3000, expectedVersion: 1 }).removed], [true]);

  const snapshotBefore = rawRow(aNy.id);
  const changesBefore = totalChanges();
  const result = readTurnScheduleState(A, { nowMs: READ_AT_MS });
  assert.equal(totalChanges(), changesBefore, '只读：读取前后连接 total_changes 不变（零写入）');

  assert.deepEqual(Object.keys(result), RESPONSE_KEYS);
  assert.equal(result.ok, true);
  assert.equal(result.readAt, READ_AT);
  assert.equal(result.timeZone, TZ_SH, '顶层 timeZone 是读取口径，不等于事件时区');
  assert.equal(result.limit, 50);
  assert.equal(result.returned, 3);
  assert.equal(result.hasMore, false);
  assert.deepEqual(result.events.map((ev) => ev.id), [aAllDay.id, aLate.id, aNy.id], '只含 A 未删事件且按 start ASC');
  for (const ev of result.events) assert.deepEqual(Object.keys(ev), EVENT_KEYS, '只返回紧凑白名单字段');
  assert.deepEqual(result.events[0], {
    id: aAllDay.id, title: 'A-全天', start: '2026-12-18T16:00:00.000Z', end: null, allDay: true,
    timeZone: TZ_SH, repeat: null, reminders: [], version: 1, updatedAt: '2026-12-17T01:00:01.000Z',
  });
  assert.deepEqual(result.events[1], {
    id: aLate.id, title: 'A-评审', start: '2026-12-20T07:30:00.000Z', end: '2026-12-20T08:30:00.000Z', allDay: false,
    timeZone: TZ_SH, repeat: 'FREQ=WEEKLY;COUNT=2', reminders: [5, 30], version: 1, updatedAt: '2026-12-17T01:00:00.000Z',
  });
  assert.equal(result.events[2].timeZone, TZ_NY, '每条事件保留自身时区');
  assert.deepEqual(result.events[2].reminders, [15]);
  assert.equal(result.events[2].version, 1);
  assert.equal(result.events[2].updatedAt, '2026-12-17T01:00:02.000Z');

  const json = JSON.stringify(result);
  for (const hidden of [aDeleted.id, bActive.id, bDeleted.id, 'B-私有-最早', 'A-已删']) {
    assert.ok(!json.includes(hidden), '不泄露已删或他人事件：' + hidden);
  }
  assert.ok(!Object.hasOwn(result.events[1], 'location') && !Object.hasOwn(result.events[1], 'createdAt') && !Object.hasOwn(result.events[1], 'owner'), '不外泄非白名单字段');
  assert.ok(rawRow(aDeleted.id).deleted_at, '软删只是 deleted_at 置位，行仍在库中');
  assert.deepEqual(rawRow(aNy.id), snapshotBefore, '读取前后该行逐字段不变');

  // B 只看到自己的活跃事件，看不到 A 的（反向隔离）
  const resultB = readTurnScheduleState(B, { nowMs: READ_AT_MS });
  assert.equal(resultB.ok, true);
  assert.deepEqual(resultB.events.map((ev) => ev.id), [bActive.id]);
  assert.equal(resultB.events[0].title, 'B-私有-最早');
  assert.ok(!JSON.stringify(resultB).includes(aLate.id) && !JSON.stringify(resultB).includes('A-评审'), 'B 读取不含 A 的事件');
});

test('新鲜读取：更新后立即读到新标题/新时间/新提醒/新版本/新 updatedAt/新排序；软删后立即消失；返回值不与库或后续读取共享引用', () => {
  const actor = 'owner-fresh';
  const t0 = Date.parse('2026-12-17T03:00:00.000Z');
  const t1 = Date.parse('2026-12-17T04:00:00.000Z');
  const t2 = Date.parse('2026-12-17T05:00:00.000Z');
  const late = seed(actor, { title: '旧标题', start: '2026-12-23T07:00:00.000Z', end: '2026-12-23T08:00:00.000Z', reminders: [60] }, t0);
  const early = seed(actor, { title: '较早', start: '2026-12-22T01:00:00.000Z' }, t0 + 1000);

  const first = readTurnScheduleState(actor, { nowMs: READ_AT_MS });
  assert.deepEqual(first.events.map((ev) => [ev.id, ev.title, ev.version, ev.reminders, ev.updatedAt]), [
    [early.id, '较早', 1, [], '2026-12-17T03:00:01.000Z'],
    [late.id, '旧标题', 1, [60], '2026-12-17T03:00:00.000Z'],
  ], '第一次读取（未缓存）');

  // 改标题、改到更早、换提醒、加重复规则：一次 CAS 更新 → version 2，updatedAt 用写入时钟。
  const updated = updateScheduleEvent(actor, late.id, {
    title: '新标题', start: '2026-12-21T23:00:00.000Z', end: '2026-12-22T00:00:00.000Z',
    reminders: [5, 30], repeat: 'FREQ=DAILY;COUNT=3',
  }, { now: t1, expectedVersion: 1 });
  assert.equal(updated.ok, true);
  assert.equal(updated.version, 2);

  const second = readTurnScheduleState(actor, { nowMs: t2 });
  assert.equal(second.readAt, new Date(t2).toISOString());
  assert.deepEqual(second.events.map((ev) => ev.id), [late.id, early.id], '更新 start 后立即按新时间排序');
  assert.deepEqual(second.events[0], {
    id: late.id, title: '新标题', start: '2026-12-21T23:00:00.000Z', end: '2026-12-22T00:00:00.000Z',
    allDay: false, timeZone: TZ_SH, repeat: 'FREQ=DAILY;COUNT=3', reminders: [5, 30], version: 2,
    updatedAt: new Date(t1).toISOString(),
  }, '第二次读取立即拿到更新后的完整新值（无缓存）');
  assert.equal(second.events[1].title, '较早');
  assert.equal(second.events[1].version, 1);

  // 再更新一次 v2 → v3：紧接着的读取立即看到新版本。
  const renamed = updateScheduleEvent(actor, late.id, { title: '第三版' }, { now: t1 + 500, expectedVersion: 2 });
  assert.equal(renamed.version, 3);
  const afterRename = readTurnScheduleState(actor, { nowMs: t2 });
  assert.equal(afterRename.events[0].title, '第三版');
  assert.equal(afterRename.events[0].version, 3);
  assert.equal(afterRename.events[0].updatedAt, new Date(t1 + 500).toISOString());

  // 返回值不与后续读取共享引用：改写调用方拿到的对象/数组，不影响下一次读取。
  const mutated = readTurnScheduleState(actor, { nowMs: t2 });
  mutated.events[0].title = '调用方篡改';
  mutated.events[0].reminders.push(999);
  mutated.events.push({ id: 'fake' });
  const again = readTurnScheduleState(actor, { nowMs: t2 });
  assert.equal(again.events.length, 2);
  assert.equal(again.events[0].title, '第三版');
  assert.deepEqual(again.events[0].reminders, [5, 30]);

  // 软删较早事件：下一次读取立即消失（不用等缓存过期），库里行仍在、deleted_at 非空。
  const removed = softDeleteScheduleEvent(actor, early.id, { now: t2, expectedVersion: 1 });
  assert.equal(removed.ok, true);
  assert.equal(removed.removed, true);
  const third = readTurnScheduleState(actor, { nowMs: READ_AT_MS + 12345 });
  assert.equal(third.readAt, new Date(READ_AT_MS + 12345).toISOString());
  assert.deepEqual(third.events.map((ev) => ev.id), [late.id], '软删后立即只剩活跃事件');
  assert.equal(third.returned, 1);
  assert.equal(third.hasMore, false);
  assert.ok(rawRow(early.id).deleted_at, '软删不物理删行');
  assert.equal(rawRow(early.id).version, 2, '软删推进 version（存储既有口径）');
});

test('limit/hasMore：用 limit+1 探测；events 最多 limit、returned/limit 准确；恰好等于总数时 hasMore=false', () => {
  const actor = 'owner-limit';
  const base = Date.parse('2026-12-24T00:00:00.000Z');
  const ids = [];
  for (let i = 0; i < 5; i += 1) {
    const ev = seed(actor, { title: 'L' + (i + 1), start: new Date(base + i * 3600e3).toISOString() }, READ_AT_MS + i);
    ids.push(ev.id);
  }

  const p1 = readTurnScheduleState(actor, { nowMs: READ_AT_MS, limit: 1 });
  assert.deepEqual(p1.events.map((ev) => ev.title), ['L1']);
  assert.deepEqual([p1.limit, p1.returned, p1.hasMore], [1, 1, true]);

  const p2 = readTurnScheduleState(actor, { nowMs: READ_AT_MS, limit: 2 });
  assert.deepEqual(p2.events.map((ev) => ev.title), ['L1', 'L2'], '只返回前 limit 条，第 3 条不外泄');
  assert.deepEqual([p2.limit, p2.returned, p2.hasMore], [2, 2, true]);

  const p4 = readTurnScheduleState(actor, { nowMs: READ_AT_MS, limit: 4 });
  assert.deepEqual(p4.events.map((ev) => ev.title), ['L1', 'L2', 'L3', 'L4']);
  assert.deepEqual([p4.limit, p4.returned, p4.hasMore], [4, 4, true]);

  const p5 = readTurnScheduleState(actor, { nowMs: READ_AT_MS, limit: 5 });
  assert.deepEqual(p5.events.map((ev) => ev.title), ['L1', 'L2', 'L3', 'L4', 'L5']);
  assert.deepEqual([p5.limit, p5.returned, p5.hasMore], [5, 5, false], '恰好取完时 hasMore=false（limit+1 只多要 1 条）');
  assert.deepEqual(p5.events.map((ev) => ev.id), ids);

  const p50 = readTurnScheduleState(actor, { nowMs: READ_AT_MS, limit: 50 });
  assert.deepEqual(p50.events.map((ev) => ev.title), ['L1', 'L2', 'L3', 'L4', 'L5']);
  assert.deepEqual([p50.limit, p50.returned, p50.hasMore], [50, 5, false], '总数少于 limit 时全部返回且 hasMore=false');
});

test('默认 limit=50 与上限 50：51 条时只返回前 50 条且 hasMore=true，第 51 条不外泄；limit=51 被拒', () => {
  const actor = 'owner-limit-51';
  const base = Date.parse('2026-12-25T00:00:00.000Z');
  for (let i = 0; i < 51; i += 1) {
    seed(actor, { title: 'E' + String(i + 1).padStart(2, '0'), start: new Date(base + i * 60000).toISOString() }, READ_AT_MS + i);
  }

  const defaults = readTurnScheduleState(actor, { nowMs: READ_AT_MS });
  assert.equal(defaults.limit, 50, '默认 limit=50');
  assert.equal(defaults.returned, 50);
  assert.equal(defaults.events.length, 50);
  assert.equal(defaults.hasMore, true, '还有第 51 条未返回');
  assert.equal(defaults.events[0].title, 'E01');
  assert.equal(defaults.events[49].title, 'E50');
  assert.ok(!defaults.events.some((ev) => ev.title === 'E51'), '第 51 条不得外泄');

  const max = readTurnScheduleState(actor, { nowMs: READ_AT_MS, limit: 50 });
  assert.deepEqual([max.limit, max.returned, max.hasMore], [50, 50, true]);
  assert.deepEqual(max.events.map((ev) => ev.title), defaults.events.map((ev) => ev.title), '显式 limit=50 与默认一致');

  assert.throws(
    () => readTurnScheduleState(actor, { nowMs: READ_AT_MS, limit: 51 }),
    (error) => error instanceof RangeError && error.code === 'TURN_STATE_INVALID_LIMIT',
    '上限为 50，51 被拒（不 clamp）',
  );
});

test('非法 limit 一律抛 TURN_STATE_INVALID_LIMIT（不 clamp、不读库、不写库）；合法边界 1/50 与整数 50.0 可用', () => {
  const actor = 'owner-invalid';
  const ev = seed(actor, { title: '校验用', start: '2026-12-26T01:00:00.000Z' }, READ_AT_MS);
  const before = rawRow(ev.id);

  const badLimits = [0, -1, -50, 1.5, 50.1, '1', '50', '', null, true, false, [], [1], {}, NaN, Infinity, -Infinity, 51, 100, 1e9, Number.MAX_SAFE_INTEGER];
  for (const bad of badLimits) {
    assert.throws(
      () => readTurnScheduleState(actor, { nowMs: READ_AT_MS, limit: bad }),
      (error) => error instanceof RangeError && error.code === 'TURN_STATE_INVALID_LIMIT',
      '非法 limit 应抛 TURN_STATE_INVALID_LIMIT：' + String(bad),
    );
  }
  // 合法边界（含 50.0 整数值）正常读取。
  for (const good of [1, 50, 50.0]) {
    const r = readTurnScheduleState(actor, { nowMs: READ_AT_MS, limit: good });
    assert.equal(r.ok, true);
    assert.equal(r.limit, good);
    assert.equal(r.returned, 1);
    assert.equal(r.hasMore, false);
    assert.deepEqual(r.events.map((item) => item.id), [ev.id]);
  }
  assert.deepEqual(rawRow(ev.id), before, '非法 limit 的调用不写库');
});

test('非法 actor / 非法 nowMs 显式抛错（fail-closed）；缺省 nowMs 与极限合法 limit 不受影响', () => {
  const actor = 'owner-validation';
  const ev = seed(actor, { title: '入参校验', start: '2026-12-26T02:00:00.000Z' }, READ_AT_MS);

  for (const badActor of [undefined, null, '', '   ', 123, {}, []]) {
    assert.throws(
      () => readTurnScheduleState(badActor, { nowMs: READ_AT_MS }),
      (error) => error instanceof TypeError && error.code === 'TURN_STATE_INVALID_ACTOR',
      '非法 actor 应抛 TURN_STATE_INVALID_ACTOR：' + String(badActor),
    );
  }
  for (const badNow of [NaN, Infinity, -Infinity, '2026-12-17T08:00:00.000Z', null, true, new Date('invalid')]) {
    assert.throws(
      () => readTurnScheduleState(actor, { nowMs: badNow }),
      (error) => error instanceof RangeError && error.code === 'TURN_STATE_INVALID_NOW',
      '非法 nowMs 应抛 TURN_STATE_INVALID_NOW：' + String(badNow),
    );
  }
  // 合法调用不受影响；readAt 精确等于 new Date(nowMs).toISOString()。
  const r = readTurnScheduleState(actor, { nowMs: READ_AT_MS, limit: 1 });
  assert.equal(r.readAt, READ_AT);
  assert.deepEqual(r.events.map((item) => item.id), [ev.id]);

  // 仅传 nowMs、不传 limit → 走默认 50。
  const onlyNow = readTurnScheduleState(actor, { nowMs: READ_AT_MS });
  assert.equal(onlyNow.limit, 50);
  assert.equal(onlyNow.returned, 1);
  assert.equal(onlyNow.hasMore, false);
});

test('读取失败不吞：底层 SQLite 读错原样上抛（不返回 ok:true/空列表），恢复后可继续读；入参校验先于读库', () => {
  const actor = 'owner-failure';
  const ev = seed(actor, { title: '故障前后', start: '2026-12-27T01:00:00.000Z' }, READ_AT_MS);
  const db = ensureSqlite();
  db.exec('ALTER TABLE tomorrow_schedule_events RENAME TO tomorrow_schedule_events_turn_state_fault');
  try {
    // 校验先于读库：表缺失时，非法 limit / actor 仍报入参错误（未触碰存储）。
    assert.throws(() => readTurnScheduleState(actor, { limit: 0 }), (error) => error.code === 'TURN_STATE_INVALID_LIMIT');
    assert.throws(() => readTurnScheduleState(''), (error) => error.code === 'TURN_STATE_INVALID_ACTOR');

    let thrown = null;
    let result;
    try {
      result = readTurnScheduleState(actor, { nowMs: READ_AT_MS });
    } catch (error) {
      thrown = error;
    }
    assert.equal(result, undefined, '读取失败时不得返回 ok:true / 空列表');
    assert.ok(thrown instanceof Error, '读取失败必须抛出错误');
    assert.match(String(thrown.message), /no such table: tomorrow_schedule_events/i, '保留底层错误语义，不包装吞掉');
    assert.equal(thrown.code, 'ERR_SQLITE_ERROR', '原样上抛底层 SQLite 错误');
    assert.notEqual(thrown.code, 'TURN_STATE_INVALID_LIMIT');
  } finally {
    db.exec('ALTER TABLE tomorrow_schedule_events_turn_state_fault RENAME TO tomorrow_schedule_events');
  }
  // 存储恢复后，后续调用照常读到既有事件（无坏缓存残留）。
  const recovered = readTurnScheduleState(actor, { nowMs: READ_AT_MS });
  assert.equal(recovered.ok, true);
  assert.deepEqual(recovered.events.map((item) => item.id), [ev.id]);
});
