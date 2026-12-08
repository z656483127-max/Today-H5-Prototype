// routines.test.mjs —— 例程（定时任务）后端验收：
// ① schedule 纯函数（校验/下次触发/文案） ② owner 域存储隔离 + 原子认领（防双触发/once 停用）
// ③ 服务层 tick 真执行（建任务 / 提醒消息 / nextRunAt 推后） ④ 路由信封（CRUD + tick，含 guardian 全量）。
// 隔离：STORE_DATA_DIR / TOMORROW_ROUTINES_PATH / TOMORROW_MESSAGES_PATH 全部指向 mkdtemp，不碰主仓数据；
// 不启动 HTTP 服务、不联网、不调供应商。§4 冒烟（真 HTTP + curl）见 REPORT.md。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'routines-'));
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.TOMORROW_ROUTINES_PATH = path.join(dir, 'routines.json');
process.env.TOMORROW_MESSAGES_PATH = path.join(dir, 'messages.json');
process.env.TOMORROW_STATE_PATH = path.join(dir, 'tomorrow-state.json');
process.env.P5_SESSION_SECRET = 'routines-test-secret';
process.env.TOMORROW_DEMO_SESSION = '1';
process.env.SCHEDULER_ENABLED = '0';
delete process.env.TOMORROW_DEMO_ACTOR;
delete process.env.TOMORROW_AUTHN_ENABLED;
delete process.env.GUARDIAN_TOKEN;
fs.mkdirSync(path.join(dir, 'store'), { recursive: true });

if (typeof module.registerHooks === 'function') {
  module.registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === 'next/server') {
        return { url: pathToFileURL(path.join(ROOT, 'node_modules', 'next', 'server.js')).href, shortCircuit: true };
      }
      if (specifier.startsWith('@/')) {
        const base = path.join(ROOT, specifier.slice(2));
        for (const candidate of [base + '.js', path.join(base, 'index.js')]) {
          if (fs.existsSync(candidate)) return { url: pathToFileURL(candidate).href, shortCircuit: true };
        }
        return { url: pathToFileURL(base).href, shortCircuit: true };
      }
      return nextResolve(specifier, context);
    },
  });
}

const load = (relative) => import(pathToFileURL(path.join(ROOT, relative)).href);
const schedule = await load('server/tomorrow/routines/schedule.js');
const storeModule = await load('server/tomorrow/routines/store.js');
const service = await load('server/tomorrow/routines/service.js');
const auth = await load('server/p5/auth.js');
const routes = {
  collection: await load('app/api/tomorrow/routines/route.js'),
  item: await load('app/api/tomorrow/routines/[id]/route.js'),
  tick: await load('app/api/tomorrow/routines/tick/route.js'),
};
const { createRoutineStore, routinesFilePath } = storeModule;
const TOKEN = auth.issueSession('demo-operator');

const pad = (value) => String(value).padStart(2, '0');
const atOf = (date) => pad(date.getHours()) + ':' + pad(date.getMinutes());
const localDateOf = (date) => date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate());

// 「下一个整分钟」的 HH:mm 与 epoch：用它造一个几十秒后到点的 daily 例程，tick 时把 now 推进到它之后。
function nextMinute() {
  const base = new Date();
  const at = new Date(base.getFullYear(), base.getMonth(), base.getDate(), base.getHours(), base.getMinutes() + 1, 0, 0);
  return { text: atOf(at), dueMs: at.getTime() };
}

function mk(method, url, { body, token = TOKEN, headers = {} } = {}) {
  return new Request('http://local' + url, {
    method,
    headers: {
      ...(token ? { 'x-p5-session': token } : {}),
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)),
  });
}
const call = async (response) => {
  const text = await response.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = null; }
  return { status: response.status, body: json, text, headers: response.headers };
};
const paramsOf = (id) => ({ params: Promise.resolve({ id }) });
const resetStore = () => { try { fs.rmSync(routinesFilePath(), { force: true }); } catch {} };

test.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} });

// ==================== ① schedule 纯函数 ====================
test('① schedule：daily/weekly/once 校验与归一', () => {
  assert.deepEqual(schedule.validateSchedule({ type: 'daily', at: '09:05' }), { ok: true, schedule: { type: 'daily', at: '09:05' } });
  assert.deepEqual(schedule.validateSchedule({ type: 'weekly', at: '08:00', days: [5, 1, 1] }),
    { ok: true, schedule: { type: 'weekly', at: '08:00', days: [1, 5] } });
  assert.deepEqual(schedule.validateSchedule({ type: 'once', at: '23:59', date: '2026-12-31' }),
    { ok: true, schedule: { type: 'once', at: '23:59', date: '2026-12-31' } });
  for (const bad of [
    null,
    { type: 'hourly', at: '09:00' },
    { type: 'daily', at: '9:00' },
    { type: 'daily', at: '24:00' },
    { type: 'daily', at: '09:00', days: [1] },
    { type: 'weekly', at: '09:00' },
    { type: 'weekly', at: '09:00', days: [] },
    { type: 'weekly', at: '09:00', days: [7] },
    { type: 'once', at: '09:00' },
    { type: 'once', at: '09:00', date: '2026-02-30' },
    { type: 'once', at: '09:00', date: '2026-1-1' },
  ]) {
    assert.equal(schedule.validateSchedule(bad).ok, false, JSON.stringify(bad));
  }
});

test('① schedule：下次触发计算（daily/weekly/once）与时区无关的本地口径', () => {
  const now = new Date(2026, 11, 3, 8, 30, 0, 0); // 2026-12-03 周四 08:30（本地时区）
  const daily = schedule.computeNextRunAt({ type: 'daily', at: '09:00' }, now.getTime());
  assert.equal(daily, new Date(2026, 11, 3, 9, 0).getTime());
  const exact = schedule.computeNextRunAt({ type: 'daily', at: '08:30' }, now.getTime());
  assert.equal(exact, new Date(2026, 11, 4, 8, 30).getTime(), '正好到点算下一次');
  const monday = schedule.computeNextRunAt({ type: 'weekly', at: '09:00', days: [1] }, now.getTime());
  assert.equal(monday, new Date(2026, 11, 7, 9, 0).getTime());
  const laterToday = schedule.computeNextRunAt({ type: 'weekly', at: '10:00', days: [4] }, now.getTime());
  assert.equal(laterToday, new Date(2026, 11, 3, 10, 0).getTime());
  const once = schedule.computeNextRunAt({ type: 'once', at: '09:00', date: '2026-12-05' }, now.getTime());
  assert.equal(once, new Date(2026, 11, 5, 9, 0).getTime());
  assert.equal(schedule.computeNextRunAt({ type: 'once', at: '09:00', date: '2026-12-01' }, now.getTime()), null);
  assert.equal(schedule.isDue(new Date(now.getTime() - 1).toISOString(), now.getTime()), true);
  assert.equal(schedule.isDue(new Date(now.getTime() + 60000).toISOString(), now.getTime()), false);
  assert.equal(schedule.describeSchedule({ type: 'weekly', at: '09:00', days: [1, 5] }), '每周 一、五 09:00');
  assert.equal(schedule.describeSchedule({ type: 'once', at: '09:00', date: '2026-12-31' }), '2026-12-31 09:00');
});

// ==================== ② store：owner 隔离 + 原子认领 ====================
test('② store：owner 隔离（列表/读取/更新/删除都按 ownerId 过滤）', () => {
  resetStore();
  const store = createRoutineStore({ now: () => Date.now() });
  const a = store.create({ ownerId: 'owner-a', title: 'A 的例程', schedule: { type: 'daily', at: '09:00' } });
  const b = store.create({ ownerId: 'owner-b', title: 'B 的例程', schedule: { type: 'daily', at: '10:00' } });
  assert.equal(a.ok, true);
  assert.equal(b.ok, true);
  assert.match(a.routine.id, /^routine-[0-9a-f-]{36}$/);
  assert.equal(a.routine.nextRunAt !== null, true);
  assert.equal(store.list({ ownerId: 'owner-a' }).routines.length, 1);
  assert.equal(store.list({ ownerId: 'owner-b' }).routines.length, 1);
  assert.equal(store.get({ ownerId: 'owner-a', id: b.routine.id }).routine, null, '跨 owner 读不到');
  assert.equal(store.update({ ownerId: 'owner-a', id: b.routine.id, patch: { title: 'x' } }).code, 'routines.not_found');
  assert.equal(store.remove({ ownerId: 'owner-a', id: b.routine.id }).code, 'routines.not_found');
  assert.equal(store.update({ ownerId: 'owner-a', id: a.routine.id, patch: { enabled: false } }).routine.nextRunAt, null);
  assert.equal(store.update({ ownerId: 'owner-a', id: a.routine.id, patch: { enabled: true } }).routine.nextRunAt !== null, true);
  assert.equal(store.remove({ ownerId: 'owner-a', id: a.routine.id }).removed, true);
  assert.equal(store.list({ ownerId: 'owner-a' }).routines.length, 0);
});

test('② store：claimDue 锁内推进（防双触发 / once 跑完停用 / 过去的一次性不能启用）', () => {
  resetStore();
  const nowMs = new Date(2026, 11, 3, 8, 0, 0, 0).getTime();
  const store = createRoutineStore({ now: () => nowMs });
  const daily = store.create({ ownerId: 'owner-a', title: '每天 09:00', schedule: { type: 'daily', at: '09:00' } }).routine;
  const once = store.create({ ownerId: 'owner-a', title: '一次性 09:30', schedule: { type: 'once', at: '09:30', date: '2026-12-03' } }).routine;
  assert.equal(store.listDue({ ownerId: 'owner-a', now: nowMs }).routines.length, 0, '没到点不触发');
  const tickAt = new Date(2026, 11, 3, 9, 31, 0, 0).getTime();
  const first = store.claimDue({ ownerId: 'owner-a', now: tickAt });
  assert.equal(first.ok, true);
  assert.equal(first.routines.length, 2);
  const claimedDaily = first.routines.find((row) => row.id === daily.id);
  assert.equal(claimedDaily.lastRun.ok, null, '认领时先落 pending');
  assert.equal(Date.parse(claimedDaily.nextRunAt) > tickAt, true, 'nextRunAt 已推到未来');
  const claimedOnce = first.routines.find((row) => row.id === once.id);
  assert.equal(claimedOnce.enabled, false);
  assert.equal(claimedOnce.nextRunAt, null);
  assert.equal(store.claimDue({ ownerId: 'owner-a', now: tickAt }).routines.length, 0, '同一时刻第二次 tick 不重复执行');
  assert.equal(store.create({ ownerId: 'owner-a', title: '过期一次性', enabled: true, schedule: { type: 'once', at: '09:00', date: '2026-12-01' } }).code, 'routine.invalid_schedule');
  assert.equal(store.create({ ownerId: 'owner-a', title: '停用的一次性', enabled: false, schedule: { type: 'once', at: '09:00', date: '2026-12-01' } }).ok, true);
});

test('② store：损坏文件 fail-closed（storage_error，不静默清空）', () => {
  fs.writeFileSync(routinesFilePath(), '{not json', 'utf8');
  const store = createRoutineStore();
  assert.equal(store.list({ ownerId: 'owner-a' }).code, 'routines.storage_error');
  assert.equal(store.create({ ownerId: 'owner-a', title: 'x', schedule: { type: 'daily', at: '09:00' } }).code, 'routines.storage_error');
  resetStore();
});

// ==================== ③ service + tick 真执行 ====================
test('③ service：CRUD 信封与非法输入', () => {
  resetStore();
  const created = service.createRoutine('owner-a', { title: '每天喝水', schedule: { type: 'daily', at: '09:00' }, action: { type: 'message', text: '该喝水了' } });
  assert.equal(created.status, 200);
  assert.equal(created.body.object, 'routine');
  assert.equal(created.body.routine.ownerId, undefined, '投影不暴露 ownerId');
  assert.equal(created.body.routine.scheduleText, '每天 09:00');
  assert.equal(service.createRoutine('owner-a', { title: 'x', schedule: { type: 'daily', at: '9:0' } }).body.code, 'routine.invalid_schedule');
  assert.equal(service.createRoutine('owner-a', { title: 'x' }).status, 400);
  assert.equal(service.createRoutine('owner-a', { title: 'x', schedule: { type: 'daily', at: '09:00' }, evil: 1 }).status, 400);
  assert.deepEqual(service.listRoutines('owner-a').body.items.map((item) => item.id), [created.body.routine.id]);
  assert.equal(service.listRoutines('owner-b').body.count, 0);
  assert.equal(service.updateRoutine('owner-a', created.body.routine.id, { enabled: false }).body.routine.enabled, false);
  assert.equal(service.updateRoutine('owner-a', created.body.routine.id, { nope: 1 }).status, 400);
  assert.equal(service.deleteRoutine('owner-a', created.body.routine.id).body.removed, true);
  assert.equal(service.deleteRoutine('owner-a', created.body.routine.id).status, 404);
});

test('③ service：tick 到点建任务 + 提醒消息 + nextRunAt 推后', async () => {
  resetStore();
  const when = nextMinute();
  const taskRoutine = service.createRoutine('owner-tick', {
    title: 'follow up 王总', schedule: { type: 'daily', at: when.text }, action: { type: 'task', text: '问一下方案进度' },
  }).body.routine;
  const messageRoutine = service.createRoutine('owner-tick', {
    title: '喝水', schedule: { type: 'daily', at: when.text }, action: { type: 'message', text: '该喝水了' },
  }).body.routine;
  assert.equal(service.tickRoutines({ actor: 'owner-tick', now: when.dueMs - 1000 }).body.totals.claimed, 0, '没到点不执行');
  const tick = service.tickRoutines({ actor: 'owner-tick', now: when.dueMs + 30_000 });
  assert.equal(tick.status, 200);
  assert.equal(tick.body.object, 'routines-tick');
  assert.equal(tick.body.totals.claimed, 2);
  assert.equal(tick.body.totals.executed, 2);
  assert.equal(tick.body.totals.failed, 0);
  const taskResult = tick.body.groups[0].results.find((item) => item.id === taskRoutine.id);
  assert.equal(taskResult.ok, true);
  assert.match(taskResult.targetId, /^task-/);
  const messageResult = tick.body.groups[0].results.find((item) => item.id === messageRoutine.id);
  assert.equal(messageResult.ok, true);
  assert.match(messageResult.targetId, /^routine-msg-/);

  // 任务真落库（demo 模式 storeForOwner 返回全局 store）
  const { storeForOwner } = await load('server/tomorrow/authn/ownerStore.js');
  const storedTask = storeForOwner('owner-tick').tasks.get(taskResult.targetId);
  assert.equal(storedTask.name, 'follow up 王总');
  assert.equal(storedTask.description, '问一下方案进度');
  assert.equal(storedTask.status, 'queued');
  assert.equal(storedTask.taskType, 'plan');
  // 提醒消息真落库（actor 隔离的消息存储）
  const { createMessageStore } = await load('server/tomorrow/messageStore.js');
  const messages = createMessageStore().list({ actor: 'owner-tick' });
  assert.equal(messages.ok, true);
  assert.equal(messages.items.some((item) => item.role === 'assistant' && item.text === '该喝水了'), true);

  // nextRunAt 推后 + lastRun 如实记录
  const after = service.listRoutines('owner-tick').body.items;
  for (const item of after) {
    assert.equal(item.nextRunAt !== null, true);
    assert.equal(Date.parse(item.nextRunAt) > when.dueMs + 30_000, true);
    assert.equal(item.lastRun.ok, true);
    assert.equal(item.lastRun.kind, item.action.type);
    assert.equal(item.lastRun.pending, undefined);
  }
  assert.equal(service.tickRoutines({ actor: 'owner-tick', now: when.dueMs + 30_000 }).body.totals.claimed, 0, '同一时刻再 tick 不重复执行');
});

test('③ service：tick 对一次性例程执行后停用', () => {
  resetStore();
  const at = nextMinute();
  const once = service.createRoutine('owner-once', {
    title: '一次性提醒', schedule: { type: 'once', at: at.text, date: localDateOf(new Date(at.dueMs + 60_000)) }, action: { type: 'message' },
  }).body.routine;
  const tickAt = at.dueMs + 60_000;
  const tick = service.tickRoutines({ actor: 'owner-once', now: tickAt });
  assert.equal(tick.body.totals.executed, 1);
  const after = service.listRoutines('owner-once').body.items[0];
  assert.equal(after.id, once.id);
  assert.equal(after.enabled, false);
  assert.equal(after.nextRunAt, null);
  assert.equal(after.lastRun.ok, true);
});

// ==================== ④ 路由信封 ====================
test('④ 路由：CRUD 走 ownerWriteSession 信封 + tick（会话 scope=owner）', async () => {
  resetStore();
  const created = await call(await routes.collection.POST(mk('POST', '/api/tomorrow/routines', {
    body: { title: '每周复盘', schedule: { type: 'weekly', at: '20:00', days: [5] }, action: { type: 'task' } },
  })));
  assert.equal(created.status, 200);
  assert.equal(created.body.object, 'routine');
  assert.equal(created.body.routine.scheduleText, '每周 五 20:00');
  assert.equal(created.body.routine.due, false);
  const id = created.body.routine.id;

  const listed = await call(await routes.collection.GET(mk('GET', '/api/tomorrow/routines')));
  assert.equal(listed.status, 200);
  assert.equal(listed.body.object, 'list');
  assert.equal(listed.body.items.length, 1);
  assert.equal(listed.headers.get('cache-control'), 'private, no-store');

  const invalid = await call(await routes.collection.POST(mk('POST', '/api/tomorrow/routines', { body: { title: 'x', schedule: { type: 'daily', at: '99:99' } } })));
  assert.equal(invalid.status, 400);
  assert.equal(invalid.body.object, 'error');
  assert.equal(invalid.body.code, 'routine.invalid_schedule');

  const patched = await call(await routes.item.PATCH(mk('PATCH', '/api/tomorrow/routines/' + id, { body: { enabled: false } }), paramsOf(id)));
  assert.equal(patched.status, 200);
  assert.equal(patched.body.routine.enabled, false);
  assert.equal(patched.body.routine.nextRunAt, null);

  const missing = await call(await routes.item.PATCH(mk('PATCH', '/api/tomorrow/routines/routine-00000000-0000-0000-0000-000000000000', { body: { enabled: false } }),
    paramsOf('routine-00000000-0000-0000-0000-000000000000')));
  assert.equal(missing.status, 404);
  assert.equal(missing.body.code, 'demo.not_found');

  const ticked = await call(await routes.tick.POST(mk('POST', '/api/tomorrow/routines/tick')));
  assert.equal(ticked.status, 200);
  assert.equal(ticked.body.object, 'routines-tick');
  assert.equal(ticked.body.scope, 'owner');
  assert.equal(ticked.body.mode, 'session');

  const deleted = await call(await routes.item.DELETE(mk('DELETE', '/api/tomorrow/routines/' + id), paramsOf(id)));
  assert.equal(deleted.status, 200);
  assert.equal(deleted.body.removed, true);
  assert.equal((await call(await routes.item.DELETE(mk('DELETE', '/api/tomorrow/routines/' + id), paramsOf(id)))).status, 404);
});

test('④ 路由：无会话 / 伪造会话被拒', async () => {
  const anonymous = await call(await routes.collection.GET(mk('GET', '/api/tomorrow/routines', { token: null })));
  assert.equal(anonymous.status, 401);
  assert.equal(anonymous.body.object, 'error');
  const forged = await call(await routes.item.PATCH(mk('PATCH', '/api/tomorrow/routines/routine-00000000-0000-0000-0000-000000000000',
    { token: 'forged.session', body: { enabled: true } }), paramsOf('routine-00000000-0000-0000-0000-000000000000')));
  assert.equal(forged.status, 401);
});

test('④ 路由：guardian token 全量 tick（错 token 403；对 token scope=all）', async () => {
  resetStore();
  const at = nextMinute();
  service.createRoutine('guardian-owner', { title: 'guardian 例程', schedule: { type: 'daily', at: at.text }, action: { type: 'message' } });
  const wrongBefore = await call(await routes.tick.POST(mk('POST', '/api/tomorrow/routines/tick', { token: null, headers: { 'x-guardian-token': 'wrong' } })));
  assert.equal(wrongBefore.status, 403);
  assert.equal(wrongBefore.body.code, 'guardian.forbidden');
  process.env.GUARDIAN_TOKEN = 'test-guardian-token';
  try {
    const rejected = await call(await routes.tick.POST(mk('POST', '/api/tomorrow/routines/tick', { token: null, headers: { 'x-guardian-token': 'wrong' } })));
    assert.equal(rejected.status, 403);
    const ticked = await call(await routes.tick.POST(mk('POST', '/api/tomorrow/routines/tick', {
      token: null,
      body: { now: at.dueMs + 30_000 },
      headers: { 'x-guardian-token': 'test-guardian-token' },
    })));
    assert.equal(ticked.status, 200);
    assert.equal(ticked.body.scope, 'all');
    assert.equal(ticked.body.mode, 'guardian');
    assert.equal(ticked.body.totals.executed, 1);
  } finally {
    delete process.env.GUARDIAN_TOKEN;
  }
});
