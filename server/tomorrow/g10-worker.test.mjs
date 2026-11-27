// G10 v2：fencing/async/checkpoint 保留/receipt/未知不自动重试/两轴分离
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'g10-'));
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.P5_STORE_PATH = path.join(dir, 'p5.sqlite');
fs.mkdirSync(path.join(dir, 'store'), { recursive: true });

const { store } = await import('../store/index.js');
const { runOne, heartbeat, checkpoint } = await import('./taskWorker.js');

let n = 0;
function seed(extra = {}) {
  n++;
  const id = 'task-g10-' + n;
  store.tasks.create({ id, name: 't' + n, description: '', status: 'queued', taskType: 'background', labels: ['g10'], ...extra });
  return id;
}
const get = (id) => store.tasks.get(id);
function clear() { for (const t of store.tasks.list({ limit: 500 })) store.tasks.remove(t.id); }

test('F1 异步：resolve 前 running，resolve 后 succeeded + result 持久', async () => {
  clear();
  const id = seed();
  let resolveFn;
  const p = new Promise((res) => { resolveFn = res; });
  const running = runOne(store, () => p, { workerId: 'wa', now: 1000, taskId: id });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(get(id).status, 'running', 'resolve 前 running');
  resolveFn({ done: id });
  const r = await running;
  assert.equal(r.ok, true);
  assert.equal(get(id).status, 'succeeded');
  assert.equal(get(id).result.done, id);
  assert.equal(store.tasks.receipts.listByTask(id).length, 2, 'started + succeeded 两张凭据');
});

test('F2 fencing：同 workerId 旧认领 token 失效，旧执行全部拒绝', async () => {
  clear();
  const id = seed();
  const c1 = store.tasks.claimQueued({ now: 1000, leaseMs: 60000, workerId: 'w1', taskId: id });
  assert.ok(c1);
  const oldToken = c1.lease_token;
  const c2 = store.tasks.claimQueued({ now: 70000, leaseMs: 60000, workerId: 'w1', taskId: id });
  assert.ok(c2, '同名 worker 过期后可再认领');
  assert.notEqual(c2.lease_token, oldToken, '每次认领新 fencing token');
  assert.equal(heartbeat(store, id, { leaseToken: oldToken, now: 71000 }).ok, false, '旧 token 续租拒绝');
  assert.equal(checkpoint(store, id, { step: 'x' }, { leaseToken: oldToken, now: 72000 }).ok, false, '旧 token 检查点拒绝');
  assert.equal(store.tasks.finishRun({ taskId: id, leaseToken: oldToken, status: 'succeeded', now: 73000 }).ok, false, '旧 token 完成拒绝');
  assert.equal(store.tasks.finishRun({ taskId: id, leaseToken: c2.lease_token, status: 'succeeded', result: { fresh: true }, now: 74000 }).ok, true, '新 token 可提交');
});

test('F3 接管保留 checkpoint（不盲重做）', () => {
  clear();
  const id = seed();
  const c1 = store.tasks.claimQueued({ now: 1000, leaseMs: 60000, workerId: 'wa', taskId: id });
  assert.equal(checkpoint(store, id, { step: 2 }, { leaseToken: c1.lease_token, now: 2000 }).ok, true);
  const c2 = store.tasks.claimQueued({ now: 70000, leaseMs: 60000, workerId: 'wb', taskId: id });
  assert.ok(c2);
  assert.equal(get(id).checkpoint.step, 2, '接管保留已提交检查点');
});

test('F4 副作用后未知结果：不自动重试，转 needs_reconciliation，receipt unknown', async () => {
  clear();
  const id = seed();
  let effects = 0;
  const r = await runOne(store, () => { effects++; throw new Error('boom'); }, { workerId: 'wa', now: 1000, taskId: id });
  assert.equal(r.ok, false);
  assert.equal(r.status, 'needs_reconciliation');
  assert.equal(effects, 1, '不自动重试副作用');
  assert.equal(get(id).status, 'needs_reconciliation');
  const rc = store.tasks.receipts.listByTask(id);
  assert.ok(rc.some((x) => x.status === 'unknown'), '未知结果凭据');
});

test('F4b safeRetry：可安全重试错误自动重试并受 maxAttempts 限制', async () => {
  clear();
  const id = seed();
  const boom = () => { const e = new Error('net'); e.safeRetry = true; throw e; };
  await runOne(store, boom, { workerId: 'wa', now: 1000, taskId: id, maxAttempts: 3 });
  assert.equal(get(id).status, 'queued');
  await runOne(store, boom, { workerId: 'wa', now: 1000, taskId: id, maxAttempts: 3 });
  assert.equal(get(id).status, 'queued');
  await runOne(store, boom, { workerId: 'wa', now: 1000, taskId: id, maxAttempts: 3 });
  assert.equal(get(id).status, 'failed');
  assert.equal(get(id).attempt, 3);
});

test('F6 两轴：executionStatus=succeeded 后仍可完成/稍后，且不重跑 handler', async () => {
  clear();
  const id = seed();
  let runs = 0;
  const r = await runOne(store, () => { runs++; return { ok: 1 }; }, { workerId: 'wa', now: 1000, taskId: id });
  assert.equal(r.ok, true);
  assert.equal(get(id).status, 'succeeded');
  const { applyDisposition } = await import('./taskDisposition.js');
  const d = applyDisposition(store, id, 'complete');
  assert.equal(d.status, 200);
  assert.equal(get(id).disposition, 'done');
  assert.equal(get(id).status, 'succeeded', '执行状态不被处置覆盖');
  assert.equal(runs, 1, '处置不重跑 handler');
});
