// 任务详情投影测试（DSH 独立单元，隔离数据）
// 验证 store.tasks.get 返回详情所需完整字段：执行/处置两轴、成果事项、待确认、证据来源、runId 关联。
// 组合后详情页用带会话的 /api/tomorrow/tasks/[taskId]；本测试仅验证 store 投影，不能替代路由/浏览器验收。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'taskdetail-'));
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.P5_STORE_PATH = path.join(dir, 'p5.sqlite');
fs.mkdirSync(path.join(dir, 'store'), { recursive: true });

const { store } = await import('../store/index.js');
const { acceptRun, confirmRun } = await import('./runService.js');

function clear() { for (const t of store.tasks.list({ limit: 500 })) store.tasks.remove(t.id); }

test('详情投影：store.tasks.get 含两轴 + 成果事项 + 待确认 + 证据来源 + runId 关联', async () => {
  clear();
  const a = acceptRun(store, { text: '明天上午整理项目方案，下午联系供应商确认报价', operationId: 'op-detail-1', actor: 'alice' });
  assert.equal(a.ok, true);
  const r = await confirmRun(store, { draftVersion:1, runId: a.run.id, actor: 'alice' });
  assert.equal(r.ok, true);
  const task = store.tasks.get(r.task.id);
  assert.ok(task, 'get 返回任务');
  assert.equal(task.status, 'succeeded', '执行状态 succeeded');
  assert.equal(task.taskType, 'plan');
  assert.ok(task.result, '有成果');
  assert.ok(Array.isArray(task.result.items) && task.result.items.length >= 1, '成果事项非空');
  assert.ok(Array.isArray(task.result.uncertainties), '待确认为数组');
  assert.ok(task.result.evidence && task.result.evidence.sourceText, '证据来源 sourceText 存在');
  assert.equal(task.result.runId, a.run.id, 'runId 关联一致');
  assert.equal(task.result.sourceText, '明天上午整理项目方案，下午联系供应商确认报价', '原文依据一致');
  // 两轴分离：执行状态 succeeded，处置状态独立（null 或 pending）
  assert.ok(task.disposition === null || task.disposition === 'pending', '处置状态与执行状态分离');
});

test('详情投影：get 不存在 → null（详情 API 据此返回 404）', () => {
  assert.equal(store.tasks.get('task-does-not-exist'), null);
});

test('详情投影：list 返回的 plan 任务同样含 result/runId（列表→详情链路一致）', async () => {
  clear();
  const a = acceptRun(store, { text: '明天晚上复盘本周进度', operationId: 'op-detail-2', actor: 'alice' });
  await confirmRun(store, { draftVersion:1, runId: a.run.id, actor: 'alice' });
  const list = store.tasks.list({ limit: 500 }).filter((t) => t.taskType === 'plan');
  assert.ok(list.length >= 1, '列表含 plan 任务');
  const t = list.find((x) => x.result && x.result.runId === a.run.id);
  assert.ok(t, '列表投影含 runId 关联（列表页可直接链到详情）');
  assert.ok(Array.isArray(t.result.items), '列表投影含成果事项');
});

test('详情投影：失败任务如实展示无成果（不造假）', async () => {
  clear();
  // 直接造一个 failed 的 plan 任务（无 result）
  store.tasks.create({ id: 'plan-failed-noresult', name: '失败任务', description: 'x', status: 'failed', taskType: 'plan', labels: ['tomorrow-plan'] });
  const t = store.tasks.get('plan-failed-noresult');
  assert.equal(t.status, 'failed');
  assert.equal(t.result, null, '失败且无成果 → result 为 null，详情页应如实显示无成果');
});
