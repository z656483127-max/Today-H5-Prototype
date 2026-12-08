// taskWorker-backoff-json.test.mjs —— 退避闸在 json 后端同样生效（get 返回原始行 result_json，非解析后的 result）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tw-backoff-json-'));
process.env.STORE_BACKEND = 'json';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.LEGACY_STORE_DIR = path.join(dir, 'legacy');
fs.mkdirSync(process.env.STORE_DATA_DIR, { recursive: true });
fs.mkdirSync(process.env.LEGACY_STORE_DIR, { recursive: true });
const { store } = await import('../store/index.js');
const { runOne } = await import('./taskWorker.js');
test.after(() => { fs.rmSync(dir, { recursive: true, force: true }); });

test('json 后端：safeRetry 回落写 retryAt，未到点不认领、到点可认领', async () => {
  assert.equal(store.tasks.create({ id: 'bj-1', name: 't', description: '', status: 'queued', taskType: 'plan' }).ok, true);
  const boom = () => { const e = new Error('net'); e.safeRetry = true; throw e; };
  const o = { workerId: 'w', taskId: 'bj-1', maxAttempts: 5, backoff: { baseMs: 1000 }, random: () => 1 };
  const r1 = await runOne(store, boom, { ...o, now: 10000 });
  assert.equal(r1.status, 'queued'); assert.equal(r1.retryAfterMs, 1000);
  const early = await runOne(store, boom, { ...o, now: 10500 });
  assert.deepEqual({ claimed: early.claimed, backoff: early.backoff }, { claimed: false, backoff: true }, 'json 后端未到点必须被挡住');
  const r2 = await runOne(store, boom, { ...o, now: 11000 });
  assert.equal(r2.attempt, 2);
});
