// 任务域四件套验收（SQLite 后端，本批 agent-143 写域）：
//   5 租约 reaper：reapExpiredLeases 把租约过期的 running 扫描回收为 queued + 台账留痕（lost_lease + lease_expired 事件）；
//   6 attempt 闸：claimQueued(maxAttempts) 达上限拒绝认领（taskId 指定→null；FIFO→跳过封顶行取下一个）；缺省不设闸（既有行为不变）；
//   8 状态机封口：5 态转移白名单（纯矩阵 + update/finishRun 落闸）——非法 5 态补丁 409；同值幂等 changed:false；
//      非 5 态扩展值（'stuck'）不受执行轴矩阵管辖（proactiveSpeak 卡住触发依赖）；finishRun 只认 running 的合法后继；
//   10 积压水位：queued/running 未终态积压超上限 → create/claimDraft 显式拒绝（409 queue_capacity_exceeded），不静默截断；
//      幂等重放（同 id）不占新积压不拒绝；终态（succeeded/failed/needs_reconciliation）不计数；per-owner 隔离；开关=TASK_QUEUE_CAP 或 maxQueued。
// 隔离：临时目录 + SQLite；不读仓内 .data/；不联网；不启动 Next 进程。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'task-mech-'));
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.P5_STORE_PATH = path.join(dir, 'p5.sqlite');
process.env.TOMORROW_STATE_PATH = path.join(dir, 'state.json');
fs.mkdirSync(path.join(dir, 'store'), { recursive: true });

const { sqliteStore, TASK_EXECUTION_STATUSES, TASK_STATUS_TRANSITIONS, legalTaskStatusTransition } = await import('./sqlite.js');

test.after(() => {
  try { globalThis.__todaySqlite?.close?.(); } catch {}
  delete globalThis.__todaySqlite;
  fs.rmSync(dir, { recursive: true, force: true });
});

const tasks = sqliteStore.tasks;
const T0 = 1_800_000_000_000;

function createQueued(id, name = id, extra = {}) {
  const r = tasks.create({ id, name, description: 'x', status: 'queued', taskType: 'plan', ...extra });
  assert.equal(r.ok, true, JSON.stringify(r));
  return id;
}

function claim(id, { now = T0, maxAttempts } = {}) {
  return tasks.claimQueued({ taskId: id, now, leaseMs: 60_000, workerId: 'mech-test', ...(maxAttempts !== undefined ? { maxAttempts } : {}) });
}

// ---------------------------------------------------------------- 5 reaper
test('5 reaper：租约过期 running 回收 queued + attempt 落 lost_lease + lease_expired 事件；未过期/非 running 不动', () => {
  const id = 'reap-1';
  createQueued(id);
  const claimed = claim(id, { now: T0 });
  assert.ok(claimed);
  const begun = tasks.beginAttempt({ taskId: id, attempt: claimed.attempt, workerId: 'mech-test', leaseToken: claimed.lease_token, now: new Date(T0).toISOString() });
  assert.equal(begun.ok, true);
  tasks.appendEvent({ attemptId: begun.attemptId, kind: 'started', title: '开始执行', detail: null, now: new Date(T0).toISOString() });

  // 租约未过期 → reaper 不动
  const early = tasks.reapExpiredLeases({ now: T0 + 30_000 });
  assert.deepEqual(early, { ok: true, reaped: 0, taskIds: [] });
  assert.equal(tasks.get(id).status, 'running');

  // 过期 → 回收 queued + 台账留痕
  const reaped = tasks.reapExpiredLeases({ now: T0 + 60_001 });
  assert.deepEqual(reaped, { ok: true, reaped: 1, taskIds: [id] });
  const t = tasks.get(id);
  assert.equal(t.status, 'queued', '过期 running 回收为 queued');
  assert.equal(t.leaseUntil, null, '租约清空');
  assert.equal(t.leaseToken, null, '租约 token 清空');
  assert.equal(t.workerId, null, 'worker 清空');
  const attempts = tasks.listAttempts(id);
  assert.equal(attempts.length, 1);
  assert.equal(attempts[0].status, 'lost_lease', 'attempt 落 lost_lease');
  assert.equal(attempts[0].error, 'lease_expired');
  const events = tasks.listEvents(attempts[0].id);
  assert.ok(events.some((e) => e.kind === 'lease_expired' && e.title === '租约过期回收'), '事件留痕 lease_expired');

  // 幂等：已回收的再扫不再动
  const again = tasks.reapExpiredLeases({ now: T0 + 120_000 });
  assert.equal(again.reaped, 0);

  // 未过期 running 与终态任务不受影响
  const live = 'reap-live';
  createQueued(live);
  const c2 = claim(live, { now: T0 + 120_000 });
  assert.ok(c2);
  tasks.reapExpiredLeases({ now: T0 + 130_000 });
  assert.equal(tasks.get(live).status, 'running', '未过期租约不动');
  const done = 'reap-done';
  createQueued(done);
  const c3 = claim(done, { now: T0 });
  tasks.finishRun({ taskId: done, leaseToken: c3.lease_token, status: 'succeeded', result: null, now: T0 });
  tasks.reapExpiredLeases({ now: T0 + 3600_000 });
  assert.equal(tasks.get(done).status, 'succeeded', '终态不受 reaper 影响');
});

// ---------------------------------------------------------------- 6 attempt 闸
test('6 attempt 闸：maxAttempts 达上限后 taskId 认领返回 null 且状态/attempt 不动；缺省不设闸', () => {
  const capped = 'gate-capped';
  createQueued(capped);
  for (let i = 1; i <= 3; i += 1) {
    const c = claim(capped, { maxAttempts: 3 });
    assert.ok(c, '第 ' + i + ' 次认领应成功');
    assert.equal(tasks.get(capped).attempt, i);
    const back = tasks.finishRun({ taskId: capped, leaseToken: c.lease_token, status: 'queued', result: { error: 'retry' }, now: T0 });
    assert.equal(back.ok, true);
  }
  assert.equal(tasks.get(capped).attempt, 3);
  const refused = claim(capped, { maxAttempts: 3 });
  assert.equal(refused, null, '第 4 次认领被闸拒绝（同"不可认领"契约）');
  assert.equal(tasks.get(capped).attempt, 3, 'attempt 不再增长');
  assert.equal(tasks.get(capped).status, 'queued', '拒绝认领不改状态');

  // 缺省（不传 maxAttempts）不设闸：同一任务可继续认领（既有行为）
  const unlimited = 'gate-unlimited';
  createQueued(unlimited);
  for (let i = 1; i <= 4; i += 1) {
    const c = claim(unlimited);
    assert.ok(c, '无闸时第 ' + i + ' 次认领应成功');
    tasks.finishRun({ taskId: unlimited, leaseToken: c.lease_token, status: 'queued', result: { error: 'retry' }, now: T0 });
  }
  assert.equal(tasks.get(unlimited).attempt, 4);

  // 非法 maxAttempts（非正整数）视为不设闸
  const weird = 'gate-weird';
  createQueued(weird);
  assert.ok(claim(weird, { maxAttempts: 0 }));
  tasks.finishRun({ taskId: weird, leaseToken: tasks.get(weird).leaseToken, status: 'queued', result: null, now: T0 });
  assert.ok(claim(weird, { maxAttempts: '3' }));
});

test('6 attempt 闸：FIFO 认领跳过封顶行，取下一个可认领任务', () => {
  const owner = 'gate-fifo-owner';
  const a = 'gate-fifo-a', b = 'gate-fifo-b';
  createQueued(a, a, { ownerId: owner }); createQueued(b, b, { ownerId: owner });
  // a 打到封顶（attempt=2）
  for (let i = 1; i <= 2; i += 1) {
    const c = tasks.claimQueued({ taskId: a, ownerId: owner, now: T0, leaseMs: 60_000, workerId: 'fifo', maxAttempts: 2 });
    assert.ok(c);
    tasks.finishRun({ taskId: a, leaseToken: c.lease_token, status: 'queued', result: null, now: T0 });
  }
  assert.equal(tasks.get(a, owner).attempt, 2);
  const picked = tasks.claimQueued({ ownerId: owner, now: T0, leaseMs: 60_000, workerId: 'fifo', maxAttempts: 2 });
  assert.ok(picked, '应认领到任务');
  assert.equal(picked.id, b, '封顶的 a 被跳过，取到 b');
  assert.equal(picked.attempt, 1);
});

// ---------------------------------------------------------------- 8 状态机封口
test('8 状态机封口：5 态转移白名单纯矩阵', () => {
  assert.deepEqual(TASK_EXECUTION_STATUSES, ['queued', 'running', 'succeeded', 'failed', 'needs_reconciliation']);
  assert.equal(TASK_STATUS_TRANSITIONS.needs_reconciliation.length, 0, '对账态无出边');
  const legal = [
    ['queued', 'running'], ['queued', 'failed'], ['queued', 'needs_reconciliation'],
    ['running', 'succeeded'], ['running', 'failed'], ['running', 'queued'], ['running', 'needs_reconciliation'],
    ['failed', 'queued'], ['succeeded', 'failed'],
  ];
  for (const [from, to] of legal) assert.equal(legalTaskStatusTransition(from, to), true, `${from}→${to} 应合法`);
  const illegal = [
    ['queued', 'succeeded'], ['queued', 'queued'], ['succeeded', 'queued'], ['succeeded', 'running'], ['succeeded', 'succeeded'], ['succeeded', 'needs_reconciliation'],
    ['needs_reconciliation', 'queued'], ['needs_reconciliation', 'running'], ['needs_reconciliation', 'failed'], ['needs_reconciliation', 'succeeded'],
    ['failed', 'running'], ['failed', 'succeeded'], ['failed', 'failed'], ['running', 'running'],
  ];
  for (const [from, to] of illegal) assert.equal(legalTaskStatusTransition(from, to), false, `${from}→${to} 应非法`);
});

test('8 状态机封口：tasks.update 拒绝非法 5 态补丁；同值幂等；非 5 态扩展值透传', () => {
  const id = 'seal-update';
  createQueued(id);
  const blocked = tasks.update(id, { status: 'succeeded' });
  assert.equal(blocked.ok, false, 'queued→succeeded（跳过执行的假成功）必须拒绝');
  assert.equal(blocked.code, 'invalid_status_transition');
  assert.equal(blocked.status, 409);
  assert.equal(tasks.get(id).status, 'queued', '拒绝不落库');

  // 合法转换照常生效（frozen 测试口径：queued→running/failed/needs_reconciliation）
  assert.equal(tasks.update(id, { status: 'running' }).ok, true);
  assert.equal(tasks.get(id).status, 'running');
  assert.equal(tasks.update(id, { status: 'queued' }).ok, true, 'running→queued 合法回落');
  assert.equal(tasks.update(id, { status: 'failed' }).ok, true, 'queued→failed 合法');
  const back = tasks.update(id, { status: 'queued' });
  assert.equal(back.ok, true, 'failed→queued 显式重试合法');

  // 同值 status 幂等：changed:false（frozen 口径）
  assert.equal(tasks.update(id, { status: 'queued' }).changed, false, '同值 status 不写');
  // 非 5 态扩展值透传（proactiveSpeak 卡住触发依赖 'stuck'）
  assert.equal(tasks.update(id, { status: 'stuck' }).ok, true);
  assert.equal(tasks.get(id).status, 'stuck');
  assert.equal(tasks.update(id, { status: 'queued' }).ok, true, '扩展态回 5 态透传');

  // 终态封口：succeeded 只允许 → failed（frozen 口径）；重开（→queued/running）拒绝；同值幂等
  const done = 'seal-done';
  createQueued(done);
  const c = claim(done);
  tasks.finishRun({ taskId: done, leaseToken: c.lease_token, status: 'succeeded', result: { ok: 1 }, now: T0 });
  assert.equal(tasks.update(done, { status: 'queued' }).code, 'invalid_status_transition', 'succeeded→queued 重开拒绝');
  assert.equal(tasks.update(done, { status: 'running' }).code, 'invalid_status_transition', 'succeeded→running 重执行拒绝');
  assert.equal(tasks.update(done, { status: 'failed' }).ok, true, 'succeeded→failed 事后认定失败合法（frozen 口径）');
  assert.equal(tasks.get(done).status, 'failed');

  // needs_reconciliation 出边拒绝（F4：未知结果不自动重试）
  const unk = 'seal-unk';
  createQueued(unk);
  assert.equal(tasks.update(unk, { status: 'needs_reconciliation' }).ok, true, 'queued→对账合法（frozen 口径）');
  assert.equal(tasks.update(unk, { status: 'queued' }).code, 'invalid_status_transition', '对账→queued 自动重试拒绝');

  // 不存在任务 + status 补丁 → 404 优先（frozen 口径）
  const missing = tasks.update('seal-missing', { status: 'failed' });
  assert.equal(missing.code, 'not_found');
  assert.equal(missing.status, 404);
});

test('8 状态机封口：finishRun 只认 running 的合法后继；白名单外一律拒绝不落库', () => {
  const id = 'seal-finish';
  createQueued(id);
  const c = claim(id);
  const bogus = tasks.finishRun({ taskId: id, leaseToken: c.lease_token, status: 'bogus', result: null, now: T0 });
  assert.equal(bogus.ok, false);
  assert.equal(bogus.code, 'invalid_status_transition');
  assert.equal(bogus.status, 409);
  assert.equal(tasks.get(id).status, 'running', '非法 finishRun 不落库、租约保留');
  const legal = tasks.finishRun({ taskId: id, leaseToken: c.lease_token, status: 'needs_reconciliation', result: { error: 'unknown' }, now: T0 });
  assert.equal(legal.ok, true, 'running→对账合法');
  assert.equal(tasks.get(id).status, 'needs_reconciliation');
});

// ---------------------------------------------------------------- 10 积压水位
test('10 积压水位：queued/running 超上限显式拒绝；终态不计数；幂等重放不拒绝；per-owner 隔离', () => {
  const prior = process.env.TASK_QUEUE_CAP;
  process.env.TASK_QUEUE_CAP = '2';
  try {
    const owner = 'watermark-owner';
    createQueued('wm-1', 'wm-1', { ownerId: owner });
    createQueued('wm-2', 'wm-2', { ownerId: owner, status: 'running' });
    const rejected = tasks.create({ id: 'wm-3', name: 'wm-3', description: 'x', status: 'queued', ownerId: owner });
    assert.equal(rejected.ok, false);
    assert.equal(rejected.code, 'queue_capacity_exceeded');
    assert.equal(rejected.status, 409);
    assert.equal(rejected.backlog, 2);
    assert.equal(rejected.queued, 1);
    assert.equal(rejected.running, 1);
    assert.equal(tasks.get('wm-3'), null, '拒绝不落库');

    // 幂等重放（同 id）不占新积压、不拒绝
    assert.equal(tasks.create({ id: 'wm-1', name: 'wm-1', description: 'x', status: 'queued', ownerId: owner }).created, false);

    // 终态不计数：succeeded 可继续建
    tasks.create({ id: 'wm-done', name: 'wm-done', description: 'x', status: 'succeeded', ownerId: owner });
    assert.equal(tasks.get('wm-done', owner).status, 'succeeded');

    // 消化一个积压后恢复容量
    const c = tasks.claimQueued({ taskId: 'wm-1', ownerId: owner, now: T0 });
    assert.ok(c);
    tasks.finishRun({ taskId: 'wm-1', leaseToken: c.lease_token, status: 'succeeded', result: null, now: T0 });
    assert.equal(tasks.create({ id: 'wm-4', name: 'wm-4', description: 'x', status: 'queued', ownerId: owner }).ok, true, '消化后可再建');

    // per-owner 隔离：其他 owner 不受影响
    assert.equal(tasks.create({ id: 'wm-other', name: 'other', description: 'x', status: 'queued', ownerId: 'other-owner' }).ok, true);

    // 显式 maxQueued 参数覆盖 env
    const one = tasks.create({ id: 'wm-param', name: 'p', description: 'x', status: 'queued', ownerId: owner, maxQueued: 1 });
    assert.equal(one.ok, false, 'maxQueued 参数优先生效');
    assert.equal(one.code, 'queue_capacity_exceeded');
  } finally {
    if (prior === undefined) delete process.env.TASK_QUEUE_CAP; else process.env.TASK_QUEUE_CAP = prior;
  }
});

test('10 积压水位：claimDraft 内联物化任务同样过闸；超限整体回滚（runs 不落 executing）', () => {
  const prior = process.env.TASK_QUEUE_CAP;
  process.env.TASK_QUEUE_CAP = '1';
  try {
    const owner = 'wm-draft-owner';
    createQueued('wm-draft-q', 'wm-draft-q', { ownerId: owner });
    sqliteStore.runs.create({ id: 'wm-draft-run', operationId: 'wm-draft-op', actor: owner, ownerId: owner, text: 'x', payloadHash: 'h', status: 'previewing', draftVersion: 1, draft: {}, plannerMode: 'rule' });
    const rejected = sqliteStore.runs.claimDraft({ id: 'wm-draft-run', draftVersion: 1, taskId: 'wm-draft-new', queuedTask: { name: 'new', description: 'x' }, ownerId: owner });
    assert.equal(rejected.ok, false);
    assert.equal(rejected.code, 'queue_capacity_exceeded');
    assert.equal(rejected.status, 409);
    assert.equal(tasks.get('wm-draft-new'), null, '任务未物化');
    assert.equal(sqliteStore.runs.get('wm-draft-run', owner).status, 'previewing', 'runs 更新随事务回滚');
    // 复用既有任务（不占新积压）不受闸影响：先把 q 置 failed 再 claimDraft 复用
    const c = tasks.claimQueued({ taskId: 'wm-draft-q', ownerId: owner, now: T0 });
    tasks.finishRun({ taskId: 'wm-draft-q', leaseToken: c.lease_token, status: 'failed', result: null, now: T0 });
    sqliteStore.runs.create({ id: 'wm-draft-run2', operationId: 'wm-draft-op2', actor: owner, ownerId: owner, text: 'x', payloadHash: 'h2', status: 'previewing', draftVersion: 1, draft: {}, plannerMode: 'rule' });
    const reuse = sqliteStore.runs.claimDraft({ id: 'wm-draft-run2', draftVersion: 1, taskId: 'wm-draft-q', queuedTask: { name: 'q', description: 'x' }, ownerId: owner });
    assert.equal(reuse.ok, true, '复用既有任务不过闸');
    assert.equal(tasks.get('wm-draft-q', owner).status, 'queued', 'failed→queued 显式重试复位');
  } finally {
    if (prior === undefined) delete process.env.TASK_QUEUE_CAP; else process.env.TASK_QUEUE_CAP = prior;
  }
});
