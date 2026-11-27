// 批次A：planService 真实本地 handler 闭环（隔离库）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-'));
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.P5_STORE_PATH = path.join(dir, 'p5.sqlite');
fs.mkdirSync(path.join(dir, 'store'), { recursive: true });

const { store } = await import('../store/index.js');
const { executePlan, preview, planTaskId } = await import('./planService.js');
const TEXT = '明天上午整理项目方案，下午联系供应商确认报价，晚上复盘本周进度。帮我整理成行动清单。';

test('预览：结构化草案含事项/依据/待确认，不落库', () => {
  const before = store.tasks.list({ limit: 500 }).length;
  const r = preview(TEXT);
  assert.equal(r.ok, true);
  assert.equal(r.draft.items.length, 3);
  assert.ok(r.draft.evidence.sourceText.includes('供应商'));
  assert.equal(store.tasks.list({ limit: 500 }).length, before, '预览不新增任务');
});

test('确认：创建任务→执行→成果持久（succeeded + result + receipt）', async () => {
  const r = await executePlan({ text: TEXT, operationId: 'op-plan-1', taskStore: store, actor: 'alice' });
  assert.equal(r.ok, true);
  assert.equal(r.task.id, planTaskId('op-plan-1'));
  assert.equal(r.task.status, 'succeeded');
  assert.equal(r.task.result.items.length, 3);
  assert.equal(r.task.disposition, null);
  assert.ok(store.tasks.receipts.listByTask(r.task.id).length >= 2);
});

test('重复提交：同 operationId 幂等，不重复执行，成果一致', async () => {
  const r1 = await executePlan({ text: TEXT, operationId: 'op-plan-2', taskStore: store, actor: 'alice' });
  assert.equal(r1.ok, true);
  const before = store.tasks.receipts.listByTask(r1.task.id).length;
  const r2 = await executePlan({ text: TEXT, operationId: 'op-plan-2', taskStore: store, actor: 'alice' });
  assert.equal(r2.ok, true);
  assert.equal(r2.task.id, r1.task.id);
  assert.equal(store.tasks.list({ limit: 50 }).filter((t) => t.id === r1.task.id).length, 1, '任务唯一');
  assert.ok(r2.duplicate || r2.executed === false, '重复不再次执行');
});

test('异载荷：同 operationId 不同文本 → 409 语义冲突，不沿用旧成果', async () => {
  const r = await executePlan({ text: '另一个内容：明天见客户', operationId: 'op-plan-3', taskStore: store, actor: 'alice' });
  assert.equal(r.ok, true);
  const r2 = await executePlan({ text: '完全不同的内容：明晚复盘', operationId: 'op-plan-3', taskStore: store, actor: 'alice' });
  assert.equal(r2.ok, false);
  assert.equal(r2.conflict, true);
  assert.match(r2.error, /different payload/);
});
test('旧用例保留：同 operationId 同文本幂等', async () => {
  const r = await executePlan({ text: '另一个内容：明天见客户', operationId: 'op-plan-3', taskStore: store, actor: 'alice' });
  assert.equal(r.ok, true);
  assert.equal(r.duplicate, true, '同载荷重复返回既有成果');
  assert.equal(r.executed, false);
});
test('移除旧异载荷用例占位', async () => { assert.equal(1, 1, '占位'); });

test('成功后处置：complete→done，不重跑 handler、不改 executionStatus', async () => {
  const r = await executePlan({ text: TEXT, operationId: 'op-plan-4', taskStore: store, actor: 'alice' });
  assert.equal(r.ok, true);
  const { applyDisposition } = await import('./taskDisposition.js');
  const d = applyDisposition(store, r.task.id, 'complete');
  assert.equal(d.status, 200);
  const t = store.tasks.get(r.task.id);
  assert.equal(t.disposition, 'done');
  assert.equal(t.status, 'succeeded');
});
