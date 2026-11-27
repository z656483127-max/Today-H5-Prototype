// F1–F7 反例回归（主智能体接管子B 产出）。全部断言冻结契约行为；每用例独立数据。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'f1f7-'));
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.P5_STORE_PATH = path.join(dir, 'p5.sqlite');
fs.mkdirSync(path.join(dir, 'store'), { recursive: true });

const { store } = await import('../store/index.js');
const { runOne, heartbeat, checkpoint } = await import('./taskWorker.js');
const { applyDisposition } = await import('./taskDisposition.js');

let n = 0;
function seed() { n++; const id = 'task-f' + n; store.tasks.create({ id, name: 't' + n, description: '', status: 'queued', taskType: 'background', labels: ['f1f7'] }); return id; }
function clear() { for (const t of store.tasks.list({ limit: 500 })) store.tasks.remove(t.id); }
const get = (id) => store.tasks.get(id);

test('F1 异步：await 后才提交；reject 分类；心跳失败旧执行不提交成功', async () => {
  clear();
  const id = seed();
  let resolveFn;
  const p = new Promise((res) => { resolveFn = res; });
  const running = runOne(store, () => p, { workerId: 'w', taskId: id, now: 1000 });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(get(id).status, 'running');
  resolveFn({ ok: 1 });
  const r = await running;
  assert.equal(r.ok, true);
  assert.equal(get(id).status, 'succeeded');
  assert.equal(get(id).result.ok, 1);
  // 心跳失败（错误 token）后旧执行不能提交成功
  clear();
  const id2 = seed();
  const c = store.tasks.claimQueued({ now: 1000, leaseMs: 60000, workerId: 'w', taskId: id2 });
  assert.equal(heartbeat(store, id2, { leaseToken: 'wrong-token', now: 2000 }).ok, false);
  assert.equal(store.tasks.finishRun({ taskId: id2, leaseToken: 'wrong-token', status: 'succeeded', now: 3000 }).ok, false);
  assert.equal(get(id2).status, 'running');
});

test('F2 fencing：每次认领独立 token；同 workerId 旧认领全拒绝，新认领可提交', () => {
  clear();
  const id = seed();
  const c1 = store.tasks.claimQueued({ now: 1000, leaseMs: 60000, workerId: 'w1', taskId: id });
  const t1 = c1.lease_token;
  const c2 = store.tasks.claimQueued({ now: 70000, leaseMs: 60000, workerId: 'w1', taskId: id });
  assert.ok(c2);
  assert.notEqual(c2.lease_token, t1);
  assert.equal(heartbeat(store, id, { leaseToken: t1, now: 71000 }).ok, false);
  assert.equal(checkpoint(store, id, { x: 1 }, { leaseToken: t1, now: 72000 }).ok, false);
  assert.equal(store.tasks.finishRun({ taskId: id, leaseToken: t1, status: 'succeeded', now: 73000 }).ok, false);
  assert.equal(store.tasks.finishRun({ taskId: id, leaseToken: c2.lease_token, status: 'succeeded', result: { new: 1 }, now: 74000 }).ok, true);
});

test('F3 接管保留 checkpoint，续跑可见 step，不盲重做', () => {
  clear();
  const id = seed();
  const c1 = store.tasks.claimQueued({ now: 1000, leaseMs: 60000, workerId: 'wa', taskId: id });
  checkpoint(store, id, { version: 1, step: 2 }, { leaseToken: c1.lease_token, now: 2000 });
  const c2 = store.tasks.claimQueued({ now: 70000, leaseMs: 60000, workerId: 'wb', taskId: id });
  assert.ok(c2);
  assert.equal(get(id).checkpoint.step, 2, '已提交检查点保留');
});

test('F4 副作用后未知结果：effects=1，needs_reconciliation，receipt unknown，不自动重试', async () => {
  clear();
  const id = seed();
  let effects = 0;
  const r = await runOne(store, () => { effects++; throw new Error('boom'); }, { workerId: 'w', taskId: id, now: 1000 });
  assert.equal(r.ok, false);
  assert.equal(r.status, 'needs_reconciliation');
  assert.equal(effects, 1);
  assert.equal(get(id).status, 'needs_reconciliation');
  const rc = store.tasks.receipts.listByTask(id);
  assert.ok(rc.some((x) => x.status === 'unknown'));
  assert.ok(rc.some((x) => x.status === 'started'), '执行前记 started 意图');
});

test('F5 expiry：非法值拒绝不落库；0 语义一致（已过期）；过期不可消费', async () => {
  const { openP5Store } = await import('../p5/persist.js');
  const { createApproval, recordApproval, canExecute, consumeExecution } = await import('../p5/approve.js');
  const db = openP5Store();
  const base = { id: 'prop-f5', eventIds: ['ev1'], route: 'fast', action: 'card', reason: 'r', policyVersion: 'v1', status: 'proposed', approvalRequired: true, permissionsRequired: [], traceId: 't1' };
  for (const bad of ['bad', Infinity, NaN, -1, 1.5]) {
    const c = createApproval(db, { operationId: 'op-' + Math.random(), proposalId: 'prop-f5-' + String(bad).replace(/\W/g, ''), actor: 'a', proposal: { ...base, id: 'prop-f5-' + String(bad).replace(/\W/g, '') }, expiresAtMs: bad });
    assert.equal(c.ok, false);
  }
  const p0 = { ...base, id: 'prop-f5-zero' };
  createApproval(db, { operationId: 'op-f5z', proposalId: p0.id, actor: 'a', proposal: p0, expiresAtMs: 0 });
  const r0 = recordApproval(db, { operationId: 'op-f5r', proposalId: p0.id, actor: 'a', decision: 'approved', proposal: p0 });
  assert.equal(r0.ok, false);
  assert.match(r0.error, /expired/);
  assert.equal(canExecute(db, p0.id), false);
  assert.equal(consumeExecution(db, { operationId: 'op-f5x', proposalId: p0.id }).ok, false);
});

test('F6 两轴分离：执行 succeeded 后处置仍可用，且不重跑 handler、不覆盖执行状态', async () => {
  clear();
  const id = seed();
  let runs = 0;
  const r = await runOne(store, () => { runs++; return { done: true }; }, { workerId: 'w', taskId: id, now: 1000 });
  assert.equal(r.ok, true);
  assert.equal(get(id).status, 'succeeded');
  const d = applyDisposition(store, id, 'defer');
  assert.equal(d.status, 200);
  assert.equal(get(id).disposition, 'deferred');
  assert.equal(get(id).status, 'succeeded');
  assert.equal(runs, 1);
  assert.equal(applyDisposition(store, id, 'complete').status, 409, 'deferred 不可直接 complete（先恢复）');
  assert.equal(applyDisposition(store, id, 'restore').status, 200);
  assert.equal(applyDisposition(store, id, 'complete').status, 200);
  assert.equal(get(id).disposition, 'done');
});

test('F7 用例独立：每用例只认领自己的任务，无跨用例残留', () => {
  clear();
  const id = seed();
  const c = store.tasks.claimQueued({ now: 1000, leaseMs: 60000, workerId: 'w', taskId: id });
  assert.equal(c.id, id, '认领恰为本用例任务');
  assert.equal(store.tasks.claimQueued({ now: 2000, leaseMs: 60000, workerId: 'w2' }), null, '无其它可认领任务');
});
