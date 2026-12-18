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
const { ensureSqlite } = await import(pathToFileURL(path.join(ROOT, 'server', 'store', 'sqlite.js')).href);
const rawEventRow = (id) => ensureSqlite().prepare('SELECT id, title, start_at, end_at, all_day, repeat_rule, reminders_json, time_zone, version FROM tomorrow_schedule_events WHERE id = ?').get(String(id));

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
const removeRaw = async (id, query = '') => call(await eventRoute.DELETE(mk('DELETE', '/api/tomorrow/events/' + id + query), pEvent(id)));
const remove = async (id, expectedVersion) => removeRaw(id, expectedVersion === undefined ? '' : '?expectedVersion=' + encodeURIComponent(String(expectedVersion)));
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
  assert.equal(created.body.event.version, 1, '新建 version=1');
  const renamed = await patch(id, { expectedVersion: created.body.event.version, title: '新标题', start: '2026-12-15T14:00:00+08:00', end: '2026-12-15T15:00:00+08:00', repeat: 'FREQ=DAILY;COUNT=2', reminders: [30] });
  assert.equal(renamed.status, 200);
  assert.equal(renamed.body.changed, true);
  assert.equal(renamed.body.event.version, 2, '成功 PATCH 后 version +1');
  assert.equal(renamed.body.event.title, '新标题');
  assert.equal(renamed.body.event.start, '2026-12-15T06:00:00.000Z');
  assert.equal(renamed.body.event.repeat, 'FREQ=DAILY;COUNT=2');
  assert.deepEqual(renamed.body.event.reminders, [30]);

  const cleared = await patch(id, { expectedVersion: renamed.body.event.version, repeat: null, location: '家' });
  assert.equal(cleared.status, 200);
  assert.equal(cleared.body.event.version, 3, '连续更新用上一次返回的 version');
  assert.equal(cleared.body.event.repeat, null);
  assert.equal(cleared.body.event.recurring, false);
  assert.equal(cleared.body.event.location, '家');

  // 只有 expectedVersion、没有要改的字段：仍是 400「没有要更新的字段」，且不推进版本。
  const emptyPatch = await patch(id, { expectedVersion: cleared.body.event.version });
  assert.equal(emptyPatch.status, 400);
  assert.equal(emptyPatch.body.code, 'demo.invalid_input');
  assert.match(emptyPatch.body.message, /没有要更新的字段/);
  // 只给 end 也要和现有 start 比（带合法版本 → 校验 400，不写、不推进版本）。
  const badRange = await patch(id, { expectedVersion: cleared.body.event.version, end: '2026-12-14T00:00:00+08:00' });
  assert.equal(badRange.status, 400, '只给 end 也要和现有 start 比');
  assert.equal(badRange.body.code, 'demo.invalid_input');
  // 合法版本但目标不存在 → 404（不因 CAS 校验泄露成 409/503）。
  const missing = await patch('cal-missing', { expectedVersion: 1, title: 'x' });
  assert.equal(missing.status, 404);
  assert.equal(missing.body.code, 'demo.not_found');
  const after = await one(id);
  assert.equal(after.body.event.version, 3, '400/404 均不写库、不推进 version');
  assert.equal(after.body.event.title, '新标题');
});

test('CRUD④：DELETE 软删（GET 404 / 列表消失 / 重复删 404），不物理删行', async () => {
  const created = await create({ title: '删我', start: '2026-12-16T09:00:00+08:00' });
  const id = created.body.event.id;
  assert.equal(created.body.event.version, 1);
  const removed = await remove(id, created.body.event.version);
  assert.equal(removed.status, 200);
  assert.equal(removed.body.object, 'event-delete');
  assert.equal(removed.body.removed, true);
  assert.equal(removed.body.id, id);
  assert.equal(removed.body.version, 2, '正确 DELETE 后 version +1');
  assert.equal((await one(id)).status, 404);
  const listed = await list();
  assert.ok(!listed.body.items.some((item) => item.id === id));
  assert.equal((await remove(id, removed.body.version)).status, 404, '已删后再删 404');
});

// ============ Phase 1.5B：旧写入口强制 expectedVersion CAS ============

test('CAS①：PATCH 缺失/非法 expectedVersion → 400 且不写；旧版本 → 409 version_conflict 且行/version 不变；正确 → 200 且 version+1', async () => {
  const created = await create({
    title: 'CAS 原题', start: '2026-12-18T09:00:00+08:00', end: '2026-12-18T10:00:00+08:00', reminders: [10], location: '原地点',
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const id = created.body.event.id;
  assert.equal(created.body.event.version, 1);

  const unchanged = async (label) => {
    const got = await one(id);
    assert.equal(got.status, 200, label + '：事件应仍可读');
    assert.equal(got.body.event.version, 1, label + '：version 不得变化');
    assert.equal(got.body.event.title, 'CAS 原题', label + '：title 不得被写');
    assert.equal(got.body.event.location, '原地点', label + '：location 不得被写');
    assert.deepEqual(got.body.event.reminders, [10], label + '：reminders 不得被写');
  };

  // 缺失 expectedVersion → 400 明确错误（envelope 与既有 400 一致），不落库。
  let r = await patch(id, { title: '无版本覆盖' });
  assert.equal(r.status, 400, '缺 expectedVersion 应 400：' + JSON.stringify(r.body));
  assert.equal(r.body.object, 'error');
  assert.equal(r.body.code, 'demo.invalid_input');
  assert.match(r.body.message, /expectedVersion/);
  await unchanged('缺 expectedVersion');

  // 非法 expectedVersion（0 / 负数 / 浮点 / 字符串 / null / 布尔 / 数组 / 对象 / 超大数）→ 400，不写。
  for (const bad of [0, -1, 1.5, '1', 'abc', null, true, [1], { v: 1 }, 1e100]) {
    r = await patch(id, { title: '非法版本覆盖', expectedVersion: bad });
    assert.equal(r.status, 400, '非法 expectedVersion 应 400：' + JSON.stringify(bad) + ' → ' + JSON.stringify(r.body));
    assert.equal(r.body.object, 'error');
    assert.equal(r.body.code, 'demo.invalid_input');
    assert.match(r.body.message, /expectedVersion/);
  }
  await unchanged('非法 expectedVersion');

  // 正确版本：v1 → v2，返回 version 已递增。
  const ok = await patch(id, { title: '第一改', expectedVersion: 1 });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.object, 'event');
  assert.equal(ok.body.changed, true);
  assert.equal(ok.body.event.title, '第一改');
  assert.equal(ok.body.event.version, 2, '正确 PATCH 后事件返回 version 已递增');

  // 旧版本 v1 再写：409 version_conflict（不是 503），不覆盖 v2，行/version 均不变。
  const stale = await patch(id, { title: '旧版本覆盖', location: '旧版本地点', expectedVersion: 1 });
  assert.equal(stale.status, 409, '旧版本必须 409：' + JSON.stringify(stale.body));
  assert.equal(stale.body.object, 'error');
  assert.equal(stale.body.code, 'version_conflict');
  assert.equal(stale.body.currentVersion, 2);
  assert.match(stale.body.message, /日程已被别处修改，请刷新后再试/);
  const afterStale = await one(id);
  assert.equal(afterStale.status, 200);
  assert.equal(afterStale.body.event.version, 2, '冲突后 version 不变');
  assert.equal(afterStale.body.event.title, '第一改', '冲突不覆盖新标题');
  assert.equal(afterStale.body.event.location, '原地点', '冲突不覆盖其他字段');
  assert.deepEqual(afterStale.body.event.reminders, [10]);

  // 带最新版本 v2 继续改：200，v2 → v3。
  const ok2 = await patch(id, { reminders: [5, 30], location: '新地点', expectedVersion: 2 });
  assert.equal(ok2.status, 200, JSON.stringify(ok2.body));
  assert.equal(ok2.body.event.version, 3);
  assert.deepEqual(ok2.body.event.reminders, [5, 30]);
  assert.equal(ok2.body.event.location, '新地点');
  assert.equal(ok2.body.event.title, '第一改');

  // 旧版本 v2 此时也冲突（version=3），version 仍不变。
  const stale2 = await patch(id, { title: '更旧覆盖', expectedVersion: 2 });
  assert.equal(stale2.status, 409);
  assert.equal(stale2.body.code, 'version_conflict');
  assert.equal(stale2.body.currentVersion, 3);
  const final = await one(id);
  assert.equal(final.body.event.version, 3);
  assert.equal(final.body.event.title, '第一改');
  assert.equal(final.body.event.location, '新地点');
});

test('CAS②：DELETE 从 query 读取 expectedVersion——缺失/非法 400 不删；旧版本 409 不删；正确版本 200 且 version+1；重复删 404', async () => {
  const created = await create({ title: 'CAS 待删', start: '2026-12-19T09:00:00+08:00', reminders: [5] });
  const id = created.body.event.id;
  assert.equal(created.body.event.version, 1);

  // 缺失 query → 400 明确错误，不删（事件仍可读/仍在列表）。
  let r = await removeRaw(id, '');
  assert.equal(r.status, 400, 'DELETE 缺 expectedVersion 应 400：' + JSON.stringify(r.body));
  assert.equal(r.body.object, 'error');
  assert.equal(r.body.code, 'demo.invalid_input');
  assert.match(r.body.message, /expectedVersion/);
  // 非法 query：0 / 负数 / 小数 / 非数字 / 空值 / 前导零 / 前后空格 / 科学计数 / 超出安全整数 → 400，不删。
  for (const bad of ['0', '-1', '1.5', 'abc', '', '01', ' 1', '1e2', '9007199254740993', '2abc']) {
    r = await removeRaw(id, '?expectedVersion=' + encodeURIComponent(bad));
    assert.equal(r.status, 400, '非法 DELETE expectedVersion 应 400：' + JSON.stringify(bad) + ' → ' + JSON.stringify(r.body));
    assert.equal(r.body.object, 'error');
    assert.equal(r.body.code, 'demo.invalid_input');
    assert.match(r.body.message, /expectedVersion/);
  }
  let got = await one(id);
  assert.equal(got.status, 200, '400 后事件仍存在');
  assert.equal(got.body.event.version, 1, '400 后 version 不变');

  // 正常推进到 v2；再用旧版本 v1 删除 → 409，事件仍在、version 仍为 2。
  const p = await patch(id, { title: '已更新', expectedVersion: 1 });
  assert.equal(p.status, 200, JSON.stringify(p.body));
  assert.equal(p.body.event.version, 2);
  r = await remove(id, 1);
  assert.equal(r.status, 409, '旧版本 DELETE 必须 409：' + JSON.stringify(r.body));
  assert.equal(r.body.object, 'error');
  assert.equal(r.body.code, 'version_conflict');
  assert.equal(r.body.currentVersion, 2);
  assert.match(r.body.message, /日程已被别处修改，请刷新后再试/);
  got = await one(id);
  assert.equal(got.status, 200, '409 后事件不得被删');
  assert.equal(got.body.event.version, 2, '409 后 version 不变');
  assert.equal(got.body.event.title, '已更新');
  assert.ok((await list()).body.items.some((item) => item.id === id), '409 后仍在列表');

  // 带当前版本 v2 删除 → 200 removed，version +1；之后 GET/列表消失，重复删 404（不是 503）。
  r = await remove(id, 2);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.object, 'event-delete');
  assert.equal(r.body.removed, true);
  assert.equal(r.body.id, id);
  assert.equal(r.body.version, 3, '正确 DELETE 后 version +1');
  assert.equal((await one(id)).status, 404);
  assert.ok(!(await list()).body.items.some((item) => item.id === id), '删除后列表消失');
  r = await remove(id, 3);
  assert.equal(r.status, 404, '再次删除返回 404');
  assert.equal(r.body.code, 'demo.not_found');

  // 缺失/非法版本优先于存在性：不存在的 id 缺版本也是 400（不猜版本、不静默放行）。
  r = await removeRaw('cal-missing', '');
  assert.equal(r.status, 400);
  assert.equal(r.body.code, 'demo.invalid_input');
});

test('occurrenceView version 加性：range 每条发生带所属事件 version；更新后随版本递增，其余字段保持', async () => {
  const created = await create({
    title: '版本发生', start: '2026-06-10T09:00:00+08:00', end: '2026-06-10T10:00:00+08:00',
    repeat: 'FREQ=DAILY;COUNT=2', location: 'A 室', reminders: [15],
  });
  const id = created.body.event.id;
  assert.equal(created.body.event.version, 1);

  let body = (await range('?from=2026-06-10&to=2026-06-11')).body;
  let items = eventsOf(body, id);
  assert.equal(items.length, 2, '两次发生');
  for (const item of items) {
    assert.equal(item.version, 1, 'range 发生带所属事件 version');
    assert.equal(item.eventId, id);
    assert.equal(item.title, '版本发生');
    assert.equal(item.location, 'A 室');
    assert.equal(item.recurring, true);
    assert.equal(item.repeat, 'FREQ=DAILY;COUNT=2');
    assert.deepEqual(item.reminders, [15]);
    assert.equal(item.allDay, false);
    assert.match(item.id, /^cal-.+@/);
    assert.ok(Number.isFinite(Date.parse(item.start)));
    assert.ok(Number.isFinite(Date.parse(item.end)));
    assert.match(item.dayKey, /^2026-06-1[01]$/);
  }

  // 更新一次（v1 → v2）：所有发生都带新 version；旧版本删除被拒（409）。
  const p = await patch(id, { title: '版本发生·改', expectedVersion: 1 });
  assert.equal(p.status, 200, JSON.stringify(p.body));
  assert.equal(p.body.event.version, 2);
  body = (await range('?from=2026-06-10&to=2026-06-11')).body;
  items = eventsOf(body, id);
  assert.equal(items.length, 2);
  for (const item of items) {
    assert.equal(item.version, 2, '更新后 range 的 version 随事件递增');
    assert.equal(item.title, '版本发生·改');
  }
  const staleDelete = await remove(id, 1);
  assert.equal(staleDelete.status, 409, '用 range 旧 version 删除被拒');
  assert.equal(staleDelete.body.code, 'version_conflict');
  const currentDelete = await remove(id, items[0].version);
  assert.equal(currentDelete.status, 200, '用 range 当前 version 删除成功');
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

// ============ Phase 1.5B：时区持久化（migration 061 + scheduleEvents/HTTP） ============

test('时区持久化①：POST 缺省 timeZone → Asia/Shanghai；显式 NY（纯日期全天真解析 / naive 定时）按 NY 落库；GET/list/range 带 timeZone；非法时区 400', async () => {
  const TZ_SH = 'Asia/Shanghai';
  const TZ_NY = 'America/New_York';
  // 缺省 timeZone → 默认上海，显式落库 time_zone。
  const def = await create({ title: '默认时区 HTTP', start: '2027-04-01T09:00:00+08:00' });
  assert.equal(def.status, 201, JSON.stringify(def.body));
  assert.equal(def.body.event.timeZone, TZ_SH);
  assert.equal(def.body.event.start, '2027-04-01T01:00:00.000Z');
  assert.equal(rawEventRow(def.body.event.id).time_zone, TZ_SH);
  // 空串/null timeZone 视为缺省（input 宽松；PATCH 显式 null/空串则 400）。
  for (const [tag, tz] of [['empty', ''], ['null', null]]) {
    const r = await create({ title: '空时区 HTTP ' + tag, start: '2027-04-01T10:00:00+08:00', timeZone: tz });
    assert.equal(r.status, 201, tag + ': ' + JSON.stringify(r.body));
    assert.equal(r.body.event.timeZone, TZ_SH, tag);
    assert.equal(rawEventRow(r.body.event.id).time_zone, TZ_SH, tag);
  }

  // 显式 NY 全天：纯日期 '2027-04-01' 按 NY 当地 00:00（EDT，UTC-4）= 04:00Z；time_zone 落 NY。
  const nyAllDay = await create({ title: 'NY 全天 HTTP', start: '2027-04-01', allDay: true, reminders: [0], timeZone: TZ_NY });
  assert.equal(nyAllDay.status, 201, JSON.stringify(nyAllDay.body));
  assert.equal(nyAllDay.body.event.timeZone, TZ_NY);
  assert.equal(nyAllDay.body.event.start, '2027-04-01T04:00:00.000Z');
  assert.equal(nyAllDay.body.event.allDay, true);
  assert.deepEqual(nyAllDay.body.event.reminders, [0]);
  assert.equal(rawEventRow(nyAllDay.body.event.id).time_zone, TZ_NY);
  const nyAllDayId = nyAllDay.body.event.id;

  // 显式 NY naive 定时：09:00 EDT → 13:00Z；10:30 → 14:30Z。
  const nyTimed = await create({ title: 'NY 会议 HTTP', start: '2027-04-02T09:00', end: '2027-04-02T10:30', timeZone: TZ_NY });
  assert.equal(nyTimed.status, 201, JSON.stringify(nyTimed.body));
  assert.equal(nyTimed.body.event.timeZone, TZ_NY);
  assert.equal(nyTimed.body.event.start, '2027-04-02T13:00:00.000Z');
  assert.equal(nyTimed.body.event.end, '2027-04-02T14:30:00.000Z');
  assert.equal(rawEventRow(nyTimed.body.event.id).time_zone, TZ_NY);

  // 显式 NY + allDay 但非当地 00:00（09:00）→ 400，不落库。
  const badAllDay = await create({ title: 'NY 坏全天 HTTP', start: '2027-04-01T09:00', allDay: true, timeZone: TZ_NY });
  assert.equal(badAllDay.status, 400, JSON.stringify(badAllDay.body));
  assert.match(String(badAllDay.body.message), /全天|timeZone/);
  assert.equal((await list()).body.items.some((item) => item.title === 'NY 坏全天 HTTP'), false, '非法全天不落库');

  // 非法 timeZone → 400（不落库）。
  const beforeCount = (await list()).body.total;
  for (const tz of ['Mars/Olympus', 'Not/AZone', 123, {}, true, ['America/New_York']]) {
    const r = await create({ title: '坏时区 HTTP', start: '2027-04-01T09:00:00+08:00', timeZone: tz });
    assert.equal(r.status, 400, JSON.stringify(tz) + ' → ' + JSON.stringify(r.body));
    assert.equal(r.body.code, 'demo.invalid_input');
    assert.match(String(r.body.message), /timeZone/);
  }
  assert.equal((await list()).body.total, beforeCount, '非法时区不得写入');

  // 读取：GET 单条 / list / range 发生视图都带 timeZone（旧/默认事件上海，NY 事件 NY）。
  const got = await one(nyAllDayId);
  assert.equal(got.status, 200);
  assert.equal(got.body.event.timeZone, TZ_NY);
  const listed = await list();
  assert.equal(listed.body.items.find((item) => item.id === nyAllDayId).timeZone, TZ_NY);
  assert.equal(listed.body.items.find((item) => item.id === def.body.event.id).timeZone, TZ_SH);
  const rangeBody = (await range('?from=2027-04-01&to=2027-04-02')).body;
  const nyOcc = eventsOf(rangeBody, nyAllDayId);
  assert.equal(nyOcc.length, 1, 'NY 全天发生在 2027-04-01 上海区间内');
  assert.equal(nyOcc[0].timeZone, TZ_NY, 'range occurrenceView 加性带 timeZone');
  assert.equal(nyOcc[0].start, '2027-04-01T04:00:00.000Z');
  const defOcc = eventsOf(rangeBody, def.body.event.id);
  assert.equal(defOcc.length, 1);
  assert.equal(defOcc[0].timeZone, TZ_SH);
});

test('时区持久化②：PATCH 不传 timeZone 不改（NY 保留）；显式同一时区允许；显式不同时区 + 未触及 start/allDay → 400 且不改；+ start/allDay → 按新时区解析/校验并落库；allDay 不一致 400；CAS/非法时区', async () => {
  const TZ_SH = 'Asia/Shanghai';
  const TZ_NY = 'America/New_York';
  const base = await create({ title: 'NY PATCH 基础', start: '2027-04-02T09:00', end: '2027-04-02T10:30', reminders: [30], timeZone: TZ_NY });
  assert.equal(base.status, 201, JSON.stringify(base.body));
  const id = base.body.event.id;
  assert.equal(base.body.event.timeZone, TZ_NY);
  assert.equal(base.body.event.start, '2027-04-02T13:00:00.000Z');
  assert.equal(base.body.event.end, '2027-04-02T14:30:00.000Z');
  assert.equal(rawEventRow(id).time_zone, TZ_NY);

  // 不传 timeZone 只改 reminders → 保留 NY，不落成上海。
  const remOnly = await patch(id, { expectedVersion: 1, reminders: [15] });
  assert.equal(remOnly.status, 200, JSON.stringify(remOnly.body));
  assert.equal(remOnly.body.event.timeZone, TZ_NY);
  assert.deepEqual(remOnly.body.event.reminders, [15]);
  assert.equal(remOnly.body.event.version, 2);
  assert.equal(rawEventRow(id).time_zone, TZ_NY);
  // 不传 timeZone 只改 title → 保留 NY。
  const titleOnly = await patch(id, { expectedVersion: 2, title: 'NY PATCH 改名' });
  assert.equal(titleOnly.status, 200, JSON.stringify(titleOnly.body));
  assert.equal(titleOnly.body.event.timeZone, TZ_NY);
  assert.equal(rawEventRow(id).time_zone, TZ_NY);
  // 显式同一时区（NY）+ 只改 title → 允许（非换时区）。
  const sameTz = await patch(id, { expectedVersion: 3, timeZone: TZ_NY, title: 'NY PATCH 同时区' });
  assert.equal(sameTz.status, 200, JSON.stringify(sameTz.body));
  assert.equal(sameTz.body.event.timeZone, TZ_NY);
  assert.equal(sameTz.body.event.title, 'NY PATCH 同时区');
  assert.equal(sameTz.body.event.version, 4);
  assert.equal(rawEventRow(id).time_zone, TZ_NY);

  // 显式不同时区 + 未触及 start/allDay（title / reminders / end）→ 400，不改数据/版本/时区。
  const snapshot = rawEventRow(id);
  for (const [tag, body] of [
    ['title', { timeZone: TZ_SH, title: '不应改' }],
    ['reminders', { timeZone: TZ_SH, reminders: [5] }],
    ['end', { timeZone: TZ_SH, end: '2027-04-02T11:00:00+08:00' }],
  ]) {
    const r = await patch(id, { expectedVersion: 4, ...body });
    assert.equal(r.status, 400, tag + ': ' + JSON.stringify(r.body));
    assert.equal(r.body.code, 'demo.invalid_input');
    assert.match(String(r.body.message), /时区/);
    assert.deepEqual(rawEventRow(id), snapshot, '拒绝换时区不得改行: ' + tag);
  }

  // 显式不同时区 + start/end → 按新时区上海解析（09:00 → 01:00Z）并落库，version+1。
  const switched = await patch(id, { expectedVersion: 4, timeZone: TZ_SH, start: '2027-04-02T09:00', end: '2027-04-02T10:30' });
  assert.equal(switched.status, 200, JSON.stringify(switched.body));
  assert.equal(switched.body.event.timeZone, TZ_SH);
  assert.equal(switched.body.event.start, '2027-04-02T01:00:00.000Z');
  assert.equal(switched.body.event.end, '2027-04-02T02:30:00.000Z');
  assert.equal(switched.body.event.version, 5);
  assert.equal(rawEventRow(id).time_zone, TZ_SH);

  // 显式同时区 SH + start/allDay（纯日期按 SH → 前一日 16:00Z）+ 清空提醒 → 允许。
  const shAllDay = await patch(id, { expectedVersion: 5, timeZone: TZ_SH, start: '2027-04-03', end: null, allDay: true, reminders: [] });
  assert.equal(shAllDay.status, 200, JSON.stringify(shAllDay.body));
  assert.equal(shAllDay.body.event.timeZone, TZ_SH);
  assert.equal(shAllDay.body.event.start, '2027-04-02T16:00:00.000Z');
  assert.equal(shAllDay.body.event.end, null);
  assert.equal(shAllDay.body.event.allDay, true);
  assert.deepEqual(shAllDay.body.event.reminders, []);
  assert.equal(shAllDay.body.event.version, 6);
  assert.equal(rawEventRow(id).time_zone, TZ_SH);

  // 换到 NY + 新 start/allDay：纯日期按 NY → 04:00Z（EDT）；最终 allDay 在 NY 是当地 00:00 → 允许落库。
  const nyAllDay = await patch(id, { expectedVersion: 6, timeZone: TZ_NY, start: '2027-04-03', allDay: true });
  assert.equal(nyAllDay.status, 200, JSON.stringify(nyAllDay.body));
  assert.equal(nyAllDay.body.event.timeZone, TZ_NY);
  assert.equal(nyAllDay.body.event.start, '2027-04-03T04:00:00.000Z');
  assert.equal(nyAllDay.body.event.allDay, true);
  assert.equal(nyAllDay.body.event.version, 7);
  assert.equal(rawEventRow(id).time_zone, TZ_NY);

  // task-59（B2）：current allDay 已是 true，再提交 {allDay:true} 不是真实语义变化 → 不允许借此换时区：
  // 400（更改时区必须提供 start 或实际改变 allDay；旧口径会进入校验报「全天…非 00:00」），不改数据。
  const badAllDay = await patch(id, { expectedVersion: 7, timeZone: TZ_SH, allDay: true });
  assert.equal(badAllDay.status, 400, JSON.stringify(badAllDay.body));
  assert.match(String(badAllDay.body.message), /时区|allDay/);
  assert.match(String(badAllDay.body.message), /更改时区/);
  assert.equal(rawEventRow(id).time_zone, TZ_NY);
  assert.equal(rawEventRow(id).version, 7);
  assert.equal(rawEventRow(id).start_at, '2027-04-03T04:00:00.000Z');

  // 显式同一时区 NY + 只改 reminders（allDay 允许 0 分钟）→ 允许并保留 NY。
  const nyZero = await patch(id, { expectedVersion: 7, timeZone: TZ_NY, reminders: [0] });
  assert.equal(nyZero.status, 200, JSON.stringify(nyZero.body));
  assert.equal(nyZero.body.event.timeZone, TZ_NY);
  assert.deepEqual(nyZero.body.event.reminders, [0]);
  assert.equal(nyZero.body.event.version, 8);
  assert.equal(rawEventRow(id).time_zone, TZ_NY);

  // 非法 timeZone（PATCH）：字符串非法 / null / 空串 / 数字 / 对象 → 400，不改数据。
  const snap2 = rawEventRow(id);
  for (const tz of ['Mars/Olympus', null, '', 123, {}, true]) {
    const r = await patch(id, { expectedVersion: 8, timeZone: tz, title: '不应改' });
    assert.equal(r.status, 400, JSON.stringify(tz) + ' → ' + JSON.stringify(r.body));
    assert.match(String(r.body.message), /timeZone/);
    assert.deepEqual(rawEventRow(id), snap2, '非法时区不改行: ' + JSON.stringify(tz));
  }
  // CAS 不被时区字段破坏：缺 expectedVersion → 400；陈旧 expectedVersion → 409 且不改时区；状态码/信封不变。
  const missingVer = await patch(id, { timeZone: TZ_SH, start: '2027-04-04', allDay: true });
  assert.equal(missingVer.status, 400, JSON.stringify(missingVer.body));
  assert.match(String(missingVer.body.message), /expectedVersion/);
  const stale = await patch(id, { expectedVersion: 1, timeZone: TZ_SH, start: '2027-04-04', allDay: true });
  assert.equal(stale.status, 409, JSON.stringify(stale.body));
  assert.equal(stale.body.code, 'version_conflict');
  assert.equal(stale.body.currentVersion, 8);
  assert.deepEqual(rawEventRow(id), snap2, '409 后行/时区/版本均不变');
});

test('时区持久化③：旧行（旧列默认/无 time_zone 值）GET 回落 Asia/Shanghai；不传 timeZone 更新保持上海；显式换时区按安全规则', async () => {
  const TZ_SH = 'Asia/Shanghai';
  const TZ_NY = 'America/New_York';
  const db = ensureSqlite();
  const at = '2026-12-17T04:00:00.000Z';
  // 模拟旧库旧行：只写旧列（不写 time_zone / version / provenance），由列默认值兜底。
  db.prepare(`INSERT INTO tomorrow_schedule_events (id, owner_id, title, start_at, end_at, all_day, location, repeat_rule, reminders_json, created_at, updated_at)
    VALUES (?, NULL, ?, ?, NULL, 0, NULL, NULL, '[]', ?, ?)`).run('cal-old-tz-row', '旧行默认时区 HTTP', '2027-04-05T01:00:00.000Z', at, at);
  const oldRaw = rawEventRow('cal-old-tz-row');
  assert.equal(oldRaw.time_zone, TZ_SH, '旧行升级后 time_zone 取列默认 Asia/Shanghai');
  assert.equal(oldRaw.version, 1);

  const got = await one('cal-old-tz-row');
  assert.equal(got.status, 200, JSON.stringify(got.body));
  assert.equal(got.body.event.timeZone, TZ_SH);
  assert.equal(got.body.event.version, 1);
  // 不传 timeZone 的 PATCH → 保持默认上海。
  const renamed = await patch('cal-old-tz-row', { expectedVersion: 1, title: '旧行默认时区 HTTP 改' });
  assert.equal(renamed.status, 200, JSON.stringify(renamed.body));
  assert.equal(renamed.body.event.timeZone, TZ_SH);
  assert.equal(renamed.body.event.version, 2);
  assert.equal(rawEventRow('cal-old-tz-row').time_zone, TZ_SH);
  // 显式换时区 + 未触及 start/allDay → 400，不改；+ start/end → 按 NY 解析并落库 NY。
  const refused = await patch('cal-old-tz-row', { expectedVersion: 2, timeZone: TZ_NY, title: '不应改' });
  assert.equal(refused.status, 400, JSON.stringify(refused.body));
  assert.match(String(refused.body.message), /时区/);
  assert.equal(rawEventRow('cal-old-tz-row').time_zone, TZ_SH);
  assert.equal(rawEventRow('cal-old-tz-row').version, 2);
  const switched = await patch('cal-old-tz-row', { expectedVersion: 2, timeZone: TZ_NY, start: '2027-04-05T09:00', end: '2027-04-05T10:00' });
  assert.equal(switched.status, 200, JSON.stringify(switched.body));
  assert.equal(switched.body.event.timeZone, TZ_NY);
  assert.equal(switched.body.event.start, '2027-04-05T13:00:00.000Z');
  assert.equal(rawEventRow('cal-old-tz-row').time_zone, TZ_NY);
  assert.equal(rawEventRow('cal-old-tz-row').version, 3);
});

test('时区持久化④（复审修复 task-58）：NY 事件不传 timeZone 的 PATCH 按当前 NY 解析/校验且不重写 time_zone；NY allDay 按 NY 午夜；默认上海旧宽松路径保持；显式时区/CAS 照旧', async () => {
  const TZ_SH = 'Asia/Shanghai';
  const TZ_NY = 'America/New_York';
  // NY 事件：09:00–10:30 EDT = 13:00Z–14:30Z。
  const base = await create({ title: 'NY 复审基础', start: '2027-04-02T09:00', end: '2027-04-02T10:30', timeZone: TZ_NY });
  assert.equal(base.status, 201, JSON.stringify(base.body));
  const id = base.body.event.id;
  assert.equal(base.body.event.timeZone, TZ_NY);
  assert.equal(base.body.event.start, '2027-04-02T13:00:00.000Z');
  assert.equal(base.body.event.end, '2027-04-02T14:30:00.000Z');
  // Lead 复现：不传 timeZone 改 naive start/end（08:00–10:30 EDT）→ 必须按 NY：12:00Z–14:30Z，绝不能是上海 00:00Z–02:30Z。
  const moved = await patch(id, { expectedVersion: 1, start: '2027-04-02T08:00', end: '2027-04-02T10:30' });
  assert.equal(moved.status, 200, JSON.stringify(moved.body));
  assert.equal(moved.body.event.start, '2027-04-02T12:00:00.000Z', 'NY 08:00 EDT = 12:00Z（不是上海 00:00Z）');
  assert.equal(moved.body.event.end, '2027-04-02T14:30:00.000Z');
  assert.equal(moved.body.event.timeZone, TZ_NY);
  assert.equal(moved.body.event.version, 2);
  assert.equal(rawEventRow(id).time_zone, TZ_NY, '未显式传 timeZone 不重写 time_zone 列（保持 NY）');
  // 不传 tz 只改 title → 成功、时段/时区不变。
  const titleOnly = await patch(id, { expectedVersion: 2, title: 'NY 复审改名' });
  assert.equal(titleOnly.status, 200, JSON.stringify(titleOnly.body));
  assert.equal(titleOnly.body.event.timeZone, TZ_NY);
  assert.equal(titleOnly.body.event.start, '2027-04-02T12:00:00.000Z');
  assert.equal(titleOnly.body.event.end, '2027-04-02T14:30:00.000Z');
  assert.equal(titleOnly.body.event.version, 3);
  assert.equal(rawEventRow(id).time_zone, TZ_NY);
  // 不传 tz 只改 reminders → 成功、time_zone 不变。
  const remOnly = await patch(id, { expectedVersion: 3, reminders: [15] });
  assert.equal(remOnly.status, 200, JSON.stringify(remOnly.body));
  assert.equal(remOnly.body.event.timeZone, TZ_NY);
  assert.deepEqual(remOnly.body.event.reminders, [15]);
  assert.equal(remOnly.body.event.start, '2027-04-02T12:00:00.000Z');
  assert.equal(remOnly.body.event.version, 4);
  assert.equal(rawEventRow(id).time_zone, TZ_NY);
  // CAS 不被修复破坏：陈旧版本 → 409 且不改数据（naive start 仍按 NY 解析后因版本冲突拒绝）。
  const snap = rawEventRow(id);
  const stale = await patch(id, { expectedVersion: 1, start: '2027-04-02T07:00', end: '2027-04-02T08:00' });
  assert.equal(stale.status, 409, JSON.stringify(stale.body));
  assert.equal(stale.body.code, 'version_conflict');
  assert.equal(stale.body.currentVersion, 4);
  assert.deepEqual(rawEventRow(id), snap, '409 后行/时区/版本均不变');
  // 缺 expectedVersion → 仍 400（先于时区/时间归一）。
  const missingVer = await patch(id, { start: '2027-04-02T07:00' });
  assert.equal(missingVer.status, 400, JSON.stringify(missingVer.body));
  assert.match(String(missingVer.body.message), /expectedVersion/);
  assert.deepEqual(rawEventRow(id), snap);
  // 显式换时区 + start（SH）：仍照旧按新时区解析并落库 → SH 09:00 = 01:00Z。
  const switched = await patch(id, { expectedVersion: 4, timeZone: TZ_SH, start: '2027-04-04T09:00', end: '2027-04-04T10:00' });
  assert.equal(switched.status, 200, JSON.stringify(switched.body));
  assert.equal(switched.body.event.timeZone, TZ_SH);
  assert.equal(switched.body.event.start, '2027-04-04T01:00:00.000Z');
  assert.equal(switched.body.event.version, 5);
  assert.equal(rawEventRow(id).time_zone, TZ_SH);

  // NY 全天：纯日期按 NY 当地 00:00（04:00Z，EDT）。
  const nyAllDay = await create({ title: 'NY 复审全天', start: '2027-04-03', allDay: true, reminders: [0], timeZone: TZ_NY });
  assert.equal(nyAllDay.status, 201, JSON.stringify(nyAllDay.body));
  const dayId = nyAllDay.body.event.id;
  assert.equal(nyAllDay.body.event.start, '2027-04-03T04:00:00.000Z');
  assert.equal(nyAllDay.body.event.timeZone, TZ_NY);
  // 不传 tz 改纯日期 start + allDay → 按 NY 午夜 2027-04-04T04:00Z（绝不能是上海 04-03T16:00Z = NY 12:00）；不重写时区。
  const dayMoved = await patch(dayId, { expectedVersion: 1, start: '2027-04-04', allDay: true });
  assert.equal(dayMoved.status, 200, JSON.stringify(dayMoved.body));
  assert.equal(dayMoved.body.event.start, '2027-04-04T04:00:00.000Z', 'NY 04-04 00:00 EDT = 04:00Z');
  assert.equal(dayMoved.body.event.allDay, true);
  assert.equal(dayMoved.body.event.timeZone, TZ_NY);
  assert.equal(dayMoved.body.event.version, 2);
  assert.equal(rawEventRow(dayId).time_zone, TZ_NY);
  // 不传 tz 改非午夜 naive start + allDay → 400（最终 allDay 在 NY 非 00:00）；不改数据。
  const daySnap = rawEventRow(dayId);
  const badDay = await patch(dayId, { expectedVersion: 2, start: '2027-04-04T09:00', allDay: true });
  assert.equal(badDay.status, 400, JSON.stringify(badDay.body));
  assert.match(String(badDay.body.message), /全天/);
  assert.deepEqual(rawEventRow(dayId), daySnap);
  // 不传 tz 改 title → 仍 NY allDay 成功。
  const dayTitle = await patch(dayId, { expectedVersion: 2, title: 'NY 复审全天改名' });
  assert.equal(dayTitle.status, 200, JSON.stringify(dayTitle.body));
  assert.equal(dayTitle.body.event.timeZone, TZ_NY);
  assert.equal(dayTitle.body.event.allDay, true);
  assert.equal(dayTitle.body.event.start, '2027-04-04T04:00:00.000Z');
  assert.equal(rawEventRow(dayId).time_zone, TZ_NY);
  // NY 定时事件不传 tz 仅 allDay:true：最终 start 非 NY 午夜 → 400（不再跳过 allDay 校验）。
  const nyTimed = await create({ title: 'NY 非零点', start: '2027-04-02T10:00', allDay: false, timeZone: TZ_NY });
  assert.equal(nyTimed.status, 201, JSON.stringify(nyTimed.body));
  assert.equal(nyTimed.body.event.start, '2027-04-02T14:00:00.000Z');
  const timedId = nyTimed.body.event.id;
  const badTimedDay = await patch(timedId, { expectedVersion: 1, allDay: true });
  assert.equal(badTimedDay.status, 400, JSON.stringify(badTimedDay.body));
  assert.match(String(badTimedDay.body.message), /全天/);
  assert.equal(rawEventRow(timedId).all_day, 0);
  assert.equal(rawEventRow(timedId).version, 1);
  assert.equal(rawEventRow(timedId).time_zone, TZ_NY);
  // NY 定时事件恰好纽约午夜 start（00:00 EDT = 04:00Z）不传 tz 仅 allDay:true → 最终态校验通过。
  const nyMidnight = await create({ title: 'NY 零点定时', start: '2027-04-05T00:00', allDay: false, timeZone: TZ_NY });
  assert.equal(nyMidnight.status, 201, JSON.stringify(nyMidnight.body));
  assert.equal(nyMidnight.body.event.start, '2027-04-05T04:00:00.000Z');
  const midId = nyMidnight.body.event.id;
  const toDay = await patch(midId, { expectedVersion: 1, allDay: true });
  assert.equal(toDay.status, 200, JSON.stringify(toDay.body));
  assert.equal(toDay.body.event.allDay, true);
  assert.equal(toDay.body.event.timeZone, TZ_NY);
  assert.equal(toDay.body.event.start, '2027-04-05T04:00:00.000Z');
  assert.equal(rawEventRow(midId).time_zone, TZ_NY);

  // 默认上海旧宽松路径零回归：不传 tz → naive 08:00 按上海 = 00:00Z；allDay 非午夜不额外拦截（旧行为）。
  const sh = await create({ title: 'SH 旧宽松', start: '2027-04-02T09:00', end: '2027-04-02T10:30' });
  assert.equal(sh.status, 201, JSON.stringify(sh.body));
  const shId = sh.body.event.id;
  assert.equal(sh.body.event.timeZone, TZ_SH);
  const shMoved = await patch(shId, { expectedVersion: 1, start: '2027-04-02T08:00', end: '2027-04-02T10:30' });
  assert.equal(shMoved.status, 200, JSON.stringify(shMoved.body));
  assert.equal(shMoved.body.event.start, '2027-04-02T00:00:00.000Z', '默认上海：08:00+08 = 00:00Z（旧口径）');
  assert.equal(shMoved.body.event.timeZone, TZ_SH);
  assert.equal(shMoved.body.event.version, 2);
  const shLenientAllDay = await patch(shId, { expectedVersion: 2, start: '2027-04-02T09:00', allDay: true });
  assert.equal(shLenientAllDay.status, 200, JSON.stringify(shLenientAllDay.body), '默认上海旧路径不新增全天午夜拦截');
  assert.equal(shLenientAllDay.body.event.allDay, true);
  assert.equal(shLenientAllDay.body.event.start, '2027-04-02T01:00:00.000Z');
  assert.equal(shLenientAllDay.body.event.timeZone, TZ_SH);
  assert.equal(rawEventRow(shId).time_zone, TZ_SH);
});

test('时区持久化⑤（task-59）：换时区 no-op {allDay:false} 拒绝（必须 allDay 真变化或带 start）；非默认时区禁止 repeat（create/update/旧脏数据冻结）；上海 repeat 正常', async () => {
  const TZ_SH = 'Asia/Shanghai';
  const TZ_NY = 'America/New_York';

  // —— B2：SH 定时事件（current allDay=false）+ 不同时区 + {allDay:false} 无 start → 400 零写 ——
  const sh = await create({ title: 'B2 SH HTTP 定时', start: '2027-04-02T09:00', end: '2027-04-02T10:30' });
  assert.equal(sh.status, 201, JSON.stringify(sh.body));
  const shId = sh.body.event.id;
  const shSnap = rawEventRow(shId);
  for (const [tag, body] of [
    ['noop', { timeZone: TZ_NY, allDay: false }],
    ['noop-title', { timeZone: TZ_NY, allDay: false, title: '不应改' }],
  ]) {
    const r = await patch(shId, { expectedVersion: 1, ...body });
    assert.equal(r.status, 400, tag + ': ' + JSON.stringify(r.body));
    assert.match(String(r.body.message), /更改时区|allDay/);
    assert.deepEqual(rawEventRow(shId), shSnap, 'no-op allDay:false 不得换时区: ' + tag);
  }
  // allDay 真改变（false→true）+ 不同时区 → 放行进入校验；最终 start 非 NY 当地 00:00 → 400 全天，零写。
  const toAllDayBad = await patch(shId, { expectedVersion: 1, timeZone: TZ_NY, allDay: true });
  assert.equal(toAllDayBad.status, 400, JSON.stringify(toAllDayBad.body));
  assert.match(String(toAllDayBad.body.message), /全天/);
  assert.deepEqual(rawEventRow(shId), shSnap);
  // 显式换区 + start（同时给 allDay:false）→ 仍成功；NY 09:00–10:30 → 13:00Z–14:30Z，时间落库 NY。
  const switched = await patch(shId, { expectedVersion: 1, timeZone: TZ_NY, start: '2027-04-02T09:00', end: '2027-04-02T10:30' });
  assert.equal(switched.status, 200, JSON.stringify(switched.body));
  assert.equal(switched.body.event.timeZone, TZ_NY);
  assert.equal(switched.body.event.start, '2027-04-02T13:00:00.000Z');
  assert.equal(switched.body.event.end, '2027-04-02T14:30:00.000Z');
  assert.equal(switched.body.event.version, 2);
  assert.equal(rawEventRow(shId).time_zone, TZ_NY);

  // NY 定时事件（current allDay=false）：{allDay:false} 换 SH → 同样 400 零写。
  const nyTimed = await create({ title: 'B2 NY HTTP 定时', start: '2027-04-02T09:00', reminders: [30], timeZone: TZ_NY });
  assert.equal(nyTimed.status, 201, JSON.stringify(nyTimed.body));
  const nyTimedId = nyTimed.body.event.id;
  assert.equal(nyTimed.body.event.start, '2027-04-02T13:00:00.000Z');
  const nyTimedSnap = rawEventRow(nyTimedId);
  const nyNoop = await patch(nyTimedId, { expectedVersion: 1, timeZone: TZ_SH, allDay: false });
  assert.equal(nyNoop.status, 400, JSON.stringify(nyNoop.body));
  assert.match(String(nyNoop.body.message), /更改时区/);
  assert.deepEqual(rawEventRow(nyTimedId), nyTimedSnap);

  // 当前 allDay=true → {allDay:false} + 换时区 SH：真实语义变化 → 允许；start 瞬时不变（NY 午夜 04:00Z），allDay 置 0。
  const nyDay = await create({ title: 'B2 NY HTTP 全天', start: '2027-04-05', allDay: true, reminders: [0], timeZone: TZ_NY });
  assert.equal(nyDay.status, 201, JSON.stringify(nyDay.body));
  const nyDayId = nyDay.body.event.id;
  assert.equal(nyDay.body.event.start, '2027-04-05T04:00:00.000Z');
  const toTimed = await patch(nyDayId, { expectedVersion: 1, timeZone: TZ_SH, allDay: false });
  assert.equal(toTimed.status, 200, JSON.stringify(toTimed.body));
  assert.equal(toTimed.body.event.allDay, false);
  assert.equal(toTimed.body.event.timeZone, TZ_SH);
  assert.equal(toTimed.body.event.start, '2027-04-05T04:00:00.000Z', 'allDay=false 只换语义，不改 start 瞬时');
  assert.equal(toTimed.body.event.version, 2);
  assert.equal(rawEventRow(nyDayId).all_day, 0);
  assert.equal(rawEventRow(nyDayId).time_zone, TZ_SH);

  // —— B3：非默认时区 + repeat 禁止 ——
  // HTTP POST NY + repeat → 400，message 明确；不落库。
  const nyRepeat = await create({ title: 'NY 重复 HTTP', start: '2027-04-02T09:00', repeat: 'FREQ=DAILY;COUNT=2', timeZone: TZ_NY });
  assert.equal(nyRepeat.status, 400, JSON.stringify(nyRepeat.body));
  assert.equal(nyRepeat.body.code, 'demo.invalid_input');
  assert.match(String(nyRepeat.body.message), /非默认时区/);
  assert.match(String(nyRepeat.body.message), /repeat/);
  assert.equal((await list()).body.items.some((item) => item.title === 'NY 重复 HTTP'), false, 'NY+repeat 不落库');
  // 上海 repeat 正常（含 range 展开仍按上海日历口径）。
  const shRep = await create({ title: 'SH 重复 HTTP', start: '2027-04-02T09:00', repeat: 'FREQ=DAILY;COUNT=2' });
  assert.equal(shRep.status, 201, JSON.stringify(shRep.body));
  const shRepId = shRep.body.event.id;
  assert.equal(shRep.body.event.repeat, 'FREQ=DAILY;COUNT=2');
  assert.equal(shRep.body.event.timeZone, TZ_SH);
  assert.equal(rawEventRow(shRepId).repeat_rule, 'FREQ=DAILY;COUNT=2');
  const shRepRange = (await range('?from=2027-04-02&to=2027-04-04')).body;
  assert.equal(eventsOf(shRepRange, shRepId).length, 2, '上海 repeat 展开 2 次（上海日历口径）');

  // PATCH 给 NY 非重复事件加 repeat → 400 零写（含只给 repeat，不带 timeZone）。
  const nySnap = rawEventRow(nyTimedId);
  for (const [tag, body] of [
    ['add-repeat', { repeat: 'FREQ=DAILY;COUNT=2' }],
    ['add-repeat-title', { title: '不应改', repeat: 'FREQ=DAILY;COUNT=2' }],
    ['add-repeat-explicit-same-tz', { repeat: 'FREQ=DAILY;COUNT=2', timeZone: TZ_NY }],
  ]) {
    const r = await patch(nyTimedId, { expectedVersion: 1, ...body });
    assert.equal(r.status, 400, tag + ': ' + JSON.stringify(r.body));
    assert.match(String(r.body.message), /非默认时区/);
    assert.match(String(r.body.message), /repeat/);
    assert.deepEqual(rawEventRow(nyTimedId), nySnap, 'NY 加 repeat 不得写入: ' + tag);
  }
  // SH 重复事件显式改成 NY（+ start）→ 最终 NY + 继承 repeat → 400 零写。
  const shRepSnap = rawEventRow(shRepId);
  const shRepToNy = await patch(shRepId, { expectedVersion: 1, timeZone: TZ_NY, start: '2027-04-03T09:00' });
  assert.equal(shRepToNy.status, 400, JSON.stringify(shRepToNy.body));
  assert.match(String(shRepToNy.body.message), /非默认时区/);
  assert.match(String(shRepToNy.body.message), /repeat/);
  assert.deepEqual(rawEventRow(shRepId), shRepSnap);

  // NY 非重复 + 显式改回上海 + start + repeat → 最终上海重复合法 → 允许落库。
  const toShRep = await patch(nyTimedId, { expectedVersion: 1, timeZone: TZ_SH, start: '2027-04-03T09:00', repeat: 'FREQ=DAILY;COUNT=2' });
  assert.equal(toShRep.status, 200, JSON.stringify(toShRep.body));
  assert.equal(toShRep.body.event.timeZone, TZ_SH);
  assert.equal(toShRep.body.event.start, '2027-04-03T01:00:00.000Z');
  assert.equal(toShRep.body.event.repeat, 'FREQ=DAILY;COUNT=2');
  assert.equal(toShRep.body.event.version, 2);
  assert.equal(rawEventRow(nyTimedId).time_zone, TZ_SH);
  assert.equal(rawEventRow(nyTimedId).repeat_rule, 'FREQ=DAILY;COUNT=2');

  // —— 旧非默认重复事件（旧脏数据）HTTP 策略：冻结；清 repeat 或按换区规则改回上海才可解除 ——
  const db = ensureSqlite();
  const at = '2026-12-17T04:00:00.000Z';
  const insertLegacySql = `INSERT INTO tomorrow_schedule_events (id, owner_id, title, start_at, end_at, all_day, location, repeat_rule, reminders_json, created_at, updated_at, time_zone, version)
    VALUES (?, NULL, ?, ?, NULL, 0, NULL, ?, '[]', ?, ?, ?, 1)`;
  db.prepare(insertLegacySql).run('cal-legacy-ny-rec-http-1', '旧 NY 重复 HTTP 一', '2027-04-02T13:00:00.000Z', 'FREQ=DAILY;COUNT=2', at, at, TZ_NY);
  db.prepare(insertLegacySql).run('cal-legacy-ny-rec-http-2', '旧 NY 重复 HTTP 二', '2027-04-03T13:00:00.000Z', 'FREQ=WEEKLY;COUNT=2', at, at, TZ_NY);
  const legacyGot = await one('cal-legacy-ny-rec-http-1');
  assert.equal(legacyGot.status, 200, JSON.stringify(legacyGot.body));
  assert.equal(legacyGot.body.event.timeZone, TZ_NY);
  assert.equal(legacyGot.body.event.repeat, 'FREQ=DAILY;COUNT=2');
  const legacySnap = rawEventRow('cal-legacy-ny-rec-http-1');
  for (const [tag, body] of [
    ['title', { title: '不应改' }],
    ['reminders', { reminders: [15] }],
    ['start', { start: '2027-04-04T09:00' }],
    ['repeat-same', { repeat: 'FREQ=DAILY;COUNT=2' }],
  ]) {
    const r = await patch('cal-legacy-ny-rec-http-1', { expectedVersion: 1, ...body });
    assert.equal(r.status, 400, tag + ': ' + JSON.stringify(r.body));
    assert.match(String(r.body.message), /非默认时区/);
    assert.deepEqual(rawEventRow('cal-legacy-ny-rec-http-1'), legacySnap, '旧非默认重复事件保留组合的更新必须零写: ' + tag);
  }
  // 解除 1：清空 repeat（保持 NY）→ 允许；之后可按 NY 非重复更新。
  const cleared = await patch('cal-legacy-ny-rec-http-1', { expectedVersion: 1, repeat: null });
  assert.equal(cleared.status, 200, JSON.stringify(cleared.body));
  assert.equal(cleared.body.event.repeat, null);
  assert.equal(cleared.body.event.timeZone, TZ_NY);
  assert.equal(rawEventRow('cal-legacy-ny-rec-http-1').repeat_rule, null);
  assert.equal(rawEventRow('cal-legacy-ny-rec-http-1').version, 2);
  const afterClear = await patch('cal-legacy-ny-rec-http-1', { expectedVersion: 2, title: '旧 NY 重复 HTTP 一（已解除）' });
  assert.equal(afterClear.status, 200, JSON.stringify(afterClear.body));
  assert.equal(afterClear.body.event.timeZone, TZ_NY);
  assert.equal(afterClear.body.event.repeat, null);
  assert.equal(afterClear.body.event.version, 3);
  // 解除 2：显式改回上海 + start（保留 repeat）→ 最终上海重复合法；start 按上海解析。
  const movedSh = await patch('cal-legacy-ny-rec-http-2', { expectedVersion: 1, timeZone: TZ_SH, start: '2027-04-05T09:00' });
  assert.equal(movedSh.status, 200, JSON.stringify(movedSh.body));
  assert.equal(movedSh.body.event.timeZone, TZ_SH);
  assert.equal(movedSh.body.event.start, '2027-04-05T01:00:00.000Z');
  assert.equal(movedSh.body.event.repeat, 'FREQ=WEEKLY;COUNT=2');
  assert.equal(movedSh.body.event.version, 2);
  assert.equal(rawEventRow('cal-legacy-ny-rec-http-2').time_zone, TZ_SH);
  assert.equal(rawEventRow('cal-legacy-ny-rec-http-2').repeat_rule, 'FREQ=WEEKLY;COUNT=2');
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
