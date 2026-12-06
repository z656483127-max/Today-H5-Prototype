// push-due-reminder.test.mjs —— 链路审计（cc 2026-12-06）：用户自己要的到点提醒不被「防打扰」闸吞掉。
// 断点复现：8:00、8:30 两条提醒 → 第二条撞 M09 90 分钟间隔，到期窗口只有 60 分钟 → 永久丢失；
// 当日已推满 5 条 / 被打断 ≥2 次时，用户明确要的提醒也一并被拦。修复：防打扰闸只管主动开口。
// P1-b（DSH 任务①）：任务页刚点「延后」的 1 小时内（taskSalience phase='snoozed'）到点也不推；
// 1 小时窗口过后重新进到期候选（是否投递仍由既有处置刹车 user_deferred 判定，本任务不改该语义）。
// 隔离数据目录（mkdtemp）、不联网（fetch 替身）、不启服务。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createECDH } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'push-due-reminder-'));
Object.assign(process.env, {
  STORE_BACKEND: 'sqlite',
  STORE_DATA_DIR: dir,
  LEGACY_STORE_DIR: path.join(dir, 'legacy'),
  P5_STORE_PATH: path.join(dir, 'p5.sqlite'),
  TOMORROW_AUTHN_DB: path.join(dir, 'authn.sqlite'),
  TOMORROW_AUTHN_ENABLED: '1',
  TOMORROW_AUTHN_ALLOW_HTTP_LOOPBACK: '1',
  TOMORROW_MEMORY_PATH: path.join(dir, 'memory.json'),
  TOMORROW_SUPPRESSION_PATH: path.join(dir, 'suppression.json'),
  TOMORROW_STATE_PATH: path.join(dir, 'tomorrow-state.json'),
  TOMORROW_SCENE_PATH: path.join(dir, 'scene.json'),
  TOMORROW_CALENDAR_PATH: path.join(dir, 'calendar.json'),
  PUSH_SUBSCRIPTIONS_PATH: path.join(dir, 'push-subscriptions.json'),
  PUSH_VAPID_PRIVATE: Buffer.alloc(32, 7).toString('base64url'),
  P5_SESSION_SECRET: 'push-due-reminder-secret',
  SCHEDULER_ENABLED: '0',
  TOMORROW_CANDIDATE_PIPELINE_ENABLED: '0',
  TOMORROW_PLANNER_MODE: 'rule',
});
delete process.env.TOMORROW_DEMO_ACTOR;
fs.mkdirSync(path.join(dir, 'legacy'), { recursive: true });
// store/sqlite 的迁移/夹具目录按 process.cwd() 解析：本文件要求从仓库根执行。
if (process.cwd() !== ROOT) process.chdir(ROOT);

// Next 路由的 next/server 与 '@/...' 解析（真实处理器，不 mock 业务模块）。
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

const { guardianTick, notificationBody, duePushTargets, isSnoozedTask } = await import('./pushGuardian.js');
const { claimGuardianDelivery, settleGuardianDelivery } = await import('./guardianQuota.js');
const { createPushService, deriveVapidPublic } = await import('./pushService.js');
const { storeForOwner } = await import('./authn/ownerStore.js');
const { ensureSqlite } = await import('../store/sqlite.js');

after(() => {
  try { globalThis.__todaySqlite?.close?.(); } catch { /* ignore */ }
  delete globalThis.__todaySqlite;
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
});

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const at = (hour, minute = 0) => new Date(2026, 0, 8, hour, minute).getTime();
const VAPID = {
  subject: 'mailto:admin@example.com',
  publicKey: deriveVapidPublic(process.env.PUSH_VAPID_PRIVATE),
  privateKey: process.env.PUSH_VAPID_PRIVATE,
};

function subscribe(actor, tag = actor) {
  const key = createECDH('prime256v1');
  key.generateKeys();
  const saved = createPushService({ env: process.env }).upsertSubscription({
    actor,
    subscription: {
      endpoint: 'https://push.example/' + tag,
      keys: { p256dh: key.getPublicKey('base64url'), auth: Buffer.alloc(16, 5).toString('base64url') },
    },
  });
  assert.equal(saved.ok, true, '夹具错误：订阅失败 ' + tag);
  return 'https://push.example/' + tag;
}

// 直造任务（绕过计划确认链路）：result 由 store API 无写入口，夹具按公开列直接补 result_json。
function createPlan(actor, { id, name = id, status = 'queued', withResult = false }) {
  const store = storeForOwner(actor);
  const created = store.tasks.create({
    id, name, description: 'judgment-fix 夹具任务', status, taskType: 'plan',
    labels: ['judgment-fix'], createdAt: new Date(2026, 0, 1, 8).toISOString(),
  });
  assert.equal(created.ok, true, '夹具错误：建任务失败 ' + id);
  if (withResult) {
    ensureSqlite().prepare('UPDATE tasks SET result_json=? WHERE id=?')
      .run(JSON.stringify({ title: name, runId: 'jf-fixture-run', sourceText: 'fixture' }), id);
  }
  return id;
}
function setDue(actor, taskId, dueAt) {
  const updated = storeForOwner(actor).tasks.update(taskId, { dueAt });
  assert.equal(updated.ok, true, '夹具错误：写 dueAt 失败 ' + taskId);
}
// DSH 任务①（2026-12-06）：任务页「延后」= POST tasks/:id {action:'defer'} → disposition='deferred'，
// store.update 会刷新 updated_at；这里把 updated_at 回拨到「N 分钟前点的延后」，复现 1 小时 snooze 窗口。
// 只走真实处置写路径 + 公开列，不伪造 phase（phase 由 taskSalience 从 disposition/updatedAt 派生）。
function deferAgo(actor, taskId, nowMs, agoMs) {
  const updated = storeForOwner(actor).tasks.update(taskId, { disposition: 'deferred' });
  assert.equal(updated.ok, true, '夹具错误：延后失败 ' + taskId);
  ensureSqlite().prepare('UPDATE tasks SET updated_at=? WHERE id=?')
    .run(new Date(nowMs - agoMs).toISOString(), taskId);
  return storeForOwner(actor).tasks.get(taskId);
}

// 夹具：在 when 时刻记一条已送达（真实配额表 + deliveredToday），模拟"刚推过一条"
function markSent(actor, taskId, when) {
  const c = claimGuardianDelivery({ actor, taskId, nowMs: when, dailyCap: 99, minIntervalMs: 0 });
  assert.equal(c.held, null, '夹具错误：预占失败 ' + JSON.stringify(c));
  settleGuardianDelivery({ actor, taskId, nowMs: when, outcome: 'sent' });
}

test('到点提醒：30 分钟前刚推过一条（M09 间隔闸命中）→ 到期提醒照发，闸只记为 proactiveGated', async (t) => {
  const actor = 'due-itv';
  const nowMs = at(8, 30);
  subscribe(actor);
  markSent(actor, 'plan-earlier', at(8, 0));
  const id = createPlan(actor, { id: 'plan-due-itv', name: '交房租', status: 'succeeded', withResult: true });
  setDue(actor, id, nowMs - 2 * MIN);
  const delivery = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 201 }));
  const r = await guardianTick({ actor, nowMs });
  assert.equal(r.ok, true, JSON.stringify(r).slice(0, 400));
  assert.deepEqual(r.sent.map((s) => s.taskId), [id], JSON.stringify(r).slice(0, 400));
  assert.equal(r.proactiveGated, 'interval_throttle');
  assert.equal(delivery.mock.callCount(), 1);
});

test('到点提醒：当日已推满 5 条（G8）→ 到期提醒照发；同轮非到期候选仍被拦', async (t) => {
  const actor = 'due-cap';
  const nowMs = at(20);
  subscribe(actor);
  for (let i = 0; i < 5; i += 1) markSent(actor, 'plan-cap-' + i, at(9 + i));
  const id = createPlan(actor, { id: 'plan-due-cap', name: '吃药', status: 'succeeded', withResult: true });
  setDue(actor, id, nowMs - MIN);
  createPlan(actor, { id: 'plan-not-due', name: '随便看看', status: 'succeeded', withResult: true });
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 201 }));
  const r = await guardianTick({ actor, nowMs });
  assert.equal(r.ok, true, JSON.stringify(r).slice(0, 400));
  assert.deepEqual(r.sent.map((s) => s.taskId), [id]);
  assert.equal(r.proactiveGated, 'daily_cap');
});

test('契约不变：闸命中且本轮没有到期提醒 → 照旧整轮跳过', async (t) => {
  const actor = 'due-none';
  const nowMs = at(8, 30);
  subscribe(actor);
  markSent(actor, 'plan-earlier2', at(8, 0));
  createPlan(actor, { id: 'plan-plain', name: '读书', status: 'succeeded', withResult: true });
  const delivery = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 201 }));
  const r = await guardianTick({ actor, nowMs });
  assert.equal(r.skipped, 'interval_throttle');
  assert.equal(delivery.mock.callCount(), 0);
});

test('到点提醒：已完成的任务不再提醒（豁免不越过用户处置）', async (t) => {
  const actor = 'due-done';
  const nowMs = at(8, 30);
  subscribe(actor);
  const id = createPlan(actor, { id: 'plan-due-done', name: '交电费', status: 'succeeded', withResult: true });
  setDue(actor, id, nowMs - MIN);
  storeForOwner(actor).tasks.update(id, { disposition: 'done' });
  const delivery = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 201 }));
  const r = await guardianTick({ actor, nowMs });
  assert.equal(r.ok, true);
  assert.equal((r.sent || []).length, 0);
  assert.equal(delivery.mock.callCount(), 0);
});

test('通知正文：给任务名，不给内部 ID', () => {
  assert.equal(notificationBody({ id: 'plan-5bee46603b8254f0', name: '交水电费' }, true), '到点了：交水电费');
  assert.equal(notificationBody({ id: 'plan-x', name: '读书' }, false), '想提醒你一下：读书');
  assert.doesNotMatch(notificationBody({ id: 'plan-5bee46603b8254f0' }, true), /plan-/);
});

// ============ P1-b：刚点过「延后」的 1 小时内到点也不推（DSH 任务①） ============

test('P1-b isSnoozedTask：延后窗口 1 小时（59:59 仍压着 / 60:00 放行）；非延后不误伤', () => {
  const now = at(8, 30);
  const base = { id: 'plan-snooze-unit', name: '交房租', status: 'succeeded', taskType: 'plan', disposition: 'deferred' };
  const ago = (ms) => new Date(now - ms).toISOString();
  assert.equal(isSnoozedTask({ ...base, updatedAt: ago(20 * MIN) }, now), true, '20 分钟前点的延后 → 压着');
  assert.equal(isSnoozedTask({ ...base, updatedAt: ago(HOUR - 1000) }, now), true, '59 分 59 秒 → 仍在窗口内');
  assert.equal(isSnoozedTask({ ...base, updatedAt: ago(HOUR) }, now), false, '恰好 1 小时 = 窗口结束（放行）');
  assert.equal(isSnoozedTask({ ...base, updatedAt: ago(3 * HOUR) }, now), false, '超过 1 小时 → 放行');
  assert.equal(isSnoozedTask({ ...base, disposition: 'pending', updatedAt: ago(MIN) }, now), false, '没点过延后不误伤');
  assert.equal(isSnoozedTask({ ...base, disposition: 'deferred' }, now), false, '没有更新时间可判 → 不乱压');
  assert.equal(isSnoozedTask(null, now), false);
});

test('P1-b 任务页刚点「延后」（1 小时内）：到点提醒不进候选、零投递', async (t) => {
  const actor = 'due-snoozed';
  const nowMs = at(8, 30);
  subscribe(actor);
  const id = createPlan(actor, { id: 'plan-due-snoozed', name: '交房租', status: 'succeeded', withResult: true });
  setDue(actor, id, nowMs - 2 * MIN);
  deferAgo(actor, id, nowMs, 20 * MIN);
  assert.deepEqual(duePushTargets({ actor, now: nowMs }), [], '刚点过延后的任务不进到期候选（旧代码会进）');
  const delivery = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 201 }));
  const r = await guardianTick({ actor, nowMs });
  assert.equal(r.ok, true, JSON.stringify(r).slice(0, 400));
  assert.equal((r.sent || []).length, 0, '点了延后，到点也不投递');
  assert.equal(delivery.mock.callCount(), 0, '不产生任何传输调用');
  const skip = (r.skipped || []).find((entry) => entry && entry.taskId === id);
  assert.ok(skip, '刚延后的任务在 skipped 显式可见：' + JSON.stringify(r.skipped).slice(0, 400));
  assert.equal(skip.hold, true, '压着的原因显式（可查，不是静默丢）');
});

test('P1-b 延后超过 1 小时：重新进到期候选（窗口只压 1 小时；投递仍按既有处置刹车）', async (t) => {
  const actor = 'due-snoozed-expired';
  const nowMs = at(9);
  subscribe(actor);
  const ids = {};
  for (const [key, agoMs] of [['recent', 20 * MIN], ['expired', 61 * MIN], ['boundary', HOUR]]) {
    ids[key] = createPlan(actor, { id: 'plan-snoozed-' + key, name: '交房租', status: 'succeeded', withResult: true });
    setDue(actor, ids[key], nowMs - 2 * MIN);
    deferAgo(actor, ids[key], nowMs, agoMs);
  }
  const targets = duePushTargets({ actor, now: nowMs }).map((row) => row.taskId);
  assert.ok(!targets.includes(ids.recent), '20 分钟前延后 → 仍压着');
  assert.ok(targets.includes(ids.expired), '超过 1 小时 → 重新进到期候选');
  assert.ok(targets.includes(ids.boundary), '恰好 1 小时 → 窗口结束，进候选');
  const delivery = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 201 }));
  const r = await guardianTick({ actor, nowMs });
  assert.equal(r.ok, true, JSON.stringify(r).slice(0, 400));
  // 交付语义不在本任务改动范围：disposition='deferred' 仍由既有 user_deferred 刹车压着（既有契约，routes-domain 同口径）。
  assert.equal((r.sent || []).length, 0, '既有处置刹车仍压着：本任务只改到期候选判据，不放宽发送');
  assert.equal(delivery.mock.callCount(), 0);
  for (const key of ['expired', 'boundary']) {
    const skip = (r.skipped || []).find((entry) => entry && entry.taskId === ids[key]);
    assert.equal(skip?.hold, true, key + ' 在 skipped 显式可见');
    assert.equal(skip.code, 'user_deferred', key + ' 由既有 user_deferred 刹车压着（不是新判据静默吞）');
  }
});
