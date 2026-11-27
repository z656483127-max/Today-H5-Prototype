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
const { acceptRun, confirmRun, cancelRun, retryRun, runIdOf, questionsOf, readbackRun } = await import('./runService.js');
const { planTaskId } = await import('./planService.js');
const { chunkPlanOf, fullTextOf, accumulateStart, accumulateChunk } = await import('./runStream.js');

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
  const r = await confirmRun(store, { draftVersion:1, runId: a.run.id, actor: 'alice' });
  assert.equal(r.ok, true);
  assert.equal(r.run.status, 'succeeded');
  assert.equal(r.run.taskId, planTaskId('op-r3'), 'taskId 由 operationId 派生稳定');
  assert.equal(r.task.status, 'succeeded');
  const r2 = await confirmRun(store, { draftVersion:1, runId: a.run.id, actor: 'alice' });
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
  const cf = await confirmRun(store, { draftVersion:1, runId: a.run.id, actor: 'alice' });
  assert.equal(cf.status, 409, '取消后确认拒绝');
  const b = acceptRun(store, { text: '明天晚上复盘本周进度', operationId: 'op-r5', actor: 'alice' });
  await confirmRun(store, { draftVersion:1, runId: b.run.id, actor: 'alice' });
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
  const r = await confirmRun(store, { draftVersion:1, runId: a.run.id, actor: 'alice' });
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
  assert.equal((await confirmRun(store, { draftVersion:1, runId: a.run.id, actor: 'bob' })).status, 403);
  assert.equal(cancelRun(store, { runId: a.run.id, actor: 'bob' }).status, 403);
});

test('TM2 补问推导：待确认项 → 问题列表', () => {
  const a = acceptRun(store, { text: '明天上午整理项目方案', operationId: 'op-r9', actor: 'alice' });
  const q = questionsOf(a.draft);
  assert.ok(Array.isArray(q));
});

// ================= 批次A 补充（Run 与对话恢复） =================

test('TM2-A 幂等受理锁契约：runId 由 operationId 派生稳定；同载荷同 runId；异载荷 409', () => {
  const a = acceptRun(store, { text: '明天上午整理项目方案', operationId: 'op-r12', actor: 'alice' });
  assert.equal(a.run.id, runIdOf('op-r12'), '冻结契约：runId = run-+sha256(run|operationId)[:16]');
  const b = acceptRun(store, { text: '明天上午整理项目方案', operationId: 'op-r12', actor: 'alice' });
  assert.equal(b.duplicate, true, '重复受理幂等');
  assert.equal(b.run.id, a.run.id, '同 operationId 同载荷 → 同 runId');
  const c = acceptRun(store, { text: '完全不同的内容', operationId: 'op-r12', actor: 'alice' });
  assert.equal(c.ok, false);
  assert.equal(c.status, 409, '异载荷 409');
  assert.equal(store.runs.getByOperation('op-r12').text, '明天上午整理项目方案', '409 不覆盖既有 run');
});

test('TM2-A 断连读回：同一 runId 恢复 status + 已累积内容 + draft；续接不从头', () => {
  const a = acceptRun(store, { text: '明天上午整理项目方案，下午联系供应商确认报价', operationId: 'op-r10', actor: 'alice' });
  const run = store.runs.get(a.run.id);
  // 模拟：流式进行到一半断连（进程内已累积 1 个分片）
  const parts = chunkPlanOf(run, a.draft);
  accumulateStart(a.run.id, a.run.draftVersion);
  accumulateChunk(a.run.id, parts[0]);
  const rb = readbackRun(store, { runId: a.run.id });
  assert.equal(rb.ok, true);
  assert.equal(rb.run.status, 'previewing', '读回 DB status');
  assert.ok(rb.draft && rb.draft.items.length >= 1, '读回 draft');
  assert.equal(rb.stream.text, parts[0], '读回已累积内容（断点）');
  assert.equal(rb.stream.chunks, 1);
  assert.equal(rb.stream.replayed, false, '进程内累积为 live，非重放');
  // 续接不从头：确定性重放的全文前缀 = 已累积内容
  const full = fullTextOf(run, a.draft);
  assert.equal(full.slice(0, rb.stream.text.length), rb.stream.text, '全文前缀=已累积（可续接）');
});

test('TM2-A 进程重启读回：无累积时按规则重放全文（replayed=true）', () => {
  const a = acceptRun(store, { text: '明天晚上复盘本周进度', operationId: 'op-r11', actor: 'alice' });
  const rb = readbackRun(store, { runId: a.run.id });
  assert.equal(rb.ok, true);
  assert.equal(rb.stream.replayed, true);
  assert.equal(rb.stream.text, fullTextOf(store.runs.get(a.run.id), rb.draft), '重放全文与规则一致');
});

test('TM2-A 取消后不继续执行：previewing 取消 → confirmRun 409；failed 终态取消 409', async () => {
  const a = acceptRun(store, { text: '明天上午开会', operationId: 'op-r13', actor: 'alice' });
  const c = cancelRun(store, { runId: a.run.id, actor: 'alice' });
  assert.equal(c.ok, true);
  assert.equal(c.run.status, 'cancelled');
  const cf = await confirmRun(store, { draftVersion:1, runId: a.run.id, actor: 'alice' });
  assert.equal(cf.status, 409, '取消后确认拒绝（不继续执行）');
  assert.equal(store.tasks.get(planTaskId('op-r13')), null, '取消后未产生任务');
  // failed 终态取消 409（补测）
  const b = acceptRun(store, { text: '明天下午写周报', operationId: 'op-r14', actor: 'alice' });
  store.runs.updateStatus({ id: b.run.id, status: 'failed', error: 'injected' });
  const cx = cancelRun(store, { runId: b.run.id, actor: 'alice' });
  assert.equal(cx.status, 409, '已 failed 取消 409');
});
