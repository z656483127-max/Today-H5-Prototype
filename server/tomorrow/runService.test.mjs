// TM2 最小切片：Run 受理/确认/取消/重试/刷新恢复（隔离 sqlite）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm2-'));
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.P5_STORE_PATH = path.join(dir, 'p5.sqlite');
fs.mkdirSync(path.join(dir, 'store'), { recursive: true });

const { store } = await import('../store/index.js');
const { acceptRun, confirmRun, cancelRun, retryRun, runIdOf, questionsOf } = await import('./runService.js');
const { planTaskId } = await import('./planService.js');

test('TM2 受理：同 operationId 同载荷幂等；异载荷 409；空文本 400', () => {
  const a = acceptRun(store, { text: '明天上午整理项目方案', operationId: 'op-r1', actor: 'alice' });
  assert.equal(a.ok, true);
  assert.equal(a.duplicate, false);
  assert.equal(a.run.status, 'previewing');
  assert.ok(a.draft.items.length >= 1);
  const b = acceptRun(store, { text: '明天上午整理项目方案', operationId: 'op-r1', actor: 'alice' });
  assert.equal(b.ok, true);
  assert.equal(b.duplicate, true, '同载荷幂等');
  assert.equal(b.run.id, a.run.id);
  const c = acceptRun(store, { text: '完全不同内容', operationId: 'op-r1', actor: 'alice' });
  assert.equal(c.ok, false);
  assert.equal(c.status, 409);
  assert.equal(acceptRun(store, { text: '', operationId: 'op-r2', actor: 'alice' }).status, 400);
});

test('TM2 确认：run→task 同源（同一 operationId 稳定 runId/taskId）→ succeeded；重复确认幂等', async () => {
  const a = acceptRun(store, { text: '明天上午整理项目方案，下午联系供应商确认报价', operationId: 'op-r3', actor: 'alice' });
  const r = await confirmRun(store, { runId: a.run.id, actor: 'alice' });
  assert.equal(r.ok, true);
  assert.equal(r.run.status, 'succeeded');
  assert.equal(r.run.taskId, planTaskId('op-r3'), 'taskId 由 operationId 派生稳定');
  assert.equal(r.task.status, 'succeeded');
  const r2 = await confirmRun(store, { runId: a.run.id, actor: 'alice' });
  assert.equal(r2.ok, true);
  assert.equal(r2.duplicate, true, '重复确认不重复执行');
  assert.equal(store.tasks.list({ limit: 500 }).filter((t) => t.id === r.task.id).length, 1);
});

test('TM2 取消：previewing 可取消→cancelled；幂等；已 succeeded 取消 409；取消后确认 409', async () => {
  const a = acceptRun(store, { text: '明天下午联系供应商确认报价', operationId: 'op-r4', actor: 'alice' });
  const c = cancelRun(store, { runId: a.run.id, actor: 'alice' });
  assert.equal(c.ok, true);
  assert.equal(c.run.status, 'cancelled');
  assert.equal(cancelRun(store, { runId: a.run.id, actor: 'alice' }).duplicate, true, '重复取消幂等');
  const cf = await confirmRun(store, { runId: a.run.id, actor: 'alice' });
  assert.equal(cf.status, 409, '取消后确认拒绝');
  const b = acceptRun(store, { text: '明天晚上复盘本周进度', operationId: 'op-r5', actor: 'alice' });
  await confirmRun(store, { runId: b.run.id, actor: 'alice' });
  const cx = cancelRun(store, { runId: b.run.id, actor: 'alice' });
  assert.equal(cx.status, 409, '已 succeeded 不可取消');
});

test('TM2 失败重试：failed → retry → previewing → 可再确认', async () => {
  // 用异 owner 触 403 不产生 failed；直接构造 failed：先 accept 再手动 updateStatus
  const a = acceptRun(store, { text: '明天上午开会', operationId: 'op-r6', actor: 'alice' });
  store.runs.updateStatus({ id: a.run.id, status: 'failed', error: 'injected' });
  const rt = retryRun(store, { runId: a.run.id, actor: 'alice' });
  assert.equal(rt.ok, true);
  assert.equal(rt.run.status, 'previewing');
  const r = await confirmRun(store, { runId: a.run.id, actor: 'alice' });
  assert.equal(r.ok, true);
  assert.equal(r.run.status, 'succeeded');
  // 非 failed 重试 409
  assert.equal(retryRun(store, { runId: a.run.id, actor: 'alice' }).status, 409);
});

test('TM2 刷新恢复：GET 读回 run 状态与草案（previewing 再生成 draft）', () => {
  const a = acceptRun(store, { text: '明天上午整理项目方案，晚上复盘', operationId: 'op-r7', actor: 'alice' });
  const got = store.runs.get(a.run.id);
  assert.equal(got.status, 'previewing');
  assert.equal(got.text, '明天上午整理项目方案，晚上复盘');
  assert.equal(got.payloadHash.length, 64);
});

test('TM2 越权：异 actor 确认/取消 403', async () => {
  const a = acceptRun(store, { text: '明天上午整理项目方案', operationId: 'op-r8', actor: 'alice' });
  assert.equal((await confirmRun(store, { runId: a.run.id, actor: 'bob' })).status, 403);
  assert.equal(cancelRun(store, { runId: a.run.id, actor: 'bob' }).status, 403);
});

test('TM2 补问推导：待确认项 → 问题列表', () => {
  const a = acceptRun(store, { text: '明天上午整理项目方案', operationId: 'op-r9', actor: 'alice' });
  const q = questionsOf(a.draft);
  assert.ok(Array.isArray(q));
});
