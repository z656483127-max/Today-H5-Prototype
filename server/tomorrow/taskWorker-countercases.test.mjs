// 反例单元（DSH 独立分支交付，Codex 集成时决定修复）。
// 语义：[REPRO] 测试 = 复现当前实现行为（green 代表"复现成功"，不代表行为正确）。
// 每条复现注明「建议预期」，供 Codex 逐项判定后修复。本文件不改共享源码。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runOne } from './taskWorker.js';

function makeStore(overrides = {}) {
  const t = { id: 't1', attempt: 1, lease_token: 'tok', name: 'x', description: '', status: 'running', labels: [], outputFiles: [], createdAt: '' };
  const tasks = {
    claimQueued: () => t,
    finishRun: () => ({ ok: true }),
    receipts: { create: () => {} },
    heartbeat: () => ({ ok: true }),
    beginAttempt: () => ({ ok: true, attemptId: 'att-1' }),
    appendEvent: () => ({ ok: true, seq: 1 }),
    finishAttempt: () => ({ ok: true }),
    checkpoint: () => ({ ok: true }),
    ...overrides,
  };
  return { tasks };
}

const slow = (ms = 60) => () => new Promise((r) => setTimeout(r, ms));

test('[REPRO] T1 心跳返回 ok:false 被忽略 → 执行继续成功', async () => {
  // 建议预期：heartbeat 失租（ok:false）应视为失租信号中止执行（或至少落 lost_lease），
  // 当前返回值完全被忽略，worker 会持有已失效租约继续跑完（外部副作用场景下有双重执行风险）。
  let hbCalls = 0;
  const store = makeStore({ heartbeat: () => { hbCalls++; return { ok: false }; } });
  const r = await runOne(store, slow(60), { leaseMs: 1000, heartbeatIntervalMs: 10, taskId: 't1' });
  assert.ok(hbCalls >= 1, '心跳确实被调用');
  assert.equal(r.ok, true, '失租心跳被忽略，任务仍成功');
  assert.equal(r.status, 'succeeded');
});

test('[REPRO] T2 心跳抛错被吞 → 执行继续成功', async () => {
  // 建议预期：心跳异常至少应计数/上报（当前 catch{} 静默吞掉，观测不到续租失效）。
  let hbCalls = 0;
  const store = makeStore({ heartbeat: () => { hbCalls++; throw new Error('heartbeat boom'); } });
  const r = await runOne(store, slow(60), { leaseMs: 1000, heartbeatIntervalMs: 10, taskId: 't1' });
  assert.ok(hbCalls >= 1);
  assert.equal(r.ok, true, '心跳异常被吞，任务仍成功');
});

test('[REPRO] T3 beginAttempt 抛错 → 台账静默降级，执行继续成功', async () => {
  // 建议预期：本地 handler 场景降级可接受；外部副作用场景应 fail-closed 或至少返回警示。
  // 当前：异常吞掉 → attemptId=null → 本次执行完全无台账。
  const store = makeStore({ beginAttempt: () => { throw new Error('db boom'); } });
  const r = await runOne(store, () => ({ title: 'ok' }), { taskId: 't1' });
  assert.equal(r.ok, true);
  assert.equal(r.attemptId, null, '台账已降级为无');
});

test('[REPRO] T4 appendEvent 抛错被吞 → 执行继续成功', async () => {
  // 建议预期：事件丢失应可观测（计数），当前静默。
  let evCalls = 0;
  const store = makeStore({ appendEvent: () => { evCalls++; throw new Error('ev boom'); } });
  const r = await runOne(store, () => ({ title: 'ok' }), { taskId: 't1' });
  assert.ok(evCalls >= 1);
  assert.equal(r.ok, true);
});

test('[REPRO] T5 finishAttempt 抛错被吞 → 执行继续成功', async () => {
  // 建议预期：终态台账写失败应可观测；当前成功返回与台账失败无法区分。
  const store = makeStore({ finishAttempt: () => { throw new Error('fin boom'); } });
  const r = await runOne(store, () => ({ title: 'ok' }), { taskId: 't1' });
  assert.equal(r.ok, true);
  assert.equal(r.status, 'succeeded');
});

test('[REPRO] T6 成功路径 finishRun 抛错 → runOne reject（handler 已完成但异常上抛）', async () => {
  // 建议预期：finishRun 异常应分类（如 lost_lease/unknown），不得让已完成的结果随异常丢失；
  // 当前 confirmRun await runOne 会收到 reject → 500，而任务状态未知。
  const store = makeStore({ finishRun: () => { throw new Error('finishRun boom'); } });
  let handlerRan = false;
  await assert.rejects(
    () => runOne(store, () => { handlerRan = true; return { title: 'done' }; }, { taskId: 't1' }),
    /finishRun boom/,
  );
  assert.equal(handlerRan, true, 'handler 已执行完，但结果随异常丢失');
});

test('[REPRO] T7 失租后迟到完成：finishRun ok:false → 返回 lost_lease，handler 结果被丢弃', async () => {
  // 建议预期：结果应写入 checkpoint 供接管者/对账使用；当前结果直接丢弃。
  let captured = null;
  const store = makeStore({ finishRun: (args) => { captured = args; return { ok: false }; } });
  const r = await runOne(store, () => ({ title: '珍贵结果' }), { taskId: 't1' });
  assert.equal(r.ok, false);
  assert.equal(r.status, 'lost_lease');
  assert.equal(captured.status, 'succeeded');
  assert.equal(captured.result.title, '珍贵结果');
  assert.equal(r.result, undefined, '结果被丢弃，未写 checkpoint');
});

test('[REPRO] T8 成功路径 receipts.create 抛错 → runOne reject（任务已 succeeded 但异常上抛）', async () => {
  // 建议预期：receipt 写失败不得让已成功任务表现为异常；当前 status 已 succeeded 却向调用方抛错。
  const store = makeStore({ receipts: { create: () => { throw new Error('receipt boom'); } } });
  await assert.rejects(() => runOne(store, () => ({ title: 'ok' }), { taskId: 't1' }), /receipt boom/);
});
