// 调度内核（cc 2026-12-08，AGENT-ROLES §6.3）：单飞、同人同车道串行 + 优先级、不同人并行、开关、预算闸、超时放行车道、审计。
import test from 'node:test';
import assert from 'node:assert/strict';
import { runJob, runJobSync, setBudgetGate, kernelAudit, kernelState, kernelJob } from './kernel/scheduler.js';
import { jobSpec } from './kernel/jobs.js';

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
function gate() { let open; const p = new Promise((r) => { open = r; }); return { p, open }; }

test('未登记的作业直接报错（不许绕开登记表）', () => {
  assert.throws(() => jobSpec('nope.job'), /unregistered/);
  assert.throws(() => runJob('nope.job', {}, async () => ({})), /unregistered/);
});

test('单飞：同人同作业同 key 合并为一次；不给 key 不合并', async () => {
  let n = 0;
  const g = gate();
  const fn = async () => { n++; await g.p; return { ok: true, n }; };
  const a = runJob('memory.profile', { actor: 'sf', key: 'ensure', env: {} }, fn);
  const b = runJob('memory.profile', { actor: 'sf', key: 'ensure', env: {} }, fn);
  assert.equal(a, b, '同一个 promise');
  assert.equal(kernelJob('sf', 'memory.profile', 'ensure'), a);
  g.open();
  assert.deepEqual(await a, { ok: true, n: 1 });
  assert.equal(n, 1);
  assert.equal(kernelJob('sf', 'memory.profile', 'ensure'), null, '跑完清掉');
  const c = runJob('memory.extract', { actor: 'sf' }, async () => ({ ok: true }));
  const d = runJob('memory.extract', { actor: 'sf' }, async () => ({ ok: true }));
  assert.notEqual(c, d); await Promise.all([c, d]);
  assert.ok(kernelAudit({ actor: 'sf' }).some((r) => r.code === 'coalesced'));
  const h = gate();
  const t1 = runJob('proactive.push', { actor: 'sf', key: 'tick', busy: 'skip' }, async () => { await h.p; return { ok: true, pushed: 1 }; });
  assert.deepEqual(await runJob('proactive.push', { actor: 'sf', key: 'tick', busy: 'skip' }, async () => ({ ok: true, pushed: 9 })), { ok: true, skipped: 'busy' }, '巡检上一轮没完：跳过不等');
  h.open(); assert.equal((await t1).pushed, 1);
});

test('同人同车道串行且按优先级（维护 60 先于画像 30）；不同人并行', async () => {
  const order = [];
  const g = gate();
  const first = runJob('memory.gloss', { actor: 'ln', env: {} }, async () => { order.push('gloss'); await g.p; return { ok: true }; });
  await tick();
  const profile = runJob('memory.profile', { actor: 'ln', key: 'x', env: {} }, async () => { order.push('profile'); return { ok: true }; });
  const maintain = runJob('memory.maintain', { actor: 'ln' }, async () => { order.push('maintain'); return { ok: true }; });
  let otherRan = false;
  const other = runJob('memory.maintain', { actor: 'ln-other' }, async () => { otherRan = true; return { ok: true }; });
  await other;
  assert.equal(otherRan, true, '别人不排在这个人后面');
  assert.deepEqual(order, ['gloss'], '同车道在跑时后面的排队');
  assert.equal(kernelState().lanes['ln|memory'].queued, 2);
  g.open();
  await Promise.all([first, profile, maintain]);
  assert.deepEqual(order, ['gloss', 'maintain', 'profile'], '高优先级先');
  assert.equal(kernelState().lanes['ln|memory'], undefined, '空车道清掉');
  const audit = kernelAudit({ actor: 'ln' });
  assert.ok(audit.find((r) => r.kind === 'memory.profile').waitMs >= 0);
  assert.equal(audit.find((r) => r.kind === 'memory.maintain').role, 'memory_steward');
});

test('开关：flag=0 不跑，返回 skipped:disabled 并审计', async () => {
  let ran = false;
  const r = await runJob('memory.profile', { actor: 'fl', key: 'k', env: { TOMORROW_MEMORY_SUMMARY: '0' } }, async () => { ran = true; });
  assert.deepEqual(r, { ok: true, skipped: 'disabled' }); assert.equal(ran, false);
  assert.equal(runJobSync('ops.routines', { env: {} }, () => 7), 7);
  assert.equal(kernelAudit({ actor: 'fl' })[0].code, 'skipped:disabled');
});

test('预算闸：只管会调模型的作业；不过闸 → budget_exhausted，调用方走降级', async () => {
  const seen = [];
  setBudgetGate(({ kind, role, actor }) => { seen.push([kind, role, actor]); return actor !== 'poor'; });
  try {
    let ran = false;
    const r = await runJob('memory.maintain', { actor: 'poor' }, async () => { ran = true; });
    assert.equal(r.ok, false); assert.equal(r.code, 'budget_exhausted'); assert.equal(ran, false);
    assert.deepEqual(seen[0], ['memory.maintain', 'memory_steward', 'poor']);
    const push = await runJob('proactive.push', { actor: 'poor' }, async () => ({ ok: true, pushed: 1 }));
    assert.equal(push.pushed, 1, '推送巡检不调模型：预算不够也不能漏提醒');
    assert.equal((await runJob('memory.maintain', { actor: 'rich' }, async () => ({ ok: true }))).ok, true);
  } finally { setBudgetGate(null); }
});

test('超时：作业不理 signal 也不占死车道；抛错只影响自己', async () => {
  let sawAbort = false;
  const keepAlive = setTimeout(() => {}, 5000); // 内核计时器是 unref 的：测试里挂住事件循环
  const stuck = runJob('memory.maintain', { actor: 'to', timeoutMs: 30 }, (signal) => { signal.addEventListener('abort', () => { sawAbort = true; }); return new Promise(() => {}); });
  const next = runJob('memory.maintain', { actor: 'to' }, async () => ({ ok: true, next: true }));
  assert.deepEqual(await stuck, { ok: false, code: 'timeout' });
  assert.equal(sawAbort, true);
  assert.equal((await next).next, true, '同车道下一个照常跑');
  const boom = await runJob('memory.maintain', { actor: 'to' }, async () => { throw new Error('炸了'); });
  assert.equal(boom.code, 'job_error'); assert.match(boom.message, /炸了/);
  const audit = kernelAudit({ actor: 'to' }).map((r) => r.code);
  assert.ok(audit.includes('timeout') && audit.includes('job_error') && audit.includes('ok'));
  clearTimeout(keepAlive);
});

test('全局并发上限：内容车道全局最多 2 路', async () => {
  let running = 0; let peak = 0;
  const gates = [gate(), gate(), gate()];
  const jobs = gates.map((g, i) => runJob('content.cards', { actor: 'gc' + i }, async () => { running++; peak = Math.max(peak, running); await g.p; running--; return { ok: true }; }));
  await tick();
  assert.equal(running, 2);
  gates.forEach((g) => g.open());
  await Promise.all(jobs);
  assert.equal(peak, 2);
});
