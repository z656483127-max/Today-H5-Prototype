// 提醒准点率端到端测试（DSH 2026-12-07 · cc 任务单 T1 验收 / 任务单 v2「今天」层指标）
//
// 背景（cc 任务单最关键发现）：只有日期的提醒「根本不会响，从没测过」。
// T1 已把 dueTime 的默认时刻改成 Today 口径（只有日期→当天 09:00；时段→代表时刻），
// 且 P1 补写让 plan/confirm 真实链路把 due_at 落库；但「when → due_at → 到点判据 → 推送发出」
// 这条端到端链路没有任何一条测试，准点率因此是「未度量」。
//
// 本文件测的是整条链路（不是 dueOf 单测的重复）：
//   真实计划确认链路 acceptRun → confirmRun（生产 runService.confirmRun 写 tasks.due_at）
//   → duePushTargets（pushGuardian 到点判据，窗口 [dueAt, dueAt+60min]）
//   → guardianTick（真实守护 tick：复验/判官/配额/去重/推送）
//   → pushService.deliver（VAPID 加密 + fetch；本文件用 fetch 替身，不联网）
//
// 覆盖 5 类场景（任务单验收）：
//   ① 只有日期「下周三交房租」→ 周三 09:00 → 到点会推
//   ② 只有时段「明天下午」→ 14:00 → 到点会推
//   ③ 有时刻「晚上8点」→ 20:00 → 到点会推
//   ④ 只有日期 + 已过期（昨天/过窗口）→ 到点判据不命中、不补推
//   ⑤ 已完成 / 已取消 / 刚「延后」1 小时内 → 不进候选、零投递
// 另附 ⑥ 窗口边界（早于 dueAt 不进；dueAt 当刻进；60 分钟后不再进）——准点口径的边界。
//
// 隔离：mkdtemp 独立数据目录、不启服务、不联网；时钟用 node:test mock timers 固定（不读墙钟）。
import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { createECDH } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'push-due-punctuality-'));
Object.assign(process.env, {
  STORE_BACKEND: 'sqlite',
  STORE_DATA_DIR: dir,
  LEGACY_STORE_DIR: path.join(dir, 'legacy'),
  P5_STORE_PATH: path.join(dir, 'p5.sqlite'),
  TOMORROW_AUTHN_DB: path.join(dir, 'authn.sqlite'),
  TOMORROW_AUTHN_ENABLED: '0',
  TOMORROW_MEMORY_PATH: path.join(dir, 'memory.json'),
  TOMORROW_SUPPRESSION_PATH: path.join(dir, 'suppression.json'),
  TOMORROW_STATE_PATH: path.join(dir, 'tomorrow-state.json'),
  TOMORROW_SCENE_PATH: path.join(dir, 'scene.json'),
  TOMORROW_CALENDAR_PATH: path.join(dir, 'calendar.json'),
  TOMORROW_BRAKE_PATH: path.join(dir, 'brake.json'),
  PUSH_SUBSCRIPTIONS_PATH: path.join(dir, 'push-subscriptions.json'),
  PUSH_VAPID_PRIVATE: Buffer.alloc(32, 7).toString('base64url'),
  P5_SESSION_SECRET: 'push-due-punctuality-secret',
  SCHEDULER_ENABLED: '0',
  TOMORROW_CANDIDATE_PIPELINE_ENABLED: '0',
  TOMORROW_PLANNER_MODE: 'rule',
});
delete process.env.TOMORROW_DEMO_ACTOR;
delete process.env.TOMORROW_PUSH_SELECTION_STRATEGY;
fs.mkdirSync(path.join(dir, 'legacy'), { recursive: true });
// store/sqlite 的迁移与夹具目录按 process.cwd() 解析：本文件要求从仓库根执行（p5 即如此）。
if (process.cwd() !== ROOT) process.chdir(ROOT);

// 与被测模块的既有测试同口径：只解析 next/server 与 '@/...' 别名，不 mock 业务模块。
if (typeof module.registerHooks === 'function') {
  module.registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === 'next/server') {
        return { url: pathToFileURL(path.join(ROOT, 'node_modules', 'next', 'server.js')).href, shortCircuit: true };
      }
      if (specifier.startsWith('@/')) {
        const base = path.join(ROOT, specifier.slice(2));
        const resolved = [base + '.js', path.join(base, 'index.js')].find((candidate) =>
          fs.existsSync(candidate) && fs.statSync(candidate).isFile());
        if (resolved) return { url: pathToFileURL(resolved).href, shortCircuit: true };
      }
      return nextResolve(specifier, context);
    },
  });
}

const { acceptRun, confirmRun } = await import('./runService.js');
const { storeForOwner } = await import('./authn/ownerStore.js');
const { ensureSqlite } = await import('../store/sqlite.js');
const { duePushTargets, guardianTick, notificationBody } = await import('./pushGuardian.js');
const { createPushService, deriveVapidPublic } = await import('./pushService.js');
const { claimGuardianDelivery, settleGuardianDelivery } = await import('./guardianQuota.js');
const { dueOf } = await import('./dueTime.js');

after(() => {
  try { globalThis.__todaySqlite?.close?.(); } catch { /* ignore */ }
  delete globalThis.__todaySqlite;
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
});

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
// 固定「现在」= 2026-12-07（周一）10:00（进程本地时区；dueOf 的解析口径就是进程本地时区，
// 部署入口 server.js/server-3803.js 把 TZ 钉成 Asia/Shanghai，见 docs/plan/时间默认规则-20261207.md §4）。
const FIXED = new Date(2026, 11, 7, 10, 0, 0).getTime();
const at = (y, mo, d, h, mi = 0) => new Date(y, mo, d, h, mi, 0, 0).getTime();
const VAPID = {
  subject: 'mailto:admin@example.com',
  publicKey: deriveVapidPublic(process.env.PUSH_VAPID_PRIVATE),
  privateKey: process.env.PUSH_VAPID_PRIVATE,
};
// 每个用例独立 actor（推送域按 actor 隔离）；tasks 表是全局的（authn=0），用 beforeEach 把旧任务闭合。
const ids = (rows) => rows.map((row) => row.taskId);

beforeEach(() => {
  const db = ensureSqlite();
  // 上一用例的 plan 任务全部闭合（isOpenTask=false），避免污染本用例的到期判据；不物理删行（保留审计证据）。
  db.exec("UPDATE tasks SET status='done' WHERE status <> 'done'");
  db.exec('DELETE FROM tomorrow_guardian_dispatches');
  db.exec('DELETE FROM tomorrow_day_state');
});

function subscribe(actor) {
  const key = createECDH('prime256v1');
  key.generateKeys();
  const saved = createPushService({ env: process.env }).upsertSubscription({
    actor,
    subscription: {
      endpoint: 'https://push.example/' + encodeURIComponent(actor),
      keys: { p256dh: key.getPublicKey('base64url'), auth: Buffer.alloc(16, 5).toString('base64url') },
    },
  });
  assert.equal(saved.ok, true, '夹具错误：订阅失败');
}

// 真实链路：规则草案 → 确认 → plan 任务（succeeded，result 已写，due_at 由 confirmRun 写）。
async function confirmPlanTask(actor, text, operationId) {
  const store = storeForOwner(actor);
  const accepted = acceptRun(store, { text, operationId, actor });
  assert.equal(accepted.ok, true, '草案受理失败：' + JSON.stringify(accepted).slice(0, 300));
  const confirmed = await confirmRun(store, { runId: accepted.run.id, actor, draftVersion: accepted.draftVersion });
  assert.equal(confirmed.ok, true, '计划确认失败：' + JSON.stringify(confirmed).slice(0, 300));
  assert.equal(confirmed.task.status, 'succeeded', '真实确认链路应把任务执行到 succeeded');
  return storeForOwner(actor).tasks.get(confirmed.task.id);
}
function setDue(actor, taskId, dueAt) {
  const updated = storeForOwner(actor).tasks.update(taskId, { dueAt });
  assert.equal(updated.ok, true, '夹具错误：写 dueAt 失败');
}
// 任务页「延后」：真实处置写路径（disposition=deferred，store 刷新 updated_at），再把 updated_at 回拨到 agoMs 前
// （复现「N 分钟前点的延后」，与 push-due-reminder.test.mjs / taskSalience.SNOOZE_MS 同口径）。
function deferAgo(actor, taskId, nowMs, agoMs) {
  const updated = storeForOwner(actor).tasks.update(taskId, { disposition: 'deferred' });
  assert.equal(updated.ok, true, '夹具错误：延后失败');
  ensureSqlite().prepare('UPDATE tasks SET updated_at=? WHERE id=?').run(new Date(nowMs - agoMs).toISOString(), taskId);
  return storeForOwner(actor).tasks.get(taskId);
}
// 隔离主动开口闸：先在 nowMs 前 30 分钟记一条已送达 —— 到点提醒不受 M09 90 分钟间隔约束（cc 2026-12-06 修复），
// 而主动开口候选会被 gated，保证「到期判据」是本轮唯一投递来源。
function markEarlierDelivery(actor, taskId, whenMs) {
  const claim = claimGuardianDelivery({ actor, taskId, nowMs: whenMs, dailyCap: 99, minIntervalMs: 0 });
  assert.equal(claim.held, null, '夹具错误：预占失败 ' + JSON.stringify(claim));
  settleGuardianDelivery({ actor, taskId, nowMs: whenMs, outcome: 'sent' });
}

// ============================================================
// ① 只有日期：「下周三交房租」→ 周三 09:00（Today 默认时刻）→ 到点会推
// ============================================================
test('准点① 只有日期「下周三交房租」：真实链路落 due_at=下周三 09:00，到点进候选并发出推送', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: FIXED });
  const actor = 'punct-date-only';
  subscribe(actor);
  const task = await confirmPlanTask(actor, '下周三提醒我交房租', 'op-punct-date-only');

  const dueWed = at(2026, 11, 16, 9, 0); // 2026-12-07 是周一，下周三 = 12-16
  assert.equal(dueOf('下周三', FIXED).precision, 'day', '口径：只有日期 = day 精度');
  assert.equal(Number(task.dueAt), dueWed, '真实链路应把「下周三」落成 12-16 09:00（T1 默认时刻）');

  // 到点判据窗口 [dueAt, dueAt+60min]（早于到点不进、窗口内进、窗口过后不补推）
  assert.deepEqual(ids(duePushTargets({ actor, now: dueWed - MIN })), [], '到点前 1 分钟不进到期候选');
  assert.deepEqual(ids(duePushTargets({ actor, now: dueWed })), [task.id], 'dueAt 当刻进入到期候选（窗口含左端）');
  assert.deepEqual(ids(duePushTargets({ actor, now: dueWed + 5 * MIN })), [task.id], '到点 5 分钟（一次 tick 周期）仍在候选');
  assert.deepEqual(ids(duePushTargets({ actor, now: dueWed + HOUR + 1 })), [], '窗口过后不再进候选');

  // 推送发出：真实 guardianTick + 真实 VAPID 加密，fetch 替身接住传输（不联网）
  const delivery = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 201 }));
  const tick = await guardianTick({ actor, nowMs: dueWed + 5 * MIN });
  assert.equal(tick.ok, true, JSON.stringify(tick).slice(0, 500));
  assert.deepEqual(tick.sent.map((row) => row.taskId), [task.id], '到点 5 分钟内推送发出：' + JSON.stringify(tick).slice(0, 500));
  assert.equal(delivery.mock.callCount(), 1, '只发一次传输请求');
  assert.equal(notificationBody(task, true), '到点了：交房租', '到期提醒文案是「到点了：…」');
});

// ============================================================
// ② 只有时段：「明天下午」→ 14:00（时段代表时刻）→ 到点会推
// ============================================================
test('准点② 只有时段「明天下午交房租」：真实链路落 due_at=明天 14:00，到点进候选并发出推送', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: FIXED });
  const actor = 'punct-slot';
  subscribe(actor);
  const task = await confirmPlanTask(actor, '明天下午交房租', 'op-punct-slot');

  const due = at(2026, 11, 8, 14, 0); // 明天 = 12-08；下午代表时刻 = 14:00
  assert.equal(dueOf('明天下午', FIXED).precision, 'slot', '口径：只有时段 = slot 精度');
  assert.equal(Number(task.dueAt), due, '真实链路应把「明天下午」落成 12-08 14:00');

  assert.deepEqual(ids(duePushTargets({ actor, now: due - MIN })), [], '到点前不进候选');
  assert.deepEqual(ids(duePushTargets({ actor, now: due + 5 * MIN })), [task.id], '到点 5 分钟进候选');

  const delivery = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 201 }));
  const tick = await guardianTick({ actor, nowMs: due + 5 * MIN });
  assert.equal(tick.ok, true, JSON.stringify(tick).slice(0, 500));
  assert.deepEqual(tick.sent.map((row) => row.taskId), [task.id], '到点 5 分钟内推送发出');
  assert.equal(delivery.mock.callCount(), 1);
});

// ============================================================
// ③ 有时刻：「晚上8点」→ 20:00（用户亲口时刻，不被默认覆盖）→ 到点会推
// ============================================================
test('准点③ 有时刻「晚上8点交水电费」：真实链路落 due_at=当天 20:00，到点进候选并发出推送', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: FIXED });
  const actor = 'punct-clock';
  subscribe(actor);
  const task = await confirmPlanTask(actor, '晚上8点提醒我交水电费', 'op-punct-clock');

  const due = at(2026, 11, 7, 20, 0); // 当天（周一）20:00
  assert.equal(dueOf('晚上8点', FIXED).precision, 'minute', '口径：有时刻 = minute 精度');
  assert.equal(Number(task.dueAt), due, '真实链路应把「晚上8点」落成 20:00 原时刻');

  assert.deepEqual(ids(duePushTargets({ actor, now: due - MIN })), [], '到点前不进候选');
  assert.deepEqual(ids(duePushTargets({ actor, now: due + 5 * MIN })), [task.id], '到点 5 分钟进候选');

  const delivery = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 201 }));
  const tick = await guardianTick({ actor, nowMs: due + 5 * MIN });
  assert.equal(tick.ok, true, JSON.stringify(tick).slice(0, 500));
  assert.deepEqual(tick.sent.map((row) => row.taskId), [task.id], '到点 5 分钟内推送发出');
  assert.equal(delivery.mock.callCount(), 1);
});

// ============================================================
// ④ 只有日期 + 已过期（昨天就到期 / 到点窗口已过）→ 到点判据不命中、不补推
// ============================================================
test('准点④ 只有日期已过期：昨天到期的任务不进到期候选；到点窗口过后不补推', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: FIXED });
  const actor = 'punct-expired';
  subscribe(actor);
  // 昨天（12-06）就到期的一条「只有日期」任务（夹具：真实确认链路建任务，再写历史 due_at 模拟旧任务）
  const task = await confirmPlanTask(actor, '明天提醒我交房租', 'op-punct-expired');
  setDue(actor, task.id, at(2026, 11, 6, 9, 0)); // 昨天 09:00：day 精度默认时刻

  assert.deepEqual(ids(duePushTargets({ actor, now: FIXED })), [], '昨天到期的任务不进到期候选（过期不补推）');

  // 主动开口闸生效时（正常防打扰状态）：本轮整轮跳过，零投递 —— 到期提醒不补、主动开口也不插队。
  markEarlierDelivery(actor, 'plan-punct-earlier', FIXED - 30 * MIN);
  const delivery = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 201 }));
  const tick = await guardianTick({ actor, nowMs: FIXED });
  assert.equal(tick.skipped, 'interval_throttle', '主动开口被 M09 间隔闸挡住：' + JSON.stringify(tick).slice(0, 400));
  assert.equal(delivery.mock.callCount(), 0, '零投递');
});

// ============================================================
// ⑤-a 已完成 / 已取消：到点也不推（isOpenTask 统一口径）
// ============================================================
test('准点⑤a 已完成/已取消：不进到期候选、零投递；同轮未闭合的到期任务照推（对照）', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: FIXED });
  const actor = 'punct-closed';
  subscribe(actor);
  const done = await confirmPlanTask(actor, '明天提醒我交电费', 'op-punct-done');
  const cancelled = await confirmPlanTask(actor, '明天提醒我取快递', 'op-punct-cancelled');
  const open = await confirmPlanTask(actor, '明天提醒我买牛奶', 'op-punct-open');
  for (const [taskId, patch] of [
    [done.id, { disposition: 'done' }],
    [cancelled.id, { status: 'cancelled' }],
  ]) {
    const updated = storeForOwner(actor).tasks.update(taskId, patch);
    assert.equal(updated.ok, true, '夹具错误：闭合任务失败');
  }
  const dueNow = FIXED - 5 * MIN;
  for (const task of [done, cancelled, open]) setDue(actor, task.id, dueNow);

  const targets = ids(duePushTargets({ actor, now: FIXED }));
  assert.deepEqual(targets, [open.id], '已完成/已取消不进候选，未闭合的照常进候选');

  const delivery = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 201 }));
  const tick = await guardianTick({ actor, nowMs: FIXED });
  assert.equal(tick.ok, true, JSON.stringify(tick).slice(0, 500));
  assert.deepEqual(tick.sent.map((row) => row.taskId), [open.id], '只推未闭合的那条：' + JSON.stringify(tick).slice(0, 500));
  assert.equal(delivery.mock.callCount(), 1);
});

// ============================================================
// ⑤-b 刚点「延后」1 小时内：到点也不推；1 小时窗口过后重新进候选（既有契约）
// ============================================================
test('准点⑤b 刚「延后」1 小时内：不进到期候选、零投递；61 分钟后重新进候选', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: FIXED });
  const actor = 'punct-snoozed';
  subscribe(actor);
  const recent = await confirmPlanTask(actor, '明天提醒我交房租', 'op-punct-snoozed-recent');
  const expired = await confirmPlanTask(actor, '明天提醒我交水费', 'op-punct-snoozed-expired');
  const dueNow = FIXED - 5 * MIN;
  for (const task of [recent, expired]) setDue(actor, task.id, dueNow);
  deferAgo(actor, recent.id, FIXED, 20 * MIN); // 20 分钟前点的延后 → snoozed
  deferAgo(actor, expired.id, FIXED, 61 * MIN); // 61 分钟前 → 窗口已过

  const targets = ids(duePushTargets({ actor, now: FIXED }));
  assert.ok(!targets.includes(recent.id), '延后 1 小时内不进到期候选');
  assert.ok(targets.includes(expired.id), '延后超过 1 小时重新进候选（窗口只压 1 小时，既有契约）');

  // 到点提醒不能被「刚延后」的条目发出：抽一条刚延后的单独验证，零传输。
  ensureSqlite().exec("UPDATE tasks SET status='done' WHERE status <> 'done'");
  const only = await confirmPlanTask(actor, '明天提醒我交房租', 'op-punct-snoozed-only');
  setDue(actor, only.id, dueNow);
  deferAgo(actor, only.id, FIXED, 20 * MIN);
  const delivery = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 201 }));
  const tick = await guardianTick({ actor, nowMs: FIXED });
  assert.equal(tick.ok, true, JSON.stringify(tick).slice(0, 500));
  assert.equal((tick.sent || []).length, 0, '刚延后的任务到点也不投递');
  assert.equal(delivery.mock.callCount(), 0, '零传输调用');
  const skip = (tick.skipped || []).find((row) => row && row.taskId === only.id);
  assert.ok(skip && skip.hold === true, '刚延后的任务在 skipped 显式可见（压着，不是静默丢）：' + JSON.stringify(tick.skipped).slice(0, 400));
});

// ============================================================
// ⑥ 边界：tick 是 5 分钟一跳、到期窗口 60 分钟 —— 准点率的分母口径
// ============================================================
test('准点⑥ 边界：dueAt 前不进到期候选；每 5 分钟一跳在窗口内命中，不会提前也不会漏', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: FIXED });
  const actor = 'punct-window';
  subscribe(actor);
  const task = await confirmPlanTask(actor, '明天提醒我交材料', 'op-punct-window');
  const due = at(2026, 11, 8, 9, 0);
  setDue(actor, task.id, due);

  // 模拟线上 5 分钟一跳：dueAt 之前每一跳都不该把它当到期提醒
  for (const offset of [-5 * MIN, -1, 0]) {
    const hit = ids(duePushTargets({ actor, now: due + offset }));
    if (offset < 0) assert.deepEqual(hit, [], 'tick 早于 dueAt（' + offset / MIN + ' 分钟）不命中');
    else assert.deepEqual(hit, [task.id], 'tick 恰好落在 dueAt 命中（窗口含左端）');
  }
  // 到点后 5/30/59 分钟（线上 tick 只会落在 0/5/…/55 分钟）都在窗口内：
  for (const offset of [5, 30, 55]) {
    assert.deepEqual(ids(duePushTargets({ actor, now: due + offset * MIN })), [task.id], '到点后 ' + offset + ' 分钟仍命中');
  }
  // 60 分钟是含端，61 分钟出窗口：
  assert.deepEqual(ids(duePushTargets({ actor, now: due + HOUR })), [task.id], '窗口右端含（+60min）');
  assert.deepEqual(ids(duePushTargets({ actor, now: due + HOUR + 1 })), [], '超过窗口（+60min+1ms）不命中');
});
