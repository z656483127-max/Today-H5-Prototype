// ui-views.test.mjs —— B1：UI manifest + 4 个只读 View 的纯 builder golden 与路由契约测试。
// 覆盖：
//   · builder：today 合并/排序/tie-break/逾期/例程触发/空数据；tasks 五组分组/组内排序/无 dueAt/ISO/稳定/例程排序；
//     memory 计数/可见集/可选 files/voiceNotes；inbox 映射/未读/actionRoute；ui-manifest habits/authn/voice/push 两态。
//   · 路由：401/403/400、owner 隔离（demo 单 owner + authn 双 owner）、响应形状、Cache-Control private,no-store、
//     旧接口（/api/tomorrow/tasks、/api/tomorrow/notifications）不动由既有测试覆盖。
// 隔离：临时 sqlite + JSON 域路径（mkdtemp），不写主仓 data；不启服务、不联网、不调模型。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uiviews-'));
const storeDir = path.join(dir, 'store');
fs.mkdirSync(storeDir, { recursive: true });
fs.mkdirSync(path.join(dir, 'legacy'), { recursive: true });

Object.assign(process.env, {
  STORE_BACKEND: 'sqlite',
  STORE_DATA_DIR: storeDir,
  LEGACY_STORE_DIR: path.join(dir, 'legacy'),
  P5_STORE_PATH: path.join(dir, 'p5.sqlite'),
  TOMORROW_STATE_PATH: path.join(dir, 'tomorrow-state.json'),
  TOMORROW_MEMORY_PATH: path.join(dir, 'memory.json'),
  TOMORROW_SCENE_PATH: path.join(dir, 'scene-state.json'),
  TOMORROW_PROFILE_PATH: path.join(dir, 'profile.json'),
  TOMORROW_ROUTINES_PATH: path.join(dir, 'routines.json'),
  TOMORROW_MEMORY_FILES_PATH: path.join(dir, 'memory-files.json'),
  TOMORROW_VOICE_NOTES_PATH: path.join(dir, 'voice-notes.json'),
  TOMORROW_WORK_NOTIFICATIONS_PATH: path.join(dir, 'work-notifications.json'),
  TOMORROW_MESSAGES_PATH: path.join(dir, 'messages.json'),
  TOMORROW_CONVERSATIONS_PATH: path.join(dir, 'conversations.json'),
  TOMORROW_SUPPRESSION_PATH: path.join(dir, 'suppression.json'),
  TOMORROW_WORK_ARTIFACTS_PATH: path.join(dir, 'work-artifacts.json'),
  TOMORROW_QUOTA_PATH: path.join(dir, 'quota.json'),
  TOMORROW_AUTHN_DB: path.join(dir, 'authn.sqlite'),
  TOMORROW_AUTHN_ALLOW_HTTP_LOOPBACK: '1',
  P5_SESSION_SECRET: 'ui-views-test-secret',
  TOMORROW_DEMO_SESSION: '1',
  SCHEDULER_ENABLED: '0',
  REAL_MODEL_ENABLED: '0',
});
for (const key of ['TOMORROW_DEMO_ACTOR', 'TOMORROW_HABITS', 'TOMORROW_AUTHN_ENABLED', 'TOMORROW_ASR_ENABLED', 'TOMORROW_TTS_ENABLED',
  'DASHSCOPE_API_KEY', 'VOLC_TTS_APP_ID', 'VOLC_TTS_ACCESS_TOKEN', 'PUSH_VAPID_PRIVATE']) delete process.env[key];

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
const authn = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'authn', 'index.js')).href);
const storeMod = await import(pathToFileURL(path.join(ROOT, 'server', 'store', 'index.js')).href);
const rawStore = storeMod.store;
const views = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'application', 'uiViews.js')).href);
const manifest = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'application', 'uiManifest.js')).href);
const eventService = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'application', 'scheduleEvents.js')).href);
const routineService = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'routines', 'service.js')).href);
const memoryMod = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'memory.js')).href);
const businessDay = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'businessDay.js')).href);
const route = async (p) => import(pathToFileURL(path.join(ROOT, 'app', 'api', 'tomorrow', ...p.split('/'), 'route.js')).href);
const manifestRoute = await route('ui-manifest');
const todayRoute = await route('views/today');
const tasksRoute = await route('views/tasks');
const memoryRoute = await route('views/memory');
const inboxRoute = await route('views/inbox');

const TOKEN = auth.issueSession('demo-operator');
const OTHER_TOKEN = auth.issueSession('other-owner');
const DAY = '2026-12-16'; // 周三

const mk = (url, { token = TOKEN, cookie, method = 'GET' } = {}) => new Request('http://127.0.0.1:3912' + url, {
  method,
  headers: { ...(token ? { 'x-p5-session': token } : {}), ...(cookie ? { cookie } : {}) },
});
const call = async (res) => ({ status: res.status, headers: Object.fromEntries(res.headers), body: await res.json().catch(() => null) });
const callRoute = async (handler, url, opts) => call(await handler.GET(mk(url, opts)));
const assertNoStore = (r, label) => {
  const cc = String(r.headers['cache-control'] || '');
  assert.match(cc, /private/, label + ' Cache-Control 缺 private');
  assert.match(cc, /no-store/, label + ' Cache-Control 缺 no-store');
};

test.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} });

// ── 0. 纯 builder golden 夹具 ────────────────────────────────────────────────────
function todayFixtures() {
  const bounds = views.dayBoundsOf(DAY);
  const at = (h, m = 0) => bounds.startMs + h * 3600e3 + m * 60e3;
  const events = [
    { id: 'ev-tie', dayKey: DAY, start: new Date(at(9)).toISOString(), title: '晨会', location: '会议室A', allDay: false },
    { id: 'ev-allday', dayKey: DAY, start: new Date(at(10)).toISOString(), title: '全天活动', location: '', allDay: true },
    { id: 'ev-other', dayKey: '2026-12-17', start: new Date(at(9) + 86400e3).toISOString(), title: '明天日程', location: '', allDay: false },
  ];
  const routines = [
    { id: 'r-daily', title: '吃维生素', enabled: true, schedule: { type: 'daily', at: '09:00' } },
    { id: 'r-weekly', title: '周会例程', enabled: true, schedule: { type: 'weekly', at: '10:00', days: [3] } },
    { id: 'r-weekly-no', title: '周一例程', enabled: true, schedule: { type: 'weekly', at: '11:00', days: [1] } },
    { id: 'r-monthly', title: '月报例程', enabled: true, schedule: { type: 'monthly', at: '12:00', day: 16 } },
    { id: 'r-monthly-no', title: '月底例程', enabled: true, schedule: { type: 'monthly', at: '12:00', day: 28 } },
    { id: 'r-once', title: '一次性例程', enabled: true, schedule: { type: 'once', at: '13:00', date: DAY } },
    { id: 'r-once-no', title: '昨天一次性', enabled: true, schedule: { type: 'once', at: '13:00', date: '2026-12-15' } },
    { id: 'r-off', title: '停用例程', enabled: false, schedule: { type: 'daily', at: '08:00' } },
    { id: 'r-bad', title: '坏例程', enabled: true, schedule: { type: 'daily', at: '25:00' } },
  ];
  const tasks = [
    { id: 't-allday', title: '全天待办', disposition: 'pending', dueAt: at(0), duePrecision: 'day', salience: { phase: 'today' } },
    { id: 't-tie', title: '交房租', disposition: 'pending', dueAt: at(9), duePrecision: 'minute', salience: { phase: 'today' } },
    { id: 't-14', title: '下午任务', disposition: 'pending', dueAt: at(14), duePrecision: 'minute', salience: { phase: 'today' } },
    { id: 't-overdue', title: '给客户回电话', disposition: 'pending', dueAt: at(-2), duePrecision: 'minute', salience: { phase: 'overdue' } },
    { id: 't-review', title: '昨天开会', disposition: 'pending', dueAt: at(-1), duePrecision: 'minute', salience: { phase: 'review' } },
    { id: 't-done', title: '已办完', disposition: 'done', dueAt: at(9), duePrecision: 'minute', salience: { phase: 'overdue' } },
    { id: 't-muted', title: '不再提醒', disposition: 'muted', dueAt: at(9), duePrecision: 'minute', salience: { phase: 'today' } },
    { id: 't-nodue', title: '没时间', disposition: 'pending', dueAt: null, salience: { phase: 'open' } },
  ];
  return { events, routines, tasks };
}

// ── 1. ui-manifest 纯 builder：两态 ─────────────────────────────────────────────
test('ui-manifest builder：开关两态（habits/authn/voice/push）与模块/分组形状', () => {
  const onKey = Buffer.alloc(32, 7).toString('base64url');
  const on = manifest.buildUiManifest({
    env: {
      TOMORROW_HABITS: '1', TOMORROW_AUTHN_ENABLED: '1',
      TOMORROW_ASR_ENABLED: '1', DASHSCOPE_API_KEY: 'sk-fixture',
      PUSH_VAPID_PRIVATE: onKey,
    },
    nowMs: 0,
  });
  assert.equal(on.object, 'ui-manifest');
  assert.equal(on.schemaVersion, 1);
  assert.equal(on.generatedAt, '1970-01-01T00:00:00.000Z');
  assert.equal(on.authn, true);
  assert.deepEqual(on.features, { habits: true, goals: true, voice: true, voiceNotes: true, push: true, authn: true });
  assert.deepEqual(on.modules.map((m) => m.id), ['chat', 'today', 'tasks', 'memory', 'mine', 'habits', 'goals']);
  for (const id of ['chat', 'today', 'tasks', 'memory', 'mine']) {
    const mod = on.modules.find((m) => m.id === id);
    assert.equal(mod.enabled, true, id + ' 应启用');
    assert.equal(typeof mod.title, 'string');
    assert.ok(mod.title.length > 0);
  }
  for (const id of ['habits', 'goals']) {
    const mod = on.modules.find((m) => m.id === id);
    assert.equal(mod.enabled, true, id + ' 随 TOMORROW_HABITS 启用');
    assert.equal('reason' in mod, false, '启用时不带 reason');
  }
  assert.deepEqual(on.groups.map((g) => g.id), ['primary', 'growth']);
  assert.deepEqual(on.groups[0].modules, ['chat', 'today', 'tasks', 'memory', 'mine']);
  assert.deepEqual(on.groups[1].modules, ['habits', 'goals']);

  const off = manifest.buildUiManifest({ env: {}, nowMs: 0 });
  assert.equal(off.authn, false);
  assert.deepEqual(off.features, { habits: false, goals: false, voice: false, voiceNotes: true, push: false, authn: false });
  for (const id of ['habits', 'goals']) {
    const mod = off.modules.find((m) => m.id === id);
    assert.equal(mod.enabled, false, id + ' 默认关闭');
    assert.equal(mod.reason, 'feature_disabled');
  }
  for (const id of ['chat', 'today', 'tasks', 'memory', 'mine']) assert.equal(off.modules.find((m) => m.id === id).enabled, true);

  // 非严格 '1' 不算开启；ASR 开但无 key / VAPID 私钥格式不对都不算可用。
  const partial = manifest.buildUiManifest({
    env: {
      TOMORROW_HABITS: 'true', TOMORROW_AUTHN_ENABLED: 'true',
      TOMORROW_ASR_ENABLED: '1', TOMORROW_TTS_ENABLED: '1', PUSH_VAPID_PRIVATE: 'not-a-32-byte-key',
    },
    nowMs: 0,
  });
  assert.equal(partial.authn, false);
  assert.equal(partial.features.habits, false);
  assert.equal(partial.features.goals, false);
  assert.equal(partial.features.voice, false, '开关开但缺供应商凭据 → 实际不可用');
  assert.equal(partial.features.push, false, '无效 VAPID 私钥不算配置');
  assert.equal(partial.features.voiceNotes, true);
});

// ── 2. today 合并/排序/tie-break/逾期/例程触发/空数据 ─────────────────────────────
test('buildTodayTimeline golden：events+当天例程+当天到期任务；sortMs 升序、tie-break event<routine<task；逾期只计数', () => {
  const { events, routines, tasks } = todayFixtures();
  const out = views.buildTodayTimeline({ businessDate: DAY, events, routines, tasks });
  assert.deepEqual(out.rows.map((r) => r.id),
    ['t-allday', 'ev-tie', 'r-daily', 't-tie', 'ev-allday', 'r-weekly', 'r-monthly', 'r-once', 't-14']);
  assert.deepEqual(out.rows.map((r) => r.kind),
    ['task', 'event', 'routine', 'task', 'event', 'routine', 'routine', 'routine', 'task']);
  assert.deepEqual(out.rows.map((r) => r.time),
    ['全天', '09:00', '09:00', '09:00', '全天', '10:00', '12:00', '13:00', '14:00']);
  assert.deepEqual(out.rows.map((r) => r.label),
    ['待办', '日程', '例程', '待办', '日程', '例程', '例程', '例程', '待办']);
  assert.equal(out.rows[1].title, '晨会');
  assert.equal(out.rows[1].location, '会议室A');
  assert.equal(out.rows[0].location, '');
  // 逾期：overdue 计数 1；t-review 不进 timeline 也不计逾期；done/muted 不进 timeline 也不计逾期；无 dueAt 不出现。
  assert.deepEqual(out.counts, { events: 2, routines: 4, tasks: 3, overdue: 1 });
  const ids = out.rows.map((r) => r.id);
  for (const hidden of ['t-overdue', 't-review', 't-done', 't-muted', 't-nodue', 'ev-other', 'r-weekly-no', 'r-monthly-no', 'r-once-no', 'r-off', 'r-bad']) {
    assert.ok(!ids.includes(hidden), hidden + ' 不应进 timeline');
  }
});

test('buildTodayTimeline：取 dayStart 边界（当天 00:00 属于当天，前一天 23:59 属于逾期/不计）', () => {
  const bounds = views.dayBoundsOf(DAY);
  const rows0 = views.buildTodayTimeline({
    businessDate: DAY, events: [], routines: [],
    tasks: [
      { id: 'at-start', title: '零点', dueAt: bounds.startMs, duePrecision: 'minute', disposition: 'pending', salience: { phase: 'today' } },
      { id: 'just-before', title: '前一秒', dueAt: bounds.startMs - 1, duePrecision: 'minute', disposition: 'pending', salience: { phase: 'overdue' } },
      { id: 'next-day', title: '次日零点', dueAt: bounds.endMs, duePrecision: 'minute', disposition: 'pending', salience: { phase: 'upcoming' } },
    ],
  });
  assert.deepEqual(rows0.rows.map((r) => r.id), ['at-start']);
  assert.deepEqual(rows0.counts, { events: 0, routines: 0, tasks: 1, overdue: 1 });
  assert.equal(rows0.rows[0].time, '00:00');
});

test('buildTodayView golden：brief 投影/firstCard/dataVersion/空数据', () => {
  const { events, routines, tasks } = todayFixtures();
  const brief = {
    businessDate: DAY, dataVersion: 'sha256:brief-fixture',
    counts: { cards: 2, firstCard: { id: 't-tie', title: '交房租' }, pendingTasks: 3 },
    liveText: '今天有 2 张卡片等你看，最上面是「交房租」。', morning: '早报文案', evening: '晚报文案', health: '身体状态：还好', asOf: '2026-12-16T01:00:00.000Z',
  };
  const args = { businessDate: DAY, brief, events, routines, tasks, nowMs: Date.UTC(2026, 11, 16, 1, 0, 0) };
  const body = views.buildTodayView(args);
  assert.deepEqual(Object.keys(body).sort(),
    ['brief', 'businessDate', 'counts', 'dataVersion', 'firstCard', 'generatedAt', 'object', 'schemaVersion', 'timeZone', 'timeline']);
  assert.equal(body.object, 'today-view');
  assert.equal(body.schemaVersion, 1);
  assert.equal(body.businessDate, DAY);
  assert.equal(body.timeZone, 'Asia/Shanghai');
  assert.equal(body.generatedAt, '2026-12-16T01:00:00.000Z');
  assert.match(body.dataVersion, /^sha256:[0-9a-f]{64}$/);
  assert.deepEqual(Object.keys(body.brief).sort(), ['counts', 'evening', 'liveText', 'morning']);
  assert.deepEqual(body.brief.counts, brief.counts);
  assert.equal(body.brief.liveText, brief.liveText);
  assert.equal(body.brief.morning, '早报文案');
  assert.equal(body.brief.evening, '晚报文案');
  assert.deepEqual(body.firstCard, { id: 't-tie', title: '交房租' });
  assert.deepEqual(body.timeline.map((x) => x.id),
    ['t-allday', 'ev-tie', 'r-daily', 't-tie', 'ev-allday', 'r-weekly', 'r-monthly', 'r-once', 't-14']);
  assert.deepEqual(body.counts, { events: 2, routines: 4, tasks: 3, overdue: 1 });
  for (const row of body.timeline) {
    assert.deepEqual(Object.keys(row).sort(), ['id', 'kind', 'label', 'location', 'sortMs', 'time', 'title']);
    assert.equal(typeof row.sortMs, 'number');
  }

  const again = views.buildTodayView(args);
  assert.equal(again.dataVersion, body.dataVersion, '同输入 dataVersion 稳定');
  const changed = views.buildTodayView({ ...args, events: events.map((e) => (e.id === 'ev-tie' ? { ...e, title: '晨会（改）' } : e)) });
  assert.notEqual(changed.dataVersion, body.dataVersion, 'timeline 内容变化 dataVersion 变化');

  const empty = views.buildTodayView({ businessDate: DAY, brief: null, events: [], routines: [], tasks: [], nowMs: 0 });
  assert.deepEqual(empty.timeline, []);
  assert.deepEqual(empty.counts, { events: 0, routines: 0, tasks: 0, overdue: 0 });
  assert.deepEqual(empty.brief, { counts: { cards: 0, firstCard: null, pendingTasks: 0 }, liveText: '', morning: '', evening: '' });
  assert.equal(empty.firstCard, null);
  assert.equal(empty.generatedAt, '1970-01-01T00:00:00.000Z');
});

// ── 3. tasks 分组/排序/无 dueAt/稳定/例程排序 ────────────────────────────────────
test('buildTaskListView golden：R10.3 五组顺序/标题/collapsed；组内 dueAt 升序（无 dueAt 最后、稳定）', () => {
  const tasks = [
    { id: 'a', disposition: 'pending', dueAt: 300, salience: { phase: 'overdue' } },
    { id: 'b', disposition: 'pending', dueAt: 500, salience: { phase: 'upcoming' } },
    { id: 'c', disposition: 'pending', dueAt: 900, salience: { phase: 'confirm' } },
    { id: 'd', disposition: 'pending', dueAt: 100, salience: { phase: 'dormant' } },
    { id: 'e', disposition: 'done', salience: null },
    { id: 'f', disposition: 'pending', dueAt: 800, salience: { phase: 'today' } },
    { id: 'g', disposition: 'pending', dueAt: 400, salience: { phase: 'due' } },
    { id: 'h', disposition: 'pending', dueAt: 200, salience: { phase: 'overdue' } },
    { id: 'i', disposition: 'pending', salience: { phase: 'open' } },
    { id: 'j', disposition: 'pending', dueAt: 600, salience: { phase: 'snoozed' } },
  ];
  const body = views.buildTaskListView({ tasks, routines: [] });
  assert.deepEqual(Object.keys(body).sort(), ['counts', 'object', 'routines', 'schemaVersion', 'sections']);
  assert.equal(body.object, 'task-list-view');
  assert.equal(body.schemaVersion, 1);
  assert.deepEqual(body.sections.map((s) => s.id), ['overdue', 'today', 'upcoming', 'ask', 'expired']);
  assert.deepEqual(body.sections.map((s) => s.title), ['已逾期 · 还能补', '今天', '接下来', '问一句', '已过期 / 较早']);
  assert.deepEqual(body.sections.map((s) => s.collapsed), [false, false, false, false, true]);
  assert.deepEqual(body.sections.map((s) => s.items.map((t) => t.id)), [
    ['h', 'a', 'g'], // overdue: dueAt 200,300,400
    ['f'],
    ['b', 'j', 'i'], // upcoming: 500,600,无 dueAt 最后
    ['c'],
    ['d', 'e'], // expired: dueAt 100 再 无 dueAt（稳定）
  ]);
  assert.deepEqual(body.counts, { overdue: 3, today: 1, upcoming: 3, ask: 1, expired: 2, total: 10, routines: 0 });
  assert.deepEqual(body.routines, { items: [] });
});

test('buildTaskListView：只排除 disp=muted；不按 taskType 过滤；ISO dueAt/未知 phase/无 salience 归 expired；空数据', () => {
  const iso = '2026-12-16T10:00:00+08:00';
  const body = views.buildTaskListView({
    tasks: [
      { id: 'm1', disp: { key: 'muted' }, salience: { phase: 'today' } },
      { id: 'm2', disposition: 'muted', salience: { phase: 'today' } },
      { id: 'bg', taskType: 'background', disposition: 'pending', dueAt: iso, salience: { phase: 'upcoming' } },
      { id: 'done', disposition: 'done', salience: null },
      { id: 'cancelled', disposition: 'cancelled', salience: null },
      { id: 'unknown', disposition: 'pending', dueAt: '2026-12-17T10:00:00+08:00', salience: { phase: 'nonsense' } },
    ],
    routines: [],
  });
  assert.deepEqual(body.sections.map((s) => [s.id, s.items.map((t) => t.id)]), [
    ['upcoming', ['bg']],
    ['expired', ['unknown', 'done', 'cancelled']],
  ]);
  assert.deepEqual(body.counts, { overdue: 0, today: 0, upcoming: 1, ask: 0, expired: 3, total: 4, routines: 0 });
  assert.equal(body.sections[1].collapsed, true);

  const empty = views.buildTaskListView({ tasks: [], routines: [] });
  assert.deepEqual(empty.sections, []);
  assert.deepEqual(empty.counts, { overdue: 0, today: 0, upcoming: 0, ask: 0, expired: 0, total: 0, routines: 0 });
});

test('buildTaskListView：例程按 nextRunAt 升序（其次 schedule.at、title），无 nextRunAt 排最后', () => {
  const routines = [
    { id: 'r1', title: 'B', nextRunAt: '2026-12-16T09:00:00+08:00', schedule: { at: '09:00' } },
    { id: 'r2', title: 'A', nextRunAt: '2026-12-16T09:00:00+08:00', schedule: { at: '09:00' } },
    { id: 'r3', title: 'Z', nextRunAt: '2026-12-16T08:00:00+08:00', schedule: { at: '09:00' } },
    { id: 'r4', title: 'C', nextRunAt: null, schedule: { at: '07:00' } },
    { id: 'r5', title: 'D', nextRunAt: null, schedule: { at: '06:00' } },
    { id: 'r6', title: 'E', nextRunAt: null, schedule: null },
  ];
  const body = views.buildTaskListView({ tasks: [], routines });
  assert.deepEqual(body.routines.items.map((r) => r.id), ['r3', 'r2', 'r1', 'r6', 'r5', 'r4']);
  assert.equal(body.counts.routines, 6);
});

// ── 4. memory 计数/可见集/可选字段 ──────────────────────────────────────────────
test('buildMemoryView：counts 口径 + 隐藏/禁忌过滤 + files/voiceNotes 可选', () => {
  const topics = {
    groups: [{ topic: '饮食', count: 2 }, { topic: '工作', count: 1 }],
    goals: [{ factId: 'g1', text: '今年学会游泳', topic: '学习成长' }],
    byFact: { f1: { topic: '饮食', goal: false }, g1: { topic: '学习成长', goal: true } },
  };
  const facts = [
    { factId: 'f1', text: '喜欢乌龙茶', type: 'fact', topic: '饮食' },
    { factId: 'f2', text: '不吃香菜', type: 'fact', topic: '饮食' },
    { factId: 'g1', text: '今年学会游泳', type: 'goal', goal: true, topic: '学习成长' },
    { factId: 'h1', text: 'GA26 验收测试条目', factKind: 'meta_test' },
    { factId: 'h2', text: '我替你办成了：生成文件《a》', factKind: 'system_outcome' },
    { factId: 'h3', text: '助手替你完成', provenance: 'agent_accomplishment' },
    { factId: 'taboo1', text: '别再提香菜', type: 'taboo' },
  ];
  const files = [{ fileId: 'mf-1', name: '简历.txt' }];
  const voiceNotes = [{ id: 'voice-1', text: '语音原话', at: 1 }];
  const body = views.buildMemoryView({ topics, facts, files, voiceNotes });
  assert.deepEqual(Object.keys(body).sort(), ['counts', 'facts', 'files', 'object', 'schemaVersion', 'topics', 'voiceNotes']);
  assert.equal(body.object, 'memory-view');
  assert.equal(body.schemaVersion, 1);
  assert.deepEqual(body.topics, topics);
  assert.deepEqual(body.facts.map((f) => f.factId), ['f1', 'f2', 'g1']);
  assert.deepEqual(body.files, files);
  assert.deepEqual(body.voiceNotes, voiceNotes);
  assert.deepEqual(body.counts, { facts: 3, topics: 2, goals: 1 });

  const noOptional = views.buildMemoryView({ topics, facts });
  assert.deepEqual(Object.keys(noOptional).sort(), ['counts', 'facts', 'object', 'schemaVersion', 'topics']);
  assert.equal('files' in noOptional, false);
  assert.equal('voiceNotes' in noOptional, false);
  assert.deepEqual(noOptional.counts, { facts: 3, topics: 2, goals: 1 });

  const emptyOptional = views.buildMemoryView({ topics: { groups: [], goals: [], byFact: {} }, facts: [], files: [], voiceNotes: [] });
  assert.deepEqual(emptyOptional.files, []);
  assert.deepEqual(emptyOptional.voiceNotes, []);
  assert.deepEqual(emptyOptional.counts, { facts: 0, topics: 0, goals: 0 });
});

// ── 5. inbox 映射/未读/actionRoute（task-126：保留 refId/occurrenceStart/安全 meta 与可定位深链） ──
test('buildInboxView：白名单字段/unread/actionRoute；total、unread 透传或由 items 计算；空数据', () => {
  const raw = [
    { id: 'n1', kind: 'task_due', refId: 'task-1', title: '交房租', text: '到点提醒：交房租', fireAt: '2026-12-16T01:00:00.000Z', seenAt: null, owner: 'secret-owner', meta: { taskId: 'task-1' } },
    { id: 'n2', kind: 'routine', refId: 'routine-1', title: '吃药', text: '定时任务到点：吃药', fireAt: '2026-12-16T00:30:00.000Z', seenAt: '2026-12-16T00:35:00.000Z', meta: {} },
    { id: 'n3', kind: 'reminder', refId: 'ev-1', title: '晨会', text: '提前 15 分钟提醒：晨会', fireAt: '2026-12-16T00:00:00.000Z', seenAt: null, meta: {} },
    { id: 'n4', kind: 'task_due', refId: '', title: '无 ref', text: 'x', fireAt: '2026-12-15T23:00:00.000Z', seenAt: null, meta: {} },
  ];
  const body = views.buildInboxView({ items: raw, total: 4, unread: 3, nowMs: Date.UTC(2026, 11, 16, 2, 0, 0) });
  assert.deepEqual(Object.keys(body).sort(), ['items', 'object', 'schemaVersion', 'serverNow', 'total', 'unread']);
  assert.equal(body.object, 'inbox-view');
  assert.equal(body.schemaVersion, 1);
  assert.equal(body.total, 4);
  assert.equal(body.unread, 3);
  assert.equal(body.serverNow, '2026-12-16T02:00:00.000Z');
  for (const item of body.items) {
    assert.deepEqual(Object.keys(item).sort(), ['actionRoute', 'fireAt', 'id', 'kind', 'meta', 'occurrenceStart', 'refId', 'seenAt', 'text', 'title', 'unread']);
    assert.equal('owner' in item, false);
  }
  assert.deepEqual(body.items.map((x) => x.refId), ['task-1', 'routine-1', 'ev-1', '']);
  assert.deepEqual(body.items.map((x) => x.occurrenceStart), [null, null, null, null]);
  assert.deepEqual(body.items.map((x) => x.meta), [{ taskId: 'task-1' }, {}, {}, {}]);
  assert.deepEqual(body.items.map((x) => x.unread), [true, false, true, true]);
  assert.deepEqual(body.items.map((x) => x.actionRoute), [
    '/tomorrow.html?tab=tasks&taskId=task-1',
    '/tomorrow.html?tab=tasks&routineId=routine-1',
    '/tomorrow.html?tab=mine&date=2026-12-16&eventId=ev-1',
    '/tomorrow.html?tab=tasks',
  ]);

  const computed = views.buildInboxView({ items: raw, nowMs: 0 });
  assert.equal(computed.total, 4);
  assert.equal(computed.unread, 3);
  const empty = views.buildInboxView({ items: [], nowMs: 0 });
  assert.deepEqual(empty.items, []);
  assert.equal(empty.total, 0);
  assert.equal(empty.unread, 0);
});

test('task-126 inbox 深链：跨午夜提醒按 occurrenceStart 换算上海日期（不是 fireAt 的 UTC 日）；只输出安全定位字段', () => {
  const body = views.buildInboxView({
    items: [{
      id: 'ntf-midnight', owner: 'secret-owner', kind: 'reminder', refId: 'ev-mid',
      title: '零点复诊', text: '提前 15 分钟提醒：零点复诊',
      fireAt: '2026-12-18T15:50:00.000Z', // 上海 12-18 23:50
      seenAt: null,
      meta: { eventId: 'ev-mid', occurrenceStart: '2026-12-18T16:05:00.000Z', start: '2026-12-18T16:05:00.000Z', minutesBefore: 15, owner: 'secret-owner', token: 'do-not-leak' },
      sourceObject: { type: 'scheduleEvent', id: 'ev-mid' },
    }],
    nowMs: Date.UTC(2026, 11, 18, 15, 55, 0),
  });
  const item = body.items[0];
  assert.equal(item.refId, 'ev-mid');
  assert.equal(item.occurrenceStart, '2026-12-18T16:05:00.000Z');
  assert.equal(item.actionRoute, '/tomorrow.html?tab=mine&date=2026-12-19&eventId=ev-mid', '跨午夜发生日必须是 12-19');
  assert.deepEqual(item.meta, { eventId: 'ev-mid', occurrenceStart: '2026-12-18T16:05:00.000Z', start: '2026-12-18T16:05:00.000Z', minutesBefore: 15 });
  assert.equal('owner' in item, false);
  assert.equal(JSON.stringify(body).includes('secret-owner'), false);
  assert.equal(JSON.stringify(body).includes('do-not-leak'), false);
});

// ── 6. 路由鉴权：401 / demo 403 / Cache-Control ─────────────────────────────────
const ROUTES = [
  ['ui-manifest', manifestRoute, '/api/tomorrow/ui-manifest'],
  ['views/today', todayRoute, '/api/tomorrow/views/today'],
  ['views/tasks', tasksRoute, '/api/tomorrow/views/tasks'],
  ['views/memory', memoryRoute, '/api/tomorrow/views/memory'],
  ['views/inbox', inboxRoute, '/api/tomorrow/views/inbox'],
];

test('路由：无会话 → 401 demo.unauthorized（统一错误信封 + private,no-store）', async () => {
  for (const [name, handler, url] of ROUTES) {
    const r = await callRoute(handler, url, { token: null });
    assert.equal(r.status, 401, name);
    assert.equal(r.body.object, 'error', name);
    assert.equal(r.body.code, 'demo.unauthorized', name);
    assert.equal(typeof r.body.message, 'string', name);
    assertNoStore(r, name);
  }
});

test('路由：demo 单 owner 下非预期 actor → 403 demo.forbidden', async () => {
  for (const [name, handler, url] of ROUTES) {
    const r = await callRoute(handler, url, { token: OTHER_TOKEN });
    assert.equal(r.status, 403, name);
    assert.equal(r.body.object, 'error', name);
    assert.equal(r.body.code, 'demo.forbidden', name);
    assertNoStore(r, name);
  }
});

// ── 7. 路由 ui-manifest：habits 开关两态 ────────────────────────────────────────
test('路由 ui-manifest：200 形状 + TOMORROW_HABITS 两态（habits/goals enabled/reason）', async () => {
  delete process.env.TOMORROW_HABITS;
  delete process.env.TOMORROW_AUTHN_ENABLED;
  try {
    const off = await callRoute(manifestRoute, '/api/tomorrow/ui-manifest', { token: TOKEN });
    assert.equal(off.status, 200);
    assertNoStore(off, 'ui-manifest');
    assert.equal(off.body.object, 'ui-manifest');
    assert.equal(off.body.schemaVersion, 1);
    assert.match(off.body.generatedAt, /^\d{4}-\d{2}-\d{2}T/);
    assert.equal(off.body.authn, false);
    assert.equal(off.body.features.authn, false);
    assert.equal(off.body.features.habits, false);
    assert.equal(off.body.features.goals, false);
    for (const id of ['today', 'tasks', 'memory', 'mine', 'chat']) {
      assert.ok(off.body.modules.some((m) => m.id === id && m.enabled === true), '缺模块或不启用：' + id);
    }
    for (const id of ['habits', 'goals']) {
      const mod = off.body.modules.find((m) => m.id === id);
      assert.equal(mod.enabled, false);
      assert.equal(mod.reason, 'feature_disabled');
    }

    process.env.TOMORROW_HABITS = '1';
    const on = await callRoute(manifestRoute, '/api/tomorrow/ui-manifest', { token: TOKEN });
    assert.equal(on.status, 200);
    assert.equal(on.body.authn, false);
    assert.equal(on.body.features.habits, true);
    assert.equal(on.body.features.goals, true);
    for (const id of ['habits', 'goals']) {
      const mod = on.body.modules.find((m) => m.id === id);
      assert.equal(mod.enabled, true);
      assert.equal('reason' in mod, false);
    }
  } finally {
    delete process.env.TOMORROW_HABITS;
  }
});

// ── 8. 路由 inbox：与 notifications 同源；未读/actionRoute/limit ────────────────
test('路由 inbox：200 形状、未读计数、actionRoute（真实深链）、limit 透传', async () => {
  const items = [
    { id: 'ntf-demo-task', owner: 'demo-operator', kind: 'task_due', refId: 'task-inbox-1', title: '交房租', text: '到点提醒：交房租', fireAt: '2026-12-16T01:00:00.000Z', meta: { taskId: 'task-inbox-1' }, createdAt: '2026-12-16T01:00:00.000Z', seenAt: null },
    { id: 'ntf-demo-routine', owner: 'demo-operator', kind: 'routine', refId: 'routine-inbox-1', title: '吃药', text: '定时任务到点：吃药', fireAt: '2026-12-16T00:30:00.000Z', meta: {}, createdAt: '2026-12-16T00:30:00.000Z', seenAt: '2026-12-16T00:35:00.000Z' },
    { id: 'ntf-demo-reminder', owner: 'demo-operator', kind: 'reminder', refId: 'ev-inbox-1', title: '晨会', text: '提前 15 分钟提醒：晨会', fireAt: '2026-12-16T00:00:00.000Z', meta: {}, createdAt: '2026-12-16T00:00:00.000Z', seenAt: null },
  ];
  fs.writeFileSync(process.env.TOMORROW_WORK_NOTIFICATIONS_PATH, JSON.stringify({ version: 1, items }));
  const r = await callRoute(inboxRoute, '/api/tomorrow/views/inbox', { token: TOKEN });
  assert.equal(r.status, 200);
  assertNoStore(r, 'views/inbox');
  assert.equal(r.body.object, 'inbox-view');
  assert.equal(r.body.schemaVersion, 1);
  assert.equal(r.body.total, 3);
  assert.equal(r.body.unread, 2);
  assert.match(r.body.serverNow, /^\d{4}-\d{2}-\d{2}T/);
  assert.deepEqual(r.body.items.map((x) => x.id), ['ntf-demo-task', 'ntf-demo-routine', 'ntf-demo-reminder']);
  assert.deepEqual(r.body.items.map((x) => x.unread), [true, false, true]);
  assert.deepEqual(r.body.items.map((x) => x.actionRoute), [
    '/tomorrow.html?tab=tasks&taskId=task-inbox-1',
    '/tomorrow.html?tab=tasks&routineId=routine-inbox-1',
    '/tomorrow.html?tab=mine&date=2026-12-16&eventId=ev-inbox-1',
  ]);
  assert.equal(r.body.items.find((x) => x.id === 'ntf-demo-routine').seenAt, '2026-12-16T00:35:00.000Z');

  const limited = await callRoute(inboxRoute, '/api/tomorrow/views/inbox?limit=1', { token: TOKEN });
  assert.equal(limited.status, 200);
  assert.equal(limited.body.items.length, 1);
  assert.equal(limited.body.total, 3, 'total 为过滤后全量，不是当前页');
  assert.equal(limited.body.unread, 2, 'unread 为过滤后全量未读');
});

// ── 9. 路由 today：400 非法 date ────────────────────────────────────────────────
test('路由 today：date 非法/不存在 → 400 demo.invalid_input', async () => {
  for (const bad of ['2026-02-30', '2026-13-01', '2026-12-16T00:00:00Z', 'not-a-date', '2026-1-5']) {
    const r = await callRoute(todayRoute, '/api/tomorrow/views/today?date=' + encodeURIComponent(bad), { token: TOKEN });
    assert.equal(r.status, 400, bad);
    assert.equal(r.body.object, 'error', bad);
    assert.equal(r.body.code, 'demo.invalid_input', bad);
    assertNoStore(r, 'views/today?date=' + bad);
  }
});

// ── 10. 共享 demo 数据（today / tasks 路由真实读链） ────────────────────────────
let demoSeedPromise = null;
async function ensureDemoSeed() {
  if (demoSeedPromise) return demoSeedPromise;
  demoSeedPromise = (async () => {
    const day = businessDay.businessDayKey(Date.now(), 'Asia/Shanghai');
    const bounds = views.dayBoundsOf(day);
    const at = (h, m = 0) => bounds.startMs + h * 3600e3 + m * 60e3;
    const nowIso = new Date().toISOString();
    const ev = eventService.createEventFor('demo-operator', {
      title: 'B1 日程', start: new Date(at(12)).toISOString(), allDay: false, location: '会议室B',
    });
    assert.equal(ev.status, 201);
    const rt = routineService.createRoutine('demo-operator', { title: 'B1 例程', schedule: { type: 'daily', at: '09:00' } });
    assert.equal(rt.status, 200);
    const makeTask = (input) => rawStore.tasks.create({ description: 'fixture', status: 'queued', taskType: 'plan', labels: ['tomorrow-plan'], createdAt: nowIso, ...input });
    const tToday = makeTask({ id: 'plan-b1-today', name: 'B1 当天任务', dueAt: at(23, 30), duePrecision: 'minute' });
    assert.equal(tToday.ok, true);
    const tOverdue = makeTask({ id: 'plan-b1-overdue', name: '交房租', dueAt: at(-5 * 24, 10), duePrecision: 'minute' });
    assert.equal(tOverdue.ok, true);
    const tFuture = makeTask({ id: 'plan-b1-future', name: 'B1 未来任务', dueAt: at(3 * 24, 9), duePrecision: 'minute' });
    assert.equal(tFuture.ok, true);
    const tBg = rawStore.tasks.create({ id: 'bg-b1-future', name: 'B1 后台任务', description: 'fixture', status: 'queued', taskType: 'background', labels: ['bg'], createdAt: nowIso, dueAt: at(4 * 24, 9), duePrecision: 'minute' });
    assert.equal(tBg.ok, true);
    return {
      day, bounds, at,
      eventId: ev.body.event.id, routineId: rt.body.routine.id,
      todayTaskId: 'plan-b1-today', overdueTaskId: 'plan-b1-overdue', futureTaskId: 'plan-b1-future', bgTaskId: 'bg-b1-future',
    };
  })();
  return demoSeedPromise;
}

test('路由 today：复用 brief/events/routines/tasks 读链；timeline 排序/tie-break/逾期计数/形状', async () => {
  const seed = await ensureDemoSeed();
  const r = await callRoute(todayRoute, '/api/tomorrow/views/today', { token: TOKEN });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assertNoStore(r, 'views/today');
  assert.equal(r.body.object, 'today-view');
  assert.equal(r.body.schemaVersion, 1);
  assert.equal(r.body.businessDate, seed.day);
  assert.equal(r.body.timeZone, 'Asia/Shanghai');
  assert.match(r.body.generatedAt, /^\d{4}-\d{2}-\d{2}T/);
  assert.match(r.body.dataVersion, /^sha256:[0-9a-f]{64}$/);
  assert.deepEqual(Object.keys(r.body.brief).sort(), ['counts', 'evening', 'liveText', 'morning']);
  assert.equal(typeof r.body.brief.liveText, 'string');
  assert.equal(typeof r.body.brief.morning, 'string');
  assert.equal(typeof r.body.brief.evening, 'string');
  assert.equal(typeof r.body.brief.counts.cards, 'number');
  assert.equal(typeof r.body.brief.counts.pendingTasks, 'number');
  assert.equal(r.body.firstCard, r.body.brief.counts.firstCard);
  // 例程 09:00（daily）→ 日程 12:00 → 当天任务 23:30；逾期任务不进 timeline。
  assert.deepEqual(r.body.timeline.map((x) => [x.kind, x.time, x.title]), [
    ['routine', '09:00', 'B1 例程'],
    ['event', '12:00', 'B1 日程'],
    ['task', '23:30', 'B1 当天任务'],
  ]);
  // 日程 timeline id = 发生实例 id（eventId@ISO）；例程/待办用定义 id。
  assert.deepEqual(r.body.timeline.map((x) => x.kind === 'event' ? x.id.split('@')[0] : x.id), [seed.routineId, seed.eventId, seed.todayTaskId]);
  assert.match(r.body.timeline[1].id, new RegExp('^' + seed.eventId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '@'));
  assert.equal(r.body.timeline[1].location, '会议室B');
  assert.equal(r.body.timeline[0].location, '');
  assert.equal(r.body.timeline[2].location, '');
  assert.deepEqual(r.body.counts, { events: 1, routines: 1, tasks: 1, overdue: 1 });
  assert.ok(!r.body.timeline.some((x) => x.id === seed.overdueTaskId), '已逾期待办不进 timeline');
  assert.equal(r.body.brief.counts.pendingTasks, 3, '待处置=plan 且 pending（today/overdue/future）');

  // 可选 date：合法历史日期 200 且 businessDate 对齐（daily 例程当天触发；当天日程/任务不串日）。
  const dated = await callRoute(todayRoute, '/api/tomorrow/views/today?date=2026-01-15', { token: TOKEN });
  assert.equal(dated.status, 200, JSON.stringify(dated.body));
  assert.equal(dated.body.businessDate, '2026-01-15');
  assert.ok(dated.body.timeline.some((x) => x.id === seed.routineId), 'daily 例程在历史日期也触发');
  assert.ok(!dated.body.timeline.some((x) => x.id.startsWith(seed.eventId + '@') || x.id === seed.todayTaskId), '其它业务日不串入');
});

test('路由 tasks：分组/排序/全量字段保留/不按 taskType 过滤/muted 排除/例程排序', async () => {
  const seed = await ensureDemoSeed();
  const r = await callRoute(tasksRoute, '/api/tomorrow/views/tasks', { token: TOKEN });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assertNoStore(r, 'views/tasks');
  assert.deepEqual(Object.keys(r.body).sort(), ['counts', 'object', 'routines', 'schemaVersion', 'sections']);
  assert.equal(r.body.object, 'task-list-view');
  assert.equal(r.body.schemaVersion, 1);
  const all = r.body.sections.flatMap((s) => s.items);
  const ids = all.map((t) => t.id);
  for (const id of [seed.todayTaskId, seed.overdueTaskId, seed.futureTaskId, seed.bgTaskId]) {
    assert.ok(ids.includes(id), '缺任务：' + id);
    assert.equal(ids.filter((x) => x === id).length, 1, '任务只出现一次：' + id);
  }
  // 分组顺序/标题/折叠与经典 R10.3 一致；只渲染非空组。
  const sectionOrder = ['overdue', 'today', 'upcoming', 'ask', 'expired'];
  const indexOf = (id) => sectionOrder.indexOf(id);
  for (let i = 1; i < r.body.sections.length; i += 1) {
    assert.ok(indexOf(r.body.sections[i - 1].id) < indexOf(r.body.sections[i].id), '分组顺序必须按经典顺序');
  }
  for (const section of r.body.sections) {
    assert.equal(typeof section.title, 'string');
    assert.ok(section.items.length > 0);
    assert.equal(section.collapsed, section.id === 'expired');
  }
  const overdueSection = r.body.sections.find((s) => s.id === 'overdue');
  assert.ok(overdueSection && overdueSection.items.some((t) => t.id === seed.overdueTaskId), '交房租应归已逾期组');
  const futureItem = all.find((t) => t.id === seed.futureTaskId);
  assert.equal(futureItem.title, 'B1 未来任务');
  assert.equal(futureItem.name, 'B1 未来任务');
  assert.equal(futureItem.description, 'fixture');
  assert.deepEqual(futureItem.labels, ['tomorrow-plan']);
  assert.equal(futureItem.executionStatus, 'queued');
  assert.equal(futureItem.disposition, 'pending');
  assert.equal(typeof futureItem.dueAt, 'number');
  assert.equal(futureItem.duePrecision, 'minute');
  assert.ok(futureItem.salience && typeof futureItem.salience.phase === 'string', '保留 salience 供 UI 短标');
  const bgItem = all.find((t) => t.id === seed.bgTaskId);
  assert.equal(bgItem.taskType, 'background', '不按 taskType 过滤（lead 确认与服务端读模型一致）');
  // 组内 dueAt 升序（无 dueAt 最后）。
  for (const section of r.body.sections) {
    const dues = section.items.map((t) => (Number.isFinite(Number(t.dueAt)) && t.dueAt !== null ? Number(t.dueAt) : Infinity));
    for (let i = 1; i < dues.length; i += 1) assert.ok(dues[i - 1] <= dues[i], section.id + ' 组内 dueAt 未升序');
  }
  const countSum = ['overdue', 'today', 'upcoming', 'ask', 'expired'].reduce((n, k) => n + r.body.counts[k], 0);
  assert.equal(countSum, r.body.counts.total);
  assert.equal(r.body.counts.total, all.length);
  assert.ok(r.body.routines.items.some((x) => x.id === seed.routineId), '例程列表含已建例程');
  assert.equal(r.body.counts.routines, r.body.routines.items.length);
});

// ── 11. 路由 memory：事实/主题/目标/文件/语音笔记 + 可见集 ──────────────────────
test('路由 memory：200 形状、topics/facts/files/voiceNotes、counts 同源、隐藏/禁忌过滤', async () => {
  const store = memoryMod.createMemoryStore();
  const f1 = store.save('demo-operator', { text: '我喜欢喝乌龙茶', scope: 'global', topic: '饮食' });
  const f2 = store.save('demo-operator', { text: '我不吃香菜', scope: 'global', topic: '饮食' });
  const g1 = store.save('demo-operator', { text: '今年学会游泳', scope: 'global', type: 'goal', topic: '学习成长' });
  const taboo = store.save('demo-operator', { text: '别再提香菜', scope: 'global', type: 'taboo' });
  const hidden = store.save('demo-operator', { text: 'GA26 验收测试条目', scope: 'global' });
  for (const [name, res] of [['f1', f1], ['f2', f2], ['g1', g1], ['taboo', taboo], ['hidden', hidden]]) {
    assert.equal(res.ok, true, name + ' seed 失败：' + JSON.stringify(res));
  }
  fs.writeFileSync(process.env.TOMORROW_MEMORY_FILES_PATH, JSON.stringify({ version: 1, files: [
    { actor: 'demo-operator', fileId: 'mf-1', name: '简历.txt', chars: 12, status: 'done', createdAt: '2026-12-16T00:00:00.000Z', updatedAt: '2026-12-16T00:00:00.000Z', factIds: [f1.fact.factId], pendingAdded: 0, truncated: false },
  ] }));
  fs.writeFileSync(process.env.TOMORROW_VOICE_NOTES_PATH, JSON.stringify({ version: 1, actors: {
    'demo-operator': [{ id: 'voice-1', text: '语音转写原文', source: '语音 · 转写', at: 1790000000000 }],
  } }));

  const r = await callRoute(memoryRoute, '/api/tomorrow/views/memory', { token: TOKEN });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assertNoStore(r, 'views/memory');
  assert.deepEqual(Object.keys(r.body).sort(), ['counts', 'facts', 'files', 'object', 'schemaVersion', 'topics', 'voiceNotes']);
  assert.equal(r.body.object, 'memory-view');
  assert.equal(r.body.schemaVersion, 1);
  assert.deepEqual(Object.keys(r.body.topics).sort(), ['byFact', 'goals', 'groups']);
  // topics 直接复用 memoryTopicsFor：隐藏的 meta_test 无主题 → 归入「未归类」，故主题数 2（事实列表/计数仍按可见集=3）。
  assert.deepEqual(r.body.counts, { facts: 3, topics: 2, goals: 1 });
  assert.equal(r.body.facts.length, 3);
  assert.deepEqual(r.body.facts.map((f) => f.factId).sort(), [f1.fact.factId, f2.fact.factId, g1.fact.factId].sort());
  assert.ok(!r.body.facts.some((f) => f.factId === taboo.fact.factId), 'taboo 不进 facts');
  assert.ok(!r.body.facts.some((f) => f.factId === hidden.fact.factId), 'meta_test 隐藏项不进 facts');
  assert.deepEqual(r.body.topics.groups, [{ topic: '饮食', count: 2 }, { topic: '未归类', count: 1 }], '主题计数只算事实（R10.5），目标单列');
  assert.equal(r.body.topics.goals.length, 1);
  assert.equal(r.body.topics.goals[0].factId, g1.fact.factId);
  assert.equal(r.body.topics.goals[0].text, '今年学会游泳');
  assert.equal(r.body.topics.byFact[f1.fact.factId].goal, false);
  assert.equal(r.body.topics.byFact[g1.fact.factId].goal, true);
  assert.deepEqual(r.body.files.map((f) => f.fileId), ['mf-1']);
  assert.equal(r.body.files[0].name, '简历.txt');
  assert.deepEqual(r.body.voiceNotes.map((n) => n.id), ['voice-1']);
  assert.equal(r.body.voiceNotes[0].text, '语音转写原文');
});

// ── 12. authn 双 owner：owner 隔离 + manifest.authn=true ───────────────────────
test('authn 双 owner：5 个读口各自只看到本人数据；manifest authn=true；无 cookie 401', async () => {
  const password = 'ui-views-isolation-pass';
  process.env.TOMORROW_AUTHN_ENABLED = '1';
  try {
    const owners = [];
    for (const [username, marker] of [['ui-owner-a', '青陶'], ['ui-owner-b', '杉木']]) {
      const created = await authn.provisionAccount({ username, password });
      assert.equal(created.ok, true, 'provision ' + username);
      const login = await authn.loginAccount({ username, password });
      assert.equal(login.ok, true, 'login ' + username);
      owners.push({ cookie: 'tomorrow_session=' + login.token, ownerId: created.ownerId, marker });
    }
    const [a, b] = owners;
    const day = businessDay.businessDayKey(Date.now(), 'Asia/Shanghai');
    const bounds = views.dayBoundsOf(day);
    const at = (h, m = 0) => bounds.startMs + h * 3600e3 + m * 60e3;
    const nowIso = new Date().toISOString();

    for (const owner of owners) {
      const taskId = 'plan-authn-' + owner.ownerId;
      const createdTask = rawStore.tasks.create({
        id: taskId, name: owner.marker + '私密任务', description: 'authn fixture', status: 'queued',
        taskType: 'plan', labels: ['tomorrow-plan'], createdAt: nowIso, ownerId: owner.ownerId,
        dueAt: at(3 * 24, 9), duePrecision: 'minute',
      });
      assert.equal(createdTask.ok, true);
      const ev = eventService.createEventFor(owner.ownerId, { title: owner.marker + '私密日程', start: new Date(at(12)).toISOString(), allDay: false, location: 'A' });
      assert.equal(ev.status, 201);
      const rt = routineService.createRoutine(owner.ownerId, { title: owner.marker + '私密例程', schedule: { type: 'daily', at: '09:00' } });
      assert.equal(rt.status, 200);
      const fact = memoryMod.createMemoryStore().save(owner.ownerId, { text: owner.marker + '私密记忆', scope: 'global', topic: '饮食' });
      assert.equal(fact.ok, true);
      owner.taskId = taskId;
      owner.eventId = ev.body.event.id;
      owner.routineId = rt.body.routine.id;
      owner.factId = fact.fact.factId;
    }
    const fileEntry = (owner, suffix) => ({ actor: owner.ownerId, fileId: 'mf-' + suffix, name: owner.marker + '文件-' + suffix + '.txt', chars: 5, status: 'done', createdAt: nowIso, updatedAt: nowIso, factIds: [], pendingAdded: 0, truncated: false });
    fs.writeFileSync(process.env.TOMORROW_MEMORY_FILES_PATH, JSON.stringify({ version: 1, files: [fileEntry(a, 'a'), fileEntry(b, 'b')] }));
    fs.writeFileSync(process.env.TOMORROW_VOICE_NOTES_PATH, JSON.stringify({ version: 1, actors: {
      [a.ownerId]: [{ id: 'voice-a', text: a.marker + '语音原话', source: '语音 · 转写', at: 1 }],
      [b.ownerId]: [{ id: 'voice-b', text: b.marker + '语音原话', source: '语音 · 转写', at: 2 }],
    } }));
    const notifications = owners.map((owner, i) => ({
      id: 'ntf-authn-' + i, owner: owner.ownerId, kind: 'task_due', refId: owner.taskId,
      title: owner.marker + '提醒', text: '到点提醒：' + owner.marker,
      fireAt: '2026-12-16T01:00:00.000Z', meta: { taskId: owner.taskId }, createdAt: nowIso, seenAt: null,
    }));
    fs.writeFileSync(process.env.TOMORROW_WORK_NOTIFICATIONS_PATH, JSON.stringify({ version: 1, items: notifications }));

    // authn 模式下无 cookie：5 个读口全部 401（统一错误信封；code 由 authn 层给出）。
    for (const [name, handler, url] of ROUTES) {
      const r = await callRoute(handler, url, { token: null });
      assert.equal(r.status, 401, name + ' authn');
      assert.equal(r.body.object, 'error', name + ' authn');
      assert.equal(typeof r.body.code, 'string', name + ' authn');
      assertNoStore(r, name + ' authn');
    }

    for (const [own, other] of [[a, b], [b, a]]) {
      const ownManifest = await callRoute(manifestRoute, '/api/tomorrow/ui-manifest', { cookie: own.cookie });
      assert.equal(ownManifest.status, 200);
      assert.equal(ownManifest.body.authn, true, '顶层 authn 必须 true');
      assert.equal(ownManifest.body.features.authn, true, 'features.authn 必须 true');

      const ownToday = await callRoute(todayRoute, '/api/tomorrow/views/today', { cookie: own.cookie });
      assert.equal(ownToday.status, 200, JSON.stringify(ownToday.body));
      const todayRaw = JSON.stringify(ownToday.body);
      assert.ok(todayRaw.includes(own.marker), 'today 应包含本人数据');
      assert.ok(!todayRaw.includes(other.marker), 'today 不得泄露另一位 owner');
      assert.ok(ownToday.body.timeline.some((x) => x.id.startsWith(own.eventId + '@')), 'today 含本人日程');
      assert.ok(ownToday.body.timeline.some((x) => x.id === own.routineId), 'today 含本人例程');
      assert.ok(!ownToday.body.timeline.some((x) => x.id.startsWith(other.eventId + '@') || x.id === other.routineId), 'today 不含他人日程/例程');

      const ownTasks = await callRoute(tasksRoute, '/api/tomorrow/views/tasks', { cookie: own.cookie });
      assert.equal(ownTasks.status, 200, JSON.stringify(ownTasks.body));
      const taskIds = ownTasks.body.sections.flatMap((s) => s.items.map((t) => t.id));
      assert.ok(taskIds.includes(own.taskId), 'tasks 含本人任务');
      assert.ok(!taskIds.includes(other.taskId), 'tasks 不含他人任务');
      assert.ok(!JSON.stringify(ownTasks.body).includes(other.marker), 'tasks 不得泄露他人文本');

      const ownMemory = await callRoute(memoryRoute, '/api/tomorrow/views/memory', { cookie: own.cookie });
      assert.equal(ownMemory.status, 200, JSON.stringify(ownMemory.body));
      const memoryRaw = JSON.stringify(ownMemory.body);
      assert.ok(memoryRaw.includes(own.marker), 'memory 含本人事实');
      assert.ok(!memoryRaw.includes(other.marker), 'memory 不得泄露他人事实');
      assert.ok(ownMemory.body.facts.some((f) => f.factId === own.factId));
      assert.ok(ownMemory.body.files.some((f) => f.fileId === 'mf-' + (own === a ? 'a' : 'b')));
      assert.ok(!ownMemory.body.files.some((f) => f.fileId === 'mf-' + (own === a ? 'b' : 'a')));
      assert.ok(ownMemory.body.voiceNotes.some((n) => n.text.startsWith(own.marker)));
      assert.ok(!ownMemory.body.voiceNotes.some((n) => n.text.startsWith(other.marker)));

      const ownInbox = await callRoute(inboxRoute, '/api/tomorrow/views/inbox', { cookie: own.cookie });
      assert.equal(ownInbox.status, 200, JSON.stringify(ownInbox.body));
      assert.equal(ownInbox.body.total, 1, 'inbox 只统计本人通知');
      assert.equal(ownInbox.body.unread, 1);
      assert.equal(ownInbox.body.items.length, 1);
      assert.ok(ownInbox.body.items[0].title.includes(own.marker));
      assert.ok(!JSON.stringify(ownInbox.body).includes(other.marker));
      assert.equal(ownInbox.body.items[0].actionRoute, '/tomorrow.html?tab=tasks&taskId=' + encodeURIComponent(own.taskId));
    }
  } finally {
    delete process.env.TOMORROW_AUTHN_ENABLED;
  }
});

test('B1 路由可用性门禁：middleware SCOPED_APIS 登记 ui-manifest/views（否则账号模式 404 route_unavailable）', () => {
  const middlewareSrc = fs.readFileSync(path.join(ROOT, 'middleware.js'), 'utf8');
  const scoped = /const SCOPED_APIS = new Set\(\[([\s\S]*?)\]\);/.exec(middlewareSrc);
  assert.ok(scoped, 'SCOPED_APIS 声明存在');
  assert.match(scoped[1], /'ui-manifest'/, "SCOPED_APIS 必须含 'ui-manifest'");
  assert.match(scoped[1], /'views'/, "SCOPED_APIS 必须含 'views'（覆盖 /api/tomorrow/views/*）");
    for (const rel of ['ui-manifest/route.js', 'views/today/route.js', 'views/tasks/route.js', 'views/memory/route.js', 'views/inbox/route.js']) {
      const src = fs.readFileSync(path.join(ROOT, 'app', 'api', 'tomorrow', rel), 'utf8');
      assert.match(src, /readForOwner\(/, rel + ' 必须经 readForOwner 做 owner 鉴权与 private,no-store');
    }
    // 经典铃铛的读取已接入 views/inbox（B1 读口真实被消费）；旧列表接口仅保留兜底，写操作仍走原接口。
    const bell = fs.readFileSync(path.join(ROOT, 'public', 'tomorrow-notifications.js'), 'utf8');
    assert.match(bell, /fetchJson\('\/api\/tomorrow\/views\/inbox\?limit=50'\)/, '铃铛读取必须优先走 views/inbox');
    assert.match(bell, /fetchJson\('\/api\/tomorrow\/notifications\?limit=50'\)/, '旧读口必须保留兜底');
    // 侧边只读实时组件：任务/记忆优先走 B1 视图，旧接口兜底（不改变主任务/记忆页读写链路）。
    const live = fs.readFileSync(path.join(ROOT, 'public', 'tomorrow-live-widgets.js'), 'utf8');
    assert.match(live, /apiGet\("\/api\/tomorrow\/views\/tasks"\)/, '实时组件任务必须优先走 views/tasks');
    assert.match(live, /apiGet\("\/api\/tomorrow\/views\/memory"\)/, '实时组件记忆必须优先走 views/memory');
    assert.match(live, /apiGet\("\/api\/tomorrow\/tasks\?limit=50"\)/, '任务旧读口必须保留兜底');
    assert.match(live, /apiGet\("\/api\/tomorrow\/memory\?scope=global"\)/, '记忆旧读口必须保留兜底');
  });

test('B0 工作台旧书签：/tomorrow/workspace 302 到相对路径 /tomorrow.html（不把 0.0.0.0:3803 写进 Location）', async () => {
  const mod = await import(pathToFileURL(path.join(ROOT, 'app', 'tomorrow', 'workspace', 'route.js')).href);
  const res = await mod.GET(new Request('http://0.0.0.0:3803/tomorrow/workspace'));
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), '/tomorrow.html');
  assert.equal(res.headers.get('cache-control'), 'private, no-store');
});
