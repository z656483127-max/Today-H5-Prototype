// 泳道B：任务接管补全——Run 已 executing、Task 已 queued、进程在 Worker 认领前退出。
// 显式 recover（resumeRun/recoverPlan）通过 Worker 原子认领继续原任务：
// ① 并发只认领一次（claimQueued lease_token fencing）② 成功结果直接复用 ③ 未知 → needs_reconciliation 对账 ④ 不产生新孤儿。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'recover-takeover-'));
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.LEGACY_STORE_DIR = path.join(dir, 'legacy');
process.env.P5_STORE_PATH = path.join(dir, 'p5.sqlite');
process.env.P5_SESSION_SECRET = 'lane-test-secret';
process.env.SCHEDULER_ENABLED = '0';
process.env.TOMORROW_DEMO_SESSION = '1';
process.env.TOMORROW_PLANNER_MODE = 'rule';
fs.mkdirSync(path.join(dir, 'store'), { recursive: true });

const { store } = await import('../store/index.js');
const { acceptRun, confirmRun, resumeRun } = await import('./runService.js');
const { executePlan, recoverPlan, planTaskId } = await import('./planService.js');

const TEXT = '明天上午整理项目方案，下午联系供应商确认报价，晚上复盘本周进度。帮我整理成行动清单。';

// 模拟「确认事务已提交（run=executing + task=queued）、Worker 认领前进程退出」
function crashBeforeClaim(run) {
  const taskId = planTaskId(run.operationId);
  const c = store.runs.claimDraft({ id: run.id, draftVersion: run.draftVersion, taskId, queuedTask: { name: run.text || 'plan', description: run.text } });
  assert.equal(c.ok, true, '确认事务已提交');
  return taskId;
}

test('R1 认领前崩溃 → resumeRun 原子认领继续原任务（成果来自冻结草案）', async () => {
  const a = acceptRun(store, { text: TEXT, operationId: 'op-rt-1', actor: 'alice' });
  assert.equal(a.ok, true);
  const taskId = crashBeforeClaim(a.run);
  assert.equal(store.runs.get(a.run.id).status, 'executing', '断点：Run 停在 executing');
  assert.equal(store.tasks.get(taskId).status, 'queued', '断点：任务未被 Worker 认领');

  const rec = await resumeRun(store, { runId: a.run.id, actor: 'alice' });
  assert.equal(rec.ok, true);
  assert.equal(rec.recovered, true, '显式 recover 续跑');
  assert.equal(rec.run.status, 'succeeded', 'Run 收敛成功');
  assert.equal(rec.task.status, 'succeeded');
  assert.equal(rec.task.attempt, 1, '续跑即首次认领');
  assert.deepEqual(rec.task.result.items, a.draft.items, '成果来自冻结草案（非重新生成）');
  assert.equal(rec.task.result.runId, a.run.id);
  assert.equal(rec.task.result.draftVersion, 1);
  assert.ok(store.tasks.receipts.listByTask(taskId).length >= 2, 'started+succeeded 回执齐备');
  assert.equal(store.tasks.list({ limit: 500 }).filter((t) => t.id === taskId).length, 1, '无新孤儿任务');

  // 再次 recover：幂等复用，不重复执行
  const again = await resumeRun(store, { runId: a.run.id, actor: 'alice' });
  assert.equal(again.ok, true);
  assert.equal(again.duplicate, true);
  assert.equal(store.tasks.get(taskId).attempt, 1, 'attempt 不增长');
});

test('R2 并发 recover 只认领一次：attempt=1、单份 started/succeeded 回执', async () => {
  const a = acceptRun(store, { text: TEXT, operationId: 'op-rt-2', actor: 'alice' });
  const taskId = crashBeforeClaim(a.run);
  const [r1, r2] = await Promise.all([
    resumeRun(store, { runId: a.run.id, actor: 'alice' }),
    resumeRun(store, { runId: a.run.id, actor: 'alice' }),
  ]);
  assert.equal([r1, r2].filter((x) => x.ok).length, 2, '两路都收敛到成功/复用');
  assert.equal([r1, r2].filter((x) => x.recovered === true).length, 1, '并发只有一个执行者');
  assert.equal(store.runs.get(a.run.id).status, 'succeeded');
  const t = store.tasks.get(taskId);
  assert.equal(t.attempt, 1, 'attempt 只累加一次');
  const receipts = store.tasks.receipts.listByTask(taskId);
  assert.equal(receipts.filter((x) => x.status === 'started').length, 1, '单次 started');
  assert.equal(receipts.filter((x) => x.status === 'succeeded').length, 1, '单次 succeeded');
});

test('R3 已有成功结果直接复用：resumeRun 不重执行、回执不新增', async () => {
  const a = acceptRun(store, { text: TEXT, operationId: 'op-rt-3', actor: 'alice' });
  const done = await confirmRun(store, { draftVersion: 1, runId: a.run.id, actor: 'alice' });
  assert.equal(done.ok, true);
  const taskId = done.task.id;
  const attemptBefore = done.task.attempt;
  const receiptsBefore = store.tasks.receipts.listByTask(taskId).length;
  // 模拟：任务已提交成功后、Run 落库前进程退出
  store.runs.updateStatus({ id: a.run.id, status: 'executing', resultRef: null, error: 'interrupted before run commit' });

  const rec = await resumeRun(store, { runId: a.run.id, actor: 'alice' });
  assert.equal(rec.ok, true);
  assert.equal(rec.reconciled, true, '复用已完成成果');
  assert.equal(rec.run.status, 'succeeded');
  assert.equal(store.tasks.get(taskId).attempt, attemptBefore, '不重新执行');
  assert.equal(store.tasks.receipts.listByTask(taskId).length, receiptsBefore, '无新增回执');
});

test('R4 结果未知 → needs_reconciliation 对账：recover 不自动重跑、不冒称成功', async () => {
  const a = acceptRun(store, { text: TEXT, operationId: 'op-rt-4', actor: 'alice' });
  const taskId = crashBeforeClaim(a.run);
  // 模拟：某次执行副作用结果未知 → 任务已转入对账
  store.tasks.update(taskId, { status: 'needs_reconciliation' });
  const receiptsBefore = store.tasks.receipts.listByTask(taskId).length;

  const rec = await resumeRun(store, { runId: a.run.id, actor: 'alice' });
  assert.equal(rec.ok, false);
  assert.equal(rec.status, 409);
  assert.equal(rec.code, 'reconciliation_required', '未知 → 对账');
  assert.equal(rec.task.status, 'needs_reconciliation');
  assert.equal(store.runs.get(a.run.id).status, 'executing', 'Run 等待对账，不冒称成功/失败');
  assert.equal(store.tasks.receipts.listByTask(taskId).length, receiptsBefore, '未重新执行');
});

test('R5 recoverPlan：认领前崩溃的 plan 任务由显式 recover 续跑；幂等复用', async () => {
  const taskId = planTaskId('op-rt-5');
  store.tasks.create({ id: taskId, name: 'plan', description: TEXT, status: 'queued', taskType: 'plan', labels: ['tomorrow-plan'] });
  assert.equal(store.tasks.get(taskId).status, 'queued');

  const rec = await recoverPlan({ taskId, taskStore: store, actor: 'alice' });
  assert.equal(rec.ok, true);
  assert.equal(rec.recovered, true);
  assert.equal(rec.executed, true);
  assert.equal(rec.task.status, 'succeeded');
  assert.equal(rec.task.result.items.length, 3);
  assert.equal(rec.task.attempt, 1);

  const dup = await recoverPlan({ taskId, taskStore: store, actor: 'alice' });
  assert.equal(dup.ok, true);
  assert.equal(dup.executed, false, '幂等复用');
  // 通过 executePlan 同载荷读回：不重复执行
  const viaExec = await executePlan({ text: TEXT, operationId: 'op-rt-5', taskStore: store, actor: 'alice' });
  assert.equal(viaExec.ok, true);
  assert.equal(viaExec.duplicate, true);
  assert.equal(viaExec.executed, false);
  assert.equal(store.tasks.get(taskId).attempt, 1);
});

test('R6 executePlan 断点自愈：同载荷重试遇 queued 任务 → 原子续跑；异载荷仍 conflict', async () => {
  const taskId = planTaskId('op-rt-6');
  store.tasks.create({ id: taskId, name: 'plan', description: TEXT, status: 'queued', taskType: 'plan', labels: ['tomorrow-plan'] });

  const r = await executePlan({ text: TEXT, operationId: 'op-rt-6', taskStore: store, actor: 'alice' });
  assert.equal(r.ok, true);
  assert.equal(r.recovered, true, '断点自愈');
  assert.equal(r.executed, true);
  assert.equal(store.tasks.get(taskId).status, 'succeeded');
  assert.equal(store.tasks.get(taskId).attempt, 1);

  const c = await executePlan({ text: '完全不同的内容：明晚复盘', operationId: 'op-rt-6', taskStore: store, actor: 'alice' });
  assert.equal(c.ok, false);
  assert.equal(c.conflict, true, '异载荷冲突语义保持');
});

test('R7 plan 未知结果 → 对账：recoverPlan/executePlan 均不自动重试', async () => {
  const taskId = planTaskId('op-rt-7');
  store.tasks.create({ id: taskId, name: 'plan', description: TEXT, status: 'queued', taskType: 'plan', labels: ['tomorrow-plan'] });
  store.tasks.update(taskId, { status: 'needs_reconciliation' });

  const rec = await recoverPlan({ taskId, taskStore: store, actor: 'alice' });
  assert.equal(rec.ok, false);
  assert.equal(rec.status, 'needs_reconciliation', '未知 → 对账');

  const ex = await executePlan({ text: TEXT, operationId: 'op-rt-7', taskStore: store, actor: 'alice' });
  assert.equal(ex.ok, false);
  assert.match(ex.error, /reconciliation/);
  assert.equal(store.tasks.get(taskId).status, 'needs_reconciliation', '不自动重试');
});

test('R8 并发 recoverPlan 只认领一次', async () => {
  const taskId = planTaskId('op-rt-8');
  store.tasks.create({ id: taskId, name: 'plan', description: TEXT, status: 'queued', taskType: 'plan', labels: ['tomorrow-plan'] });

  const [r1, r2] = await Promise.all([
    recoverPlan({ taskId, taskStore: store, actor: 'alice' }),
    recoverPlan({ taskId, taskStore: store, actor: 'alice' }),
  ]);
  assert.equal([r1, r2].filter((x) => x.ok).length, 2, '收敛到成功/复用');
  assert.equal([r1, r2].filter((x) => x.executed === true).length, 1, '只执行一次');
  assert.equal(store.tasks.get(taskId).attempt, 1);
  const receipts = store.tasks.receipts.listByTask(taskId);
  assert.equal(receipts.filter((x) => x.status === 'started').length, 1, '单次 started');
  assert.equal(receipts.filter((x) => x.status === 'succeeded').length, 1, '单次 succeeded');
});

test('R9 越权与边界：异 owner 403；不存在 404；非 executing 断点不可续跑', async () => {
  const a = acceptRun(store, { text: TEXT, operationId: 'op-rt-9', actor: 'alice' });
  assert.equal((await resumeRun(store, { runId: a.run.id, actor: 'bob' })).status, 403, '异 owner 403');
  assert.equal((await resumeRun(store, { runId: 'run-nope', actor: 'alice' })).status, 404, '不存在 404');
  // previewing 且无任务 → 不可续跑（保持原 recover 语义）
  const rec = await resumeRun(store, { runId: a.run.id, actor: 'alice' });
  assert.equal(rec.status, 409);
  assert.equal(store.runs.get(a.run.id).status, 'previewing', '未确认 Run 保持原状态');
});
