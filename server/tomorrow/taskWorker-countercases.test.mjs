// 反例单元（源自独立分支 dsh/budget-worker-countercases，修订后并入 p5）。
// 语义：[REPRO] 测试 = 复现当前实现行为（green 代表"复现成功"，不代表行为正确）。
// 每条复现注明「建议预期」，供后续逐项判定后修复。
//
// 修订说明（2026-12-08 对接门禁时）：本分支原 8 条（T1–T8），其中 T1/T2/T8 在 master 上已被修复，
// 保留原断言会红，故移除；对应修复/覆盖：
//   - T1 心跳 ok:false 被忽略 → master cde44c2 已改为失租中止（worker-heartbeat.test.mjs 覆盖）
//   - T2 心跳抛错被吞 → master 已可观测（同上）
//   - T8 receipts.create 抛错 → master 9de93a9「receipt 失败保结果」（frozenRun.test.mjs 覆盖）
// 保留 T3–T7（master 上仍复现）；其中 T3–T5 的台账失败现已有 auditWarnings 可观测（87e7868），
// 断言仍以「控制流不受影响」为准，未把 auditWarnings 作为必过断言（避免与本文件语义混淆）。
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

test('[REPRO] T3 beginAttempt 抛错 → 台账静默降级，执行继续成功', async () => {
  // 建议预期：本地 handler 场景降级可接受；外部副作用场景应 fail-closed 或至少返回警示。
  // 当前：异常吞掉 → attemptId=null → 本次执行完全无台账（master 已有 auditWarnings 可观测）。
  const store = makeStore({ beginAttempt: () => { throw new Error('db boom'); } });
  const r = await runOne(store, () => ({ title: 'ok' }), { taskId: 't1' });
  assert.equal(r.ok, true);
  assert.equal(r.attemptId, null, '台账已降级为无');
});

test('[REPRO] T4 appendEvent 抛错被吞 → 执行继续成功', async () => {
  // 建议预期：事件丢失应可观测（计数）；当前控制流静默继续（master 已有 auditWarnings 可观测）。
  let evCalls = 0;
  const store = makeStore({ appendEvent: () => { evCalls++; throw new Error('ev boom'); } });
  const r = await runOne(store, () => ({ title: 'ok' }), { taskId: 't1' });
  assert.ok(evCalls >= 1);
  assert.equal(r.ok, true);
});

test('[REPRO] T5 finishAttempt 抛错被吞 → 执行继续成功', async () => {
  // 建议预期：终态台账写失败应可观测；当前成功返回与台账失败无法区分（master 已有 auditWarnings 可观测）。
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
