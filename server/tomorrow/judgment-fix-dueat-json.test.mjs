// judgment-fix-dueat-json.test.mjs —— P1 修复 4（lead 扩域）：task 行 due_at 生产写入链（json 后端）。
// 与 judgment-fix-dueat.test.mjs 同契约、双后端各跑一遍：json tasks.update 已支持 dueAt（冻结契约），
// executePlan/confirmRunCore 的补写链在两个后端上行为一致。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'judgment-fix-dueat-json-'));
process.env.STORE_BACKEND = 'json';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.P5_STORE_PATH = path.join(dir, 'p5.json');
process.env.TOMORROW_STATE_PATH = path.join(dir, 'state.json');
process.env.TOMORROW_AUTHN_ENABLED = '0';
fs.mkdirSync(path.join(dir, 'store'), { recursive: true });

const { store } = await import('../store/index.js');
const { executePlan } = await import('./planService.js');
const { acceptRun, confirmRun } = await import('./runService.js');
const { dueOf } = await import('./dueTime.js');

test.after(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

test('json 后端 executePlan 写入 dueAt（camelCase，与 sqlite 读口一致）', async () => {
  const r = await executePlan({ text: '明天上午整理项目方案', operationId: 'dueat-json-plan-1', taskStore: store, actor: 'alice' });
  assert.equal(r.ok, true);
  const task = store.tasks.get(r.task.id);
  assert.ok(Number.isFinite(task.dueAt), 'json 任务行必须写 dueAt，实际=' + JSON.stringify(task.dueAt));
  assert.equal(task.dueAt, dueOf('明天上午').dueAt);
});

test('json 后端 confirmRun 确认落库写入 dueAt', async () => {
  const a = acceptRun(store, { text: '明天下午整理供应商报价', operationId: 'dueat-json-run-1', actor: 'alice' });
  assert.equal(a.ok, true);
  const r = await confirmRun(store, { runId: a.run.id, draftVersion: a.draftVersion, actor: 'alice' });
  assert.equal(r.ok, true);
  const task = store.tasks.get(r.task.id);
  assert.ok(Number.isFinite(task.dueAt), 'json 确认后任务行必须写 dueAt，实际=' + JSON.stringify(task.dueAt));
  assert.equal(task.dueAt, dueOf('明天下午').dueAt);
});

test('json 后端无时间草案不写 dueAt（不编造）', async () => {
  const r = await executePlan({ text: '整理项目方案', operationId: 'dueat-json-plan-2', taskStore: store, actor: 'alice' });
  assert.equal(r.ok, true);
  const task = store.tasks.get(r.task.id);
  assert.equal(task.dueAt == null, true, '无时间不写 dueAt，实际=' + JSON.stringify(task.dueAt));
});
