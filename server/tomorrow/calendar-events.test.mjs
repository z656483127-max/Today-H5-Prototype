// P0 日程/日历 API 测试（2026-12-12）：CRUD / RRULE 展开 / 提醒触发 / 时间冲突 / 开关回落。
// 直调 route handler + 隔离数据目录（mkdtemp），真实 SQLite + 全部迁移（含 053_schedule_events.sql），
// 验的是「路由 → L4 应用 → L3 存储 → 迁移」整条链；重复/提醒/冲突的纯函数再单独直调。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'calendar-'));
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.LEGACY_STORE_DIR = path.join(dir, 'legacy');
process.env.P5_STORE_PATH = path.join(dir, 'p5.sqlite');
process.env.TOMORROW_AUTHN_ENABLED = '0';
process.env.TOMORROW_DEMO_SESSION = '1';
process.env.TOMORROW_CALENDAR_EVENTS = '1';
process.env.SCHEDULER_ENABLED = '0';
process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED = '0';
process.env.P5_SESSION_SECRET = 'calendar-test-secret';
delete process.env.TOMORROW_DEMO_ACTOR;
fs.mkdirSync(path.join(dir, 'store'), { recursive: true });
fs.mkdirSync(path.join(dir, 'legacy'), { recursive: true });

if (typeof module.registerHooks === 'function') {
  module.registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === 'next/server') return { url: pathToFileURL(path.join(ROOT, 'node_modules', 'next', 'server.js')).href, shortCircuit: true };
      if (specifier.startsWith('@/')) {
        const base = path.join(ROOT, specifier.slice(2));
        for (const cand of [base + '.js', path.join(base, 'index.js')]) if (fs.existsSync(cand)) return { url: pathToFileURL(cand).href, shortCircuit: true };
        return { url: pathToFileURL(base).href, shortCircuit: true };
      }
      return nextResolve(specifier, context);
    },
  });
}

const auth = await import(pathToFileURL(path.join(ROOT, 'server', 'p5', 'auth.js')).href);
const eventsRoute = await import(pathToFileURL(path.join(ROOT, 'app', 'api', 'tomorrow', 'events', 'route.js')).href);
const eventRoute = await import(pathToFileURL(path.join(ROOT, 'app', 'api', 'tomorrow', 'events', '[eventId]', 'route.js')).href);
const rangeRoute = await import(pathToFileURL(path.join(ROOT, 'app', 'api', 'tomorrow', 'events', 'range', 'route.js')).href);
const app = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'application', 'scheduleEvents.js')).href);
const { dueReminders, reminderFireTimes } = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'calendar', 'reminders.js')).href);
const rrule = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'calendar', 'rrule.js')).href);

const ACTOR = 'demo-operator';
const TOKEN = auth.issueSession(ACTOR);
const mk = (method, url, { body, token = TOKEN } = {}) => new Request('http://local' + url, {
  method,
  headers: { ...(token ? { 'x-p5-session': token } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
  body: body === undefined ? undefined : JSON.stringify(body),
});
const call = async (res) => ({ status: res.status, body: await res.json().catch(() => null) });
const pEvent = (eventId) => ({ params: Promise.resolve({ eventId }) });

const create = async (body) => call(await eventsRoute.POST(mk('POST', '/api/tomorrow/events', { body })));
const list = async () => call(await eventsRoute.GET(mk('GET', '/api/tomorrow/events?limit=500')));
const one = async (id) => call(await eventRoute.GET(mk('GET', '/api/tomorrow/events/' + id), pEvent(id)));
const patch = async (id, body) => call(await eventRoute.PATCH(mk('PATCH', '/api/tomorrow/events/' + id, { body }), pEvent(id)));
const remove = async (id) => call(await eventRoute.DELETE(mk('DELETE', '/api/tomorrow/events/' + id), pEvent(id)));
const range = async (query) => call(await rangeRoute.GET(mk('GET', '/api/tomorrow/events/range' + query)));

const eventsOf = (body, eventId) => (body.events || []).filter((item) => item.eventId === eventId);
const conflictsOf = (body, id) => (body.conflicts || []).filter((pair) => pair.a === id || pair.b === id);
const iso = (value) => new Date(value).toISOString();

test.after(() => {
  try { globalThis.__todaySqlite?.close?.(); } catch { /* ignore */ }
  delete globalThis.__todaySqlite;
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
});

// ============ CRUD ============

test('CRUD①：POST 201（字段原样/重复归一/提醒排序）→ GET 列表与单条可见；未知名 404', async () => {
  const created = await create({
    title: '  和周明对需求  ', start: '2026-12-13T09:00:00+08:00', end: '2026-12-13T10:00:00+08:00',
    location: ' 3 楼会议室 ', repeat: 'FREQ=WEEKLY;COUNT=4', reminders: [60, 10],
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal(created.body.object, 'event');
  const event = created.body.event;
  assert.match(event.id, /^cal-/);
  assert.equal(event.title, '和周明对需求');
  assert.equal(event.start, '2026-12-13T01:00:00.000Z');
  assert.equal(event.end, '2026-12-13T02:00:00.000Z');
  assert.equal(event.allDay, false);
  assert.equal(event.location, '3 楼会议室');
  assert.equal(event.repeat, 'FREQ=WEEKLY;COUNT=4');
  assert.deepEqual(event.reminders, [10, 60]);
  assert.equal(event.recurring, true);
  assert.equal(created.body.conflict, false);

  const listed = await list();
  assert.equal(listed.status, 200);
  assert.equal(listed.body.object, 'list');
  assert.ok(listed.body.items.some((item) => item.id === event.id), '列表含新建日程');

  const got = await one(event.id);
  assert.equal(got.status, 200);
  assert.equal(got.body.event.id, event.id);

  const missing = await one('cal-not-exists');
  assert.equal(missing.status, 404);
  assert.equal(missing.body.code, 'demo.not_found');
});

test('CRUD②：入参校验 400（缺 title/start、end<start、非法 RRULE、提醒越界、未知字段）', async () => {
  const cases = [
    [{ start: '2026-12-14T09:00:00+08:00' }, '缺 title'],
    [{ title: 'x' }, '缺 start'],
    [{ title: 'x', start: '2026-12-14T10:00:00+08:00', end: '2026-12-14T09:00:00+08:00' }, 'end 早于 start'],
    [{ title: 'x', start: '2026-12-14T09:00:00+08:00', repeat: 'FREQ=YEARLY' }, '非法 FREQ'],
    [{ title: 'x', start: '2026-12-14T09:00:00+08:00', repeat: 'FREQ=WEEKLY;BYDAY=2MO' }, '序数 BYDAY'],
    [{ title: 'x', start: '2026-12-14T09:00:00+08:00', repeat: 'FREQ=WEEKLY;BYSETPOS=1' }, '不支持字段'],
    [{ title: 'x', start: '2026-12-14T09:00:00+08:00', reminders: [999999] }, '提醒越界'],
    [{ title: 'x', start: '2026-12-14T09:00:00+08:00', reminders: [1, 2, 3, 4, 5, 6] }, '提醒过多'],
    [{ title: 'x', start: 'not-a-time' }, '时间非法'],
    [{ title: 'x', start: '2026-12-14T09:00:00+08:00', extra: 1 }, '未知字段'],
  ];
  for (const [body, label] of cases) {
    const result = await create(body);
    assert.equal(result.status, 400, label + ' 应 400：' + JSON.stringify(result.body));
    assert.equal(result.body.code, 'demo.invalid_input');
  }
});

test('CRUD③：PATCH 局部更新（标题/时间/重复/提醒/清空重复）；空对象 400；跨天 end<start 400', async () => {
  const created = await create({ title: '旧标题', start: '2026-12-15T09:00:00+08:00', end: '2026-12-15T10:00:00+08:00' });
  const id = created.body.event.id;
  const renamed = await patch(id, { title: '新标题', start: '2026-12-15T14:00:00+08:00', end: '2026-12-15T15:00:00+08:00', repeat: 'FREQ=DAILY;COUNT=2', reminders: [30] });
  assert.equal(renamed.status, 200);
  assert.equal(renamed.body.changed, true);
  assert.equal(renamed.body.event.title, '新标题');
  assert.equal(renamed.body.event.start, '2026-12-15T06:00:00.000Z');
  assert.equal(renamed.body.event.repeat, 'FREQ=DAILY;COUNT=2');
  assert.deepEqual(renamed.body.event.reminders, [30]);

  const cleared = await patch(id, { repeat: null, location: '家' });
  assert.equal(cleared.status, 200);
  assert.equal(cleared.body.event.repeat, null);
  assert.equal(cleared.body.event.recurring, false);
  assert.equal(cleared.body.event.location, '家');

  assert.equal((await patch(id, {})).status, 400);
  assert.equal((await patch(id, { end: '2026-12-14T00:00:00+08:00' })).status, 400, '只给 end 也要和现有 start 比');
  assert.equal((await patch('cal-missing', { title: 'x' })).status, 404);
});

test('CRUD④：DELETE 软删（GET 404 / 列表消失 / 重复删 404），不物理删行', async () => {
  const created = await create({ title: '删我', start: '2026-12-16T09:00:00+08:00' });
  const id = created.body.event.id;
  const removed = await remove(id);
  assert.equal(removed.status, 200);
  assert.equal(removed.body.object, 'event-delete');
  assert.equal(removed.body.removed, true);
  assert.equal((await one(id)).status, 404);
  const listed = await list();
  assert.ok(!listed.body.items.some((item) => item.id === id));
  assert.equal((await remove(id)).status, 404);
});

// ============ RRULE 展开 ============

test('RRULE①：DAILY + COUNT 只展开 COUNT 次、每次保留时长、区间外不返回；列表不展开', async () => {
  const created = await create({
    title: '每日站会', start: '2026-03-01T09:00:00+08:00', end: '2026-03-01T09:30:00+08:00',
    repeat: 'FREQ=DAILY;COUNT=3',
  });
  const id = created.body.event.id;
  const inRange = await range('?from=2026-03-01&to=2026-03-05');
  const items = eventsOf(inRange.body, id);
  assert.equal(items.length, 3, 'COUNT=3');
  assert.deepEqual(items.map((item) => item.dayKey), ['2026-03-01', '2026-03-02', '2026-03-03']);
  assert.deepEqual(items.map((item) => item.start), ['2026-03-01T01:00:00.000Z', '2026-03-02T01:00:00.000Z', '2026-03-03T01:00:00.000Z']);
  for (const item of items) assert.equal(Date.parse(item.end) - Date.parse(item.start), 30 * 60e3, '时长保留');
  assert.equal(new Set(items.map((item) => item.id)).size, 3, '每次发生 id 不同');

  const outside = await range('?from=2026-03-04&to=2026-03-05');
  assert.equal(eventsOf(outside.body, id).length, 0);
  const listed = await list();
  assert.equal(listed.body.items.filter((item) => item.id === id).length, 1, '列表只出实体，不出发生');
});

test('RRULE②：WEEKLY + BYDAY=MO,WE（起始周之前的星期跳过）+ UNTIL 截断', async () => {
  const created = await create({
    title: '每周两次', start: '2026-12-02T08:00:00+08:00', repeat: 'FREQ=WEEKLY;BYDAY=MO,WE;UNTIL=20261220',
  });
  const id = created.body.event.id;
  const body = (await range('?from=2026-11-30&to=2026-12-21')).body;
  const items = eventsOf(body, id);
  assert.deepEqual(items.map((item) => item.dayKey), ['2026-12-02', '2026-12-07', '2026-12-09', '2026-12-14', '2026-12-16'], 'UNTIL 含 12-20 当天，12-21 不再出现');
  assert.equal(items[0].start, '2026-12-02T00:00:00.000Z');
  assert.ok(items.every((item) => item.recurring === true));
});

test('RRULE③：MONTHLY 同号日缺月跳过（31 号）/ MONTHLY+BYDAY 全月匹配 / 解析拒绝缺字段', () => {
  const monthly = rrule.expandOccurrences(
    { start: Date.parse('2026-01-31T10:00:00+08:00'), repeat: 'FREQ=MONTHLY;COUNT=4' },
    { fromMs: Date.parse('2026-01-01T00:00:00+08:00'), toMs: Date.parse('2026-12-31T23:59:59+08:00') },
  );
  assert.deepEqual(monthly.occurrences.map((item) => item.dayKey), ['2026-01-31', '2026-03-31', '2026-05-31', '2026-07-31']);

  const byDay = rrule.expandOccurrences(
    { start: Date.parse('2026-12-01T09:00:00+08:00'), repeat: 'FREQ=MONTHLY;BYDAY=MO;COUNT=3' },
    { fromMs: Date.parse('2026-12-01T00:00:00+08:00'), toMs: Date.parse('2026-12-31T23:59:59+08:00') },
  );
  assert.equal(byDay.occurrences.length, 3);
  for (const item of byDay.occurrences) assert.equal(new Date(item.startMs + 8 * 3600e3).getUTCDay(), 1, '都是周一');

  for (const bad of ['FREQ=WEEKLY;BYDAY=', 'BYDAY=MO;COUNT=2', 'FREQ=DAILY;COUNT=0', 'FREQ=WEEKLY;BYDAY=MO;UNTIL=不是时间']) {
    assert.equal(rrule.parseRRule(bad).ok, false, bad + ' 应被拒绝');
  }
  assert.equal(rrule.parseRRule('').rule, null);
  assert.equal(rrule.parseRRule('FREQ=WEEKLY;BYDAY=MO,WE;COUNT=10').rule.canonical, 'FREQ=WEEKLY;BYDAY=MO,WE;COUNT=10');
});

// ============ range ============

test('range：to 为纯日期含当天整天；默认今天起 7 天；区间过长/倒置/非法时间 400', async () => {
  const lateNight = await create({ title: '深夜', start: '2026-12-15T23:30:00+08:00' });
  const dayBody = (await range('?from=2026-12-15&to=2026-12-15')).body;
  assert.equal(dayBody.object, 'schedule');
  assert.equal(eventsOf(dayBody, lateNight.body.event.id).length, 1, 'to 纯日期含当天 23:30');

  const todayKey = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
  const todayEvent = await create({ title: '今天', start: todayKey + 'T23:00:00+08:00' });
  const far = new Date(Date.now() + 8 * 3600e3 + 8 * 864e5).toISOString().slice(0, 10);
  const farEvent = await create({ title: '八天后', start: far + 'T09:00:00+08:00' });
  const defaultBody = (await range('')).body;
  assert.equal(eventsOf(defaultBody, todayEvent.body.event.id).length, 1, '默认区间含今天');
  assert.equal(eventsOf(defaultBody, farEvent.body.event.id).length, 0, '默认区间只到 7 天');
  assert.deepEqual(defaultBody.counts && Object.keys(defaultBody.counts).sort(), ['conflicts', 'events', 'reminders']);
  assert.equal(typeof defaultBody.truncated, 'boolean');

  assert.equal((await range('?from=2026-01-01&to=2028-01-02')).status, 400, '区间过长');
  assert.equal((await range('?from=2026-12-20&to=2026-12-19')).status, 400, '倒置');
  assert.equal((await range('?from=abc&to=2026-12-19')).status, 400, '非法 from');
  assert.equal((await range('?from=2026-12-19')).body.object, 'schedule', '只给 from 默认 1 天');
});

// ============ 时间冲突 ============

test('冲突：重叠 30 分钟报 1 条（含双方标题）；相邻不算；全天不参与；重复日程跨次也能报', async () => {
  const a = await create({ title: 'A 评审', start: '2026-04-10T09:00:00+08:00', end: '2026-04-10T10:00:00+08:00' });
  const b = await create({ title: 'B 同步', start: '2026-04-10T09:30:00+08:00', end: '2026-04-10T10:30:00+08:00' });
  assert.equal(a.body.event.id !== b.body.event.id, true);
  assert.equal(b.body.conflict, true);
  assert.equal(b.body.conflicts.length, 1);
  assert.equal(b.body.conflicts[0].overlapMs, 30 * 60e3);
  assert.deepEqual([b.body.conflicts[0].titleA, b.body.conflicts[0].titleB].sort(), ['A 评审', 'B 同步']);

  const adjacent = await create({ title: 'C 紧挨着', start: '2026-04-10T10:30:00+08:00', end: '2026-04-10T11:30:00+08:00' });
  assert.equal(adjacent.body.conflict, false, '相邻不算冲突');

  const allDay = await create({ title: 'D 全天', start: '2026-04-10', allDay: true });
  assert.equal(allDay.body.conflict, false, '全天不参与时间冲突');

  const rangeBody = (await range('?from=2026-04-10&to=2026-04-10')).body;
  const pairs = conflictsOf(rangeBody, b.body.event.id);
  assert.equal(pairs.length, 1);
  assert.equal(pairs[0].start, '2026-04-10T01:30:00.000Z');
  assert.equal(pairs[0].end, '2026-04-10T02:00:00.000Z');

  const weekly = await create({ title: 'E 每周会', start: '2026-04-10T15:00:00+08:00', end: '2026-04-10T16:00:00+08:00', repeat: 'FREQ=WEEKLY;COUNT=3' });
  const clash = await create({ title: 'F 冲突', start: '2026-04-17T15:30:00+08:00', end: '2026-04-17T16:30:00+08:00' });
  assert.equal(clash.body.conflict, true, '第二周发生与 F 重叠');
  assert.ok(clash.body.conflicts.some((pair) => pair.a === weekly.body.event.id || pair.b === weekly.body.event.id));
});

// ============ 提醒 ============

test('提醒①：range 给出多条提醒的 fireAt（start - N 分钟），重复日程每次发生各自计时', async () => {
  const event = await create({ title: '提醒会', start: '2026-05-20T09:00:00+08:00', reminders: [10, 60] });
  const body = (await range('?from=2026-05-20&to=2026-05-20')).body;
  const fires = (body.reminders || []).filter((item) => item.eventId === event.body.event.id);
  assert.deepEqual(fires.map((item) => item.fireAt), ['2026-05-20T00:00:00.000Z', '2026-05-20T00:50:00.000Z'].sort());
  assert.deepEqual(fires.map((item) => item.minutesBefore).sort((x, y) => x - y), [10, 60]);
  assert.equal(fires.find((item) => item.minutesBefore === 60).fireAt, '2026-05-20T00:00:00.000Z', '09:00 - 60m = 08:00 +08:00');
  assert.equal(fires.find((item) => item.minutesBefore === 10).fireAt, '2026-05-20T00:50:00.000Z');

  const recurring = await create({ title: '每日提醒', start: '2026-05-25T09:00:00+08:00', reminders: [0], repeat: 'FREQ=DAILY;COUNT=3' });
  const rbody = (await range('?from=2026-05-25&to=2026-05-27')).body;
  const rfires = (rbody.reminders || []).filter((item) => item.eventId === recurring.body.event.id);
  assert.equal(rfires.length, 3, '每次发生各一条准点提醒');
  assert.deepEqual(rfires.map((item) => item.occurrenceStart), [
    '2026-05-25T01:00:00.000Z', '2026-05-26T01:00:00.000Z', '2026-05-27T01:00:00.000Z',
  ]);
  assert.deepEqual(rfires.map((item) => item.fireAt), rfires.map((item) => item.occurrenceStart), 'minute 0 = 准点');

  const empty = reminderFireTimes([{ eventId: 'x', title: 'x', startMs: Date.parse('2026-05-20T09:00:00+08:00'), reminders: [] }], { fromMs: 0, toMs: Date.parse('2026-05-21T00:00:00+08:00') });
  assert.deepEqual(empty, []);
});

test('提醒②：触发窗口（含 tolerance 边界/去重/多提醒/未到点不触发）', () => {
  const startMs = Date.parse('2026-06-01T09:00:00+08:00');
  const occurrences = [{ eventId: 'cal-a', title: '晨会', startMs, reminders: [10, 30] }];
  const tenBefore = startMs - 10 * 60e3;
  const thirtyBefore = startMs - 30 * 60e3;

  assert.deepEqual(dueReminders(occurrences, { nowMs: tenBefore - 1, toleranceMs: 90e3 }), [], '还没到点');
  const hit = dueReminders(occurrences, { nowMs: tenBefore, toleranceMs: 90e3 });
  assert.equal(hit.length, 1);
  assert.equal(hit[0].minutesBefore, 10);
  assert.equal(hit[0].fireAt, iso(tenBefore));
  assert.equal(hit[0].title, '晨会');

  assert.equal(dueReminders(occurrences, { nowMs: tenBefore + 91e3, toleranceMs: 90e3 }).length, 0, '超出 tolerance 不补发');
  assert.equal(dueReminders(occurrences, { nowMs: tenBefore + 89e3, toleranceMs: 90e3 }).length, 1, '窗口内（tolerance 内）仍触发');
  assert.equal(dueReminders(occurrences, { nowMs: tenBefore + 90e3, toleranceMs: 90e3 }).length, 0, '窗口是半开区间 (now-tol, now]');

  const fired = new Set();
  assert.equal(dueReminders(occurrences, { nowMs: tenBefore + 1000, toleranceMs: 90e3, fired }).length, 1);
  assert.equal(dueReminders(occurrences, { nowMs: tenBefore + 1000, toleranceMs: 90e3, fired }).length, 0, '同一条只触发一次');
  assert.equal(dueReminders(occurrences, { nowMs: thirtyBefore + 1000, toleranceMs: 90e3 }).length, 1, '第二条提醒独立触发');
});

// ============ 开关 ============

test('开关：TOMORROW_CALENDAR_EVENTS 默认开、=0 时 CRUD/range 全部 404 feature_disabled，恢复后可用', async () => {
  assert.equal(app.calendarEventsEnabled({}), true, '未设置 = 开');
  assert.equal(app.calendarEventsEnabled({ TOMORROW_CALENDAR_EVENTS: '1' }), true);
  assert.equal(app.calendarEventsEnabled({ TOMORROW_CALENDAR_EVENTS: '0' }), false);

  process.env.TOMORROW_CALENDAR_EVENTS = '0';
  try {
    const get = await range('?from=2026-12-01&to=2026-12-02');
    assert.equal(get.status, 404);
    assert.equal(get.body.code, 'demo.feature_disabled');
    const post = await create({ title: '关掉时', start: '2026-12-01T09:00:00+08:00' });
    assert.equal(post.status, 404);
    assert.equal(post.body.code, 'demo.feature_disabled');
    assert.equal((await list()).status, 404);
  } finally {
    process.env.TOMORROW_CALENDAR_EVENTS = '1';
  }
  assert.equal((await range('?from=2026-12-01&to=2026-12-02')).status, 200, '恢复开关后可用');
});
