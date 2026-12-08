// task-disposition-cas.test.mjs —— D-01/D-02 修复验收（审计 full-audit-①②线，2026-12-06）：
//   D-01 改时间 CAS 空转：dueAt 走通用 update 的 expectedVersion，但 dueAt 不推进 version →
//        客户端版本永远等于当前版本，两次并发改时间都会成功（后写覆盖先写、永不 409）。
//        验收：同一 expectedVersion 连续两次改时间 → 第二次 409 demo.version_conflict，dueAt 不被覆盖；
//        并发交错（CAS 前别人改名）同样 409；取消后不能再改时间。
//   D-02 取消盲写：applyDisposition 是「get → 判 → update」无 CAS，与 worker finishRun / 另一用户
//        done 并发时，cancel 的 status='canceled' 会把别人刚写的结果覆盖掉。
//        验收：并发 done / worker succeeded 时 cancel → 409 且原结果保留；正常取消仍闭合执行轴并清租约
//        （reaper 只扫 running，不清会留下悬挂行）；cancel 带陈旧 expectedVersion → 409 不写。
// 直调 route handler + 隔离数据目录（mkdtemp），照 task-page-actions.test.mjs 的 demo-session 夹具。
// 双后端：SQLite 走 route/store 集成；JSON 走同一套 store 原语（两后端同口径，防只修一边）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'task-cas-'));
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.LEGACY_STORE_DIR = path.join(dir, 'legacy');
process.env.P5_STORE_PATH = path.join(dir, 'p5.sqlite');
process.env.TOMORROW_STATE_PATH = path.join(dir, 'tomorrow-state.json');
process.env.TOMORROW_MEMORY_PATH = path.join(dir, 'memory.json');
process.env.TOMORROW_SCENE_PATH = path.join(dir, 'scene-state.json');
process.env.TOMORROW_SUPPRESSION_PATH = path.join(dir, 'suppression-rules.json');
process.env.P5_SESSION_SECRET = 'task-cas-test-secret';
process.env.TOMORROW_DEMO_SESSION = '1';
process.env.SCHEDULER_ENABLED = '0';
process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED = '0';
delete process.env.TOMORROW_DEMO_ACTOR;
delete process.env.TOMORROW_AUTHN_ENABLED;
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
const storeMod = await import(pathToFileURL(path.join(ROOT, 'server', 'store', 'index.js')).href);
const taskRoute = await import(pathToFileURL(path.join(ROOT, 'app', 'api', 'tomorrow', 'tasks', '[taskId]', 'route.js')).href);
const { applyDisposition } = await import('./taskDisposition.js');
const store = storeMod.store;
const jsonStore = storeMod.jsonStore;

const ACTOR = 'demo-operator';
const TOKEN = auth.issueSession(ACTOR);
const mk = (method, url, { body, token = TOKEN } = {}) => new Request('http://local' + url, {
  method,
  headers: { ...(token ? { 'x-p5-session': token } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
  body: body === undefined ? undefined : JSON.stringify(body),
});
const call = async (res) => ({ status: res.status, body: await res.json().catch(() => null) });
const pTask = (taskId) => ({ params: Promise.resolve({ taskId }) });
const post = async (taskId, body) => call(await taskRoute.POST(mk('POST', '/api/tomorrow/tasks/' + taskId, { body }), pTask(taskId)));
// 计划任务夹具（同 task-page-actions）：queued → 认领 → finishRun succeeded，disposition=pending、版本 ≥1。
function seedTask(text, idPrefix = 'cas-') {
  const id = idPrefix + Math.random().toString(36).slice(2, 10);
  store.tasks.create({ id, name: text, description: text, status: 'queued', taskType: 'plan', labels: ['tomorrow-plan'] });
  const claimed = store.tasks.claimQueued({ taskId: id, now: Date.now(), leaseMs: 60000, workerId: 'w1' });
  store.tasks.finishRun({ taskId: id, leaseToken: claimed.lease_token, status: 'succeeded', result: { title: text, items: [{ what: text }], uncertainties: [], evidence: { sourceText: text, quotes: [text], refs: ['item:0'] }, runId: 'run-x', sourceText: text }, now: Date.now() });
  return store.tasks.get(id);
}
// 原子原语注入：在真实 CAS 之前先替「另一个写者」落一笔，用来确定性复现并发交错窗口。
function injectBefore(methodName, inject) {
  const real = store.tasks[methodName].bind(store.tasks);
  let fired = false;
  store.tasks[methodName] = (input) => {
    if (!fired) { fired = true; inject(input); }
    return real(input);
  };
  return () => { store.tasks[methodName] = real; };
}

test.after(() => {
  try { globalThis.__todaySqlite?.close?.(); } catch { /* ignore */ }
  delete globalThis.__todaySqlite;
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
});

const MIN = 60 * 1000;

// ============ ① store 原子原语：双后端同口径 ============

test('① SQLite 原子原语：处置 CAS 比对期望快照，并发改动拒绝；改期 CAS 推进版本', () => {
  const id = 'cas-store-1';
  store.tasks.create({ id, name: '原子原语', status: 'queued', taskType: 'plan' });
  let t = store.tasks.get(id);
  assert.equal(t.version, 1);
  // 成功路径：期望 disposition/status/version 全对 → 写 cancelled + canceled；处置不推进内容版本。
  const ok = store.tasks.compareAndSetDisposition({ id, expectedDisposition: 'pending', expectedStatus: 'queued', expectedVersion: t.version, disposition: 'cancelled', status: 'canceled', clearLease: true });
  assert.equal(ok.ok, true, JSON.stringify(ok));
  assert.equal(ok.changed, true);
  t = store.tasks.get(id);
  assert.equal(t.disposition, 'cancelled');
  assert.equal(t.status, 'canceled');
  assert.equal(t.version, 1, '处置轴写入不推进内容版本（批次A契约）');

  // 并发 done：CAS 期望 pending → state_conflict，且不覆盖
  const id2 = 'cas-store-2';
  store.tasks.create({ id: id2, name: '并发完成', status: 'succeeded', taskType: 'plan' });
  store.tasks.update(id2, { disposition: 'done' });
  const stale = store.tasks.compareAndSetDisposition({ id: id2, expectedDisposition: 'pending', expectedStatus: 'succeeded', disposition: 'cancelled', status: 'canceled', clearLease: true });
  assert.equal(stale.ok, false);
  assert.equal(stale.code, 'state_conflict');
  assert.equal(stale.status, 409);
  assert.equal(store.tasks.get(id2).disposition, 'done', '并发改动不得被取消覆盖');

  // 陈旧版本：CAS 校验 expectedVersion → version_conflict
  const id3 = 'cas-store-3';
  store.tasks.create({ id: id3, name: '版本竞争', status: 'succeeded', taskType: 'plan' });
  store.tasks.update(id3, { name: '改过名' });
  const versionStale = store.tasks.compareAndSetDisposition({ id: id3, expectedVersion: 1, expectedDisposition: 'pending', disposition: 'done' });
  assert.equal(versionStale.code, 'version_conflict');
  assert.equal(versionStale.currentVersion, 2);
  assert.equal(store.tasks.get(id3).disposition, null, '版本冲突不得写处置');

  // 改期原语：成功推进版本；旧版本第二次 → version_conflict；取消后 → illegal_transition
  const id4 = 'cas-store-4';
  store.tasks.create({ id: id4, name: '改期 CAS', status: 'succeeded', taskType: 'plan' });
  const due1 = Date.now() + 3600 * 1000;
  const r1 = store.tasks.rescheduleDueAt({ id: id4, dueAt: due1, expectedVersion: 1 });
  assert.deepEqual({ ok: r1.ok, changed: r1.changed, version: r1.version }, { ok: true, changed: true, version: 2 });
  assert.equal(store.tasks.get(id4).dueAt, due1);
  const r2 = store.tasks.rescheduleDueAt({ id: id4, dueAt: due1 + MIN, expectedVersion: 1 });
  assert.equal(r2.code, 'version_conflict', '旧版本改时间必须 409（CAS 不再空转）');
  assert.equal(store.tasks.get(id4).dueAt, due1, '冲突不得覆盖 dueAt');
  store.tasks.compareAndSetDisposition({ id: id4, expectedVersion: 2, expectedDisposition: 'pending', disposition: 'cancelled', status: 'canceled' });
  const r3 = store.tasks.rescheduleDueAt({ id: id4, dueAt: due1 + 2 * MIN, expectedVersion: 2 });
  assert.equal(r3.code, 'illegal_transition', '已取消的任务不能再改时间');

  // 入参校验
  assert.equal(store.tasks.compareAndSetDisposition({ id: id4, disposition: 'bogus' }).code, 'invalid_input');
  assert.equal(store.tasks.compareAndSetDisposition({ id: id4, disposition: 'done', expectedVersion: 0 }).code, 'invalid_expected_version');
  assert.equal(store.tasks.rescheduleDueAt({ id: id4, dueAt: 123, expectedVersion: 0 }).code, 'invalid_expected_version');
  assert.equal(store.tasks.rescheduleDueAt({ id: 'no-such', dueAt: 123, expectedVersion: 1 }).code, 'not_found');
});

test('① JSON 原子原语：与 SQLite 同口径（CAS 拒绝覆盖 + 取消清租约）', () => {
  const id = 'cas-json-1';
  jsonStore.tasks.create({ id, name: 'JSON 原语', status: 'queued', taskType: 'plan' });
  const claimed = jsonStore.tasks.claimQueued({ taskId: id, now: Date.now(), workerId: 'w-json' });
  assert.ok(claimed && claimed.lease_token, '夹具：任务应被认领');
  const before = jsonStore.tasks.get(id);
  assert.equal(before.version, 1);
  // 成功取消：disposition/status 双轴 + 清租约，处置不推进内容版本
  const ok = jsonStore.tasks.compareAndSetDisposition({ id, expectedDisposition: 'pending', expectedStatus: 'running', expectedVersion: 1, disposition: 'cancelled', status: 'canceled', clearLease: true });
  assert.equal(ok.ok, true, JSON.stringify(ok));
  const after = jsonStore.tasks.get(id);
  assert.equal(after.disposition, 'cancelled');
  assert.equal(after.status, 'canceled');
  assert.equal(after.lease_token, null, '取消必须清租约（reaper 只扫 running）');
  assert.equal(after.worker_id, null);
  assert.equal(after.version, 1);

  // 并发完成：CAS 期望 pending → state_conflict，不写
  const id2 = 'cas-json-2';
  jsonStore.tasks.create({ id: id2, name: 'JSON 并发', status: 'succeeded', taskType: 'plan' });
  jsonStore.tasks.update(id2, { disposition: 'done' });
  const stale = jsonStore.tasks.compareAndSetDisposition({ id: id2, expectedDisposition: 'pending', expectedStatus: 'succeeded', disposition: 'cancelled', status: 'canceled' });
  assert.equal(stale.code, 'state_conflict');
  assert.equal(jsonStore.tasks.get(id2).disposition, 'done');

  // 改期 CAS：推进版本，旧版本 409
  const id3 = 'cas-json-3';
  jsonStore.tasks.create({ id: id3, name: 'JSON 改期', status: 'succeeded', taskType: 'plan' });
  const due = Date.now() + 2 * 3600 * 1000;
  assert.equal(jsonStore.tasks.rescheduleDueAt({ id: id3, dueAt: due, expectedVersion: 1 }).version, 2);
  const conflict = jsonStore.tasks.rescheduleDueAt({ id: id3, dueAt: due + MIN, expectedVersion: 1 });
  assert.equal(conflict.code, 'version_conflict');
  assert.equal(jsonStore.tasks.get(id3).dueAt, due, '冲突不得覆盖 dueAt');
});

// ============ ② 改时间：两次改时间 → 第二次 409（CAS 不再空转） ============

test('② 改时间 CAS：同一 expectedVersion 连续两次 → 第二次 409 demo.version_conflict，dueAt 不被覆盖；刷新后可再改', async () => {
  const t = seedTask('两次改时间');
  const due = Date.now() + 3600 * 1000;
  const first = await post(t.id, { action: 'reschedule', dueAt: due, expectedVersion: t.version });
  assert.equal(first.status, 200, JSON.stringify(first).slice(0, 400));
  assert.equal(first.body.task.version, t.version + 1, '改期是用户显式修订：推进内容版本（否则第二次 CAS 无效）');

  // 第二次仍用旧版本（模拟两个并发请求 / 未刷新的客户端）→ 必须 409，不覆盖第一次
  const second = await post(t.id, { action: 'reschedule', dueAt: due + MIN, expectedVersion: t.version });
  assert.equal(second.status, 409);
  assert.equal(second.body.code, 'demo.version_conflict');
  assert.equal(store.tasks.get(t.id).dueAt, due, '陈旧版本不得覆盖别人的改期');
  assert.equal(store.tasks.get(t.id).version, t.version + 1);

  // 刷新后带新版本 → 成功（只允许推进，不拦正常改期）
  const third = await post(t.id, { action: 'reschedule', dueAt: due + 2 * MIN, expectedVersion: t.version + 1 });
  assert.equal(third.status, 200, JSON.stringify(third).slice(0, 400));
  assert.equal(store.tasks.get(t.id).dueAt, due + 2 * MIN);
});

test('② 改时间并发交错：CAS 前别人改了任务（版本推进）→ 409，dueAt 不写', async () => {
  const t = seedTask('并发改名');
  const due = Date.now() + 3600 * 1000;
  const restore = injectBefore('rescheduleDueAt', (input) => {
    // 模拟「读完之后、CAS 之前」另一个写者改名推进了版本
    store.tasks.update(input.id, { name: '并发改名-v2' });
  });
  let r;
  try {
    r = await post(t.id, { action: 'reschedule', dueAt: due, expectedVersion: t.version });
  } finally {
    restore();
  }
  assert.equal(r.status, 409, JSON.stringify(r).slice(0, 400));
  assert.equal(r.body.code, 'demo.version_conflict');
  assert.equal(store.tasks.get(t.id).dueAt, undefined, '交错冲突不得写 dueAt');
});

// ============ ③ 取消：不覆盖别人改动 + 并发安全 ============

test('③ 取消不覆盖并发完成：读到 pending 后别人先标 done → 409，disposition/status 保留 done', async () => {
  const t = seedTask('取消撞上完成');
  const restore = injectBefore('compareAndSetDisposition', () => {
    // 模拟另一个用户/入口在 cancel 的 CAS 之前先标完成（处置轴写入）
    store.tasks.update(t.id, { disposition: 'done' });
  });
  let r;
  try {
    r = await post(t.id, { action: 'cancel' });
  } finally {
    restore();
  }
  assert.equal(r.status, 409, JSON.stringify(r).slice(0, 400));
  assert.equal(r.body.code, 'demo.version_conflict');
  const after = store.tasks.get(t.id);
  assert.equal(after.disposition, 'done', '并发完成的处置不得被取消覆盖');
  assert.notEqual(after.status, 'canceled', '执行轴不得被取消覆盖');
});

test('③ 取消不覆盖 worker 结果：任务运行中 worker 刚 finishRun succeeded → 409，结果保留', async () => {
  const id = 'cas-worker-' + Math.random().toString(36).slice(2, 10);
  store.tasks.create({ id, name: 'worker 结果', status: 'queued', taskType: 'plan' });
  const claimed = store.tasks.claimQueued({ taskId: id, now: Date.now(), leaseMs: 60000, workerId: 'w-worker' });
  assert.ok(claimed && claimed.lease_token);
  const restore = injectBefore('compareAndSetDisposition', () => {
    // 模拟 cancel 的 CAS 之前 worker 刚好写完成功结果（并发 D-02 场景）
    store.tasks.finishRun({ taskId: id, leaseToken: claimed.lease_token, status: 'succeeded', result: { title: 'worker 结果', items: [] }, now: Date.now() });
  });
  let r;
  try {
    r = await post(id, { action: 'cancel' });
  } finally {
    restore();
  }
  assert.equal(r.status, 409, JSON.stringify(r).slice(0, 400));
  const after = store.tasks.get(id);
  assert.equal(after.status, 'succeeded', 'worker 刚写的成功状态不得被取消覆盖');
  assert.ok(after.disposition == null || after.disposition === 'pending', '处置轴也不得被取消覆盖');
  assert.equal(after.result && after.result.title, 'worker 结果', '执行结果必须保留');
});

test('③ 正常取消：disposition=cancelled + status=canceled + 清租约；旧租约 worker 不能回写唤醒', async () => {
  const id = 'cas-cancel-' + Math.random().toString(36).slice(2, 10);
  store.tasks.create({ id, name: '运行中取消', status: 'queued', taskType: 'plan' });
  const claimed = store.tasks.claimQueued({ taskId: id, now: Date.now(), leaseMs: 60000, workerId: 'w-old' });
  assert.ok(claimed && claimed.lease_token);
  const r = await post(id, { action: 'cancel' });
  assert.equal(r.status, 200, JSON.stringify(r).slice(0, 400));
  const after = store.tasks.get(id);
  assert.equal(after.disposition, 'cancelled');
  assert.equal(after.status, 'canceled');
  assert.equal(after.leaseUntil, null, '取消后不得留下悬挂租约（reaper 只扫 running）');
  assert.equal(after.leaseToken, null);
  assert.equal(after.workerId, null);
  const late = store.tasks.finishRun({ taskId: id, leaseToken: claimed.lease_token, status: 'succeeded', result: { title: '迟到的结果' }, now: Date.now() });
  assert.equal(late.ok, false, '已取消任务的旧租约 worker 不得回写成功');
  assert.equal(store.tasks.get(id).status, 'canceled');
});

test('③ 取消带 expectedVersion：客户端版本陈旧 → 409 不写；版本正确 → 200', async () => {
  const t = seedTask('取消带版本');
  const staleVersion = t.version;
  store.tasks.update(t.id, { name: '别人改过名' }); // 内容变化推进版本，模拟客户端快照过期
  const stale = await post(t.id, { action: 'cancel', expectedVersion: staleVersion });
  assert.equal(stale.status, 409, JSON.stringify(stale).slice(0, 400));
  assert.equal(stale.body.code, 'demo.version_conflict');
  assert.notEqual(store.tasks.get(t.id).disposition, 'cancelled', '陈旧版本不得取消');
  const current = store.tasks.get(t.id).version;
  const ok = await post(t.id, { action: 'cancel', expectedVersion: current });
  assert.equal(ok.status, 200, JSON.stringify(ok).slice(0, 400));
  assert.equal(store.tasks.get(t.id).disposition, 'cancelled');
  const bad = await post(t.id, { action: 'cancel', expectedVersion: 'x' });
  assert.equal(bad.status, 400, '非法版本入参 → 400');
  assert.equal(bad.body.code, 'demo.invalid_input');
});

test('③ applyDisposition 单测：有原子原语时以读到的快照做 CAS，冲突 409 不覆盖；无原语退回旧路径', () => {
  const row = { id: 'unit-1', status: 'running', disposition: 'pending', version: 3 };
  const calls = [];
  const atomicStore = {
    tasks: {
      get: () => ({ ...row }),
      update: () => { throw new Error('有原子原语时不应走盲写 update'); },
      compareAndSetDisposition: (input) => {
        calls.push(input);
        if (input.expectedDisposition !== (row.disposition || 'pending')) return { ok: false, code: 'state_conflict', status: 409 };
        row.disposition = input.disposition; if (input.status) row.status = input.status;
        return { ok: true, changed: true };
      },
    },
  };
  const ok = applyDisposition(atomicStore, 'unit-1', 'cancel');
  assert.equal(ok.status, 200);
  assert.deepEqual(calls[0], {
    id: 'unit-1', expectedDisposition: 'pending', expectedStatus: 'running', expectedVersion: 3,
    disposition: 'cancelled', status: 'canceled', clearLease: true,
  });
  assert.equal(row.disposition, 'cancelled');
  assert.equal(row.status, 'canceled');

  // 并发：CAS 前别人先标 done → 409，不覆盖
  const row2 = { id: 'unit-2', status: 'succeeded', disposition: 'pending', version: 1 };
  const raceStore = {
    tasks: {
      get: () => ({ ...row2 }),
      update: () => { throw new Error('有原子原语时不应走盲写 update'); },
      compareAndSetDisposition: () => { row2.disposition = 'done'; return { ok: false, code: 'state_conflict', status: 409 }; },
    },
  };
  const conflict = applyDisposition(raceStore, 'unit-2', 'cancel');
  assert.equal(conflict.status, 409);
  assert.equal(conflict.error, 'task_state_conflict');
  assert.equal(row2.disposition, 'done');

  // 无原子原语的旧 store：退回读-判-写（兼容测试桩/外部注入）
  const row3 = { id: 'unit-3', status: 'succeeded', disposition: 'pending', version: 1 };
  const legacyStore = {
    tasks: {
      get: () => ({ ...row3 }),
      update: (_id, patch) => { Object.assign(row3, patch); return { ok: true }; },
    },
  };
  const legacy = applyDisposition(legacyStore, 'unit-3', 'complete');
  assert.equal(legacy.status, 200);
  assert.equal(row3.disposition, 'done');
});
