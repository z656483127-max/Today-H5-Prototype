// 上线前体检：开了 dual 但没导入 → 红（退出 1）；导入后 → 通过（退出 0）；json 默认不查库。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('./launch-preflight.mjs', import.meta.url));
const run = (env) => spawnSync(process.execPath, [SCRIPT, '--json'], { env: { PATH: process.env.PATH, ...env }, encoding: 'utf8' });

test('dual 未导入 → 红；导入后 → 绿；默认 json 不要求库', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'preflight-'));
  fs.writeFileSync(path.join(dir, 'agent-tasks.json'), JSON.stringify({ version: 1, tasks: [{ taskId: 'at-1', actor: 'u1', name: 'x', status: 'queued' }] }));
  const base = { STORE_DATA_DIR: dir };
  const plain = run(base);
  assert.equal(plain.status, 0, plain.stdout + plain.stderr);
  const red = run({ ...base, TOMORROW_STORE_AGENT_TASKS: 'dual' });
  assert.equal(red.status, 1);
  assert.match(red.stdout, /migrate-agent-tasks-sqlite/);
  const { importAgentTasksToSqlite } = await import('../../server/tomorrow/agentTasks/store.js');
  assert.equal(importAgentTasksToSqlite({ filePath: path.join(dir, 'agent-tasks.json'), dbPath: path.join(dir, 'tomorrow.sqlite') }).ok, true);
  const green = run({ ...base, TOMORROW_STORE_AGENT_TASKS: 'dual' });
  assert.equal(green.status, 0, green.stdout);
  assert.match(green.stdout, /JSON 1 条 \/ SQLite 1 条/);
  // Windows：spawnSync 子进程刚释放 tomorrow.sqlite 时文件仍被占用，rmSync 会 EPERM；
  // 清理失败不影响本测试结论（临时目录），忽略即可。
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* Windows 文件锁，忽略 */ }
});
