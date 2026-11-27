// Task C（lead）：G10 真实双进程认领 + 失租/接管反例（隔离 SQLite，双子进程共享同一库）
// 不修改任何 A/B 业务文件；仅验证已有 G10 的并发语义。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const NODE = process.execPath; // 当前 node
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');
const STORE_URL = pathToFileURL(path.join(ROOT, 'server', 'store', 'index.js')).href;

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'g10conc-'));
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.P5_STORE_PATH = path.join(dir, 'p5.sqlite');
fs.mkdirSync(path.join(dir, 'store'), { recursive: true });

const { store } = await import('../store/index.js');

// 子进程脚本：claim 一次并打印 JSON
const CHILD = `
import { store } from ${JSON.stringify(STORE_URL)};
const taskId = process.argv[2];
const workerId = process.argv[3];
const r = store.tasks.claimQueued({ now: Date.now(), leaseMs: 60000, workerId, taskId });
process.stdout.write(JSON.stringify(r || null));
`;

function runChild(taskId, workerId, scriptPath) {
  return new Promise((resolve) => {
    const p = spawn(NODE, [scriptPath, taskId, workerId], {
      cwd: ROOT,
      env: { ...process.env, STORE_BACKEND: 'sqlite', STORE_DATA_DIR: path.join(dir, 'store'), P5_STORE_PATH: path.join(dir, 'p5.sqlite') },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    let out = '';
    p.stdout.on('data', (d) => (out += d.toString()));
    p.on('close', () => resolve(out.trim() ? JSON.parse(out.trim()) : null));
  });
}

function clear() { for (const t of store.tasks.list({ limit: 500 })) store.tasks.remove(t.id); }

test('G10 双进程同时认领同一 queued 任务 → 恰好一个成功', async () => {
  clear();
  const id = 'task-conc-1';
  store.tasks.create({ id, name: 'c1', description: '', status: 'queued', taskType: 'background', labels: ['g10'] });
  const scriptPath = path.join(dir, 'claim-child.mjs');
  fs.writeFileSync(scriptPath, CHILD, 'utf8');
  // 同步发起两次认领（不 await 之间），模拟双进程竞争
  const [a, b] = await Promise.all([runChild(id, 'wa', scriptPath), runChild(id, 'wb', scriptPath)]);
  const winners = [a, b].filter((x) => x !== null);
  assert.equal(winners.length, 1, '双进程认领必须恰好一个成功，实际 ' + winners.length);
  const t = store.tasks.get(id);
  assert.equal(t.status, 'running');
  assert.equal(t.attempt, 1, '只累加一次 attempt');
  assert.ok(t.leaseToken, '胜者持有 lease_token');
});

test('G10 双进程：胜者持租期间第二进程接管失败（互斥）', async () => {
  clear();
  const id = 'task-conc-2';
  store.tasks.create({ id, name: 'c2', description: '', status: 'queued', taskType: 'background', labels: ['g10'] });
  const c1 = store.tasks.claimQueued({ now: 1000, leaseMs: 60000, workerId: 'wa', taskId: id });
  assert.ok(c1);
  const c2 = store.tasks.claimQueued({ now: 2000, leaseMs: 60000, workerId: 'wb', taskId: id });
  assert.equal(c2, null, '持租期间不可再认领');
});

test('G10 失租旧执行拒写（lease_token fencing）：旧 token 完成/续租/检查点全拒', () => {
  clear();
  const id = 'task-conc-3';
  store.tasks.create({ id, name: 'c3', description: '', status: 'queued', taskType: 'background', labels: ['g10'] });
  const c1 = store.tasks.claimQueued({ now: 1000, leaseMs: 60000, workerId: 'w1', taskId: id });
  const oldToken = c1.lease_token;
  const c2 = store.tasks.claimQueued({ now: 70000, leaseMs: 60000, workerId: 'w1', taskId: id });
  assert.ok(c2);
  assert.notEqual(c2.lease_token, oldToken);
  assert.equal(store.tasks.finishRun({ taskId: id, leaseToken: oldToken, status: 'succeeded', now: 71000 }).ok, false, '旧 token 完成拒绝');
  assert.equal(store.tasks.heartbeat({ taskId: id, leaseToken: oldToken, now: 71000 }).ok, false, '旧 token 续租拒绝');
  assert.equal(store.tasks.checkpoint({ taskId: id, leaseToken: oldToken, data: { x: 1 }, now: 71000 }).ok, false, '旧 token 检查点拒绝');
  assert.equal(store.tasks.finishRun({ taskId: id, leaseToken: c2.lease_token, status: 'succeeded', result: { fresh: true }, now: 72000 }).ok, true, '新 token 完成');
});

test('G10 检查点接管保留：接管后 checkpoint 不清空', () => {
  clear();
  const id = 'task-conc-4';
  store.tasks.create({ id, name: 'c4', description: '', status: 'queued', taskType: 'background', labels: ['g10'] });
  const c1 = store.tasks.claimQueued({ now: 1000, leaseMs: 60000, workerId: 'wa', taskId: id });
  store.tasks.checkpoint({ taskId: id, leaseToken: c1.lease_token, data: { version: 1, step: 2 }, now: 2000 });
  const c2 = store.tasks.claimQueued({ now: 70000, leaseMs: 60000, workerId: 'wb', taskId: id });
  assert.ok(c2, '过期接管');
  const t = store.tasks.get(id);
  assert.equal(t.checkpoint.step, 2, '已提交检查点保留，不盲重做');
});
