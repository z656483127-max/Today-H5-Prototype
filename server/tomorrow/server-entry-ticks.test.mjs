// server/tomorrow/server-entry-ticks.test.mjs —— G1（2026-12-11）：部署入口只剩一个节拍器调用。
// 原测试冻结「server.js / server-3803.js 各 7 个 setInterval」；收口后改为：
//   1) 两个入口各自只有一处 startLoopScheduler，且不再出现任何 setInterval；
//   2) 节拍器内部只有一处 setInterval（唯一节拍），到期表登记全部回路；
//   3) 用注入 timers/deps 验证原有三条后台轮询（brief/routines/reaper）的门控、周期、首轮、日志逐条不变。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));
const read = (name) => fs.readFileSync(path.join(ROOT, name), 'utf8');
const SERVER = read('server.js');
const ENTRY_3803 = read('server-3803.js');
const SCHEDULER = read('server/tomorrow/loopScheduler.cjs');
const { createLoopScheduler } = createRequire(import.meta.url)('./loopScheduler.cjs');

const hbPath = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'g1-entry-')), 'hb.json');
const drain = () => new Promise((resolve) => setTimeout(resolve, 50));

function fakeLog() {
  const logs = [];
  const push = (...args) => logs.push(args.map(String).join(' '));
  return { logs, log: push, warn: push, error: push };
}

function fakeTimers() {
  const intervals = [];
  return {
    intervals,
    setInterval: (fn, ms) => { const handle = { fn, ms, unref() {} }; intervals.push(handle); return handle; },
    clearInterval: () => {},
  };
}

function harness(env = {}, deps = {}, now = Date.parse('2026-12-11T05:00:00+08:00')) {
  const log = fakeLog();
  const timers = fakeTimers();
  const fetches = [];
  const fetchImpl = async (url) => {
    fetches.push(url);
    return { status: 200, ok: true, json: async () => ({ actors: 0, results: [] }) };
  };
  const scheduler = createLoopScheduler({
    env: { LOOP_HEARTBEAT_PATH: hbPath(), ...env },
    now: () => now,
    log,
    timers,
    fetchImpl,
    deps,
  });
  return { scheduler, log, timers, fetches };
}

/* ---------- 1. 静态接线：入口一处调用，节拍器一处 setInterval ---------- */

test('两个部署入口各只有一处 startLoopScheduler，且不再自持 setInterval', () => {
  for (const [name, source, expected] of [
    ['server.js', SERVER, /startLoopScheduler\(\{ host: hostname, port \}\)/],
    ['server-3803.js', ENTRY_3803, /startLoopScheduler\(\{ host: loopback, port \}\)/],
  ]) {
    assert.equal((source.match(/startLoopScheduler\(/g) || []).length, 1, name + '：只留一处节拍器调用');
    assert.equal((source.match(/setInterval\(/g) || []).length, 0, name + '：不得再散落定时器');
    assert.match(source, expected, name + '：入口只传自己的 host/port');
  }
});

test('节拍器内部只有一处 setInterval，到期表登记四个尺度全部回路', () => {
  assert.equal((SCHEDULER.match(/timers\.setInterval\(/g) || []).length, 1, '唯一节拍');
  for (const name of ['push_guardian', 'bundle_loop', 'threshold_tune', 'nightly_rebuild',
    'brief_jobs', 'tck_pregen', 'routines', 'task_reaper', 'loop_watch', 'manage_recover']) {
    assert.match(SCHEDULER, new RegExp("name: '" + name + "'"), '到期表缺回路：' + name);
  }
  assert.match(SCHEDULER, /loopWatch\.nightlyDue\(\{ now: at, lastAttemptDay: nightlyLastRunDay, env \}\)/, '夜间补跑口径仍由 loopWatch 判定');
  assert.match(SCHEDULER, /loopWatch\.staleLoops\(\{ env \}\)/, '回路看门仍由 loopWatch 判定');
});

/* ---------- 2. 门控：三条后台轮询的开关逐条照旧 ---------- */

const depsFor = () => {
  const calls = { brief: [], routines: [], reaper: [] };
  const deps = {
    briefJobs: {
      runBriefJobsTick: (args) => {
        calls.brief.push(args);
        return { ok: true, kind: 'morning', dayKey: 'd', generated: 1, duplicates: 0, skipped: 'none', failed: 0, results: [] };
      },
    },
    pushGuardian: { listActors: () => ['actor-a', 'actor-b'] },
    routinesDriver: {
      routinesTickIntervalMs: (env) => (env && env.ROUTINES_TICK_INTERVAL_MS === '2500' ? 2500 : 60000),
      runRoutinesTick: (args) => {
        calls.routines.push(args);
        return { ok: true, result: { body: { totals: { owners: 2, claimed: 1, executed: 1, failed: 0 } } } };
      },
    },
    taskReaper: {
      reaperTickIntervalMs: (env) => (env && env.TASK_REAPER_TICK_INTERVAL_MS === '2500' ? 2500 : 60000),
      runReaperTick: async (args) => {
        calls.reaper.push(args);
        return { ok: true, result: { reaped: 1, taskIds: ['task-1'] } };
      },
    },
  };
  return { deps, calls };
};

test('门控关闭（BRIEF_JOBS=0；routines/reaper 无开关）：三条都不登记、不加载、不调用', async () => {
  const { deps, calls } = depsFor();
  const { scheduler } = harness({ BRIEF_JOBS: '0', MANAGE_BYPASS: '0', ROUTINES_TICK: '0', TASK_REAPER_TICK: '0' }, deps);
  await scheduler.ready();
  const names = scheduler.entries().map((entry) => entry.name);
  for (const name of ['brief_jobs', 'routines', 'task_reaper']) assert.ok(!names.includes(name), name + ' 开关关不得登记');
  scheduler.tickOnce(Date.parse('2026-12-11T05:00:00+08:00'));
  await drain();
  assert.deepEqual(calls, { brief: [], routines: [], reaper: [] });
});

test('brief 默认开：启动即跑首轮 + 只注册一个 1s 节拍（原 60s 轮询由到期表表达）', async () => {
  const { deps, calls } = depsFor();
  const { scheduler, log, timers } = harness({ BRIEF_JOBS: '1' }, deps);
  scheduler.start();
  await drain();
  assert.equal(timers.intervals.length, 1, '整体只有一个节拍器 interval');
  assert.equal(timers.intervals[0].ms, 1000, '节拍 1s，各回路按到期表派发');
  assert.equal(calls.brief.length, 1, '启动即跑首轮');
  assert.equal(calls.brief[0].actors.length, 2, 'actors 来自 pushGuardian.listActors(env)');
  assert.ok(Number.isFinite(calls.brief[0].now), 'brief：now 为时间戳');
  assert.ok(log.logs.some((line) => line.includes('早晚简报（morning）')), '首轮结果落地日志');
  assert.ok(log.logs.some((line) => line.includes('已启用')), '打印启用日志');
});

test('MANAGE_BYPASS=1：brief/routines/reaper 各自登记并跑首轮；驱动收到 {now}', async () => {
  const { deps, calls } = depsFor();
  const { scheduler, log } = harness({ MANAGE_BYPASS: '1' }, deps);
  await scheduler.ready();
  scheduler.tickOnce(Date.parse('2026-12-11T05:00:00+08:00'));
  await drain();
  assert.equal(calls.brief.length, 1);
  assert.equal(calls.routines.length, 1);
  assert.equal(calls.reaper.length, 1);
  for (const args of [calls.brief[0], calls.routines[0], calls.reaper[0]]) assert.ok(Number.isFinite(args.now));
  assert.ok(log.logs.some((line) => line.includes('例程驱动已启用')));
  assert.ok(log.logs.some((line) => line.includes('任务租约回收已启用')));
});

test('各自开关独立生效（BRIEF_JOBS / ROUTINES_TICK / TASK_REAPER_TICK=1，不开 MANAGE_BYPASS）', async () => {
  for (const [name, env, key] of [
    ['brief', { BRIEF_JOBS: '1' }, 'brief_jobs'],
    ['routines', { ROUTINES_TICK: '1' }, 'routines'],
    ['reaper', { TASK_REAPER_TICK: '1' }, 'task_reaper'],
  ]) {
    const { deps } = depsFor();
    const { scheduler } = harness({ MANAGE_BYPASS: '0', ...env }, deps);
    await scheduler.ready();
    assert.ok(scheduler.entries().some((entry) => entry.name === key), name + '：独立开关应登记');
  }
});

test('周期随 env 可配：ROUTINES_TICK_INTERVAL_MS / TASK_REAPER_TICK_INTERVAL_MS=2500 生效（驱动解析值透传）', async () => {
  const { deps } = depsFor();
  const { scheduler } = harness({ ROUTINES_TICK: '1', ROUTINES_TICK_INTERVAL_MS: '2500', TASK_REAPER_TICK: '1', TASK_REAPER_TICK_INTERVAL_MS: '2500' }, deps);
  await scheduler.ready();
  const by = Object.fromEntries(scheduler.entries().map((entry) => [entry.name, entry]));
  assert.equal(by.routines.everyMs, 2500);
  assert.equal(by.task_reaper.everyMs, 2500);
});

test('首轮结果落地日志：routines 打印 totals、reaper 打印 reaped 计数', async () => {
  const { deps } = depsFor();
  const { scheduler, log } = harness({ ROUTINES_TICK: '1', TASK_REAPER_TICK: '1' }, deps);
  await scheduler.ready();
  scheduler.tickOnce(Date.parse('2026-12-11T05:00:00+08:00'));
  await drain();
  assert.ok(log.logs.some((line) => /例程驱动：owners=2 认领=1 执行=1 失败=0/.test(line)));
  assert.ok(log.logs.some((line) => /任务租约回收：reaped=1 taskIds=1/.test(line)));
});

test('brief 窗口外不打印明细（out_of_window 静默），驱动失败走失败日志不抛', async () => {
  const outOfWindow = {
    briefJobs: { runBriefJobsTick: () => ({ ok: true, kind: null, skipped: 'out_of_window', results: [] }) },
    pushGuardian: { listActors: () => [] },
  };
  const a = harness({ BRIEF_JOBS: '1' }, outOfWindow);
  await a.scheduler.ready();
  a.scheduler.tickOnce(Date.parse('2026-12-11T05:00:00+08:00'));
  await drain();
  assert.ok(a.log.logs.some((line) => line.includes('已启用')));
  assert.ok(!a.log.logs.some((line) => line.includes('早晚简报（')), '窗口外不打明细');

  const failing = {
    briefJobs: { runBriefJobsTick: () => { throw new Error('boom'); } },
    pushGuardian: { listActors: () => [] },
  };
  const b = harness({ BRIEF_JOBS: '1' }, failing);
  await b.scheduler.ready();
  b.scheduler.tickOnce(Date.parse('2026-12-11T05:00:00+08:00'));
  await drain();
  assert.ok(b.log.logs.some((line) => line.includes('早晚简报调度失败') && line.includes('boom')));
});
