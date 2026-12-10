// server/tomorrow/server-entry-ticks.test.mjs —— Docker 入口 server.js 的三块定时轮询接线
// （早晚简报 briefTick / 例程驱动 routinesTick / 任务租约 reaper，对齐 server-3803.js 范式）：
//   1) 静态接线：三块在 server.js 存在、门控/驱动/周期/首轮与 3803 同口径；
//   2) 逐字一致：三块与 server-3803.js 完全一致（防两个部署入口再次漂移）；
//   3) 启动行为（vm 桩）：开关全关 → 不起轮询、不加载驱动、不打印；MANAGE_BYPASS=1 或各自开关开 →
//      注册轮询 + 立即跑首轮 + 打印启用日志 + 驱动收到 {now}（不经 HTTP）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));
const read = (name) => fs.readFileSync(path.join(ROOT, name), 'utf8');
const SERVER = read('server.js');
const ENTRY_3803 = read('server-3803.js');

/* 从门控 if 起到配对闭合括号止，抽出完整块（含门控）。 */
function extractGatedBlock(source, gate) {
  const start = source.indexOf(gate);
  assert.ok(start > 0, '缺少门控：' + gate);
  const open = source.indexOf('{', start);
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}') { depth--; if (depth === 0) return source.slice(start, i + 1); }
  }
  throw new Error('块未闭合：' + gate);
}

const GATES = {
  // 2026-12-10 稳定性线：简报默认开（BRIEF_JOBS=0 才关；MANAGE_BYPASS=1 兼容）。
  brief: "if (process.env.BRIEF_JOBS !== '0' || process.env.MANAGE_BYPASS === '1') {",
  routines: "if (process.env.MANAGE_BYPASS === '1' || process.env.ROUTINES_TICK === '1') {",
  reaper: "if (process.env.MANAGE_BYPASS === '1' || process.env.TASK_REAPER_TICK === '1') {",
};

/* 把动态 import 换成注入桩后放进 vm 执行：只跑这一块（不含 Next 启动），观察门控与启动行为。 */
function runBlock(block, { env = {}, imports = {} } = {}) {
  const intervals = [];
  const timeouts = [];
  const logs = [];
  const importCalls = [];
  const src = block.replace(/import\('([^']+)'\)/g, "__import('$1')");
  const ctx = vm.createContext({
    process: { env: { ...env } },
    console: {
      log: (...a) => logs.push(a.map(String).join(' ')),
      warn: (...a) => logs.push(a.map(String).join(' ')),
      error: (...a) => logs.push(a.map(String).join(' ')),
    },
    setInterval: (fn, ms) => { const h = { fn, ms, unref() {} }; intervals.push(h); return h; },
    setTimeout: (fn, ms) => { const h = { fn, ms, unref() {} }; timeouts.push(h); return h; },
    clearTimeout: () => {},
    fetch: () => Promise.resolve({ ok: true, json: async () => ({}) }),
    __import: (spec) => { importCalls.push(spec); return Promise.resolve(imports[spec]); },
  });
  vm.runInContext(src, ctx, { filename: 'server.js#tick-block' });
  return { intervals, timeouts, logs, importCalls };
}

const drain = () => new Promise((resolve) => setTimeout(resolve, 40));

/* ---------- 1. 静态接线（server.js 与 server-3803.js 同口径） ---------- */

test('server.js 三块存在且门控/driver/周期/首轮与 3803 同口径', () => {
  for (const [name, gate] of Object.entries(GATES)) {
    assert.ok(SERVER.includes(gate), name + '：双开关门控');
  }
  assert.match(SERVER, /import\('\.\/server\/tomorrow\/application\/briefJobs\.js'\)/, 'brief：动态直连 briefJobs 驱动');
  assert.match(SERVER, /briefJobs\.runBriefJobsTick\(\{ now: Date\.now\(\), env: process\.env, actors \}\)/, 'brief：同 driver 调用签名');
  assert.match(SERVER, /setInterval\(briefTick, 60 \* 1000\)\.unref\(\)/, 'brief：60s 轮询');
  assert.match(SERVER, /briefTick\(\);/, 'brief：启动即跑首轮');
  assert.match(SERVER, /import\('\.\/server\/tomorrow\/routines\/driver\.js'\)/, 'routines：动态直连 driver 模块');
  assert.match(SERVER, /routinesTickIntervalMs\(process\.env\)/, 'routines：周期从 env 解析（可配）');
  assert.match(SERVER, /setInterval\(routinesTick, routinesIntervalMs\)\.unref\(\)/, 'routines：按可配周期轮询');
  assert.match(SERVER, /routinesTick\(\);/, 'routines：启动即跑首轮');
  assert.doesNotMatch(SERVER, /\/api\/tomorrow\/routines\/tick/, 'routines：直连不经 HTTP tick 路由');
  assert.match(SERVER, /import\('\.\/server\/tomorrow\/taskReaper\.js'\)/, 'reaper：动态直连 reaper 驱动模块');
  assert.match(SERVER, /reaperTickIntervalMs\(process\.env\)/, 'reaper：周期从 env 解析（可配）');
  assert.match(SERVER, /setInterval\(reaperTick, reaperIntervalMs\)\.unref\(\)/, 'reaper：按可配周期轮询');
  assert.match(SERVER, /reaperTick\(\);/, 'reaper：启动即跑首轮');
  assert.doesNotMatch(SERVER, /\/api\/tomorrow\/.*reap/i, 'reaper：直连不经 HTTP');
});

test('三块与 server-3803.js 逐字一致（防两个部署入口漂移）', () => {
  for (const [name, gate] of Object.entries(GATES)) {
    const a = extractGatedBlock(SERVER, gate);
    const b = extractGatedBlock(ENTRY_3803, gate);
    assert.equal(a, b, name + '：server.js 与 server-3803.js 必须逐字一致');
  }
});

/* ---------- 2. 启动行为（vm 桩：有/无开关） ---------- */

const importsFor = {
  brief: {
    './server/tomorrow/application/briefJobs.js': {
      runBriefJobsTick: (args) => {
        briefCalls.push(args);
        return { ok: true, kind: 'morning', dayKey: 'd', generated: 1, duplicates: 0, skipped: 'none', failed: 0, results: [] };
      },
    },
    './server/tomorrow/pushGuardian.js': { listActors: (env) => ['actor-a', 'actor-b'] },
  },
  routines: {
    './server/tomorrow/routines/driver.js': {
      routinesTickIntervalMs: (env) => (env && env.ROUTINES_TICK_INTERVAL_MS === '2500' ? 2500 : 60000),
      runRoutinesTick: (args) => {
        routinesCalls.push(args);
        return { ok: true, result: { body: { totals: { owners: 2, claimed: 1, executed: 1, failed: 0 } } } };
      },
    },
  },
  reaper: {
    './server/tomorrow/taskReaper.js': {
      reaperTickIntervalMs: (env) => (env && env.TASK_REAPER_TICK_INTERVAL_MS === '2500' ? 2500 : 60000),
      runReaperTick: async (args) => {
        reaperCalls.push(args);
        return { ok: true, result: { reaped: 1, taskIds: ['task-1'] } };
      },
    },
  },
};
let briefCalls = [], routinesCalls = [], reaperCalls = [];

test('门控关闭（brief: BRIEF_JOBS=0；routines/reaper 无开关）：都不起轮询、不加载驱动、不打印', async () => {
  for (const [name, gate] of Object.entries(GATES)) {
    const env = name === 'brief' ? { BRIEF_JOBS: '0' } : {};
    const { intervals, logs, importCalls } = runBlock(extractGatedBlock(SERVER, gate), { env, imports: importsFor[name] });
    await drain();
    assert.equal(intervals.length, 0, name + '：开关关不得注册轮询');
    assert.equal(importCalls.length, 0, name + '：开关关不得加载驱动');
    assert.equal(logs.length, 0, name + '：开关关不得打印');
  }
});

test('brief 默认开（无任何开关）：注册 60s 轮询 + 立即首轮（2026-12-10 稳定性线）', async () => {
  briefCalls.length = 0;
  const { intervals, logs, importCalls } = runBlock(extractGatedBlock(SERVER, GATES.brief), { env: {}, imports: importsFor.brief });
  await drain();
  assert.equal(intervals.length, 1, '默认开：应注册一条轮询');
  assert.equal(intervals[0].ms, 60000, '默认周期 60s');
  assert.equal(importCalls.length, 2, '驱动动态加载');
  assert.equal(briefCalls.length, 1, '启动即跑首轮');
  assert.ok(logs.some((l) => l.includes('已启用')), '打印启用日志');
});

test('MANAGE_BYPASS=1：三块各自起轮询 + 立即首轮 + 启用日志 + 驱动收到 {now}', async () => {
  for (const [name, gate] of Object.entries(GATES)) {
    const callsOf = { brief: () => briefCalls, routines: () => routinesCalls, reaper: () => reaperCalls }[name];
    callsOf().length = 0;
    const { intervals, logs, importCalls } = runBlock(extractGatedBlock(SERVER, gate), { env: { MANAGE_BYPASS: '1' }, imports: importsFor[name] });
    await drain();
    assert.equal(intervals.length, 1, name + '：应注册一条轮询');
    assert.equal(intervals[0].ms, 60000, name + '：默认周期 60s（由驱动解析）');
    assert.equal(importCalls.length, name === 'brief' ? 2 : 1, name + '：驱动动态加载');
    assert.equal(callsOf().length, 1, name + '：启动即跑首轮，驱动被调用一次');
    assert.ok(logs.some((l) => l.includes('已启用')), name + '：打印启用日志');
  }
});

test('各自开关独立生效（BRIEF_JOBS / ROUTINES_TICK / TASK_REAPER_TICK=1，不开 MANAGE_BYPASS）', async () => {
  const cases = [
    ['brief', { BRIEF_JOBS: '1' }, () => briefCalls],
    ['routines', { ROUTINES_TICK: '1' }, () => routinesCalls],
    ['reaper', { TASK_REAPER_TICK: '1' }, () => reaperCalls],
  ];
  for (const [name, env, callsOf] of cases) {
    callsOf().length = 0;
    const { intervals, logs } = runBlock(extractGatedBlock(SERVER, GATES[name]), { env, imports: importsFor[name] });
    await drain();
    assert.equal(intervals.length, 1, name + '：独立开关应起轮询');
    assert.equal(callsOf().length, 1, name + '：启动即跑首轮，驱动被调用一次');
    assert.ok(logs.some((l) => l.includes('已启用')), name + '：打印启用日志');
  }
});

test('驱动调用签名：brief 传 {now,env,actors}；routines/reaper 传 {now}；周期随 env 可配', async () => {
  briefCalls.length = 0; routinesCalls.length = 0; reaperCalls.length = 0;
  runBlock(extractGatedBlock(SERVER, GATES.brief), { env: { BRIEF_JOBS: '1' }, imports: importsFor.brief });
  await drain();
  const briefArg = briefCalls[0];
  assert.ok(Number.isFinite(briefArg.now), 'brief：now 为时间戳');
  assert.deepEqual(briefArg.actors, ['actor-a', 'actor-b'], 'brief：actors 来自 pushGuardian.listActors(env)');

  const routines = runBlock(extractGatedBlock(SERVER, GATES.routines), {
    env: { ROUTINES_TICK: '1', ROUTINES_TICK_INTERVAL_MS: '2500' }, imports: importsFor.routines,
  });
  await drain();
  assert.ok(Number.isFinite(routinesCalls[0].now), 'routines：now 为时间戳');
  assert.equal(routines.intervals[0].ms, 2500, 'routines：ROUTINES_TICK_INTERVAL_MS=2500 生效（块透传驱动解析值，不硬编码）');

  const reaper = runBlock(extractGatedBlock(SERVER, GATES.reaper), {
    env: { TASK_REAPER_TICK: '1', TASK_REAPER_TICK_INTERVAL_MS: '2500' }, imports: importsFor.reaper,
  });
  await drain();
  assert.ok(Number.isFinite(reaperCalls[0].now), 'reaper：now 为时间戳');
  assert.equal(reaper.intervals[0].ms, 2500, 'reaper：TASK_REAPER_TICK_INTERVAL_MS=2500 生效');
});

test('首轮结果落地日志：routines 打印 totals、reaper 打印 reaped 计数', async () => {
  const routines = runBlock(extractGatedBlock(SERVER, GATES.routines), { env: { ROUTINES_TICK: '1' }, imports: importsFor.routines });
  await drain();
  assert.ok(routines.logs.some((l) => /例程驱动：owners=2 认领=1 执行=1 失败=0/.test(l)), 'routines：totals 落地日志');
  const reaper = runBlock(extractGatedBlock(SERVER, GATES.reaper), { env: { TASK_REAPER_TICK: '1' }, imports: importsFor.reaper });
  await drain();
  assert.ok(reaper.logs.some((l) => /任务租约回收：reaped=1 taskIds=1/.test(l)), 'reaper：reaped 落地日志');
});

test('brief 窗口外不打印明细（out_of_window 静默），驱动失败走失败日志不抛', async () => {
  const outOfWindow = {
    './server/tomorrow/application/briefJobs.js': {
      runBriefJobsTick: () => ({ ok: true, kind: null, skipped: 'out_of_window', results: [] }),
    },
    './server/tomorrow/pushGuardian.js': { listActors: () => [] },
  };
  const a = runBlock(extractGatedBlock(SERVER, GATES.brief), { env: { BRIEF_JOBS: '1' }, imports: outOfWindow });
  await drain();
  assert.ok(a.logs.some((l) => l.includes('已启用')), 'brief：启用日志仍在');
  assert.ok(!a.logs.some((l) => l.includes('早晚简报（')), 'brief：窗口外不打明细');

  const failing = {
    './server/tomorrow/application/briefJobs.js': { runBriefJobsTick: () => { throw new Error('boom'); } },
    './server/tomorrow/pushGuardian.js': { listActors: () => [] },
  };
  const b = runBlock(extractGatedBlock(SERVER, GATES.brief), { env: { BRIEF_JOBS: '1' }, imports: failing });
  await drain();
  assert.ok(b.logs.some((l) => l.includes('早晚简报调度失败') && l.includes('boom')), 'brief：驱动抛错收敛为失败日志');
});
