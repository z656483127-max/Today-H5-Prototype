// H1：task_attempts/task_events 台账 + runOne 落状态（succeeded/queued/failed/needs_reconciliation/lost_lease）
//     + handler 执行期间 heartbeat 生产循环（settle 后清定时器）+ p5 approve 未决过期 → {state:'expired'}。
// 隔离：mkdtemp + 静态 import 前设 STORE_BACKEND/STORE_DATA_DIR/P5_STORE_PATH（参考 g10-worker/g09 写法）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'h1-attempts-'));
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.P5_STORE_PATH = path.join(dir, 'p5.sqlite');
fs.mkdirSync(path.join(dir, 'store'), { recursive: true });

const { store } = await import('../store/index.js');
const { runOne } = await import('./taskWorker.js');
const { openP5Store } = await import('../p5/persist.js');
const { createApproval, recordApproval, canExecute, consumeExecution, enqueueGuarded, approvalState } = await import('../p5/approve.js');

const sleep = (ms) => new Promise((res) => setTimeout(res, ms));

let n = 0;
function seed(extra = {}) {
  n++;
  const id = 'task-h1-' + n;
  store.tasks.create({ id, name: 't' + n, description: '', status: 'queued', taskType: 'background', labels: ['h1'], ...extra });
  return id;
}
const get = (id) => store.tasks.get(id);
function clear() { for (const t of store.tasks.list({ limit: 500 })) store.tasks.remove(t.id); }

test('H1 台账往返：beginAttempt/finishAttempt/listAttempts（attempt 升序）', () => {
  clear();
  const id = seed();
  const b = store.tasks.beginAttempt({ taskId: id, attempt: 1, workerId: 'wa', leaseToken: 'tok-1', now: '2026-11-27T00:00:00.000Z' });
  assert.equal(b.ok, true);
  assert.match(b.attemptId, /^att-/, 'attemptId 形如 att-<uuid>');
  let rows = store.tasks.listAttempts(id);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, b.attemptId);
  assert.equal(rows[0].attempt, 1);
  assert.equal(rows[0].status, 'running');
  assert.equal(rows[0].workerId, 'wa');
  assert.equal(rows[0].leaseToken, 'tok-1');
  assert.equal(rows[0].startedAt, '2026-11-27T00:00:00.000Z');
  assert.equal(rows[0].finishedAt, null, '未结算无 finishedAt');
  const f = store.tasks.finishAttempt({ attemptId: b.attemptId, status: 'succeeded', error: null, now: '2026-11-27T00:01:00.000Z' });
  assert.equal(f.ok, true);
  rows = store.tasks.listAttempts(id);
  assert.equal(rows[0].status, 'succeeded');
  assert.equal(rows[0].finishedAt, '2026-11-27T00:01:00.000Z');
  const b2 = store.tasks.beginAttempt({ taskId: id, attempt: 2, workerId: 'wb', leaseToken: 'tok-2', now: '2026-11-27T00:02:00.000Z' });
  store.tasks.finishAttempt({ attemptId: b2.attemptId, status: 'failed', error: 'x', now: '2026-11-27T00:03:00.000Z' });
  const all = store.tasks.listAttempts(id);
  assert.equal(all.length, 2);
  assert.deepEqual(all.map((x) => x.attempt), [1, 2], '按 attempt 升序');
  assert.equal(all[1].error, 'x');
  assert.equal(store.tasks.finishAttempt({ attemptId: 'att-missing', status: 'x', error: null, now: '2026-11-27T00:04:00.000Z' }).ok, false, '不存在的 attemptId 失败');
});

test('H1 事件：appendEvent seq 递增、listEvents 按 seq 升序、attempt 间隔离', () => {
  clear();
  const id = seed();
  const b = store.tasks.beginAttempt({ taskId: id, attempt: 1, workerId: 'w', leaseToken: 't', now: '2026-11-27T00:00:00.000Z' });
  const e1 = store.tasks.appendEvent({ attemptId: b.attemptId, kind: 'claimed', title: '认领任务', detail: null, now: '2026-11-27T00:00:01.000Z' });
  const e2 = store.tasks.appendEvent({ attemptId: b.attemptId, kind: 'started', title: '开始执行', detail: null, now: '2026-11-27T00:00:02.000Z' });
  const e3 = store.tasks.appendEvent({ attemptId: b.attemptId, kind: 'failed', title: '执行失败', detail: 'boom', now: '2026-11-27T00:00:03.000Z' });
  assert.deepEqual([e1.seq, e2.seq, e3.seq], [1, 2, 3], 'seq = attempt 内 max+1');
  const evs = store.tasks.listEvents(b.attemptId);
  assert.deepEqual(evs.map((x) => x.seq), [1, 2, 3], '按 seq 升序');
  assert.equal(evs[2].detail, 'boom');
  assert.equal(evs[0].at, '2026-11-27T00:00:01.000Z');
  const b2 = store.tasks.beginAttempt({ taskId: id, attempt: 2, workerId: 'w', leaseToken: 't', now: '2026-11-27T00:01:00.000Z' });
  const f1 = store.tasks.appendEvent({ attemptId: b2.attemptId, kind: 'claimed', title: '认领任务', detail: null, now: '2026-11-27T00:01:01.000Z' });
  assert.equal(f1.seq, 1, '不同 attempt 独立计数');
  assert.equal(store.tasks.listEvents(b2.attemptId).length, 1, '事件按 attempt 隔离');
});

test('H1 runOne 成功：attempt=succeeded + claimed/started/finished 事件', async () => {
  clear();
  const id = seed();
  const r = await runOne(store, () => ({ done: id }), { workerId: 'wa', now: 1000, taskId: id });
  assert.equal(r.ok, true);
  assert.ok(r.attemptId, '返回 attemptId');
  assert.equal(get(id).status, 'succeeded');
  const rows = store.tasks.listAttempts(id);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].attempt, 1);
  assert.equal(rows[0].status, 'succeeded');
  assert.equal(rows[0].workerId, 'wa');
  assert.ok(rows[0].startedAt, 'started_at 已落');
  assert.ok(rows[0].finishedAt, 'finished_at 已落');
  const evs = store.tasks.listEvents(r.attemptId);
  assert.deepEqual(evs.map((x) => x.kind), ['claimed', 'started', 'finished'], '事件顺序 claimed→started→finished');
  assert.equal(evs[0].title, '认领任务');
});

test('H1 runOne 失败（safeRetry 可重试）→ attempt=queued + failed 事件', async () => {
  clear();
  const id = seed();
  const boom = () => { const e = new Error('net'); e.safeRetry = true; throw e; };
  const r = await runOne(store, boom, { workerId: 'wa', now: 1000, taskId: id, maxAttempts: 3 });
  assert.equal(r.ok, true);
  assert.equal(r.status, 'queued');
  const rows = store.tasks.listAttempts(id);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, 'queued');
  const evs = store.tasks.listEvents(r.attemptId);
  assert.deepEqual(evs.map((x) => x.kind), ['claimed', 'started', 'failed']);
  assert.equal(evs[2].detail, 'net');
});

test('H1 runOne 失败（safeRetry 耗尽）→ attempt=failed', async () => {
  clear();
  const id = seed();
  const boom = () => { const e = new Error('net'); e.safeRetry = true; throw e; };
  const r = await runOne(store, boom, { workerId: 'wa', now: 1000, taskId: id, maxAttempts: 1 });
  assert.equal(r.ok, false);
  assert.equal(r.status, 'failed');
  assert.equal(store.tasks.listAttempts(id)[0].status, 'failed');
});

test('H1 runOne 未知结果 → attempt=needs_reconciliation（不自动重试）', async () => {
  clear();
  const id = seed();
  let effects = 0;
  const r = await runOne(store, () => { effects++; throw new Error('boom'); }, { workerId: 'wa', now: 1000, taskId: id });
  assert.equal(r.ok, false);
  assert.equal(r.status, 'needs_reconciliation');
  assert.equal(effects, 1);
  const rows = store.tasks.listAttempts(id);
  assert.equal(rows[0].status, 'needs_reconciliation');
  assert.equal(rows[0].error, 'boom');
});

test('H1 runOne 失租：长 handler 且无续租 → attempt=lost_lease，不提交成功', async () => {
  clear();
  const id = seed();
  // leaseMs=150 而 handler 睡 600ms、heartbeatIntervalMs 拉长禁用心跳 → 结算时租约已失
  const r = await runOne(store, async () => { await sleep(600); return { done: true }; }, {
    workerId: 'wa', taskId: id, now: Date.now, leaseMs: 150, heartbeatIntervalMs: 1000000,
  });
  assert.equal(r.ok, false);
  assert.equal(r.error, 'lost_lease');
  assert.equal(get(id).status, 'running', '失租后不得把任务标记为成功');
  const rows = store.tasks.listAttempts(id);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, 'lost_lease');
  const evs = store.tasks.listEvents(r.attemptId);
  assert.deepEqual(evs.map((x) => x.kind), ['claimed', 'started', 'failed']);
  assert.equal(evs[2].detail, 'lost_lease');
});

test('H1 heartbeat 生产循环：短租约 + 长 handler 周期续租 → 成功结算', async (t) => {
  clear();
  // 保留真实 SQLite 和生产 runOne，逐步推进时钟，避免 CI 调度暂停耗尽租约。
  // 相邻用例另验真实定时器与失租拒绝。默认间隔和显式间隔都必须续租。
  t.mock.timers.enable({ apis: ['Date', 'setInterval', 'setTimeout'], now: Date.now() });
  for (const options of [{ heartbeatIntervalMs: 80 }, {}]) {
    const id = seed();
    const start = Date.now();
    const running = runOne(store, async () => { await sleep(2400); return { done: id }; }, {
      workerId: 'wa', taskId: id, now: Date.now, leaseMs: 1800, ...options,
    });
    assert.equal(get(id).leaseUntil, start + 1800);
    for (let elapsed = 40; elapsed <= 2400; elapsed += 40) {
      t.mock.timers.tick(40);
      if (elapsed === 1200 || elapsed === 2000) {
        assert.ok(get(id).leaseUntil > start + 2400, '原租约过期前已续租并覆盖 handler');
      }
    }
    const r = await running;
    assert.equal(r.ok, true, '续租后结算成功');
    assert.equal(get(id).status, 'succeeded');
    assert.equal(store.tasks.listAttempts(id)[0].status, 'succeeded');
  }
});

test('H1 heartbeat 循环（假 store）：handler 执行期间按周期调用，settle 后清定时器', async () => {
  let heartbeats = 0;
  const attempts = [];
  const fake = {
    tasks: {
      claimQueued: () => ({ id: 'fake-1', attempt: 1, lease_token: 'tok-fake', name: 'fake' }),
      receipts: { create: () => ({ ok: true }) },
      heartbeat: () => { heartbeats++; return { ok: true }; },
      finishRun: () => ({ ok: true }),
      beginAttempt: ({ taskId, attempt }) => { const aid = 'att-fake-' + attempt; attempts.push({ id: aid, status: 'running' }); return { ok: true, attemptId: aid }; },
      appendEvent: () => ({ ok: true, seq: 1 }),
      finishAttempt: ({ attemptId, status }) => { const a = attempts.find((x) => x.id === attemptId); if (a) a.status = status; return { ok: true }; },
    },
  };
  const r = await runOne(fake, async () => { await sleep(300); return { ok: 1 }; }, { workerId: 'w', now: Date.now, leaseMs: 60000, heartbeatIntervalMs: 40 });
  assert.equal(r.ok, true);
  assert.ok(heartbeats >= 2, '长 handler 期间至少 2 次心跳，实际 ' + heartbeats);
  assert.equal(attempts[0].status, 'succeeded');
  const after = heartbeats;
  await sleep(150);
  assert.equal(heartbeats, after, 'settle 后心跳定时器已清理');
});

test('H1 heartbeat 循环（同步 handler）：立即 settle，无心跳且定时器已清理', async () => {
  let heartbeats = 0;
  const fake = {
    tasks: {
      claimQueued: () => ({ id: 'fake-2', attempt: 1, lease_token: 'tok-fake2', name: 'fake' }),
      receipts: { create: () => ({ ok: true }) },
      heartbeat: () => { heartbeats++; return { ok: true }; },
      finishRun: () => ({ ok: true }),
      beginAttempt: () => ({ ok: true, attemptId: 'att-fake-2' }),
      appendEvent: () => ({ ok: true, seq: 1 }),
      finishAttempt: () => ({ ok: true }),
    },
  };
  const r = await runOne(fake, () => ({ ok: 1 }), { workerId: 'w', now: Date.now, leaseMs: 60000, heartbeatIntervalMs: 40 });
  assert.equal(r.ok, true);
  assert.equal(heartbeats, 0, '同步 handler 立即 settle，不产生心跳');
  await sleep(120);
  assert.equal(heartbeats, 0, 'settle 后不再有心跳');
});

test('H1 approve 过期：未决 + now>=expires_at → state=expired 且判定路径 fail-closed', () => {
  const db = openP5Store();
  const p = { id: 'prop-h1-x', eventIds: ['ev1'], route: 'fast', action: 'card', reason: 'r', policyVersion: 'v1', status: 'proposed', approvalRequired: true, permissionsRequired: [], traceId: 't1' };
  const c = createApproval(db, { operationId: 'op-h1-c', proposalId: p.id, actor: 'alice', proposal: p, expiresAtMs: Date.now() - 1000 });
  assert.equal(c.ok, true);
  const st = approvalState(db, p.id);
  assert.equal(st.state, 'expired');
  assert.ok(st.reason, '给明确原因');
  const r = recordApproval(db, { operationId: 'op-h1-r', proposalId: p.id, actor: 'alice', decision: 'approved', proposal: p });
  assert.equal(r.ok, false);
  assert.equal(r.state, 'expired');
  assert.match(r.error, /expired/);
  assert.equal(canExecute(db, p.id), false, '过期未决视为未授权');
  const q = enqueueGuarded(db, p, { actor: 'alice' });
  assert.equal(q.ok, false);
  assert.equal(q.state, 'expired');
  assert.match(q.error, /expired/);
  const p2 = { ...p, id: 'prop-h1-x2' };
  createApproval(db, { operationId: 'op-h1-c2', proposalId: p2.id, actor: 'alice', proposal: p2, expiresAtMs: Date.now() - 1000 });
  const ex = consumeExecution(db, { operationId: 'op-h1-x', proposalId: p2.id });
  assert.equal(ex.ok, false);
  assert.equal(ex.state, 'expired');
  assert.match(ex.error, /expired/);
});

test('H1 approve 未过期/已决行为不变：pending → approved 正常流转', () => {
  const db = openP5Store();
  const p = { id: 'prop-h1-y', eventIds: ['ev1'], route: 'fast', action: 'card', reason: 'r', policyVersion: 'v1', status: 'proposed', approvalRequired: true, permissionsRequired: [], traceId: 't1' };
  createApproval(db, { operationId: 'op-h1-cy', proposalId: p.id, actor: 'alice', proposal: p, expiresAtMs: Date.now() + 60000 });
  assert.equal(approvalState(db, p.id).state, 'pending');
  const r = recordApproval(db, { operationId: 'op-h1-ry', proposalId: p.id, actor: 'alice', decision: 'approved', proposal: p });
  assert.equal(r.ok, true);
  assert.equal(approvalState(db, p.id).state, 'approved');
  assert.equal(canExecute(db, p.id), true);
  assert.equal(enqueueGuarded(db, p, { actor: 'alice' }).ok, true);
});
