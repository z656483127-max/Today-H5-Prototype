// taskWorker-backoff-failure-sample.test.mjs —— ① TASK_RETRY_BACKOFF 补「真实失败样本」测评（cc 方法论：测评先于开关/有负例）。
//
// 背景（基线 master ca1a99b，基线库 C:\todaycap\view-data\app.sqlite 只读盘点）：
//   task_attempts 29 行全 status=succeeded、tasks.attempt 全 ∈{0,1}、result_json 0 行含 retryAt
//   —— 线上从未发生过一次任务执行失败，退避开关 TASK_RETRY_BACKOFF=1 的「失败→退避→再认领」链路
//   在线上没有任何真实样本可验（现有 taskWorker-backoff.test.mjs 只是同进程单测）。
// 本文件在**生产同一条路径**上造失败样本并验证：
//   ① 真实失败（瞬时错误，safeRetry 契约）→ 指数退避 queued + result.retryAt + task_attempts 真实台账多行；
//   ② 到点才可再认领（未到点不烧 attempt、不写台账）；每轮 delay 翻倍（1s→2s→4s…）；
//   ③ 负例（不该重试的必须不重试）：写类动作 / 写类错误标记 / 结果未知（F4）→ needs_reconciliation，
//      不写 retryAt、attempt 停 1、台账 1 行、之后永不被认领；
//   ④ 基线对照：开关关（TASK_RETRY_BACKOFF 未设）→ 不写 retryAt、立即可再认领（既有行为逐字不变）。
// 路径：真实 sqlite store（与线上同后端/同 schema）+ 生产入口 runOne（executePlan / confirmRun / settleChatTask
//       都经它进入）；不起 HTTP、不联网、不读仓内 data/。开关用生产 env（TASK_RETRY_BACKOFF），不传测试专用 backoff 选项。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tw-failure-sample-'));
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
fs.mkdirSync(path.join(dir, 'store'), { recursive: true });
delete process.env.TASK_RETRY_BACKOFF;

const { store } = await import('../store/index.js');
const { runOne, computeBackoffMs } = await import('./taskWorker.js');

test.after(() => {
  try { globalThis.__todaySqlite?.close?.(); } catch {}
  delete globalThis.__todaySqlite;
  delete process.env.TASK_RETRY_BACKOFF;
  fs.rmSync(dir, { recursive: true, force: true });
});

let seq = 0;
const mk = (extra = {}) => {
  const id = 'fail-' + ++seq;
  const created = store.tasks.create({ id, name: 't' + seq, description: '', status: 'queued', taskType: 'plan', ...extra });
  assert.equal(created.ok, true, JSON.stringify(created));
  return id;
};
// 真实瞬时失败样本：模型/网络类瞬时错误（幂等 handler 才允许 safeRetry；写类由 actionClass/error 标记独立判定）
const transient = (message = 'fetch failed: ECONNRESET') => () => {
  const e = new Error(message);
  e.safeRetry = true;
  throw e;
};
const attemptsOf = (id) => store.tasks.listAttempts(id);
const eventsOf = (r) => store.tasks.listEvents(r.attemptId);

// ==================================================================================
// 正例：真实失败 → 指数退避 + 真实 task_attempts/task_events 台账（线上缺失的失败样本）
// ==================================================================================
test('真实失败样本①：瞬时失败 → queued+retryAt（1s→2s），attempts 台账逐次落行，未到点不认领', async () => {
  process.env.TASK_RETRY_BACKOFF = '1'; // 生产开关（受管清单 TASK_RETRY_BACKOFF=1）
  try {
    const id = mk();
    const handler = transient();
    // attempt 1：10000ms 失败 → min(cap, 1000*2^0)=1000，jitter=1 → retryAt=11000
    const r1 = await runOne(store, handler, { workerId: 'plan-worker', taskId: id, now: 10000, random: () => 1 });
    assert.equal(r1.ok, true, '可重试失败仍返回 ok:true（任务回落 queued，不是终态失败）');
    assert.equal(r1.status, 'queued');
    assert.equal(r1.retryAfterMs, 1000);
    const t1 = store.tasks.get(id);
    assert.equal(t1.status, 'queued');
    assert.equal(t1.attempt, 1);
    assert.equal(t1.result.retryAt, 11000, 'result.retryAt 必须落库（真实 DB 列）');
    assert.equal(t1.result.error, 'fetch failed: ECONNRESET');
    // 真实台账：一次失败执行 = 1 行 attempt（status=queued）+ 3 条事件
    const a1 = attemptsOf(id);
    assert.equal(a1.length, 1, '一次执行落一行 task_attempts');
    assert.deepEqual([a1[0].attempt, a1[0].status], [1, 'queued']);
    assert.equal(a1[0].error, 'fetch failed: ECONNRESET');
    assert.deepEqual(eventsOf(r1).map((e) => e.kind), ['claimed', 'started', 'failed']);

    // 未到 retryAt：不认领、不烧 attempt、不追加台账行（退避闸在生产入口 peek，不再 claim）
    const early = await runOne(store, handler, { workerId: 'plan-worker', taskId: id, now: 10999, random: () => 1 });
    assert.deepEqual({ claimed: early.claimed, backoff: early.backoff, retryAt: early.retryAt }, { claimed: false, backoff: true, retryAt: 11000 });
    assert.equal(store.tasks.get(id).attempt, 1, '未到点不烧 attempt');
    assert.equal(attemptsOf(id).length, 1, '未到点不落台账');
    assert.equal(store.tasks.get(id).result.retryAt, 11000, '未到点 retryAt 不被改写');

    // attempt 2：到点认领失败 → delay 2000（指数），retryAt=13000
    const r2 = await runOne(store, handler, { workerId: 'plan-worker', taskId: id, now: 11000, random: () => 1 });
    assert.equal(r2.attempt, 2);
    assert.equal(r2.retryAfterMs, 2000);
    assert.equal(store.tasks.get(id).result.retryAt, 13000);
    assert.deepEqual(attemptsOf(id).map((a) => [a.attempt, a.status]), [[1, 'queued'], [2, 'queued']]);
    // 与纯函数一致（jitter=1 时 delay = d；生产默认 jitter 随机落在 [d/2,d]）
    assert.equal(computeBackoffMs(2, { random: () => 1 }), 2000);

    // attempt 3：到点再失败 → 默认 maxAttempts=3 耗尽 → 终态 failed（不再退避/不写新 retryAt）
    const r3 = await runOne(store, handler, { workerId: 'plan-worker', taskId: id, now: 13000, random: () => 1 });
    assert.equal(r3.ok, false);
    assert.equal(r3.status, 'failed');
    assert.equal(store.tasks.get(id).status, 'failed');
    assert.equal(store.tasks.get(id).attempt, 3);
    const a3 = attemptsOf(id);
    assert.deepEqual(a3.map((a) => [a.attempt, a.status]), [[1, 'queued'], [2, 'queued'], [3, 'failed']]);
    assert.equal(store.tasks.get(id).result.exhausted, true);
    // 终态后即使时间到很远也不会被再认领
    assert.equal((await runOne(store, handler, { workerId: 'plan-worker', taskId: id, now: 1e9 })).claimed, false);
    assert.equal(attemptsOf(id).length, 3);
  } finally { delete process.env.TASK_RETRY_BACKOFF; }
});

test('真实失败样本②：退避后恢复成功 → attempts 台账 [queued,queued,succeeded]，成果真落库', async () => {
  process.env.TASK_RETRY_BACKOFF = '1';
  try {
    const id = mk();
    let calls = 0;
    const flaky = () => { calls += 1; if (calls <= 2) throw Object.assign(new Error('upstream 503'), { safeRetry: true }); return { title: '恢复后的成果' }; };
    const opts = { workerId: 'plan-worker', taskId: id, random: () => 0 }; // jitter=0 → delay=d/2：500/1000
    const r1 = await runOne(store, flaky, { ...opts, now: 1000 });
    assert.equal(r1.retryAfterMs, 500);
    assert.equal(store.tasks.get(id).result.retryAt, 1500);
    const r2 = await runOne(store, flaky, { ...opts, now: 1500 });
    assert.equal(r2.retryAfterMs, 1000);
    assert.equal(store.tasks.get(id).result.retryAt, 2500);
    const r3 = await runOne(store, flaky, { ...opts, now: 2500 });
    assert.equal(r3.ok, true);
    assert.equal(r3.status, 'succeeded');
    const t = store.tasks.get(id);
    assert.equal(t.status, 'succeeded');
    assert.deepEqual(t.result, { title: '恢复后的成果' });
    assert.deepEqual(attemptsOf(id).map((a) => [a.attempt, a.status]), [[1, 'queued'], [2, 'queued'], [3, 'succeeded']]);
    assert.equal(calls, 3);
  } finally { delete process.env.TASK_RETRY_BACKOFF; }
});

// ==================================================================================
// 负例：不该重试的必须不重试（写类 / 结果未知）→ needs_reconciliation，且不再被认领
// ==================================================================================
test('负例①：写类动作失败（actionClass=write）→ needs_reconciliation，不写 retryAt、不重试', async () => {
  process.env.TASK_RETRY_BACKOFF = '1';
  try {
    const id = mk();
    const r = await runOne(store, transient(), { workerId: 'w', taskId: id, now: 5000, actionClass: 'write', random: () => 1 });
    assert.equal(r.ok, false);
    assert.equal(r.status, 'needs_reconciliation');
    assert.equal(r.receiptStatus, 'unknown', '写类结果未知 → 回执 unknown（不可冒称失败/成功）');
    const t = store.tasks.get(id);
    assert.equal(t.status, 'needs_reconciliation');
    assert.equal(t.attempt, 1, '写类不重试：attempt 停 1');
    assert.equal(t.result.retryAt, undefined, '写类绝不写 retryAt');
    assert.deepEqual(attemptsOf(id).map((a) => [a.attempt, a.status]), [[1, 'needs_reconciliation']], '台账不出现 queued/failed 可重试态');
    // 对账态永不被自动认领（即使时间到很远、退避开着）
    for (const now of [1e6, 1e9]) {
      const again = await runOne(store, transient(), { workerId: 'w', taskId: id, now, random: () => 1 });
      assert.deepEqual({ ok: again.ok, claimed: again.claimed }, { ok: true, claimed: false });
    }
    assert.equal(attemptsOf(id).length, 1, '对账态不再烧 attempt/落台账');
    assert.equal(store.tasks.get(id).status, 'needs_reconciliation');
  } finally { delete process.env.TASK_RETRY_BACKOFF; }
});

test('负例②：错误自带 writeClass 标记 → 同样按写类处理（needs_reconciliation，不重试）', async () => {
  process.env.TASK_RETRY_BACKOFF = '1';
  try {
    const id = mk();
    const handler = () => { const e = new Error('write commit uncertain'); e.safeRetry = true; e.writeClass = true; throw e; };
    const r = await runOne(store, handler, { workerId: 'w', taskId: id, now: 7000, random: () => 1 });
    assert.equal(r.status, 'needs_reconciliation');
    assert.equal(store.tasks.get(id).result.retryAt, undefined);
    assert.equal(store.tasks.get(id).attempt, 1);
    assert.deepEqual(attemptsOf(id).map((a) => a.status), ['needs_reconciliation']);
    assert.equal((await runOne(store, transient(), { workerId: 'w', taskId: id, now: 1e9 })).claimed, false);
  } finally { delete process.env.TASK_RETRY_BACKOFF; }
});

test('负例③：结果未知（无 safeRetry，F4 冻结）→ needs_reconciliation，退避开着也不重试', async () => {
  process.env.TASK_RETRY_BACKOFF = '1';
  try {
    const id = mk();
    let effects = 0;
    const unknown = () => { effects += 1; throw new Error('handler crashed after side effect'); };
    const r = await runOne(store, unknown, { workerId: 'w', taskId: id, now: 9000, random: () => 1 });
    assert.equal(r.status, 'needs_reconciliation');
    assert.equal(effects, 1, '只执行一次（副作用不因重试重复）');
    assert.equal(store.tasks.get(id).result.retryAt, undefined);
    assert.equal(store.tasks.get(id).attempt, 1);
    assert.deepEqual(attemptsOf(id).map((a) => a.status), ['needs_reconciliation']);
    assert.equal((await runOne(store, unknown, { workerId: 'w', taskId: id, now: 1e9 })).claimed, false);
    assert.equal(effects, 1, '后续未被认领 → 副作用不重复');
  } finally { delete process.env.TASK_RETRY_BACKOFF; }
});

// ==================================================================================
// 基线对照：开关关（既有行为）→ 不写 retryAt、立即可重认领（逐字不变）
// ==================================================================================
test('基线对照：TASK_RETRY_BACKOFF 未设 → 不写 retryAt、立即可再认领（立即重排语义不变）', async () => {
  delete process.env.TASK_RETRY_BACKOFF;
  const offId = mk();
  const opts = { workerId: 'w', taskId: offId, now: 4321 };
  const off1 = await runOne(store, transient(), opts);
  assert.equal(off1.status, 'queued');
  assert.equal(off1.retryAfterMs, undefined, '关态不得有 retryAfterMs');
  const offT = store.tasks.get(offId);
  assert.equal(offT.result.retryAt, undefined, '关态不得写 retryAt');
  assert.equal(offT.result.retryable, true);
  assert.deepEqual(attemptsOf(offId).map((a) => [a.attempt, a.status]), [[1, 'queued']]);
  // 关态：同一毫秒即可再认领（无退避闸）——attempt 2
  const off2 = await runOne(store, transient(), opts);
  assert.equal(off2.claimed, true);
  assert.equal(off2.attempt, 2);
  assert.equal(store.tasks.get(offId).attempt, 2);
  // 开启态对照（同 now）：被退避闸挡住，不认领
  process.env.TASK_RETRY_BACKOFF = '1';
  try {
    const onId = mk();
    const on1 = await runOne(store, transient(), { workerId: 'w', taskId: onId, now: 4321, random: () => 1 });
    assert.equal(on1.retryAfterMs, 1000);
    const onEarly = await runOne(store, transient(), { workerId: 'w', taskId: onId, now: 4321 });
    assert.deepEqual({ claimed: onEarly.claimed, backoff: onEarly.backoff }, { claimed: false, backoff: true });
  } finally { delete process.env.TASK_RETRY_BACKOFF; }
});
