// task-json-mech.test.mjs —— ⑥ 任务域四件套 JSON 后端同构验收（agent-145 写域）：
// 与 task-mech.test.mjs（sqlite 口径）一一对应，同 shape 同语义：
//   5 租约 reaper：reapExpiredLeases 过期 running → queued（清租约/worker）；未过期/终态不动；幂等；
//   6 attempt 闸：claimQueued(maxAttempts) 达上限拒绝（taskId 指定→null；FIFO→跳过封顶行取下一个）；缺省不设闸；
//   8 状态机封口：与 sqlite 共用同一矩阵（json.js 直接 import TASK_EXECUTION_STATUSES/legalTaskStatusTransition）；
//      update/finishRun 拒绝非法 5 态补丁（409 invalid_status_transition）；非 5 态扩展值透传；
//   10 积压水位：create/claimDraft 显式拒绝（409 queue_capacity_exceeded）；幂等重放不拒绝；终态不计数；
//      消化后恢复；开关=TASK_QUEUE_CAP 或 maxQueued（JSON 后端无 owner 分区 → 全表计数）。
// 隔离：STORE_BACKEND=json + mkdtemp；不读仓内 data/；不联网；不启动 Next 进程。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'task-json-mech-'));
process.env.STORE_BACKEND = 'json';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
fs.mkdirSync(path.join(dir, 'store'), { recursive: true });

const { jsonStore } = await import('./json.js');

test.after(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

const tasks = jsonStore.tasks;
const T0 = 1_800_000_000_000;

function createQueued(id, name = id, extra = {}) {
  const r = tasks.create({ id, name, description: 'x', status: 'queued', taskType: 'plan', ...extra });
  assert.equal(r.ok, true, JSON.stringify(r));
  return id;
}
function claim(id, { now = T0, maxAttempts } = {}) {
  return tasks.claimQueued({ taskId: id, now, leaseMs: 60_000, workerId: 'json-mech', ...(maxAttempts !== undefined ? { maxAttempts } : {}) });
}
// JSON 后端无 owner 分区：测试间清空任务表，防积压计数跨测试污染。
function clearTasks() { for (const t of tasks.list()) tasks.remove(t.id); }

// ---------------------------------------------------------------- 5 reaper
test('5 reaper（JSON）：过期 running 回收 queued 清租约；未过期/终态不动；幂等', () => {
  clearTasks();
  const id = 'j-reap-1';
  createQueued(id);
  const claimed = claim(id, { now: T0 });
  assert.ok(claimed);

  const early = tasks.reapExpiredLeases({ now: T0 + 30_000 });
  assert.deepEqual(early, { ok: true, reaped: 0, taskIds: [] });
  assert.equal(tasks.get(id).status, 'running');

  const reaped = tasks.reapExpiredLeases({ now: T0 + 60_001 });
  assert.deepEqual(reaped, { ok: true, reaped: 1, taskIds: [id] });
  const t = tasks.get(id);
  assert.equal(t.status, 'queued', '过期 running 回收为 queued');
  assert.equal(t.lease_until, null, '租约清空');
  assert.equal(t.lease_token, null, '租约 token 清空');
  assert.equal(t.worker_id, null, 'worker 清空');

  const again = tasks.reapExpiredLeases({ now: T0 + 120_000 });
  assert.equal(again.reaped, 0, '已回收的再扫不动');

  const live = 'j-reap-live';
  createQueued(live);
  const c2 = claim(live, { now: T0 + 120_000 });
  assert.ok(c2);
  tasks.reapExpiredLeases({ now: T0 + 130_000 });
  assert.equal(tasks.get(live).status, 'running', '未过期租约不动');
  const done = 'j-reap-done';
  createQueued(done);
  const c3 = claim(done, { now: T0 });
  tasks.finishRun({ taskId: done, leaseToken: c3.lease_token, status: 'succeeded', result: null, now: T0 });
  tasks.reapExpiredLeases({ now: T0 + 3600_000 });
  assert.equal(tasks.get(done).status, 'succeeded', '终态不受 reaper 影响');
});

// ---------------------------------------------------------------- 6 attempt 闸
test('6 attempt 闸（JSON）：maxAttempts 达上限后 taskId 认领返回 null 且状态/attempt 不动；缺省不设闸', () => {
  clearTasks();
  const capped = 'j-gate-capped';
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
  assert.equal(refused, null, '第 4 次认领被闸拒绝（同「不可认领」契约）');
  assert.equal(tasks.get(capped).attempt, 3, 'attempt 不再增长');
  assert.equal(tasks.get(capped).status, 'queued', '拒绝认领不改状态');

  // 缺省（不传 maxAttempts）不设闸：同一任务可继续认领（既有行为）
  const unlimited = 'j-gate-unlimited';
  createQueued(unlimited);
  for (let i = 1; i <= 4; i += 1) {
    const c = claim(unlimited);
    assert.ok(c, '无闸时第 ' + i + ' 次认领应成功');
    tasks.finishRun({ taskId: unlimited, leaseToken: c.lease_token, status: 'queued', result: { error: 'retry' }, now: T0 });
  }
  assert.equal(tasks.get(unlimited).attempt, 4);

  // 非法 maxAttempts（非正整数）视为不设闸
  const weird = 'j-gate-weird';
  createQueued(weird);
  assert.ok(claim(weird, { maxAttempts: 0 }));
  tasks.finishRun({ taskId: weird, leaseToken: tasks.get(weird).lease_token, status: 'queued', result: null, now: T0 });
  assert.ok(claim(weird, { maxAttempts: '3' }));
});

test('6 attempt 闸（JSON）：FIFO 认领跳过封顶行，取下一个可认领任务', () => {
  clearTasks();
  const a = 'j-fifo-a', b = 'j-fifo-b';
  createQueued(a); createQueued(b);
  // a 打到封顶（attempt=2）
  for (let i = 1; i <= 2; i += 1) {
    const c = tasks.claimQueued({ taskId: a, now: T0, leaseMs: 60_000, workerId: 'fifo', maxAttempts: 2 });
    assert.ok(c);
    tasks.finishRun({ taskId: a, leaseToken: c.lease_token, status: 'queued', result: null, now: T0 });
  }
  assert.equal(tasks.get(a).attempt, 2);
  const picked = tasks.claimQueued({ now: T0, leaseMs: 60_000, workerId: 'fifo', maxAttempts: 2 });
  assert.ok(picked, '应认领到任务');
  assert.equal(picked.id, b, '封顶的 a 被跳过，取到 b（插入序 = rowid 序）');
  assert.equal(picked.attempt, 1);
});

// ---------------------------------------------------------------- 8 状态机封口
test('8 状态机封口（JSON）：与 sqlite 共用矩阵；update 拒绝非法 5 态；finishRun 拒绝非法后继；扩展值透传', () => {
  clearTasks();
  const id = 'j-seal-update';
  createQueued(id);
  const blocked = tasks.update(id, { status: 'succeeded' });
  assert.equal(blocked.ok, false, 'queued→succeeded（跳过执行的假成功）必须拒绝');
  assert.equal(blocked.code, 'invalid_status_transition');
  assert.equal(blocked.status, 409);
  assert.equal(blocked.from, 'queued');
  assert.equal(blocked.to, 'succeeded');
  assert.equal(tasks.get(id).status, 'queued', '拒绝不落库');

  assert.equal(tasks.update(id, { status: 'running' }).ok, true);
  assert.equal(tasks.update(id, { status: 'queued' }).ok, true, 'running→queued 合法回落');
  assert.equal(tasks.update(id, { status: 'failed' }).ok, true, 'queued→failed 合法');
  assert.equal(tasks.update(id, { status: 'queued' }).ok, true, 'failed→queued 显式重试合法');
  assert.equal(tasks.update(id, { status: 'queued' }).changed, false, '同值 status 不写');
  // 非 5 态扩展值透传（proactiveSpeak 卡住触发依赖 'stuck'）
  assert.equal(tasks.update(id, { status: 'stuck' }).ok, true);
  assert.equal(tasks.get(id).status, 'stuck');
  assert.equal(tasks.update(id, { status: 'queued' }).ok, true, '扩展态回 5 态透传');

  // 终态封口：succeeded 只允许 → failed；重开拒绝
  const done = 'j-seal-done';
  createQueued(done);
  const c = claim(done);
  tasks.finishRun({ taskId: done, leaseToken: c.lease_token, status: 'succeeded', result: { ok: 1 }, now: T0 });
  assert.equal(tasks.update(done, { status: 'queued' }).code, 'invalid_status_transition', 'succeeded→queued 重开拒绝');
  assert.equal(tasks.update(done, { status: 'running' }).code, 'invalid_status_transition', 'succeeded→running 重执行拒绝');
  assert.equal(tasks.update(done, { status: 'failed' }).ok, true, 'succeeded→failed 事后认定失败合法');
  assert.equal(tasks.get(done).status, 'failed');

  // needs_reconciliation 出边拒绝（F4：未知结果不自动重试）
  const unk = 'j-seal-unk';
  createQueued(unk);
  assert.equal(tasks.update(unk, { status: 'needs_reconciliation' }).ok, true, 'queued→对账合法');
  assert.equal(tasks.update(unk, { status: 'queued' }).code, 'invalid_status_transition', '对账→queued 自动重试拒绝');

  // finishRun 只认 running 的合法后继；白名单外一律拒绝不落库
  const fin = 'j-seal-finish';
  createQueued(fin);
  const cf = claim(fin);
  const bogus = tasks.finishRun({ taskId: fin, leaseToken: cf.lease_token, status: 'bogus', result: null, now: T0 });
  assert.equal(bogus.ok, false);
  assert.equal(bogus.code, 'invalid_status_transition');
  assert.equal(bogus.status, 409);
  assert.equal(tasks.get(fin).status, 'running', '非法 finishRun 不落库、租约保留');
  const legal = tasks.finishRun({ taskId: fin, leaseToken: cf.lease_token, status: 'needs_reconciliation', result: { error: 'unknown' }, now: T0 });
  assert.equal(legal.ok, true, 'running→对账合法');
  assert.equal(tasks.get(fin).status, 'needs_reconciliation');
});

// ---------------------------------------------------------------- 10 积压水位
test('10 积压水位（JSON）：queued/running 超上限显式拒绝；终态不计数；幂等重放不拒绝；消化后恢复；maxQueued 参数优先', () => {
  clearTasks();
  const prior = process.env.TASK_QUEUE_CAP;
  process.env.TASK_QUEUE_CAP = '2';
  try {
    createQueued('j-wm-1');
    createQueued('j-wm-2', 'j-wm-2', { status: 'running' });
    const rejected = tasks.create({ id: 'j-wm-3', name: 'j-wm-3', description: 'x', status: 'queued' });
    assert.equal(rejected.ok, false);
    assert.equal(rejected.code, 'queue_capacity_exceeded');
    assert.equal(rejected.status, 409);
    assert.equal(rejected.backlog, 2);
    assert.equal(rejected.queued, 1);
    assert.equal(rejected.running, 1);
    assert.equal(tasks.get('j-wm-3'), null, '拒绝不落库');

    // 幂等重放（同 id）不占新积压、不拒绝
    assert.equal(tasks.create({ id: 'j-wm-1', name: 'j-wm-1', description: 'x', status: 'queued' }).created, false);

    // 终态不计数：succeeded 可继续建
    tasks.create({ id: 'j-wm-done', name: 'j-wm-done', description: 'x', status: 'succeeded' });
    assert.equal(tasks.get('j-wm-done').status, 'succeeded');

    // 消化一个积压后恢复容量
    const c = tasks.claimQueued({ taskId: 'j-wm-1', now: T0 });
    assert.ok(c);
    tasks.finishRun({ taskId: 'j-wm-1', leaseToken: c.lease_token, status: 'succeeded', result: null, now: T0 });
    assert.equal(tasks.create({ id: 'j-wm-4', name: 'j-wm-4', description: 'x', status: 'queued' }).ok, true, '消化后可再建');

    // 显式 maxQueued 参数覆盖 env
    const one = tasks.create({ id: 'j-wm-param', name: 'p', description: 'x', status: 'queued', maxQueued: 1 });
    assert.equal(one.ok, false, 'maxQueued 参数优先生效');
    assert.equal(one.code, 'queue_capacity_exceeded');
  } finally {
    if (prior === undefined) delete process.env.TASK_QUEUE_CAP; else process.env.TASK_QUEUE_CAP = prior;
  }
});

test('10 积压水位（JSON）：claimDraft 内联物化任务同样过闸；超限 runs 不落 executing；复用既有任务不过闸', () => {
  clearTasks();
  const prior = process.env.TASK_QUEUE_CAP;
  process.env.TASK_QUEUE_CAP = '1';
  try {
    createQueued('j-wm-draft-q');
    jsonStore.runs.create({ id: 'j-wm-draft-run', operationId: 'j-wm-draft-op', actor: 'alice', text: 'x', payloadHash: 'h', status: 'previewing', draftVersion: 1, draft: {}, plannerMode: 'rule' });
    const rejected = jsonStore.runs.claimDraft({ id: 'j-wm-draft-run', draftVersion: 1, taskId: 'j-wm-draft-new', queuedTask: { name: 'new', description: 'x' } });
    assert.equal(rejected.ok, false);
    assert.equal(rejected.code, 'queue_capacity_exceeded');
    assert.equal(rejected.status, 409);
    assert.equal(tasks.get('j-wm-draft-new'), null, '任务未物化');
    assert.equal(jsonStore.runs.get('j-wm-draft-run').status, 'previewing', 'runs 不落 executing（等价事务回滚）');
    // 复用既有任务（不占新积压）不受闸影响：先把 q 置 failed 再 claimDraft 复用
    const c = tasks.claimQueued({ taskId: 'j-wm-draft-q', now: T0 });
    tasks.finishRun({ taskId: 'j-wm-draft-q', leaseToken: c.lease_token, status: 'failed', result: null, now: T0 });
    jsonStore.runs.create({ id: 'j-wm-draft-run2', operationId: 'j-wm-draft-op2', actor: 'alice', text: 'x', payloadHash: 'h2', status: 'previewing', draftVersion: 1, draft: {}, plannerMode: 'rule' });
    const reuse = jsonStore.runs.claimDraft({ id: 'j-wm-draft-run2', draftVersion: 1, taskId: 'j-wm-draft-q', queuedTask: { name: 'q', description: 'x' } });
    assert.equal(reuse.ok, true, '复用既有任务不过闸');
    assert.equal(tasks.get('j-wm-draft-q').status, 'queued', 'failed→queued 显式重试复位');
  } finally {
    if (prior === undefined) delete process.env.TASK_QUEUE_CAP; else process.env.TASK_QUEUE_CAP = prior;
  }
});
