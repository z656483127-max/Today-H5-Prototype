// C1 日历：relationOf 边界（当天/23:59 跨天/本周跨 7 天/过期/全日期）+ detectConflicts（相接/包含/跨天/无重叠）+ 存储 CRUD。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'calendar-test-'));
const { relationOf, detectConflicts, bucketGroupOf, entryStartAtOf } = await import('./calendarRelation.js');
const { createCalendarStore, validateCalendarEntry } = await import('./calendarStore.js');

// 固定 now：2026-11-25（周三）12:00 本地
const NOW = new Date(2026, 10, 25, 12, 0, 0).getTime();
const iso = (d) => new Date(d).toISOString();

test('C1 relationOf：today/tomorrow/this_week/later/overdue 五桶', () => {
  const today = relationOf({ entry: { startAt: iso(new Date(2026, 10, 25, 14, 0)) }, now: NOW });
  assert.equal(today.bucket, 'today');
  assert.ok(today.distanceHours >= 1.9 && today.distanceHours <= 2.1, '距 now 约 2h');
  const tomorrow = relationOf({ entry: { startAt: iso(new Date(2026, 10, 26, 9, 0)) }, now: NOW });
  assert.equal(tomorrow.bucket, 'tomorrow');
  const week = relationOf({ entry: { startAt: iso(new Date(2026, 10, 27, 9, 0)) }, now: NOW }); // 周五（11-29 为下周日？本周一到周日）
  assert.equal(week.bucket, 'this_week');
  const monday = relationOf({ entry: { startAt: iso(new Date(2026, 11, 1, 9, 0)) }, now: NOW }); // 下周二
  assert.equal(monday.bucket, 'later');
  const overdue = relationOf({ entry: { startAt: iso(new Date(2026, 10, 24, 23, 0)) }, now: NOW });
  assert.equal(overdue.bucket, 'overdue');
  assert.ok(overdue.distanceHours < 0);
});

test('C1 relationOf：23:59 跨天边界（当日 23:59 仍 today，次日 00:00 起 tomorrow）', () => {
  const late = relationOf({ entry: { startAt: iso(new Date(2026, 10, 25, 23, 59, 0)) }, now: NOW });
  assert.equal(late.bucket, 'today');
  const midnight = relationOf({ entry: { startAt: iso(new Date(2026, 10, 26, 0, 0, 0)) }, now: NOW });
  assert.equal(midnight.bucket, 'tomorrow');
});

test('C1 relationOf：本周边界（周六 23:59 仍 this_week，周日整天 this_week，下周一 00:00 later）', () => {
  const sat = relationOf({ entry: { startAt: iso(new Date(2026, 10, 28, 23, 59)) }, now: NOW }); // 周六
  assert.equal(sat.bucket, 'this_week');
  const sun = relationOf({ entry: { startAt: iso(new Date(2026, 10, 29, 23, 59)) }, now: NOW }); // 周日
  assert.equal(sun.bucket, 'this_week');
  const mon = relationOf({ entry: { startAt: iso(new Date(2026, 10, 30, 0, 0)) }, now: NOW }); // 下周一
  assert.equal(mon.bucket, 'later');
});

test('C1 relationOf：allDay 只看日期（当天任意时刻 startAt 也是 today）+ 无 endAt 全日期', () => {
  const allDay = relationOf({ entry: { startAt: iso(new Date(2026, 10, 25, 20, 0)), allDay: true }, now: NOW });
  assert.equal(allDay.bucket, 'today');
  const noEnd = relationOf({ entry: { startAt: iso(new Date(2026, 10, 26, 8, 0)) }, now: NOW });
  assert.equal(noEnd.bucket, 'tomorrow');
  assert.equal(noEnd.source, 'calendar');
});

test('C1 relationOf：非法输入 fail-closed', () => {
  assert.equal(relationOf({ entry: {}, now: NOW }).ok, false);
  assert.equal(relationOf({ entry: { startAt: 'not-a-date' }, now: NOW }).code, 'invalid_input');
});

test('C1 detectConflicts：无重叠/边界相接不算/包含/跨天重叠', () => {
  const now = new Date(2026, 10, 25, 0, 0).getTime();
  const none = detectConflicts({ entries: [{ id: 'a', startAt: iso(new Date(2026, 10, 25, 9, 0)), endAt: iso(new Date(2026, 10, 25, 10, 0)) }, { id: 'b', startAt: iso(new Date(2026, 10, 25, 11, 0)), endAt: iso(new Date(2026, 10, 25, 12, 0)) }], now });
  assert.equal(none.conflicts.length, 0);
  const touch = detectConflicts({ entries: [{ id: 'a', startAt: iso(new Date(2026, 10, 25, 9, 0)), endAt: iso(new Date(2026, 10, 25, 10, 0)) }, { id: 'b', startAt: iso(new Date(2026, 10, 25, 10, 0)), endAt: iso(new Date(2026, 10, 25, 11, 0)) }], now });
  assert.equal(touch.conflicts.length, 0, '边界相接（endA=startB）不算冲突');
  const contain = detectConflicts({ entries: [{ id: 'big', startAt: iso(new Date(2026, 10, 25, 9, 0)), endAt: iso(new Date(2026, 10, 25, 13, 0)) }, { id: 'small', startAt: iso(new Date(2026, 10, 25, 10, 0)), endAt: iso(new Date(2026, 10, 25, 11, 0)) }], now });
  assert.equal(contain.conflicts.length, 1);
  assert.equal(contain.conflicts[0].overlapMinutes, 60);
  const cross = detectConflicts({ entries: [{ id: 'a', startAt: iso(new Date(2026, 10, 25, 22, 0)), endAt: iso(new Date(2026, 10, 26, 2, 0)) }, { id: 'b', startAt: iso(new Date(2026, 10, 25, 23, 0)), endAt: iso(new Date(2026, 10, 26, 1, 0)) }], now });
  assert.equal(cross.conflicts.length, 1, '跨天重叠');
  assert.equal(cross.conflicts[0].overlapMinutes, 120);
});

test('C1 calendarStore CRUD：create/list/get/remove + 校验', () => {
  const store = createCalendarStore({ filePath: path.join(dir, 'calendar.json'), now: () => NOW });
  const r = store.create({ actor: 'alice', title: '周会', startAt: iso(new Date(2026, 10, 26, 10, 0)), endAt: iso(new Date(2026, 10, 26, 11, 0)), allDay: false });
  assert.equal(r.ok, true);
  assert.ok(r.entry.id.startsWith('cal-'));
  assert.equal(store.list({ actor: 'alice' }).length, 1);
  assert.equal(store.list({ actor: 'bob' }).length, 0, 'actor 隔离');
  assert.equal(store.get({ actor: 'alice', id: r.entry.id }).title, '周会');
  assert.equal(store.remove({ actor: 'alice', id: r.entry.id }).removed, true);
  assert.equal(store.remove({ actor: 'alice', id: r.entry.id }).removed, false);
  // 校验
  assert.equal(store.create({ actor: 'alice', title: '', startAt: iso(Date.now()) }).ok, false, '空标题拒绝');
  assert.equal(store.create({ actor: 'alice', title: 'x'.repeat(201), startAt: iso(Date.now()) }).ok, false, '超 200 字拒绝');
  assert.equal(store.create({ actor: 'alice', title: 'ok', startAt: 'bad' }).ok, false, '非法时间拒绝');
  assert.equal(store.create({ actor: 'alice', title: 'ok', startAt: iso(new Date(2026, 10, 26, 10, 0)), endAt: iso(new Date(2026, 10, 26, 9, 0)) }).ok, false, 'endAt<startAt 拒绝');
  assert.equal(validateCalendarEntry({ title: 'ok', startAt: iso(NOW), allDay: 'yes' }).ok, false, 'allDay 非布尔拒绝');
});

// ============ FIX-C1 契约对齐 + GAP 用例（6+） ============

test('FIX-C1 GET buckets 形态：五桶对象数组 + label + 分组 items + 双字段', () => {
  const entries = [
    { id: 'a1', actor: 'alice', title: '今天的事', startAt: iso(new Date(2026, 10, 25, 14, 0)), endAt: null, allDay: false, createdAt: iso(NOW) },
    { id: 'b1', actor: 'alice', title: '明天的事', startAt: iso(new Date(2026, 10, 26, 9, 0)), endAt: null, allDay: false, createdAt: iso(NOW) },
    { id: 'c1', actor: 'alice', title: '过期的事', startAt: iso(new Date(2026, 10, 24, 9, 0)), endAt: null, allDay: false, createdAt: iso(NOW) },
  ];
  const g = bucketGroupOf({ entries, now: NOW });
  assert.equal(g.buckets.length, 5);
  assert.deepEqual(g.buckets.map((b) => b.bucket), ['today', 'tomorrow', 'this_week', 'later', 'overdue']);
  assert.deepEqual(g.buckets.map((b) => b.label), ['今天', '明天', '本周', '以后', '过期']);
  const today = g.buckets.find((b) => b.bucket === 'today');
  assert.equal(today.items.length, 1);
  assert.equal(today.items[0].title, '今天的事');
  assert.equal(today.items[0].when, today.items[0].startAt, 'when=startAt 双字段');
  assert.equal(today.items[0].expired, false);
  const over = g.buckets.find((b) => b.bucket === 'overdue');
  assert.equal(over.items[0].expired, true, 'expired=relation.bucket===overdue');
  assert.equal(g.items.length, 3, '扁平 items 兼容保留');
  assert.equal(g.counts.today, 1);
  assert.equal(g.counts.overdue, 1);
});

test('FIX-C1 conflicts 映射：detectConflicts 冲突对映射到每条 item.conflicts[{id,title}]', () => {
  const entries = [
    { id: 'x1', actor: 'alice', title: '冲突甲', startAt: iso(new Date(2026, 10, 26, 9, 0)), endAt: iso(new Date(2026, 10, 26, 11, 0)), allDay: false },
    { id: 'x2', actor: 'alice', title: '冲突乙', startAt: iso(new Date(2026, 10, 26, 10, 0)), endAt: iso(new Date(2026, 10, 26, 12, 0)), allDay: false },
  ];
  const g = bucketGroupOf({ entries, now: NOW });
  const i1 = g.items.find((i) => i.id === 'x1');
  const i2 = g.items.find((i) => i.id === 'x2');
  assert.deepEqual(i1.conflicts, [{ id: 'x2', title: '冲突乙' }]);
  assert.deepEqual(i2.conflicts, [{ id: 'x1', title: '冲突甲' }]);
  assert.equal(g.conflicts.length, 1);
});

test('FIX-C1 when 别名：entryStartAtOf 优先 when、回退 startAt', () => {
  const w = iso(new Date(2026, 10, 26, 9, 0));
  const s = iso(new Date(2026, 10, 26, 10, 0));
  assert.equal(entryStartAtOf({ title: 'x', when: w, startAt: s }), w, 'when 优先');
  assert.equal(entryStartAtOf({ title: 'x', startAt: s }), s, '回退 startAt');
  assert.equal(entryStartAtOf({ title: 'x' }), undefined);
});

test('FIX-C1 requestId 幂等：同 actor 同 requestId 不重复创建（created:false），无 requestId 每次新建', () => {
  const store = createCalendarStore({ filePath: path.join(dir, 'calendar2.json'), now: () => NOW });
  const a = { actor: 'alice', title: '幂等条目', startAt: iso(new Date(2026, 10, 26, 9, 0)), requestId: 'req-1' };
  const r1 = store.create(a);
  const r2 = store.create(a);
  assert.equal(r1.ok, true);
  assert.equal(r1.created, true);
  assert.equal(r2.ok, true);
  assert.equal(r2.created, false, '同 requestId 返回已存在');
  assert.equal(r2.entry.id, r1.entry.id);
  assert.equal(store.list({ actor: 'alice' }).length, 1);
  const r3 = store.create({ actor: 'alice', title: '无幂等键', startAt: iso(new Date(2026, 10, 26, 10, 0)) });
  assert.equal(r3.created, true, '无 requestId 每次新建');
  assert.equal(store.list({ actor: 'alice' }).length, 2);
});

test('FIX-C1 GAP-2 allDay 冲突语义：占满当日，两条全天同日 → 冲突 1440min', () => {
  const entries = [
    { id: 'd1', actor: 'alice', title: '全天甲', startAt: iso(new Date(2026, 10, 26, 8, 0)), endAt: null, allDay: true },
    { id: 'd2', actor: 'alice', title: '全天乙', startAt: iso(new Date(2026, 10, 26, 20, 0)), endAt: null, allDay: true },
  ];
  const r = detectConflicts({ entries, now: NOW });
  assert.equal(r.conflicts.length, 1, '两条全天同日冲突');
  assert.equal(r.conflicts[0].overlapMinutes, 1440);
  const full = detectConflicts({ entries: [{ id: 'd1', actor: 'alice', title: '全天', startAt: iso(new Date(2026, 10, 26, 8, 0)), endAt: null, allDay: true }, { id: 'p1', actor: 'alice', title: '时段', startAt: iso(new Date(2026, 10, 26, 10, 0)), endAt: iso(new Date(2026, 10, 26, 11, 0)), allDay: false }], now: NOW });
  assert.equal(full.conflicts.length, 1, '全天与当日时段条目冲突');
  assert.equal(full.conflicts[0].overlapMinutes, 60);
});

test('FIX-C1 GAP-3：1ms 重叠 overlapMinutes ≥ 1', () => {
  const entries = [
    { id: 'm1', actor: 'alice', title: '毫秒甲', startAt: iso(new Date(2026, 10, 26, 9, 0, 0, 0)), endAt: iso(new Date(2026, 10, 26, 9, 30, 0, 0)), allDay: false },
    { id: 'm2', actor: 'alice', title: '毫秒乙', startAt: iso(new Date(2026, 10, 26, 9, 29, 59, 999)), endAt: iso(new Date(2026, 10, 26, 9, 45, 0, 0)), allDay: false },
  ];
  const r = detectConflicts({ entries, now: NOW });
  assert.equal(r.conflicts.length, 1);
  assert.ok(r.conflicts[0].overlapMinutes >= 1, '1ms 重叠也 ≥1 分钟');
});

test('C1 listChecked：存储损坏→ok:false+error（list 仍返回 []）；正常/不存在→ok:true', () => {
  const fp = path.join(dir, 'lc-store.json');
  const st = createCalendarStore({ filePath: fp });
  assert.deepEqual(st.listChecked({ actor: 'u1' }), { ok: true, entries: [] }, '文件不存在=无条目，不是错误');
  fs.writeFileSync(fp, '{not json', 'utf8');
  const bad = st.listChecked({ actor: 'u1' });
  assert.equal(bad.ok, false);
  assert.match(bad.error, /损坏/);
  assert.deepEqual(st.list({ actor: 'u1' }), [], 'list 契约不变：吞错返回 []');
  const w = st.create({ actor: 'u1', title: 'x', startAt: '2026-12-05T01:00:00.000Z' });
  assert.equal(w.ok, false, '写路径遇损坏必须拒写，不得覆盖');
  assert.equal(fs.readFileSync(fp, 'utf8'), '{not json');
});
