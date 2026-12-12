// P1 习惯/目标（2026-12-12）：后端验收 —— 打卡幂等/撤销、streak 投影、90 天热力图、
// 习惯与目标 CRUD、owner 隔离、上限、开关关闭、路由信封（鉴权/坏体/404/409）、迁移 054 与 down。
// 隔离：STORE_DATA_DIR 指向 mkdtemp，不碰主仓数据；不启动 HTTP、不联网、不调模型。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'habits-'));
Object.assign(process.env, {
  STORE_BACKEND: 'sqlite',
  STORE_DATA_DIR: path.join(dir, 'store'),
  LEGACY_STORE_DIR: path.join(dir, 'legacy'),
  P5_STORE_PATH: path.join(dir, 'p5.sqlite'),
  P5_SESSION_SECRET: 'habits-api-test-secret',
  TOMORROW_AUTHN_ENABLED: '0',
  TOMORROW_DEMO_SESSION: '1',
  TOMORROW_HABITS: '1',
  SCHEDULER_ENABLED: '0',
  TOMORROW_BUSINESS_TZ: 'Asia/Shanghai',
});
fs.mkdirSync(process.env.STORE_DATA_DIR, { recursive: true });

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
    }
    return nextResolve(specifier, context);
  },
});

const calc = await import('./calc.js');
const service = await import('./service.js');
const auth = await import('../../p5/auth.js');
const { businessDayKey } = await import('../businessDay.js');
const routes = {
  habits: await import('../../../app/api/tomorrow/habits/route.js'),
  habit: await import('../../../app/api/tomorrow/habits/[id]/route.js'),
  checkin: await import('../../../app/api/tomorrow/habits/[id]/checkin/route.js'),
  goals: await import('../../../app/api/tomorrow/goals/route.js'),
  goal: await import('../../../app/api/tomorrow/goals/[id]/route.js'),
};

const TOKEN = auth.issueSession('demo-operator');
const TODAY = businessDayKey();
const yesterday = calc.shiftDay(TODAY, -1);
const tomorrow = calc.shiftDay(TODAY, 1);

test.after(() => {
  try { globalThis.__todaySqlite?.close(); } catch { /* ignore */ }
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
});

function request(method, url, { body, token = TOKEN } = {}) {
  const hasBody = body !== undefined;
  return new Request('http://local' + url, {
    method,
    headers: {
      ...(token ? { 'x-p5-session': token } : {}),
      ...(hasBody ? { 'content-type': 'application/json' } : {}),
    },
    body: hasBody ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined,
  });
}

async function call(handler, req, params) {
  const response = await handler(req, params === undefined ? undefined : { params: Promise.resolve(params) });
  return { status: response.status, body: await response.json() };
}

const createHabit = (body = { name: '早起' }) => call(routes.habits.POST, request('POST', '/api/tomorrow/habits', { body }));
const listHabits = () => call(routes.habits.GET, request('GET', '/api/tomorrow/habits'));
const checkin = (id, body) => call(routes.checkin.POST, request('POST', '/api/tomorrow/habits/' + id + '/checkin', { body }), { id });
const uncheck = (id, dayKey) => call(routes.checkin.DELETE, request('DELETE', '/api/tomorrow/habits/' + id + '/checkin' + (dayKey ? '?day=' + dayKey : '')), { id });

test('打卡幂等：首次 already:false，同日重复 already:true 且只留一行；streak/checkedToday 立刻反映', async () => {
  const created = await createHabit({ name: '早起' });
  assert.equal(created.status, 201);
  assert.equal(created.body.object, 'habit');
  const habit = created.body.habit;
  assert.equal(habit.frequency, 'daily');
  assert.equal(habit.streak, 0);
  assert.equal(habit.checkedToday, false);
  assert.equal(habit.heatmap.length, calc.HEATMAP_DAYS);
  assert.equal(habit.today, TODAY);

  const first = await checkin(habit.id, undefined);
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.object, 'habit-checkin');
  assert.equal(first.body.already, false);
  assert.equal(first.body.checked, true);
  assert.equal(first.body.day, TODAY);
  assert.equal(first.body.habit.streak, 1);
  assert.equal(first.body.habit.checkedToday, true);
  assert.equal(first.body.habit.totalCheckins, 1);
  assert.equal(first.body.habit.heatmap[first.body.habit.heatmap.length - 1].checked, true);

  const second = await checkin(habit.id, { day: TODAY });
  assert.equal(second.status, 200);
  assert.equal(second.body.already, true, '同一天重复打卡必须幂等');
  assert.equal(second.body.habit.totalCheckins, 1);
  assert.equal(second.body.habit.streak, 1);
});

test('撤销打卡幂等：removed:true 后 checkedToday/streak 归零；再撤销 removed:false 仍 200', async () => {
  const { body: { habit } } = await createHabit({ name: '冥想' });
  await checkin(habit.id, { day: TODAY });
  const removed = await uncheck(habit.id, TODAY);
  assert.equal(removed.status, 200);
  assert.equal(removed.body.object, 'habit-checkin');
  assert.equal(removed.body.removed, true);
  assert.equal(removed.body.checked, false);
  assert.equal(removed.body.habit.checkedToday, false);
  assert.equal(removed.body.habit.streak, 0);

  const again = await uncheck(habit.id, TODAY);
  assert.equal(again.status, 200);
  assert.equal(again.body.removed, false, '撤销本身必须幂等');
});

test('streak 经服务端投影：今天没打卡但昨天打了 → 连续 1 天且 checkedToday=false', async () => {
  const { body: { habit } } = await createHabit({ name: '跑步' });
  const backfill = await checkin(habit.id, { day: yesterday });
  assert.equal(backfill.status, 200);
  assert.equal(backfill.body.habit.checkedToday, false);
  assert.equal(backfill.body.habit.streak, 1, '今天未打卡不能清零');
  assert.equal(backfill.body.habit.weekCount, 1);
});

test('打卡窗口：最近 90 天（含今天）可补，明天/90 天前/非法日 400 且不写库', async () => {
  const { body: { habit } } = await createHabit({ name: '背单词' });
  const edge = await checkin(habit.id, { day: calc.shiftDay(TODAY, -(calc.CHECKIN_WINDOW_DAYS - 1)) });
  assert.equal(edge.status, 200, JSON.stringify(edge.body));
  const tooEarly = await checkin(habit.id, { day: calc.shiftDay(TODAY, -calc.CHECKIN_WINDOW_DAYS) });
  assert.equal(tooEarly.status, 400);
  assert.equal(tooEarly.body.code, 'demo.invalid_input');
  const future = await checkin(habit.id, { day: tomorrow });
  assert.equal(future.status, 400);
  const invalid = await checkin(habit.id, { day: '2026-02-30' });
  assert.equal(invalid.status, 400);
  const listed = await listHabits();
  const view = listed.body.items.find((item) => item.id === habit.id);
  assert.equal(view.totalCheckins, 1, '被拒绝的打卡不得落库');
  assert.equal(view.heatmap[0].checked, true);
});

test('习惯 CRUD：建/列/改名改频次/未知字段/空 PATCH/删（级联删打卡）/再删 404', async () => {
  const { body: { habit } } = await createHabit({ name: '早睡' });
  await checkin(habit.id, { day: TODAY });

  const renamed = await call(routes.habit.PATCH, request('PATCH', '/api/tomorrow/habits/' + habit.id, { body: { name: '23 点前睡', frequency: 'weekly' } }), { id: habit.id });
  assert.equal(renamed.status, 200);
  assert.equal(renamed.body.object, 'habit');
  assert.equal(renamed.body.habit.name, '23 点前睡');
  assert.equal(renamed.body.habit.frequency, 'weekly');
  assert.equal(renamed.body.habit.totalCheckins, 1, '改属性不动打卡');

  const unknown = await call(routes.habit.PATCH, request('PATCH', '/api/tomorrow/habits/' + habit.id, { body: { ownerId: 'x' } }), { id: habit.id });
  assert.equal(unknown.status, 400);
  const empty = await call(routes.habit.PATCH, request('PATCH', '/api/tomorrow/habits/' + habit.id, { body: {} }), { id: habit.id });
  assert.equal(empty.status, 400);

  const listed = await listHabits();
  assert.ok(listed.body.items.some((item) => item.id === habit.id && item.name === '23 点前睡'));

  const removed = await call(routes.habit.DELETE, request('DELETE', '/api/tomorrow/habits/' + habit.id), { id: habit.id });
  assert.equal(removed.status, 200);
  assert.equal(removed.body.removed, true);
  assert.equal(removed.body.checkinsRemoved, 1, '删习惯必须级联删打卡');
  const gone = await listHabits();
  assert.ok(!gone.body.items.some((item) => item.id === habit.id));
  const again = await call(routes.habit.DELETE, request('DELETE', '/api/tomorrow/habits/' + habit.id), { id: habit.id });
  assert.equal(again.status, 404);
  assert.equal(again.body.code, 'demo.not_found');
});

test('owner 隔离：A 的习惯/目标 B 读不到、改不到、打不了卡、删不掉（存储层带 owner 条件）', async () => {
  const a = service.createHabit('owner-a', { name: 'A 的习惯' });
  assert.equal(a.status, 201);
  const habitId = a.body.habit.id;
  assert.equal(service.listHabits('owner-b').body.items.length, 0);
  assert.equal(service.checkinHabit('owner-b', habitId, {}).status, 404);
  assert.equal(service.updateHabit('owner-b', habitId, { name: '改名' }).status, 404);
  assert.equal(service.deleteHabit('owner-b', habitId).status, 404);
  assert.equal(service.listHabits('owner-a').body.items.length, 1);

  const goal = service.createGoal('owner-a', { name: 'A 的目标', target: 10 });
  assert.equal(goal.status, 201);
  assert.equal(service.listGoals('owner-b').body.items.length, 0);
  assert.equal(service.updateGoal('owner-b', goal.body.goal.id, { current: 5 }).status, 404);
  assert.equal(service.deleteGoal('owner-b', goal.body.goal.id).status, 404);
});

test('目标 CRUD 与进度：0→25%→100%→超额；unit/deadline/剩余天数；未知字段/非法 target/空 PATCH', async () => {
  const created = await call(routes.goals.POST, request('POST', '/api/tomorrow/goals', {
    body: { name: '读书', target: 12, current: 3, unit: '本', deadline: calc.shiftDay(TODAY, 10) },
  }));
  assert.equal(created.status, 201);
  assert.equal(created.body.object, 'goal');
  const goal = created.body.goal;
  assert.equal(goal.progress.pct, 25);
  assert.equal(goal.progress.remaining, 9);
  assert.equal(goal.progress.done, false);
  assert.equal(goal.daysLeft, 10);
  assert.equal(goal.unit, '本');

  const half = await call(routes.goal.PATCH, request('PATCH', '/api/tomorrow/goals/' + goal.id, { body: { current: 12 } }), { id: goal.id });
  assert.equal(half.status, 200);
  assert.equal(half.body.goal.progress.pct, 100);
  assert.equal(half.body.goal.progress.done, true);
  assert.equal(half.body.goal.progress.over, false);

  const over = await call(routes.goal.PATCH, request('PATCH', '/api/tomorrow/goals/' + goal.id, { body: { current: 15 } }), { id: goal.id });
  assert.equal(over.body.goal.progress.pct, 100, '超额也封顶 100');
  assert.equal(over.body.goal.progress.over, true);

  const cleared = await call(routes.goal.PATCH, request('PATCH', '/api/tomorrow/goals/' + goal.id, { body: { unit: null, deadline: null } }), { id: goal.id });
  assert.equal(cleared.status, 200);
  assert.equal(cleared.body.goal.unit, null);
  assert.equal(cleared.body.goal.daysLeft, null);

  const listed = await call(routes.goals.GET, request('GET', '/api/tomorrow/goals'));
  assert.equal(listed.status, 200);
  assert.equal(listed.body.object, 'list');
  assert.ok(listed.body.items.some((item) => item.id === goal.id));

  for (const body of [{ ownerId: 'x' }, { target: 0 }, { current: -1 }, { deadline: '2026-02-30' }, { unit: 'x'.repeat(13) }]) {
    const rejected = await call(routes.goal.PATCH, request('PATCH', '/api/tomorrow/goals/' + goal.id, { body }), { id: goal.id });
    assert.equal(rejected.status, 400, JSON.stringify(body));
  }
  const emptyPatch = await call(routes.goal.PATCH, request('PATCH', '/api/tomorrow/goals/' + goal.id, { body: {} }), { id: goal.id });
  assert.equal(emptyPatch.status, 400);
  const badCreate = await call(routes.goals.POST, request('POST', '/api/tomorrow/goals', { body: { name: 'x', target: -5 } }));
  assert.equal(badCreate.status, 400);
  assert.equal(badCreate.body.code, 'demo.invalid_input');

  const removed = await call(routes.goal.DELETE, request('DELETE', '/api/tomorrow/goals/' + goal.id), { id: goal.id });
  assert.equal(removed.status, 200);
  assert.equal(removed.body.removed, true);
  const again = await call(routes.goal.DELETE, request('DELETE', '/api/tomorrow/goals/' + goal.id), { id: goal.id });
  assert.equal(again.status, 404);
});

test('每账号上限：习惯/目标各 200，超限 409 且不静默截断', async () => {
  const habitOwner = 'limit-habits';
  for (let i = 0; i < 200; i += 1) {
    const created = service.createHabit(habitOwner, { name: 'h' + i });
    assert.equal(created.status, 201, 'fixture ' + i);
  }
  const overflow = service.createHabit(habitOwner, { name: 'overflow' });
  assert.equal(overflow.status, 409);
  assert.equal(overflow.body.code, 'habit.limit');

  const goalOwner = 'limit-goals';
  for (let i = 0; i < 200; i += 1) {
    const created = service.createGoal(goalOwner, { name: 'g' + i, target: 10 });
    assert.equal(created.status, 201, 'fixture ' + i);
  }
  const goalOverflow = service.createGoal(goalOwner, { name: 'overflow', target: 10 });
  assert.equal(goalOverflow.status, 409);
  assert.equal(goalOverflow.body.code, 'goal.limit');
});

test('开关关闭：TOMORROW_HABITS=0 时两组 GET/POST 都 404，且不读不写库', async () => {
  const off = { env: {} };
  assert.equal(service.listHabits('demo-operator', off).status, 404);
  assert.equal(service.listHabits('demo-operator', off).body.code, 'habit.disabled');
  assert.equal(service.listGoals('demo-operator', off).status, 404);
  assert.equal(service.listGoals('demo-operator', off).body.code, 'goal.disabled');
  assert.equal(service.createHabit('demo-operator', { name: 'x' }, off).status, 404);
  assert.equal(service.createGoal('demo-operator', { name: 'x', target: 1 }, off).status, 404);
  assert.equal(service.checkinHabit('demo-operator', 'habit-any', {}, off).status, 404);
  assert.equal(service.checkinHabit('demo-operator', 'habit-any', {}, off).body.code, 'habit.disabled');

  const before = process.env.TOMORROW_HABITS;
  process.env.TOMORROW_HABITS = '0';
  try {
    const habits = await call(routes.habits.GET, request('GET', '/api/tomorrow/habits'));
    assert.equal(habits.status, 404);
    assert.equal(habits.body.code, 'habit.disabled');
    const goals = await call(routes.goals.GET, request('GET', '/api/tomorrow/goals'));
    assert.equal(goals.status, 404);
    assert.equal(goals.body.code, 'goal.disabled');
    const post = await call(routes.habits.POST, request('POST', '/api/tomorrow/habits', { body: { name: '关着也不能建' } }));
    assert.equal(post.status, 404);
  } finally {
    process.env.TOMORROW_HABITS = before;
  }
});

test('路由鉴权与坏体：无会话 401、非预期 owner 403、非法 JSON 400、非对象体 400', async () => {
  assert.equal((await call(routes.habits.GET, request('GET', '/api/tomorrow/habits', { token: null }))).status, 401);
  const intruder = auth.issueSession('intruder-owner');
  assert.equal((await call(routes.habits.GET, request('GET', '/api/tomorrow/habits', { token: intruder }))).status, 403);
  assert.equal((await call(routes.goals.GET, request('GET', '/api/tomorrow/goals', { token: null }))).status, 401);

  const badJson = await call(routes.habits.POST, request('POST', '/api/tomorrow/habits', { body: '{not json' }));
  assert.equal(badJson.status, 400);
  assert.equal(badJson.body.code, 'demo.invalid_json');
  const nonObject = await call(routes.goals.POST, request('POST', '/api/tomorrow/goals', { body: 'null' }));
  assert.equal(nonObject.status, 400);
  assert.equal(nonObject.body.code, 'demo.invalid_input');
  // checkin 体可空（optional）：空体也能打卡；非对象体仍 400
  const { body: { habit } } = await createHabit({ name: '空体打卡' });
  const emptyBody = await call(routes.checkin.POST, request('POST', '/api/tomorrow/habits/' + habit.id + '/checkin'), { id: habit.id });
  assert.equal(emptyBody.status, 200, JSON.stringify(emptyBody.body));
  const arrayBody = await call(routes.checkin.POST, request('POST', '/api/tomorrow/habits/' + habit.id + '/checkin', { body: '[]' }), { id: habit.id });
  assert.equal(arrayBody.status, 400);
});

test('迁移 054 三张表已建，down 文件覆盖三张表（DROP）', () => {
  const db = globalThis.__todaySqlite;
  assert.ok(db, '主库连接应已建立');
  const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((row) => row.name));
  for (const table of ['tomorrow_habits', 'tomorrow_habit_checkins', 'tomorrow_goals']) assert.ok(tables.has(table), table);
  const applied = db.prepare('SELECT version FROM schema_migrations').all().map((row) => row.version);
  assert.ok(applied.includes('054_habits_goals.sql'), '054 必须记入 schema_migrations');

  const downPath = path.join(ROOT, 'server/data/migrations/down/054_habits_goals.down.sql');
  const down = fs.readFileSync(downPath, 'utf8');
  for (const table of ['tomorrow_habits', 'tomorrow_habit_checkins', 'tomorrow_goals']) {
    assert.match(down, new RegExp('DROP TABLE IF EXISTS ' + table), table);
  }
  assert.ok(!fs.existsSync(path.join(ROOT, 'server/data/migrations/054_habits_goals.down.sql')), 'down 不能放在迁移目录根（会被当新迁移执行）');
});
