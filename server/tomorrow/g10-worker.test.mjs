// G10 任务 worker：认领/租约/心跳/检查点/完成/重试耗尽/失租/崩溃接管（sqlite 后端，临时目录）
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
function seed(status = 'queued', extra = {}) {
  n++;
  const id = 'task-g10-' + n;
  store.tasks.create({ id, name: 't' + n, description: '', status, taskType: 'background', labels: ['g10'], ...extra });
  return id;
}
const get = (id) => store.tasks.get(id);

test('G10 认领：活跃租约内第二 worker 拿不到；成功执行→succeeded + result', () => {
  const id = seed('queued');
  const r1 = runOne(store, (t) => ({ done: t.id }), { workerId: 'wa', now: () => 1000, leaseMs: 60000 });
  assert.equal(r1.ok, true);
  assert.equal(r1.claimed, true);
  assert.equal(r1.taskId, id);
  const t = get(id);
  assert.equal(t.status, 'succeeded');
  assert.equal(t.result.done, id);
  assert.equal(t.attempt, 1);
  // 无 queued 任务 → claimed:false
  const r2 = runOne(store, () => {}, { workerId: 'wb', now: () => 2000 });
  assert.equal(r2.claimed, false);
});

test('G10 租约：心跳续约后他人仍拿不到；过期后可接管（attempt+1）', () => {
  const id = seed('queued');
  const c = store.tasks.claimQueued({ now: 1000, leaseMs: 60000, workerId: 'wa' });
  assert.ok(c);
  assert.equal(store.tasks.claimQueued({ now: 5000, leaseMs: 60000, workerId: 'wb' }), null, '活跃租约内不可双认领');
  assert.equal(heartbeat(store, id, { workerId: 'wa', now: 59000, leaseMs: 60000 }).ok, true, '续约成功');
  assert.equal(store.tasks.claimQueued({ now: 61000, leaseMs: 60000, workerId: 'wb' }), null, '续约后仍不可认领');
  const t2 = store.tasks.claimQueued({ now: 121000, leaseMs: 60000, workerId: 'wb' });
  assert.ok(t2, '过期后可接管');
  assert.equal(t2.attempt, 2);
  assert.equal(t2.worker_id, 'wb');
});

test('G10 检查点：本 worker 可写；他人/失租不可写', () => {
  const id = seed('queued');
  store.tasks.claimQueued({ now: 1000, leaseMs: 60000, workerId: 'wa' });
  assert.equal(checkpoint(store, id, { step: 'half' }, { workerId: 'wa', now: 2000 }).ok, true);
  assert.equal(checkpoint(store, id, { step: 'x' }, { workerId: 'wb', now: 3000 }).ok, false, '他人不可写检查点');
  const t = get(id);
  assert.equal(t.checkpoint.step, 'half');
});

test('G10 重试耗尽：handler 抛错 → queued 重试；达到 maxAttempts → failed', () => {
  const id = seed('queued');
  const boom = () => { throw new Error('boom'); };
  const r1 = runOne(store, boom, { workerId: 'wa', now: () => 1000, maxAttempts: 3 });
  assert.equal(r1.status, 'queued');
  assert.equal(get(id).attempt, 1);
  const r2 = runOne(store, boom, { workerId: 'wa', now: () => 1000, maxAttempts: 3 });
  assert.equal(r2.status, 'queued');
  assert.equal(get(id).attempt, 2);
  const r3 = runOne(store, boom, { workerId: 'wa', now: () => 1000, maxAttempts: 3 });
  assert.equal(r3.status, 'failed');
  const t = get(id);
  assert.equal(t.attempt, 3);
  assert.match(String(t.result && t.result.error), /boom/);
});

test('G10 崩溃窗口：认领后不完成（模拟崩溃）→ 过期接管执行成功，不重复副作用', () => {
  const id = seed('queued');
  let executed = 0;
  const c = store.tasks.claimQueued({ now: 1000, leaseMs: 60000, workerId: 'wa' });
  assert.ok(c, 'wa 认领');
  // 模拟崩溃：wa 不 finish
  const t2 = store.tasks.claimQueued({ now: 70000, leaseMs: 60000, workerId: 'wb' });
  assert.ok(t2, '过期接管');
  const r = runOne(store, () => { executed++; return { once: true }; }, { workerId: 'wb', now: () => 70000 });
  assert.equal(r.ok, true);
  assert.equal(executed, 1, '只执行一次');
  assert.equal(get(id).status, 'succeeded');
});

test('G10 失租：旧 worker 迟到完成 → lost_lease，不覆盖新 worker 结果', () => {
  const id = seed('queued');
  store.tasks.claimQueued({ now: 1000, leaseMs: 60000, workerId: 'wa' });
  store.tasks.claimQueued({ now: 70000, leaseMs: 60000, workerId: 'wb' });
  const late = store.tasks.finishRun({ taskId: id, workerId: 'wa', status: 'succeeded', result: { stale: true }, now: 70000 });
  assert.equal(late.ok, false, '旧 worker 失租不可写');
  const okw = store.tasks.finishRun({ taskId: id, workerId: 'wb', status: 'succeeded', result: { fresh: true }, now: 70000 });
  assert.equal(okw.ok, true, '新 worker 正常完成');
  const t = get(id);
  assert.equal(t.status, 'succeeded');
  assert.equal(t.result.fresh, true, '结果来自新 worker');
});
