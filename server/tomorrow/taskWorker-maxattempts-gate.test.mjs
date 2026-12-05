// taskWorker-maxattempts-gate.test.mjs —— ⑤ attempt 闸接线（agent-145）：
// runOne 的 maxAttempts 透传 claimQueued——attempt 达上限后 runOne 不再认领（claimed:false，同「不可认领」），
// 与 store 层闸口径一致；safeRetry 在 attempt 达到 maxAttempts 的那次结算为 failed（耗尽），此前照常回落 queued。
// 隔离：mkdtemp + sqlite；不读仓内 data/；不联网。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tw-gate-'));
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
fs.mkdirSync(path.join(dir, 'store'), { recursive: true });

const { store } = await import('../store/index.js');
const { runOne } = await import('./taskWorker.js');

test.after(() => {
  try { globalThis.__todaySqlite?.close?.(); } catch {}
  delete globalThis.__todaySqlite;
  fs.rmSync(dir, { recursive: true, force: true });
});

test('⑤ runOne maxAttempts 透传：attempt 达上限后不再认领（claimed:false）；耗尽结算 failed 且 attempt 不动', async () => {
  const id = 'tw-gate-task';
  const r = store.tasks.create({ id, name: 't', description: '', status: 'queued', taskType: 'plan' });
  assert.equal(r.ok, true, JSON.stringify(r));
  const boom = () => { const e = new Error('net'); e.safeRetry = true; throw e; };

  // attempt 1、2：闸内照常认领 + safeRetry 回落 queued
  const r1 = await runOne(store, boom, { workerId: 'wa', now: 1000, taskId: id, maxAttempts: 3 });
  assert.equal(r1.ok, true);
  assert.equal(r1.status, 'queued');
  const r2 = await runOne(store, boom, { workerId: 'wa', now: 1000, taskId: id, maxAttempts: 3 });
  assert.equal(r2.status, 'queued');
  assert.equal(store.tasks.get(id).attempt, 2);

  // attempt 3：认领成功但 attempt 已达 maxAttempts → safeRetry 耗尽结算 failed
  const r3 = await runOne(store, boom, { workerId: 'wa', now: 1000, taskId: id, maxAttempts: 3 });
  assert.equal(r3.ok, false);
  assert.equal(r3.status, 'failed');
  assert.equal(store.tasks.get(id).attempt, 3);

  // attempt=3 已达上限：claimQueued 闸拒绝 → runOne 不再认领（与 store 层「不可认领」同契约）
  const r4 = await runOne(store, boom, { workerId: 'wa', now: 1000, taskId: id, maxAttempts: 3 });
  assert.deepEqual({ ok: r4.ok, claimed: r4.claimed }, { ok: true, claimed: false }, '达上限后不再认领');
  assert.equal(store.tasks.get(id).attempt, 3, '拒绝后 attempt 不动');
  assert.equal(store.tasks.get(id).status, 'failed', '拒绝后状态不动');
});
