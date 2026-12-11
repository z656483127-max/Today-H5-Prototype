// G1 调度与心跳（2026-12-11）：唯一节拍器按到期表派发四个尺度回路 + 重启演练（3 点前停 / 5 点起补跑一次）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { beatLoop, loopSnapshot, KNOWN_LOOPS } from './loopHeartbeat.js';

process.env.TZ = 'Asia/Shanghai';
const { createLoopScheduler } = createRequire(import.meta.url)('./loopScheduler.cjs');
const at = (h, m = 0, d = 11) => new Date(2026, 11, d, h, m).getTime();

function harness({ env = {}, deps = {}, now = at(5), fetchImpl = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'g1-sched-'));
  const ledger = path.join(dir, 'hb.json');
  const logs = [];
  const log = { log: (...a) => logs.push(a.map(String).join(' ')), warn: (...a) => logs.push(a.map(String).join(' ')), error: (...a) => logs.push(a.map(String).join(' ')) };
  const intervals = [];
  const timers = { setInterval: (fn, ms) => { const handle = { fn, ms, unref() {} }; intervals.push(handle); return handle; }, clearInterval: () => { intervals.length = 0; } };
  const fetches = [];
  const fetch = fetchImpl || (async (url) => { fetches.push(url); return { status: 200, ok: true, json: async () => ({ actors: 0, results: [] }) }; });
  const scheduler = createLoopScheduler({
    env: { LOOP_HEARTBEAT_PATH: ledger, BRIEF_JOBS: '0', MANAGE_BYPASS: '0', ...env },
    now: () => now,
    log,
    timers,
    fetchImpl: fetch,
    deps,
  });
  return { scheduler, dir, ledger, logs, intervals, fetches, env: { LOOP_HEARTBEAT_PATH: ledger, BRIEF_JOBS: '0', MANAGE_BYPASS: '0', ...env } };
}

const drain = () => new Promise((resolve) => setTimeout(resolve, 60));

test('到期表：分钟级打捆按周期派发（首轮立即 / 下一轮到 5 分钟后）；天级调阈每分钟检查窗口', async () => {
  const calls = { bundle: [], tune: [] };
  const deps = {
    bundleLoop: {
      bundleLoopIntervalMs: () => 5 * 60 * 1000,
      runBundleLoop: async ({ now }) => { calls.bundle.push(now); return { ok: true, inserted: 0 }; },
    },
    thresholdTune: {
      runThresholdTune: async ({ now }) => { calls.tune.push(now); return { ok: true, skipped: 'out_of_window' }; },
    },
  };
  const { scheduler } = harness({ env: { TOMORROW_BUNDLE_LOOP: '1', TOMORROW_THRESHOLD_TUNE: '1' }, deps, now: at(5) });
  await scheduler.ready();
  const names = scheduler.entries().map((entry) => entry.name);
  assert.ok(names.includes('bundle_loop'));
  assert.ok(names.includes('threshold_tune'));

  scheduler.tickOnce(at(5, 0, 11));
  await drain();
  assert.deepEqual(calls.bundle, [at(5, 0, 11)], '首轮立即跑');
  assert.equal(calls.tune.length, 1, '调阈回路每分钟被到期表检查（窗口由 run 自己判定）');

  scheduler.tickOnce(at(5, 1, 11));
  await drain();
  assert.equal(calls.bundle.length, 1, '5 分钟未到不重复打捆');

  scheduler.tickOnce(at(5, 5, 11));
  await drain();
  assert.equal(calls.bundle.length, 2, '到 5 分钟再跑一轮');
});

test('四个尺度全部回路在心跳台账可读（推送守护/分钟打捆/天级调阈/夜间重建）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'g1-hb-'));
  const env = { LOOP_HEARTBEAT_PATH: path.join(dir, 'hb.json') };
  for (const name of ['push_guardian', 'bundle_loop', 'threshold_tune', 'nightly_rebuild']) {
    beatLoop(name, { ok: true, now: at(10, 30), env });
  }
  const snap = loopSnapshot({ now: at(10, 30), env });
  const by = Object.fromEntries(snap.map((row) => [row.name, row]));
  for (const name of ['push_guardian', 'bundle_loop', 'threshold_tune', 'nightly_rebuild']) {
    assert.ok(KNOWN_LOOPS[name], name + '：登记表');
    assert.equal(by[name].status, 'ok', name + '：最近运行可见');
    assert.ok(by[name].lastRunAt, name + '：有最近运行时间');
  }
  assert.match(by.bundle_loop.gate, /TOMORROW_BUNDLE_LOOP/);
  assert.match(by.threshold_tune.gate, /TOMORROW_THRESHOLD_TUNE/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('重启演练：3 点前停（不跑）/ 5 点起（补跑一次）/ 今天已成功（重启不重复）', async () => {
  // 3 点前：窗口外不触发
  const before = harness({ now: at(2, 59) });
  await before.scheduler.ready();
  before.scheduler.tickOnce(at(2, 59));
  await drain();
  assert.equal(before.fetches.filter((url) => url.includes('/nightly/run')).length, 0, '3 点前停：不跑');

  // 5 点起：第一次进程补跑一次（成功后路由会 beatLoop 记 lastOkAt）
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'g1-restart-'));
  const env = { LOOP_HEARTBEAT_PATH: path.join(dir, 'hb.json'), BRIEF_JOBS: '0', MANAGE_BYPASS: '0' };
  const fetches = [];
  const fetchImpl = async (url) => {
    fetches.push(url);
    if (url.includes('/nightly/run')) beatLoop('nightly_rebuild', { ok: true, now: at(5, 1), env });
    return { status: 200, ok: true, json: async () => ({ actors: 0, results: [] }) };
  };
  const first = harness({ env, now: at(5, 1), fetchImpl });
  await first.scheduler.ready();
  first.scheduler.tickOnce(at(5, 1));
  await drain();
  assert.equal(fetches.filter((url) => url.includes('/nightly/run')).length, 1, '5 点起：补跑一次');

  // 重启（同一天 5:02）：台账今天已成功 → 不再补跑
  const second = harness({ env, now: at(5, 2), fetchImpl });
  await second.scheduler.ready();
  second.scheduler.tickOnce(at(5, 2));
  second.scheduler.tickOnce(at(5, 3));
  await drain();
  assert.equal(fetches.filter((url) => url.includes('/nightly/run')).length, 1, '重启不重复');

  // 台账被清空（模拟没成功过）→ 重启后仍会补跑
  fs.rmSync(env.LOOP_HEARTBEAT_PATH, { force: true });
  const third = harness({ env, now: at(5, 4), fetchImpl });
  await third.scheduler.ready();
  third.scheduler.tickOnce(at(5, 4));
  await drain();
  assert.equal(fetches.filter((url) => url.includes('/nightly/run')).length, 2, '今天没成功过：补跑');
});

test('启动首轮连接失败（listen 未就绪）不记「今天已发起」：下一分钟补跑，不等到明天', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'g1-nightly-retry-'));
  const env = { LOOP_HEARTBEAT_PATH: path.join(dir, 'hb.json'), BRIEF_JOBS: '0', MANAGE_BYPASS: '0' };
  let fail = true;
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    if (fail) throw new Error('fetch failed');
    beatLoop('nightly_rebuild', { ok: true, now: at(5, 2), env });
    return { status: 200, ok: true, json: async () => ({ actors: 0, results: [] }) };
  };
  const { scheduler } = harness({ env, now: at(5, 1), fetchImpl });
  await scheduler.ready();
  scheduler.tickOnce(at(5, 1));
  await drain();
  assert.equal(calls.length, 1, '首轮失败只尝试一次');
  assert.equal(loopSnapshot({ now: at(5, 1), env }).find((row) => row.name === 'nightly_rebuild').status, 'never', '失败不写成功台账');
  fail = false;
  scheduler.tickOnce(at(5, 2));
  await drain();
  assert.equal(calls.length, 2, '下一分钟补跑');
  const hb = loopSnapshot({ now: at(5, 2), env }).find((row) => row.name === 'nightly_rebuild');
  assert.equal(hb.status, 'ok');
});

test('唯一节拍：start 只注册一个 1s interval；stop 清掉', async () => {
  const { scheduler, intervals } = harness({ now: at(5) });
  scheduler.start();
  await drain();
  assert.equal(intervals.length, 1);
  assert.equal(intervals[0].ms, 1000);
  scheduler.stop();
  assert.equal(intervals.length, 0);
});

test('失败隔离：一条回路抛错不拖垮同一拍的其他回路，entry.errors 记账', async () => {
  const deps = {
    bundleLoop: { bundleLoopIntervalMs: () => 60000, runBundleLoop: () => { throw new Error('bundle boom'); } },
    thresholdTune: { runThresholdTune: async () => ({ ok: true }) },
  };
  const { scheduler, logs } = harness({ env: { TOMORROW_BUNDLE_LOOP: '1', TOMORROW_THRESHOLD_TUNE: '1' }, deps, now: at(5) });
  await scheduler.ready();
  scheduler.tickOnce(at(5, 0, 11));
  await drain();
  const by = Object.fromEntries(scheduler.entries().map((entry) => [entry.name, entry]));
  assert.equal(by.bundle_loop.errors, 1, '失败被记到该回路');
  assert.equal(by.threshold_tune.runs, 1, '同拍其他回路照跑');
  assert.ok(logs.some((line) => line.includes('bundle_loop') && line.includes('bundle boom')), '失败有日志');
});
