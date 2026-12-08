// taskWorker-backoff.test.mjs —— 指数退避 + jitter；写类不自动重试；needs_reconciliation 不重试（F4）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tw-backoff-'));
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
fs.mkdirSync(path.join(dir, 'store'), { recursive: true });
const { store } = await import('../store/index.js');
const { runOne, computeBackoffMs } = await import('./taskWorker.js');
test.after(() => { try { globalThis.__todaySqlite?.close?.(); } catch {} delete globalThis.__todaySqlite; fs.rmSync(dir, { recursive: true, force: true }); });

const mk = (id) => assert.equal(store.tasks.create({ id, name: 't', description: '', status: 'queued', taskType: 'plan' }).ok, true);
const boom = () => { const e = new Error('net'); e.safeRetry = true; throw e; };

test('退避序列：base*2^(n-1) 封顶 cap；jitter 落在 [d/2,d]；随机可注入', () => {
  const lo = () => 0, hi = () => 1;
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 8].map((n) => computeBackoffMs(n, { baseMs: 1000, capMs: 60000, random: hi })), [1000, 2000, 4000, 8000, 16000, 32000, 60000, 60000]);
  assert.deepEqual([1, 2, 3].map((n) => computeBackoffMs(n, { baseMs: 1000, random: lo })), [500, 1000, 2000]);
  for (let i = 0; i < 50; i++) { const v = computeBackoffMs(3); assert.ok(v >= 2000 && v <= 4000, String(v)); }
  assert.equal(computeBackoffMs(NaN, { baseMs: -1, capMs: 0, random: hi }), 1000, '非法入参回落默认');
});

test('safeRetry 回落 queued 写 retryAt；未到点不认领，到点后可认领；每轮 delay 翻倍', async () => {
  mk('bo-1');
  const o = { workerId: 'w', taskId: 'bo-1', maxAttempts: 5, backoff: { baseMs: 1000, capMs: 60000 }, random: () => 1 };
  const r1 = await runOne(store, boom, { ...o, now: 10000 });
  assert.equal(r1.status, 'queued'); assert.equal(r1.retryAfterMs, 1000);
  assert.equal(store.tasks.get('bo-1').result.retryAt, 11000);
  const early = await runOne(store, boom, { ...o, now: 10999 });
  assert.deepEqual({ claimed: early.claimed, backoff: early.backoff }, { claimed: false, backoff: true });
  assert.equal(store.tasks.get('bo-1').attempt, 1, '未到点不烧 attempt');
  const r2 = await runOne(store, boom, { ...o, now: 11000 });
  assert.equal(r2.attempt, 2); assert.equal(r2.retryAfterMs, 2000);
  const r3 = await runOne(store, boom, { ...o, now: 13000 });
  assert.equal(r3.retryAfterMs, 4000);
});

test('默认关闭：不写 retryAt、立即可重认领（既有行为不变）', async () => {
  mk('bo-off');
  const o = { workerId: 'w', taskId: 'bo-off', now: 5000 };
  const r1 = await runOne(store, boom, o);
  assert.equal(r1.retryAfterMs, undefined);
  assert.equal(store.tasks.get('bo-off').result.retryAt, undefined);
  assert.equal((await runOne(store, boom, o)).attempt, 2);
});

test('写类动作不自动重试：safeRetry 也转 needs_reconciliation，且不再被认领', async () => {
  for (const [id, opts, h] of [
    ['bo-w1', { actionClass: 'write' }, boom],
    ['bo-w2', {}, () => { const e = new Error('w'); e.safeRetry = true; e.writeClass = true; throw e; }],
  ]) {
    mk(id);
    const r = await runOne(store, h, { workerId: 'w', taskId: id, now: 1000, backoff: true, ...opts });
    assert.equal(r.status, 'needs_reconciliation', id);
    assert.equal(store.tasks.get(id).result.retryAt, undefined);
    assert.equal((await runOne(store, boom, { workerId: 'w', taskId: id, now: 999999, backoff: true })).claimed, false, '对账态不再认领');
  }
});

test('F4 冻结：非 safeRetry 失败 → needs_reconciliation，不重试（退避开启亦然）', async () => {
  mk('bo-f4');
  const r = await runOne(store, () => { throw new Error('unknown'); }, { workerId: 'w', taskId: 'bo-f4', now: 1000, backoff: true });
  assert.equal(r.status, 'needs_reconciliation');
  assert.equal((await runOne(store, boom, { workerId: 'w', taskId: 'bo-f4', now: 1e9, backoff: true })).claimed, false);
});

test('耗尽：attempt 达 maxAttempts 仍结算 failed（退避不改变上限语义）', async () => {
  mk('bo-ex');
  const o = { workerId: 'w', taskId: 'bo-ex', maxAttempts: 2, backoff: true, random: () => 0 };
  await runOne(store, boom, { ...o, now: 1000 });
  const r = await runOne(store, boom, { ...o, now: 1e6 });
  assert.equal(r.status, 'failed');
});
