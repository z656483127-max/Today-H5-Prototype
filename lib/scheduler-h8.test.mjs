// H8 调度对账测试：dueSlots / reconcileMissed / backoffDelayMs / shouldAttempt 纯函数
// + tick 的自动化字段写入（failures/lastAttemptAt/lastRuns/lastError，隔离 store，全程离线）。
//
// 隔离方案（静态 import 之前完成）：
//  - mkdtemp 临时目录 + process.chdir(tmp)：lib/store.js 以 cwd/.data/store.json 为库；
//  - STORE_BACKEND=sqlite / STORE_DATA_DIR / P5_STORE_PATH 按 server/tomorrow 测试契约设置（lib/store.js 为 JSON 后端，二者并存不冲突）；
//  - REAL_MODEL_ENABLED='' + DEEPSEEK_API_KEY=''：LLM 门禁关闭 → mock，绝不外呼；
//  - NODE_USE_ENV_PROXY=1 + HTTPS/HTTP_PROXY=http://127.0.0.1:9：天气/RSS fetch 立即 ECONNREFUSED → 回退内置数据，测试离线且确定性。
//
// 已知阻塞（不在本任务写域，不改）：离线 mock 下 generateBatch 静态回退必然失败——
// lib/sources.js:77 返回 ctx.weatherText 为字符串，而 lib/cards.js:50 将其当函数调用（TypeError: weatherText is not a function）。
// 因此 tick 的“成功路径（failures 归 0 / lastRuns 记键）”在测试环境不可构造 → 记为 UNKNOWN，测试聚焦失败路径与跳过路径。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sched-h8-'));
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.P5_STORE_PATH = path.join(dir, 'p5.sqlite');
fs.mkdirSync(path.join(dir, 'store'), { recursive: true });
process.env.REAL_MODEL_ENABLED = '';
process.env.DEEPSEEK_API_KEY = '';
process.env.NODE_USE_ENV_PROXY = '1';
process.env.HTTPS_PROXY = 'http://127.0.0.1:9';
process.env.HTTP_PROXY = 'http://127.0.0.1:9';
process.chdir(dir);

const here = path.dirname(fileURLToPath(import.meta.url));
const S = pathToFileURL(path.join(here, 'scheduler.js')).href;
const STORE = pathToFileURL(path.join(here, 'store.js')).href;

const { dueSlots, reconcileMissed, backoffDelayMs, shouldAttempt, tick } = await import(S);
const storeMod = await import(STORE);

const TODAY = new Date().toLocaleDateString('sv-SE'); // 与 lib/store.js todayKey() 同口径
const fmt = (d) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
const atLocal = (h, m) => {
  const d = new Date();
  d.setHours(h, m, 0, 0);
  return d.toISOString();
};
const yesterdayLate = () => {
  const y = new Date();
  y.setDate(y.getDate() - 1);
  y.setHours(23, 0, 0, 0);
  return y.toISOString();
};

function seed(overrides = {}) {
  const base = {
    settings: {
      agentName: 'Today', userName: '你', model: 'deepseek-chat',
      briefTimes: ['08:50', '21:00'], briefKinds: ['weather', 'news', 'brief'],
      proactive: true, autoApproveLow: true,
    },
    memories: [], cards: [], batches: [], tasks: [], messages: [], feedback: [],
    usage: { turns: 0, tokensIn: 0, tokensOut: 0 },
    automation: { lastRuns: [], lastTickAt: null, lastError: null },
  };
  const s = {
    ...base,
    ...overrides,
    settings: { ...base.settings, ...(overrides.settings || {}) },
    automation: { ...base.automation, ...(overrides.automation || {}) },
  };
  storeMod.save(s);
  return s;
}
const diskStore = () => JSON.parse(fs.readFileSync(path.join(process.env.LEGACY_STORE_DIR || process.env.STORE_DATA_DIR || path.join(dir, '.data'), 'store.json'), 'utf8'));

// ---- dueSlots ----

test('D1 dueSlots：到点且未跑 → 返回；未到点 → 排除', () => {
  assert.deepEqual(
    dueSlots({ briefTimes: ['08:50', '21:00'], hhmmStr: '09:00', todayKeyStr: TODAY, lastRuns: [], batches: [] }),
    ['08:50'],
  );
  assert.deepEqual(
    dueSlots({ briefTimes: ['08:50', '21:00'], hhmmStr: '08:30', todayKeyStr: TODAY, lastRuns: [], batches: [] }),
    [],
  );
});

test('D2 dueSlots：lastRuns 键已跑 → 排除', () => {
  assert.deepEqual(
    dueSlots({ briefTimes: ['08:50'], hhmmStr: '09:00', todayKeyStr: TODAY, lastRuns: [`${TODAY}@08:50`], batches: [] }),
    [],
  );
});

test('D3 dueSlots：今日批次已跑 → 排除；其他日期批次不影响', () => {
  assert.deepEqual(
    dueSlots({ briefTimes: ['08:50'], hhmmStr: '09:00', todayKeyStr: TODAY, lastRuns: [], batches: [{ date: TODAY, time: '08:50' }] }),
    [],
  );
  assert.deepEqual(
    dueSlots({ briefTimes: ['08:50'], hhmmStr: '09:00', todayKeyStr: TODAY, lastRuns: [], batches: [{ date: '2020-01-01', time: '08:50' }] }),
    ['08:50'],
  );
});

test('D4 dueSlots：到点边界 t===time 纳入；非法时间跳过', () => {
  assert.deepEqual(
    dueSlots({ briefTimes: ['08:50'], hhmmStr: '08:50', todayKeyStr: TODAY, lastRuns: [], batches: [] }),
    ['08:50'],
  );
  assert.deepEqual(
    dueSlots({ briefTimes: ['08:50', 'xx:xx'], hhmmStr: '09:00', todayKeyStr: TODAY, lastRuns: [], batches: [] }),
    ['08:50'],
  );
});

// ---- reconcileMissed ----

test('R1 reconcileMissed：自 lastTickAt 以来 + window 内 → catch_up', () => {
  assert.deepEqual(
    reconcileMissed({ briefTimes: ['08:00', '08:50', '21:00'], hhmmStr: '09:10', lastTickAt: atLocal(8, 10), todayKeyStr: TODAY }),
    ['08:50'],
  );
});

test('R2 reconcileMissed：window 外排除（2h 默认窗口）', () => {
  assert.deepEqual(
    reconcileMissed({ briefTimes: ['07:00', '08:50'], hhmmStr: '09:10', lastTickAt: null, todayKeyStr: TODAY }),
    ['08:50'],
  );
  // 窗口边界恰好等于 windowMs → 纳入
  assert.deepEqual(
    reconcileMissed({ briefTimes: ['07:10', '08:50'], hhmmStr: '09:10', lastTickAt: null, todayKeyStr: TODAY, windowMs: 2 * 3600 * 1000 }),
    ['07:10', '08:50'],
  );
});

test('R3 reconcileMissed：cap 截断且升序（最多 cap 条）', () => {
  assert.deepEqual(
    reconcileMissed({ briefTimes: ['08:40', '08:20', '08:00', '08:10', '08:30'], hhmmStr: '09:00', lastTickAt: null, todayKeyStr: TODAY, cap: 3 }),
    ['08:00', '08:10', '08:20'],
  );
  assert.deepEqual(
    reconcileMissed({ briefTimes: ['08:00'], hhmmStr: '09:00', lastTickAt: null, todayKeyStr: TODAY, cap: 0 }),
    [],
  );
});

test('R4 reconcileMissed：lastTickAt 跨日 → 仅受 window 约束', () => {
  assert.deepEqual(
    reconcileMissed({ briefTimes: ['08:00', '08:50'], hhmmStr: '09:10', lastTickAt: yesterdayLate(), todayKeyStr: TODAY }),
    ['08:00', '08:50'],
  );
});

test('R5 reconcileMissed：槽位早于同日 lastTickAt → 排除；等于 lastTickAt 分钟 → 纳入', () => {
  assert.deepEqual(
    reconcileMissed({ briefTimes: ['08:50'], hhmmStr: '09:10', lastTickAt: atLocal(9, 5), todayKeyStr: TODAY }),
    [],
  );
  assert.deepEqual(
    reconcileMissed({ briefTimes: ['08:10'], hhmmStr: '09:10', lastTickAt: atLocal(8, 10), todayKeyStr: TODAY }),
    ['08:10'],
  );
});

test('R6 reconcileMissed：未到点/非法格式排除', () => {
  assert.deepEqual(
    reconcileMissed({ briefTimes: ['23:00', 'bad', '8:5', '08:50'], hhmmStr: '09:10', lastTickAt: null, todayKeyStr: TODAY }),
    ['08:50'],
  );
});

// ---- backoffDelayMs ----

test('B1 backoffDelayMs：对齐 XAgent 2/5/10 分钟序列；≤0/非法 → 0', () => {
  assert.equal(backoffDelayMs(0), 0);
  assert.equal(backoffDelayMs(1), 120_000); // 2min
  assert.equal(backoffDelayMs(2), 300_000); // 5min
  assert.equal(backoffDelayMs(3), 600_000); // 10min
  assert.equal(backoffDelayMs(4), 600_000); // 封顶
  assert.equal(backoffDelayMs(10), 600_000);
  assert.equal(backoffDelayMs(-1), 0);
  assert.equal(backoffDelayMs(NaN), 0);
  assert.equal(backoffDelayMs(undefined), 0);
});

// ---- shouldAttempt ----

test('S1 shouldAttempt：无 lastAttemptAt 或退避为 0 → 直接放行', () => {
  assert.equal(shouldAttempt({ failures: 1, now: 1_000, lastAttemptAt: null, delayMs: 120_000 }), true);
  assert.equal(shouldAttempt({ failures: 0, now: 500, lastAttemptAt: '2026-11-27T08:00:00', delayMs: 0 }), true);
  assert.equal(shouldAttempt({ failures: 1, now: 1_000, lastAttemptAt: 'not-a-date', delayMs: 120_000 }), true);
});

test('S2 shouldAttempt：间隔不足 → false；间隔满足（含边界）→ true', () => {
  const last = '2026-11-27T08:00:00.000Z';
  const lastMs = Date.parse(last);
  assert.equal(shouldAttempt({ failures: 1, now: lastMs + 119_999, lastAttemptAt: last, delayMs: 120_000 }), false);
  assert.equal(shouldAttempt({ failures: 1, now: lastMs + 120_000, lastAttemptAt: last, delayMs: 120_000 }), true);
});

test('S3 shouldAttempt：delayMs 缺省时由 failures 推导（failures=2 → 5min）', () => {
  const lastMs = Date.parse('2026-11-27T08:00:00.000Z');
  assert.equal(shouldAttempt({ failures: 2, now: lastMs + 299_999, lastAttemptAt: '2026-11-27T08:00:00.000Z' }), false);
  assert.equal(shouldAttempt({ failures: 2, now: lastMs + 300_000, lastAttemptAt: '2026-11-27T08:00:00.000Z' }), true);
});

// ---- tick：自动化字段写入（隔离 store，离线 mock） ----

test('T1 tick：proactive off → 跳过且不落盘；force=manual 成功后 failures 归 0', async () => {
  seed({ settings: { proactive: false, briefTimes: ['00:00'] } });
  const r = await tick();
  assert.deepEqual(r, { skipped: 'proactive off' });
  assert.equal(diskStore().automation.lastTickAt, null, '跳过路径不持久化 lastTickAt（旧版兼容）');

  // force=manual：proactive off 下仍走 manual（结构上 force → due=['manual']，定时槽不并入）。
  // weatherText 缺陷已由主 agent 修复（cards.js:50 原把字符串当函数调用）→ 离线 mock 下生成成功（3 张静态卡）。
  const manual = await tick({ force: true });
  assert.equal(manual.ran.length, 1);
  assert.equal(manual.ran[0].time, 'manual');
  assert.equal(manual.ran[0].cards, 3);
  assert.equal(manual.ran[0].source, 'static');
  const d = diskStore();
  assert.equal(d.automation.failures, 0, 'manual 成功 → failures 归 0');
  assert.ok(d.automation.lastAttemptAt, 'lastAttemptAt 落盘');
  assert.ok(d.automation.lastTickAt, 'lastTickAt 落盘');
  assert.deepEqual(d.automation.lastRuns, [`${TODAY}@manual`], 'manual 也记 lastRuns 键（旧版兼容口径）');
  assert.equal(d.batches.length, 1, '成功批次落盘');
});

test('T2 tick：未到点 → not due 且不落盘', async () => {
  seed({ settings: { briefTimes: ['23:59'] } });
  const r = await tick();
  assert.deepEqual(r, { skipped: 'not due' });
  assert.equal(diskStore().automation.lastTickAt, null);
  assert.equal(diskStore().batches.length, 0);
});

test('T3 tick：lastRuns 已跑槽位去重 → not due（lastRuns 去重逻辑保留）', async () => {
  seed({ settings: { briefTimes: ['00:00'] }, automation: { lastRuns: [`${TODAY}@00:00`], lastTickAt: null, lastError: null } });
  const r = await tick();
  assert.deepEqual(r, { skipped: 'not due' });
  assert.equal(diskStore().batches.length, 0);
});

test('T4 tick：槽位生成失败 → failures=1、lastError 记录且落盘，lastRuns 不记失败槽', async () => {
  seed({ settings: { briefTimes: ['00:00'] }, memories: 'corrupt' });
  const r = await tick();
  assert.deepEqual(r.ran, []);
  const a = storeMod.load().automation;
  assert.equal(a.failures, 1);
  assert.equal(typeof a.lastError, 'string');
  assert.ok(a.lastError.length > 0);
  assert.equal(diskStore().automation.failures, 1, 'failures 持久化到 store.automation');
  assert.ok(!diskStore().automation.lastRuns.includes(`${TODAY}@00:00`));
});

test('T5 tick：failures 累加（3→4）且刷新 lastError；成功归 0 离线不可达 → UNKNOWN', async () => {
  // 成功路径的“failures 归 0”需要 generateBatch 成功；离线 mock 下 lib/cards.js 静态回退链存在既有缺陷
  // （sources.js:77 返回字符串、cards.js:50 当函数调用），成功路径无法在测试环境构造 → 该项记为 UNKNOWN。
  seed({ settings: { briefTimes: ['00:00'] }, memories: 'corrupt', automation: { failures: 3, lastRuns: [], lastTickAt: null, lastError: 'prev' } });
  const r = await tick();
  assert.deepEqual(r.ran, []);
  const a = storeMod.load().automation;
  assert.equal(a.failures, 4, '失败计数累加而非覆盖');
  assert.notEqual(a.lastError, 'prev', 'lastError 刷新为本次错误');
  assert.equal(diskStore().automation.failures, 4, 'failures 持久化');
});

test('T6 tick reconcile：missed 已跑槽位被 alreadyRun 过滤，不重复执行（合并去重）', async () => {
  // slot = 30 分钟前（跨午夜时退化为今日 00:00，仍在 2h 窗口内）。
  // dueSlots 因 lastRuns 排除 slot；reconcileMissed 会命中 slot（窗口内、晚于 lastTickAt=null），
  // 合并过滤（alreadyRun）后不得重跑 → 整体 not due，且无任何尝试痕迹。
  const nowD = new Date();
  const past = new Date(nowD.getTime() - 30 * 60_000);
  const sameDay = past.getDate() === nowD.getDate();
  const slot = sameDay ? fmt(past) : '00:00';
  seed({ settings: { briefTimes: [slot] }, automation: { lastRuns: [`${TODAY}@${slot}`], lastTickAt: null, lastError: null } });
  const r = await tick({ reconcile: true });
  assert.deepEqual(r, { skipped: 'not due' }, 'dueSlots 排除 + reconcileMissed 命中但 alreadyRun 过滤 → 不重跑');
  const d = diskStore();
  assert.equal(d.batches.length, 0);
  assert.equal(d.automation.failures, undefined, '未尝试任何槽位，无失败计数');
  assert.equal(d.automation.lastTickAt, null, '跳过路径不落盘');
});
