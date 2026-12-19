// notification-lifecycle.test.mjs —— task-126（audit-114 P1-3/4/6）真实 store/应用/路由回归：
//   A. 通知生命周期：日程删除/改期、任务改期/完成/删除、例程停用/删除后旧到点通知软作废（保留历史），
//      改期旧 fireAt 失效、新 fireAt 正常新增；不残留、不重复、未读计数正确。
//   B. 深链：views/inbox 真实路由保留 refId/occurrenceStart/安全 meta；跨午夜按 occurrenceStart 定位正确日期；
//      task_due 输出 taskId/actionRoute。铃铛/推送前端接线由 notifications-ui.test.mjs 与静态断言覆盖。
//   C. 无订阅站内到点：runWorkDeliveryTick 的 owner 枚举不依赖 push 订阅表（无订阅/退订/无订阅 owner 页面关闭仍生成），
//      保留 180min 补收；owner 隔离；预算游标轮转。
//   D. 偏好：pushRemind 统一 reminder/routine/task_due 的系统推送分类；关 pushRemind/总开关不推系统推送但站内通知仍在；
//      订阅者才推；guardianTick 按 pushNow/pushRemind 分流。pushBrief：仅验证分类映射与 deliver 既有门（本批无早报发送器）。
// 隔离：临时目录/真实 SQLite；不启服务、不联网（自定义 push provider 替身只收内存调用）；不读 .env。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import { createECDH } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notification-lifecycle-'));
fs.mkdirSync(path.join(dir, 'legacy'), { recursive: true });
Object.assign(process.env, {
  STORE_BACKEND: 'sqlite',
  STORE_DATA_DIR: dir,
  LEGACY_STORE_DIR: path.join(dir, 'legacy'),
  P5_STORE_PATH: path.join(dir, 'p5.sqlite'),
  TOMORROW_SQLITE_PATH: path.join(dir, 'tomorrow.sqlite'),
  TOMORROW_AUTHN_ENABLED: '1',
  TOMORROW_AUTHN_DB: path.join(dir, 'authn.sqlite'),
  TOMORROW_AUTHN_ORIGIN: 'http://127.0.0.1:3912',
  TOMORROW_AUTHN_ALLOW_HTTP_LOOPBACK: '1',
  TOMORROW_WORK_NOTIFICATIONS_PATH: path.join(dir, 'work-notifications.json'),
  TOMORROW_ROUTINES_PATH: path.join(dir, 'routines.json'),
  TOMORROW_MEMORY_PATH: path.join(dir, 'memory.json'),
  TOMORROW_SUPPRESSION_PATH: path.join(dir, 'suppression.json'),
  TOMORROW_STATE_PATH: path.join(dir, 'tomorrow-state.json'),
  TOMORROW_SCENE_PATH: path.join(dir, 'scene.json'),
  TOMORROW_CALENDAR_PATH: path.join(dir, 'calendar.json'),
  PUSH_SUBSCRIPTIONS_PATH: path.join(dir, 'push-subscriptions.json'),
  PUSH_VAPID_PRIVATE: Buffer.alloc(32, 7).toString('base64url'),
  PUSH_JUDGE_DRYRUN: '0',
  TOMORROW_CANDIDATE_PIPELINE_ENABLED: '0',
  TOMORROW_PLANNER_MODE: 'rule',
  SCHEDULER_ENABLED: '0',
  REAL_MODEL_ENABLED: '0',
  P5_SESSION_SECRET: 'notification-lifecycle-secret',
});
for (const key of ['TOMORROW_DEMO_ACTOR', 'TOMORROW_DEMO_SESSION', 'PUSH_JUDGE_DRYRUN_DIR', 'PUSH_VAPID_PUBLIC', 'PUSH_PROVIDER', 'DASHSCOPE_API_KEY', 'DEEPSEEK_API_KEY']) delete process.env[key];
if (process.cwd() !== ROOT) process.chdir(ROOT);

if (typeof module.registerHooks === 'function') {
  module.registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === 'next/server') return { url: pathToFileURL(path.join(ROOT, 'node_modules', 'next', 'server.js')).href, shortCircuit: true };
      if (specifier.startsWith('@/')) {
        const base = path.join(ROOT, specifier.slice(2));
        for (const cand of [base + '.js', path.join(base, 'index.js')]) if (fs.existsSync(cand)) return { url: pathToFileURL(cand).href, shortCircuit: true };
        return { url: pathToFileURL(base).href, shortCircuit: true };
      }
      return nextResolve(specifier, context);
    },
  });
}

const schedule = await import('./application/scheduleEvents.js');
const tasksApp = await import('./application/tasks.js');
const routines = await import('./routines/service.js');
const workDelivery = await import('./application/workDelivery.js');
const notificationStore = await import('./workDeliveryStore.js');
const views = await import('./application/uiViews.js');
const authn = await import('./authn/index.js');
const ownerStore = await import('./authn/ownerStore.js');
const pushService = await import('./pushService.js');
const pushGuardian = await import('./pushGuardian.js');
const { ensureSqlite } = await import('../store/sqlite.js');
const notificationsRoute = await import('../../app/api/tomorrow/notifications/route.js');
const inboxRoute = await import('../../app/api/tomorrow/views/inbox/route.js');

after(() => {
  try { globalThis.__todaySqlite?.close?.(); } catch { /* ignore */ }
  delete globalThis.__todaySqlite;
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
});

const MIN = 60 * 1000;
const readInbox = (actor, nowMs) => views.readInboxView(actor, { nowMs });
const active = (actor) => notificationStore.listNotifications(actor, { limit: 200, env: process.env });
const withHistory = (actor) => notificationStore.listNotifications(actor, { limit: 200, env: process.env, includeRevoked: true });

async function account(tag) {
  const password = 'notification-lifecycle-pass';
  const created = await authn.provisionAccount({ username: 'nl-' + tag, password });
  assert.equal(created.ok, true, 'provision ' + tag + ': ' + JSON.stringify(created));
  const login = await authn.loginAccount({ username: 'nl-' + tag, password });
  assert.equal(login.ok, true, 'login ' + tag);
  return { actor: created.ownerId, token: login.token };
}
function routeGet(handler, url, token) {
  return handler.GET(new Request('http://127.0.0.1:3912' + url, { method: 'GET', headers: { cookie: 'tomorrow_session=' + token } }));
}
function dueTask(actor, id, dueAt, name) {
  const s = ownerStore.storeForOwner(actor);
  const created = s.tasks.create({ id, name: name || id, description: 'notification-lifecycle', status: 'queued', taskType: 'plan', createdAt: new Date(dueAt - 2 * 3600e3).toISOString() });
  assert.equal(created.ok, true, 'create task ' + id + ': ' + JSON.stringify(created).slice(0, 200));
  const updated = s.tasks.update(id, { dueAt });
  assert.equal(updated.ok, true, 'set dueAt ' + id + ': ' + JSON.stringify(updated).slice(0, 200));
  return s.tasks.get(id);
}
// guardianTick 复验要求 plan 任务有 result_json（与真实已产出草案/任务的推送候选一致）；这里用公开列直写夹具。
function guardianDueTask(actor, id, dueAt, name) {
  const s = ownerStore.storeForOwner(actor);
  const created = s.tasks.create({ id, name, description: 'notification-lifecycle guardian fixture', status: 'succeeded', taskType: 'plan', createdAt: new Date(dueAt - 2 * 3600e3).toISOString() });
  assert.equal(created.ok, true, 'create guardian task ' + id + ': ' + JSON.stringify(created).slice(0, 200));
  assert.equal(s.tasks.update(id, { dueAt }).ok, true);
  ensureSqlite().prepare('UPDATE tasks SET result_json=? WHERE id=?').run(JSON.stringify({ title: name, runId: 'nl-run-' + id, sourceText: name }), id);
  return s.tasks.get(id);
}
function subscribe(actor) {
  const key = createECDH('prime256v1');
  key.generateKeys();
  const saved = pushService.createPushService({ env: process.env }).upsertSubscription({
    actor,
    subscription: {
      endpoint: 'https://push.example/' + encodeURIComponent(actor),
      keys: { p256dh: key.getPublicKey('base64url'), auth: Buffer.alloc(16, 5).toString('base64url') },
    },
  });
  assert.equal(saved.ok, true, 'subscribe ' + actor + ': ' + JSON.stringify(saved));
}
function setConsent(actor, flags) {
  const r = pushService.createPushService({ env: process.env }).setConsent(actor, { enabled: true, pushNow: true, pushBrief: true, pushRemind: true, ...flags });
  assert.equal(r.ok, true, 'setConsent ' + actor + ': ' + JSON.stringify(r));
}
const NOTIF_FILE = path.join(dir, 'work-notifications.json');
const NOTIF_CODES = notificationStore.WORK_NOTIFICATIONS_ERROR_CODES;
// 自定义 provider 内存替身：记录 deliver 实际调用（category/target/actor），不联网、不写订阅存储。
// 注意 resolvePushProvider 会把 PUSH_PROVIDER 小写化查找：name 必须全小写。
function installSpyProvider(name) {
  const calls = [];
  pushService.registerPushProvider(name, { async send(request) { calls.push(request); return { ok: true, sent: 1, removed: 0 }; } });
  process.env.PUSH_PROVIDER = name;
  return calls;
}

// ── A1. 日程提醒：删除 → 未读移除/历史保留；改期 → 旧 fireAt 失效、新 fireAt 新增（不重复） ─────────
test('A1 日程删除/改期：旧到点通知软作废（保留历史）、未读清零；改期后仅新 fireAt 有效且不重复', async () => {
  const owner = await account('event');
  const actor = owner.actor;
  const NOW = Date.parse('2026-12-20T10:00:00.000Z');

  // 1) 删除：start=NOW+10m, reminders=[15] → fireAt=NOW-5m（已到点）
  const delEv = schedule.createEventFor(actor, { title: '复诊', start: new Date(NOW + 10 * MIN).toISOString(), reminders: [15] });
  assert.equal(delEv.status, 201, JSON.stringify(delEv).slice(0, 300));
  const ev1 = delEv.body.event;
  const c1 = workDelivery.collectDueDeliveries(actor, { nowMs: NOW, env: process.env });
  assert.equal(c1.ok, true, JSON.stringify(c1));
  assert.equal(c1.added, 1, '到点生成 1 条 reminder');
  let list = active(actor);
  assert.equal(list.total, 1);
  assert.equal(list.unread, 1);
  const n1 = list.items[0];
  assert.equal(n1.kind, 'reminder');
  assert.equal(n1.refId, ev1.id);
  assert.equal(n1.fireAt, new Date(NOW - 5 * MIN).toISOString());
  assert.equal(n1.meta.occurrenceStart, new Date(NOW + 10 * MIN).toISOString());

  const del = schedule.deleteEventFor(actor, ev1.id, { expectedVersion: 1 });
  assert.equal(del.status, 200, JSON.stringify(del).slice(0, 300));
  const c2 = workDelivery.collectDueDeliveries(actor, { nowMs: NOW, env: process.env });
  assert.equal(c2.ok, true, JSON.stringify(c2));
  assert.equal(c2.added, 0);
  assert.equal(c2.revoked, 1, '删除后旧通知被软作废');
  list = active(actor);
  assert.equal(list.total, 0, '有效未读/列表不再含已删日程通知');
  assert.equal(list.unread, 0);
  assert.deepEqual(list.items, []);
  const history = withHistory(actor);
  assert.equal(history.total, 1, '历史保留在存储中');
  assert.equal(history.items[0].id, n1.id);
  assert.equal(history.items[0].revokedReason, 'event_deleted');
  assert.equal(typeof history.items[0].revokedAt, 'string');
  assert.equal(history.unread, 0, '作废记录不计未读');

  // 2) 改期：旧 fireAt 通知失效；新 fireAt 正常生成；只保留 1 条有效；不重复
  const ev2r = schedule.createEventFor(actor, { title: '复诊改期', start: new Date(NOW + 40 * MIN).toISOString(), reminders: [15] });
  assert.equal(ev2r.status, 201);
  const ev2 = ev2r.body.event;
  const oldFireAt = new Date(NOW + 25 * MIN).toISOString();
  const t1 = NOW + 30 * MIN;
  const c3 = workDelivery.collectDueDeliveries(actor, { nowMs: t1, env: process.env });
  assert.equal(c3.ok, true, JSON.stringify(c3));
  assert.equal(c3.added, 1);
  const oldNotice = active(actor).items.find((x) => x.refId === ev2.id);
  assert.equal(oldNotice.fireAt, oldFireAt);

  const upd = schedule.updateEventFor(actor, ev2.id, { start: new Date(NOW + 90 * MIN).toISOString(), expectedVersion: 1 });
  assert.equal(upd.status, 200, JSON.stringify(upd).slice(0, 300));
  assert.equal(upd.body.event.start, new Date(NOW + 90 * MIN).toISOString());
  const newFireAt = new Date(NOW + 75 * MIN).toISOString();
  const t2 = NOW + 80 * MIN;
  const c4 = workDelivery.collectDueDeliveries(actor, { nowMs: t2, env: process.env });
  assert.equal(c4.ok, true, JSON.stringify(c4));
  assert.equal(c4.added, 1, '新 fireAt 正常生成一条');
  assert.equal(c4.revoked, 1, '改期前旧 fireAt 通知作废');
  const activeForEv2 = active(actor).items.filter((x) => x.refId === ev2.id);
  assert.equal(activeForEv2.length, 1, '同一事件只保留新 fireAt 一条有效通知');
  assert.equal(activeForEv2[0].fireAt, newFireAt);
  assert.notEqual(activeForEv2[0].id, oldNotice.id);
  assert.equal(activeForEv2[0].meta.occurrenceStart, new Date(NOW + 90 * MIN).toISOString());
  const ev2History = withHistory(actor).items.filter((x) => x.refId === ev2.id);
  assert.equal(ev2History.length, 2, '新旧两条都在历史里');
  assert.equal(ev2History.find((x) => x.id === oldNotice.id).revokedReason, 'event_rescheduled');
  assert.equal(ev2History.find((x) => x.id !== oldNotice.id).revokedAt || null, null);

  // 3) 再收一次：幂等（不重复新增、不重复作废）
  const c5 = workDelivery.collectDueDeliveries(actor, { nowMs: t2 + 30 * 1000, env: process.env });
  assert.equal(c5.ok, true);
  assert.equal(c5.added, 0);
  assert.equal(c5.revoked, 0);
  assert.equal(active(actor).items.filter((x) => x.refId === ev2.id).length, 1);

  // 4) inbox 读口与列表同源：只返回有效通知
  const inbox = readInbox(actor, t2);
  assert.equal(inbox.status, 200);
  assert.equal(inbox.body.items.some((x) => x.refId === ev2.id), true);
  assert.equal(inbox.body.items.some((x) => x.refId === ev1.id), false, '已删除日程通知不出现在 inbox');
});

// ── A2. 任务到期：改期/完成/删除 → 旧 task_due 收敛；站内记录同源 ───────────────────────────────
test('A2 任务改期/完成/删除：旧 task_due 通知失效（历史保留），改期新 dueAt 正常生成，不残留', async () => {
  const owner = await account('task');
  const actor = owner.actor;
  const NOW = Date.parse('2026-12-21T10:00:00.000Z');
  const taskId = 'task-nl-due-1';
  dueTask(actor, taskId, NOW, '交房租');

  // 到点窗口内生成 task_due
  const c1 = workDelivery.collectDueDeliveries(actor, { nowMs: NOW + 2 * MIN, env: process.env });
  assert.equal(c1.ok, true, JSON.stringify(c1));
  const notice1 = active(actor).items.find((x) => x.kind === 'task_due' && x.refId === taskId);
  assert.ok(notice1, '到点生成 task_due');
  assert.equal(notice1.fireAt, new Date(NOW).toISOString());
  assert.equal(c1.added, 1);

  // 改期到 +30m；旧 fireAt 作废、新 fireAt 生成
  const before = ownerStore.storeForOwner(actor).tasks.get(taskId);
  const resched = tasksApp.changeTaskDueAt(actor, taskId, { dueAt: NOW + 30 * MIN, expectedVersion: before.version || 1 });
  assert.equal(resched.status, 200, JSON.stringify(resched).slice(0, 300));
  const c2 = workDelivery.collectDueDeliveries(actor, { nowMs: NOW + 32 * MIN, env: process.env });
  assert.equal(c2.ok, true, JSON.stringify(c2));
  assert.equal(c2.added, 1, '改期后的 dueAt 到点生成新通知');
  assert.equal(c2.revoked, 1, '改期前旧 dueAt 通知作废');
  let mine = active(actor).items.filter((x) => x.kind === 'task_due' && x.refId === taskId);
  assert.equal(mine.length, 1);
  assert.equal(mine[0].fireAt, new Date(NOW + 30 * MIN).toISOString());
  assert.notEqual(mine[0].id, notice1.id);
  const noticeAfterReschedule = mine[0];
  assert.equal(withHistory(actor).items.find((x) => x.id === notice1.id).revokedReason, 'task_rescheduled');

  // 完成任务 → 旧未读 task_due 作废（不再残留）
  const done = await tasksApp.changeTaskDisposition(actor, taskId, 'complete');
  assert.equal(done.status, 200, JSON.stringify(done).slice(0, 300));
  const c3 = workDelivery.collectDueDeliveries(actor, { nowMs: NOW + 33 * MIN, env: process.env });
  assert.equal(c3.ok, true, JSON.stringify(c3));
  assert.equal(c3.added, 0);
  assert.equal(c3.revoked, 1);
  mine = active(actor).items.filter((x) => x.kind === 'task_due' && x.refId === taskId);
  assert.deepEqual(mine, [], '任务完成后旧 task_due 从有效列表移除');
  assert.equal(withHistory(actor).items.find((x) => x.id === noticeAfterReschedule.id).revokedReason, 'task_closed');

  // 删除任务 → 旧未读 task_due 作废
  const taskId2 = 'task-nl-due-2';
  dueTask(actor, taskId2, NOW + 60 * MIN, '交水电费');
  const c4 = workDelivery.collectDueDeliveries(actor, { nowMs: NOW + 62 * MIN, env: process.env });
  assert.equal(c4.ok, true, JSON.stringify(c4));
  const notice2 = active(actor).items.find((x) => x.kind === 'task_due' && x.refId === taskId2);
  assert.ok(notice2, '第二条任务到点生成');
  const del = tasksApp.deleteTask(actor, taskId2);
  assert.equal(del.status, 200);
  const c5 = workDelivery.collectDueDeliveries(actor, { nowMs: NOW + 63 * MIN, env: process.env });
  assert.equal(c5.ok, true, JSON.stringify(c5));
  assert.equal(c5.revoked, 1, '删除任务后旧 task_due 作废');
  assert.deepEqual(active(actor).items.filter((x) => x.refId === taskId2), []);
  assert.equal(withHistory(actor).items.find((x) => x.id === notice2.id).revokedReason, 'task_deleted');
  const inbox = readInbox(actor, NOW + 63 * MIN);
  assert.equal(inbox.body.items.some((x) => x.kind === 'task_due'), false, 'inbox 不再展示已完成/已删除任务的旧提醒');
});

// ── A3. 例程：到点通知 → 停用/删除后旧通知作废（历史保留） ─────────────────────────────────────
test('A3 例程停用/删除：旧 routine 通知作废且不再重新激活；历史保留', async () => {
  const actor = 'nl-routine-owner';
  const created1 = routines.createRoutine(actor, { title: '晨会提醒', schedule: { type: 'daily', at: '09:00' }, action: { type: 'message', text: '晨会提醒' } });
  assert.equal(created1.status, 200);
  const r1 = created1.body.routine;
  const runAt1 = Date.parse(r1.nextRunAt);
  const tick1 = routines.tickRoutines({ actor, now: runAt1 + 30 * 1000 });
  assert.equal(tick1.status, 200);
  assert.equal(tick1.body.totals.executed, 1);
  const c1 = workDelivery.collectDueDeliveries(actor, { nowMs: runAt1 + 60 * 1000, env: process.env });
  assert.equal(c1.ok, true, JSON.stringify(c1));
  let mine = active(actor).items.filter((x) => x.kind === 'routine' && x.refId === r1.id);
  assert.equal(mine.length, 1, '例程到点生成 1 条通知');
  assert.equal(mine[0].text, '晨会提醒');
  const notice1 = mine[0];

  // 停用 → 旧通知作废；再收不会重新激活/新增
  const disabled = routines.updateRoutine(actor, r1.id, { enabled: false });
  assert.equal(disabled.status, 200, JSON.stringify(disabled).slice(0, 300));
  const c2 = workDelivery.collectDueDeliveries(actor, { nowMs: runAt1 + 90 * 1000, env: process.env });
  assert.equal(c2.ok, true, JSON.stringify(c2));
  assert.equal(c2.added, 0, '停用后不再生成/重新激活旧 run 通知');
  assert.equal(c2.revoked, 1);
  assert.deepEqual(active(actor).items.filter((x) => x.kind === 'routine'), []);
  assert.equal(withHistory(actor).items.find((x) => x.id === notice1.id).revokedReason, 'routine_disabled');
  const c2b = workDelivery.collectDueDeliveries(actor, { nowMs: runAt1 + 120 * 1000, env: process.env });
  assert.equal(c2b.added, 0);
  assert.equal(c2b.revoked, 0);

  // 删除另一条例程 → 旧通知作废
  const created2 = routines.createRoutine(actor, { title: '晚间提醒', schedule: { type: 'daily', at: '21:00' }, action: { type: 'message', text: '晚间提醒' } });
  assert.equal(created2.status, 200);
  const r2 = created2.body.routine;
  const runAt2 = Date.parse(r2.nextRunAt);
  assert.equal(routines.tickRoutines({ actor, now: runAt2 + 30 * 1000 }).body.totals.executed, 1);
  const c3 = workDelivery.collectDueDeliveries(actor, { nowMs: runAt2 + 60 * 1000, env: process.env });
  assert.equal(c3.ok, true, JSON.stringify(c3));
  const notice2 = active(actor).items.find((x) => x.kind === 'routine' && x.refId === r2.id);
  assert.ok(notice2);
  const removed = routines.deleteRoutine(actor, r2.id);
  assert.equal(removed.status, 200);
  const c4 = workDelivery.collectDueDeliveries(actor, { nowMs: runAt2 + 90 * 1000, env: process.env });
  assert.equal(c4.ok, true, JSON.stringify(c4));
  assert.equal(c4.revoked, 1);
  assert.deepEqual(active(actor).items.filter((x) => x.kind === 'routine'), []);
  assert.equal(withHistory(actor).items.find((x) => x.id === notice2.id).revokedReason, 'routine_deleted');
});

// ── A4. 重复日程：每次发生各自有效（旧发生不会被后一次误作废）；改提醒设置 → reminder_changed 作废 ─────────
// ── A3b. 一次性例程：跑完被系统自动停用 ≠ 用户手动停用（交接 20261218 §2.1） ─────────────────────
test('A3b 一次性例程成功执行后自动停用：到点通知照常生成且后续收集不作废；执行前手动停用的一次性例程不生成', async () => {
  const actor = 'nl-once-owner';
  const day = new Date(Date.now() + 8 * 3600e3 + 2 * 86400e3).toISOString().slice(0, 10); // 后天（北京时间）
  const created = routines.createRoutine(actor, { title: '交材料', schedule: { type: 'once', at: '10:00', date: day }, action: { type: 'message', text: '记得交材料' } });
  assert.equal(created.status, 200, JSON.stringify(created).slice(0, 300));
  const r = created.body.routine;
  const runAt = Date.parse(r.nextRunAt);
  const tick = routines.tickRoutines({ actor, now: runAt + 30 * 1000 });
  assert.equal(tick.body.totals.executed, 1);
  const after = routines.listRoutines(actor).body.items.find((x) => x.id === r.id);
  assert.equal(after.enabled, false, '一次性例程跑完自动停用（既有行为不变）');
  assert.equal(after.lastRun.ok, true);
  const c1 = workDelivery.collectDueDeliveries(actor, { nowMs: runAt + 60 * 1000, env: process.env });
  assert.equal(c1.ok, true, JSON.stringify(c1));
  const mine = active(actor).items.filter((x) => x.kind === 'routine' && x.refId === r.id);
  assert.equal(mine.length, 1, '一次性例程成功执行后应生成 1 条到点通知');
  const c2 = workDelivery.collectDueDeliveries(actor, { nowMs: runAt + 120 * 1000, env: process.env });
  assert.equal(c2.revoked, 0, '后续收集不得把它当「例程已停用」作废');
  assert.equal(active(actor).items.filter((x) => x.kind === 'routine' && x.refId === r.id).length, 1);

  // 执行前就被手动停用的一次性例程：没有成功执行记录 → 不生成通知
  const created2 = routines.createRoutine(actor, { title: '取快递', schedule: { type: 'once', at: '11:00', date: day }, action: { type: 'message', text: '取快递' } });
  const r2 = created2.body.routine;
  const runAt2 = Date.parse(r2.nextRunAt);
  assert.equal(routines.updateRoutine(actor, r2.id, { enabled: false }).status, 200);
  assert.equal(routines.tickRoutines({ actor, now: runAt2 + 30 * 1000 }).body.totals.executed, 0, '手动停用后不执行');
  workDelivery.collectDueDeliveries(actor, { nowMs: runAt2 + 60 * 1000, env: process.env });
  assert.deepEqual(active(actor).items.filter((x) => x.kind === 'routine' && x.refId === r2.id), []);
});

test('A4 重复日程提醒：多次发生各自有效不误作废；仅改提醒设置后旧通知 reminder_changed 作废', async () => {
  const actor = 'nl-recurring-owner';
  const base = Date.parse('2026-12-29T01:00:00.000Z');
  const created = schedule.createEventFor(actor, { title: '每日站会', start: new Date(base).toISOString(), repeat: 'FREQ=DAILY;COUNT=3', reminders: [10] });
  assert.equal(created.status, 201, JSON.stringify(created).slice(0, 300));
  const ev = created.body.event;
  const fire1 = base - 10 * MIN;
  const fire2 = base + 24 * 3600e3 - 10 * MIN;
  const c1 = workDelivery.collectDueDeliveries(actor, { nowMs: fire1 + 30 * 1000, env: process.env });
  assert.equal(c1.ok, true, JSON.stringify(c1));
  assert.equal(c1.added, 1, '第一次发生生成 1 条');
  const c2 = workDelivery.collectDueDeliveries(actor, { nowMs: fire2 + 30 * 1000, env: process.env });
  assert.equal(c2.ok, true, JSON.stringify(c2));
  assert.equal(c2.added, 1, '第二次发生各自生成 1 条');
  assert.equal(c2.revoked, 0, '重复日程的旧发生通知仍然有效，不误作废');
  let mine = active(actor).items.filter((x) => x.refId === ev.id);
  assert.equal(mine.length, 2, '两次发生各自保留 1 条有效通知');
  assert.deepEqual(mine.map((x) => x.fireAt).sort(), [new Date(fire1).toISOString(), new Date(fire2).toISOString()].sort());
  assert.equal(active(actor).unread, 2);
  // 仅改提醒设置（去掉提醒，start/repeat 不变）→ 旧通知 reminder_changed 作废；无新通知
  const upd = schedule.updateEventFor(actor, ev.id, { reminders: [], expectedVersion: 1 });
  assert.equal(upd.status, 200, JSON.stringify(upd).slice(0, 300));
  const c3 = workDelivery.collectDueDeliveries(actor, { nowMs: fire2 + 60 * 1000, env: process.env });
  assert.equal(c3.ok, true, JSON.stringify(c3));
  assert.equal(c3.added, 0);
  assert.equal(c3.revoked, 2, '两次发生的旧通知都作废');
  assert.deepEqual(active(actor).items.filter((x) => x.refId === ev.id), []);
  assert.deepEqual(withHistory(actor).items.filter((x) => x.refId === ev.id).map((x) => x.revokedReason), ['reminder_changed', 'reminder_changed']);
});

// ── A4b. 重复日程 + 每次时长很长（发生互相重叠）：展开截断不得误判改期撤提醒（交接 20261218 §2.4） ─────
test('A4b 每日重复且每次持续 9 天：第 10 次发生的提醒在后续收集中不被误判 event_rescheduled；真改期仍作废', async () => {
  const actor = 'nl-overlap-owner';
  const base = Date.parse('2027-01-04T01:00:00.000Z');
  const created = schedule.createEventFor(actor, { title: '长周期值班', start: new Date(base).toISOString(), end: new Date(base + 9 * 86400e3).toISOString(), repeat: 'FREQ=DAILY;COUNT=20', reminders: [10] });
  assert.equal(created.status, 201, JSON.stringify(created).slice(0, 300));
  const ev = created.body.event;
  const occ10 = base + 9 * 86400e3; // 第 10 次发生：前面 9 次（每次 9 天）都还和它重叠
  const fire = occ10 - 10 * MIN;
  const c1 = workDelivery.collectDueDeliveries(actor, { nowMs: fire + 30 * 1000, env: process.env });
  assert.equal(c1.ok, true, JSON.stringify(c1));
  const notice = active(actor).items.find((x) => x.refId === ev.id && x.fireAt === new Date(fire).toISOString());
  assert.ok(notice, '第 10 次发生到点生成通知；现有: ' + JSON.stringify(active(actor).items.map((x) => x.fireAt)));
  const c2 = workDelivery.collectDueDeliveries(actor, { nowMs: fire + 90 * 1000, env: process.env });
  assert.equal(c2.ok, true, JSON.stringify(c2));
  assert.equal(c2.revoked, 0, '重叠发生挤占展开名额时不得误判改期');
  assert.ok(active(actor).items.some((x) => x.id === notice.id), '提醒仍有效');
  // 真改期（整体后移 1 小时）：旧发生点不在规则里 → 照常作废
  const upd = schedule.updateEventFor(actor, ev.id, { start: new Date(base + 3600e3).toISOString(), end: new Date(base + 3600e3 + 9 * 86400e3).toISOString(), expectedVersion: 1 });
  assert.equal(upd.status, 200, JSON.stringify(upd).slice(0, 300));
  workDelivery.collectDueDeliveries(actor, { nowMs: fire + 120 * 1000, env: process.env });
  assert.equal(withHistory(actor).items.find((x) => x.id === notice.id).revokedReason, 'event_rescheduled');
});

// ── B. 真实 inbox/notifications 路由：跨午夜日期定位 + task_due 具体任务 + 安全字段 ───────────────
test('B 深链：真实提醒跨午夜 → inbox 路由输出 occurrenceStart/refId 且 actionRoute 日期为真实发生日；task_due 指向具体任务', async () => {
  const owner = await account('deeplink');
  const actor = owner.actor;
  // 上海 12-19 00:05 的日程，提前 15 分钟 → 12-18 23:50 提醒（UTC fireAt 12-18T15:50Z，发生时刻 16:05Z）
  const eventStart = '2026-12-18T16:05:00.000Z';
  const fireAt = '2026-12-18T15:50:00.000Z';
  const evr = schedule.createEventFor(actor, { title: '零点复诊', start: eventStart, reminders: [15] });
  assert.equal(evr.status, 201);
  const ev = evr.body.event;
  const taskId = 'task-nl-deeplink';
  dueTask(actor, taskId, Date.parse('2026-12-18T15:40:00.000Z'), '带回诊断书');

  const at = Date.parse('2026-12-18T15:52:00.000Z');
  const collected = workDelivery.collectDueDeliveries(actor, { nowMs: at, env: process.env });
  assert.equal(collected.ok, true, JSON.stringify(collected));
  assert.equal(collected.added, 2, '日程 reminder + 任务到期 task_due 各 1 条');

  // 真实 inbox 路由（authn 会话；路由用真实时钟只读，不覆盖已生成的到点记录）
  const inboxRes = await routeGet(inboxRoute, '/api/tomorrow/views/inbox?limit=50', owner.token);
  assert.equal(inboxRes.status, 200, 'inbox route status');
  const inbox = await inboxRes.json();
  assert.equal(inbox.object, 'inbox-view');
  assert.equal(inbox.total, 2, JSON.stringify(inbox).slice(0, 400));
  assert.equal(inbox.unread, 2);
  const rem = inbox.items.find((x) => x.kind === 'reminder');
  assert.ok(rem, 'inbox 含 reminder');
  assert.equal(rem.refId, ev.id);
  assert.equal(rem.occurrenceStart, eventStart);
  assert.equal(rem.fireAt, fireAt);
  assert.equal(rem.actionRoute, '/tomorrow.html?tab=mine&date=2026-12-19&eventId=' + encodeURIComponent(ev.id), '跨午夜按 occurrenceStart 定位到 12-19');
  assert.deepEqual(rem.meta, { eventId: ev.id, occurrenceStart: eventStart, minutesBefore: 15 });
  const task = inbox.items.find((x) => x.kind === 'task_due');
  assert.ok(task);
  assert.equal(task.refId, taskId);
  assert.equal(task.actionRoute, '/tomorrow.html?tab=tasks&taskId=' + encodeURIComponent(taskId));
  assert.deepEqual(task.meta, { taskId, dueAt: Date.parse('2026-12-18T15:40:00.000Z') });
  assert.equal(JSON.stringify(inbox).includes(actor), false, 'inbox 不泄露 owner');

  // 旧 GET /api/tomorrow/notifications 也保留定位字段（供兜底铃铛使用）
  const legacyRes = await routeGet(notificationsRoute, '/api/tomorrow/notifications?limit=50', owner.token);
  assert.equal(legacyRes.status, 200);
  const legacy = await legacyRes.json();
  assert.equal(legacy.object, 'list');
  assert.equal(legacy.unread, 2);
  const legacyRem = legacy.items.find((x) => x.id === rem.id);
  assert.equal(legacyRem.refId, ev.id);
  assert.equal(legacyRem.meta.occurrenceStart, eventStart);
});

// ── C. 无订阅站内到点：owner 枚举与 push 订阅解耦；180min 补收；退订仍站内；owner 隔离 ───────────────
test('C 无订阅/退订 owner 页面关闭仍由 tick 生成站内提醒；180min 补收；超过窗口不补；owner 隔离；预算游标轮转', async () => {
  const T = Date.parse('2026-12-25T09:12:00.000Z');
  // A：无订阅（未订阅过），到点前 2 分钟
  const a = 'nl-nosub-a';
  const evA = schedule.createEventFor(a, { title: '无订阅到点提醒', start: new Date(T - 2 * MIN).toISOString(), reminders: [0] });
  assert.equal(evA.status, 201);
  // B：无订阅，fireAt 在 170 分钟前（在 180min 补收窗口内）
  const b = 'nl-nosub-b';
  const bStart = T - 155 * MIN;
  const evB = schedule.createEventFor(b, { title: '170分钟前遗漏提醒', start: new Date(bStart).toISOString(), reminders: [15] });
  assert.equal(evB.status, 201);
  // C：无订阅，fireAt 在 190 分钟前（超出 180min 补收窗口 → 不生成）
  const c = 'nl-nosub-c';
  const cStart = T - 175 * MIN;
  const evC = schedule.createEventFor(c, { title: '190分钟前太久提醒', start: new Date(cStart).toISOString(), reminders: [15] });
  assert.equal(evC.status, 201);
  // D：原本订阅、随后退订 → 页面关闭仍由 tick 生成站内提醒（但不会系统推送）
  const d = 'nl-unsub-d';
  subscribe(d);
  assert.equal(pushService.createPushService({ env: process.env }).removeSubscription({ actor: d, endpoint: 'https://push.example/' + encodeURIComponent(d) }).ok, true);
  assert.equal(pushService.createPushService({ env: process.env }).listByActor(d).length, 0, 'D 已退订');
  const evD = schedule.createEventFor(d, { title: '退订后仍站内提醒', start: new Date(T - 3 * MIN).toISOString(), reminders: [0] });
  assert.equal(evD.status, 201);
  // E：无订阅 owner 的任务到期也应由 tick 生成站内 task_due（不只日程提醒）
  const e = 'nl-nosub-task';
  dueTask(e, 'task-nl-nosub-due', T - 10 * MIN, '无订阅任务到期');

  // 无订阅者确实不在 push 订阅表
  for (const owner of [a, b, c, e]) assert.equal(pushService.createPushService({ env: process.env }).listByActor(owner).length, 0, owner + ' 无订阅');

  const tick = workDelivery.runWorkDeliveryTick({ now: T, env: process.env });
  assert.equal(tick.ok, true, JSON.stringify(tick));
  assert.ok(tick.owners >= 3, 'tick 枚举到多个无订阅 owner，而不是只看订阅表: ' + JSON.stringify(tick));
  assert.ok(tick.added >= 3, '至少 A/B/D 三条站内通知新增: ' + JSON.stringify(tick));

  for (const [owner, ev, label] of [[a, evA, 'A'], [b, evB, 'B'], [d, evD, 'D']]) {
    const mine = active(owner).items.filter((x) => x.kind === 'reminder' && x.refId === ev.body.event.id);
    assert.equal(mine.length, 1, label + ' 无订阅/退订也应生成站内提醒');
    assert.equal(mine[0].seenAt, null);
    const inbox = readInbox(owner, T);
    assert.equal(inbox.body.items.filter((x) => x.refId === ev.body.event.id).length, 1, label + ' inbox 可读到');
  }
  assert.equal(active(c).items.filter((x) => x.refId === evC.body.event.id).length, 0, '超过 180min 的不补收');
  const noSubTask = active(e).items.filter((x) => x.kind === 'task_due' && x.refId === 'task-nl-nosub-due');
  assert.equal(noSubTask.length, 1, '无订阅 owner 的任务到期也生成站内 task_due');
  assert.equal(noSubTask[0].fireAt, new Date(T - 10 * MIN).toISOString());
  assert.equal(active(a).items.some((x) => x.refId === evB.body.event.id), false, 'A 看不到 B 的提醒（owner 隔离）');
  assert.equal(active(b).items.some((x) => x.refId === evA.body.event.id), false, 'B 看不到 A 的提醒');
  assert.equal(readInbox(a, T).body.items.some((x) => x.title.includes('170分钟')), false, 'inbox owner 隔离');

  // owner 枚举预算/游标：预算 2 时分页轮转可覆盖全集，不丢 owner
  const all = workDelivery.listDeliveryOwners({ nowMs: T, env: process.env, budget: 500 });
  assert.equal(all.ok, true, JSON.stringify(all));
  assert.ok(all.owners.length >= 4, '全集至少含 A/B/D 等 owner: ' + JSON.stringify(all.owners));
  assert.equal(all.owners.includes(a) && all.owners.includes(b) && all.owners.includes(d), true);
  const seen = new Set();
  let cursor = '';
  for (let i = 0; i < 20 && seen.size < all.owners.length; i += 1) {
    const page = workDelivery.listDeliveryOwners({ nowMs: T, env: process.env, budget: 2, cursor });
    assert.equal(page.ok, true);
    assert.equal(page.truncated, true);
    assert.ok(page.owners.length <= 2);
    for (const owner of page.owners) seen.add(owner);
    cursor = page.nextCursor;
    const again = workDelivery.listDeliveryOwners({ nowMs: T, env: process.env, budget: 2, cursor });
    if (again.nextCursor === cursor && again.owners.every((x) => page.owners.includes(x))) break; // 防御坏游标死循环
  }
  assert.deepEqual([...seen].sort(), all.owners.slice().sort(), '预算游标轮转覆盖全部候选 owner，不丢不重');

  // 显式 actors 仍可定向补收（测试/定向接口）
  const targeted = workDelivery.runWorkDeliveryTick({ now: T + 1000, actors: [b], env: process.env });
  assert.equal(targeted.ok, true);
  assert.equal(targeted.owners, 1);
  assert.equal(targeted.added, 0, '已生成且未变化的提醒不重复新增');
});

test('C2 无订阅例程 owner 也由 tick 枚举生成站内 routine 通知（不依赖 push 订阅表）', () => {
  const actor = 'nl-nosub-routine';
  const created = routines.createRoutine(actor, { title: '无订阅例程到点', schedule: { type: 'daily', at: '09:00' }, action: { type: 'message', text: '无订阅例程到点提醒' } });
  assert.equal(created.status, 200);
  const routine = created.body.routine;
  const runAt = Date.parse(routine.nextRunAt);
  assert.equal(routines.tickRoutines({ actor, now: runAt + 30 * 1000 }).body.totals.executed, 1);
  assert.equal(pushService.createPushService({ env: process.env }).listByActor(actor).length, 0, '例程 owner 无 push 订阅');
  const tick = workDelivery.runWorkDeliveryTick({ now: runAt + 60 * 1000, env: process.env });
  assert.equal(tick.ok, true, JSON.stringify(tick));
  const mine = active(actor).items.filter((x) => x.kind === 'routine' && x.refId === routine.id);
  assert.equal(mine.length, 1, '无订阅例程 owner 也生成站内 routine 通知');
  assert.equal(mine[0].text, '无订阅例程到点提醒');
  assert.equal(readInbox(actor, runAt + 60 * 1000).body.items.filter((x) => x.refId === routine.id).length, 1);
});

// ── D. pushRemind 分类与偏好门；pushNow/pushRemind 分流；订阅才推；站内始终保留 ──────────────────
test('D 推送偏好：reminder/routine/task_due 统一 pushRemind；关 pushRemind/总开关不推系统推送但站内保留；pushNow 关闭仍可推到点提醒', async () => {
  const NOW = Date.parse('2026-12-26T10:00:00.000Z');
  const spy = [];
  const providerName = 'nlspy';
  pushService.registerPushProvider(providerName, {
    async send(request) { spy.push(request); return { ok: true, sent: 1, removed: 0 }; },
  });
  process.env.PUSH_PROVIDER = providerName;
  try {
    const s1 = 'nl-pref-r1'; // 全开
    const s2 = 'nl-pref-r2'; // pushRemind 关
    const s3 = 'nl-pref-off'; // 总开关关
    const s4 = 'nl-pref-nosub'; // 无订阅
    for (const actor of [s1, s2, s3]) {
      subscribe(actor);
    }
    setConsent(s1, { enabled: true, pushNow: true, pushBrief: true, pushRemind: true });
    setConsent(s2, { enabled: true, pushNow: true, pushBrief: true, pushRemind: false });
    setConsent(s3, { enabled: false, pushNow: true, pushBrief: true, pushRemind: true });

    for (const actor of [s1, s2, s3, s4]) {
      const ev = schedule.createEventFor(actor, { title: '到点-' + actor, start: new Date(NOW - 5 * MIN).toISOString(), reminders: [0] });
      assert.equal(ev.status, 201);
    }
    const task1 = dueTask(s1, 'task-nl-pref-1', NOW - 2 * MIN, '到期任务一');

    // 站内先全部生成（s4 无订阅也有站内）
    const station = workDelivery.runWorkDeliveryTick({ now: NOW, env: process.env });
    assert.equal(station.ok, true, JSON.stringify(station));
    for (const actor of [s1, s2, s3, s4]) {
      assert.ok(active(actor).items.length >= 1, actor + ' 站内通知已生成');
    }
    assert.equal(pushService.createPushService({ env: process.env }).listByActor(s4).length, 0);

    // 系统推送：只推订阅者，且只推 pushRemind 开启者
    const pushed = await workDelivery.pushDueReminders({ now: NOW, env: process.env });
    assert.equal(pushed.ok, true, JSON.stringify(pushed));
    assert.ok(pushed.sent >= 2, 's1 的日程+任务 至少两条发出: ' + JSON.stringify(pushed));
    const sentActors = spy.map((x) => x.actor);
    assert.ok(sentActors.includes(s1), '全开订阅者收到推送');
    assert.equal(sentActors.includes(s2), false, 'pushRemind 关闭者不推系统推送');
    assert.equal(sentActors.includes(s3), false, '总开关关闭者不推系统推送');
    assert.equal(sentActors.includes(s4), false, '无订阅者不推系统推送（仅站内）');
    assert.ok(pushed.suppressed >= 1, '记录被偏好拦下的数量: ' + JSON.stringify(pushed));
    const s1Calls = spy.filter((x) => x.actor === s1);
    assert.ok(s1Calls.length >= 2);
    assert.equal(s1Calls.every((x) => x.category === 'pushRemind'), true, 'reminder/task_due 的系统推送分类必须是 pushRemind');
    const remCall = s1Calls.find((x) => x.target.startsWith('/tomorrow.html?notif='));
    assert.ok(remCall, '日程提醒推送 target 带 ?notif=');
    const taskCall = s1Calls.find((x) => x.target === '/tomorrow.html?task=' + encodeURIComponent(task1.id));
    assert.ok(taskCall, '任务到期推送 target 带 ?task=taskId');
    assert.equal(taskCall.category, 'pushRemind');
    // 关开关者站内仍在且未读
    for (const actor of [s2, s3, s4]) {
      assert.equal(active(actor).unread >= 1, true, actor + ' 站内未读保留');
    }
    // 映射纯函数：routine 也归 pushRemind；brief 归 pushBrief（早报发送器本批未接入，见报告）
    assert.equal(workDelivery.pushCategoryFor('routine'), 'pushRemind');
    assert.equal(workDelivery.pushCategoryFor('reminder'), 'pushRemind');
    assert.equal(workDelivery.pushCategoryFor('task_due'), 'pushRemind');
    assert.equal(workDelivery.pushCategoryFor('brief'), 'pushBrief');

    // 真实例程推送分类：routine 到点 → pushDueReminders category=pushRemind
    spy.length = 0;
    const rActor = 'nl-pref-routine';
    const cr = routines.createRoutine(rActor, { title: '到点例程推送', schedule: { type: 'daily', at: '09:00' }, action: { type: 'message', text: '例程到点' } });
    assert.equal(cr.status, 200);
    const runAt = Date.parse(cr.body.routine.nextRunAt);
    assert.equal(routines.tickRoutines({ actor: rActor, now: runAt + 30 * 1000 }).body.totals.executed, 1);
    const rp = await workDelivery.pushDueReminders({ actors: [rActor], now: runAt + 90 * 1000, env: process.env });
    assert.equal(rp.ok, true, JSON.stringify(rp));
    assert.ok(spy.some((x) => x.actor === rActor && x.category === 'pushRemind'), '例程到点推送 category=pushRemind: ' + JSON.stringify(spy.map((x) => [x.actor, x.category])));
    assert.ok(spy.some((x) => x.actor === rActor && x.target.startsWith('/tomorrow.html?notif=')));
  } finally {
    delete process.env.PUSH_PROVIDER;
  }
});

test('D2 guardianTick 偏好分流：pushNow 关闭但 pushRemind 开启仍推到点任务；pushRemind 关闭则不到点推（站内保留）', async (t) => {
  const NOW = Date.parse('2026-12-27T10:00:00.000Z');
  const TICK = NOW + 2 * MIN;
  // guardianTick 的发送前复验/判定用 Date.now()（同轮最新时钟）；测试把墙钟对齐到注入时间。
  t.mock.method(Date, 'now', () => TICK);
  const spy = [];
  const providerName = 'nlspy2';
  pushService.registerPushProvider(providerName, {
    async send(request) { spy.push(request); return { ok: true, sent: 1, removed: 0 }; },
  });
  process.env.PUSH_PROVIDER = providerName;
  try {
    const both = 'nl-g-both';
    const noRemind = 'nl-g-noremind';
    const noPushNow = 'nl-g-nopushnow';
    for (const actor of [both, noRemind, noPushNow]) subscribe(actor);
    setConsent(both, { enabled: true, pushNow: true, pushRemind: true });
    setConsent(noRemind, { enabled: true, pushNow: true, pushRemind: false });
    setConsent(noPushNow, { enabled: true, pushNow: false, pushRemind: true });
    const tBoth = guardianDueTask(both, 'task-nl-g-both', NOW, '到期-全开');
    guardianDueTask(noRemind, 'task-nl-g-noremind', NOW, '到期-关提醒');
    guardianDueTask(noPushNow, 'task-nl-g-nopushnow', NOW, '到期-只到期');
    // 关 pushRemind 的任务即使到点也保留站内通知
    const station = workDelivery.collectDueDeliveries(noRemind, { nowMs: NOW + 2 * MIN, env: process.env });
    assert.equal(station.ok, true, JSON.stringify(station));
    assert.ok(active(noRemind).items.some((x) => x.kind === 'task_due'), 'pushRemind 关闭仍生成站内 task_due');

    const rBoth = await pushGuardian.guardianTick({ actor: both, env: process.env, nowMs: NOW + 2 * MIN });
    assert.equal(rBoth.ok, true, JSON.stringify(rBoth));
    assert.ok(rBoth.sent.length >= 1, '全开：到期任务推送 ' + JSON.stringify({ rBoth, spy: spy.map((x) => [x.actor, x.category, x.target]) }));
    assert.ok(spy.some((x) => x.actor === both && x.category === 'pushRemind'), 'guardian 到期任务推送类别=pushRemind');
    assert.ok(spy.some((x) => x.actor === both && x.target === '/tomorrow.html?tab=tasks&taskId=' + encodeURIComponent(tBoth.id)), 'guardian 到期任务 target 定位具体任务');

    const rNoRemind = await pushGuardian.guardianTick({ actor: noRemind, env: process.env, nowMs: NOW + 2 * MIN });
    assert.equal(rNoRemind.ok, true, JSON.stringify(rNoRemind));
    assert.deepEqual(rNoRemind.sent || [], [], 'pushRemind 关闭：guardian 不准发到期任务系统推送');
    assert.equal(spy.some((x) => x.actor === noRemind), false, 'pushRemind 关闭：传输零调用');

    const rNoPushNow = await pushGuardian.guardianTick({ actor: noPushNow, env: process.env, nowMs: NOW + 2 * MIN });
    assert.equal(rNoPushNow.ok, true, JSON.stringify(rNoPushNow));
    assert.ok((rNoPushNow.sent || []).length >= 1, 'pushNow 关闭但 pushRemind 开启：到期任务仍推');
    assert.ok(spy.some((x) => x.actor === noPushNow && x.category === 'pushRemind'));
  } finally {
    delete process.env.PUSH_PROVIDER;
  }
});

test('D3 pushBrief：deliver 按 category=pushBrief 的既有偏好门工作（仅分类/门验证；本批不新增早报发送器）', async () => {
  const actor = 'nl-brief-pref';
  subscribe(actor);
  setConsent(actor, { enabled: true, pushNow: true, pushBrief: true, pushRemind: false });
  const originalFetch = globalThis.fetch;
  const sentRequests = [];
  globalThis.fetch = async (url, options) => {
    sentRequests.push({ url, method: options && options.method, hasBody: !!(options && options.body) });
    return { status: 201 };
  };
  try {
    const svc = pushService.createPushService({ env: process.env });
    const ok = await svc.deliver({ actor, payload: { title: '早报' }, target: '/tomorrow.html?tab=today', dedupKey: 'brief|' + actor + '|2026-12-28|morning', category: 'pushBrief', vapid: svc.vapidKeys() });
    assert.equal(ok.ok, true);
    assert.equal(ok.sent, 1);
    assert.equal(sentRequests.length, 1);
    assert.equal(String(sentRequests[0].url).startsWith('https://push.example/'), true);
    assert.equal(sentRequests[0].hasBody, true, '按 VAPID 真实加密请求发送');
    setConsent(actor, { pushBrief: false });
    const off = await pushService.createPushService({ env: process.env }).deliver({ actor, payload: { title: '早报' }, target: '/tomorrow.html?tab=today', dedupKey: 'brief|' + actor + '|2026-12-28|evening', category: 'pushBrief', vapid: svc.vapidKeys() });
    assert.equal(off.reason, 'consent_blocked', 'pushBrief 关闭时不派发');
    assert.equal(off.sent, 0);
    assert.equal(sentRequests.length, 1, '关闭后零传输调用');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

// ── E. UI 文案：pushRemind 统一为日程/任务/例程到点提醒；pushBrief 暂未接入如实标注（不再承诺未实现的推送） ──
test('E UI 文案：pushRemind 统一到点提醒口径；pushBrief 标注暂未接入；站内提醒始终保留', () => {
  const html = fs.readFileSync(path.join(ROOT, 'public', 'tomorrow.html'), 'utf8');
  const memory = fs.readFileSync(path.join(ROOT, 'public', 'js', 'tomorrow-memory.js'), 'utf8');
  for (const src of [html, memory]) {
    assert.match(src, /日程与任务到点提醒/);
    assert.match(src, /日程提醒、任务到期和定时例程到点时推你一下；铃铛里的站内提醒始终保留/);
    assert.match(src, /早报按时推（暂未接入）/);
    assert.match(src, /系统推送暂未接入/);
  }
  assert.equal(html.includes('aria-label="任务到期提醒"'), false, '旧文案不再宣称只推任务到期');
  assert.equal(memory.includes('{ key:"pushRemind", label:"任务到期提醒"'), false);
  const lines = html.split(/\r?\n/).length;
  assert.ok(lines <= 11200, 'tomorrow.html 行数门不因文案改动上涨: ' + lines);
});

// ── F. task-129 fail-closed：对账/作废/读列表/补收任一失败 → 该 owner 不推 + errors；恢复后正常推 ─────────────
test('F1 已删日程旧通知 + revoke 写失败（rename 注入）：deliver 0 次、errors>0；strict 抛错而宽容 inbox 仍 200 降级；恢复后旧通知撤销且有效提醒仍推', async () => {
  const NOW = Date.parse('2026-12-30T10:00:00.000Z');
  const actor = 'nl-fail-revoke';
  subscribe(actor);
  setConsent(actor, { enabled: true, pushNow: true, pushBrief: true, pushRemind: true });
  const evD = schedule.createEventFor(actor, { title: '已删日程', start: new Date(NOW - 5 * MIN).toISOString(), reminders: [0] });
  const evV = schedule.createEventFor(actor, { title: '仍有效日程', start: new Date(NOW - 3 * MIN).toISOString(), reminders: [0] });
  assert.equal(evD.status, 201);
  assert.equal(evV.status, 201);
  const setup = workDelivery.collectDueDeliveries(actor, { nowMs: NOW, env: process.env });
  assert.equal(setup.ok, true, JSON.stringify(setup));
  assert.equal(setup.added, 2);
  const before = active(actor).items;
  const dNotice = before.find((x) => x.refId === evD.body.event.id);
  const vNotice = before.find((x) => x.refId === evV.body.event.id);
  assert.ok(dNotice && vNotice);
  assert.equal(schedule.deleteEventFor(actor, evD.body.event.id, { expectedVersion: 1 }).status, 200);
  const now = NOW + 2 * MIN;
  const realRename = fs.renameSync;
  let spy = installSpyProvider('nlspyf1');
  // 仅当通知文件原子写失败时抛错（真实 persistence 故障注入；旧通知仍是 active 未撤销）
  fs.renameSync = function patchedRename(from, to) {
    if (String(to) === NOTIF_FILE) { const error = new Error('injected notification write failure'); error.code = 'EIO'; throw error; }
    return realRename.apply(fs, arguments);
  };
  try {
    const pushed = await workDelivery.pushDueReminders({ now, actors: [actor], env: process.env });
    assert.equal(pushed.ok, false, 'revoke 写失败必须 fail-closed: ' + JSON.stringify(pushed));
    assert.ok(pushed.errors >= 1, JSON.stringify(pushed));
    assert.equal(pushed.sent, 0);
    assert.deepEqual(spy, [], '对账/作废失败时 deliver 必须 0 次（旧 active 通知不得发出）');
    assert.equal(active(actor).items.length, 2, '写失败时旧通知仍在 raw store（未假装已撤销）');
    // strict：直接抛错，不返回可能已失效的列表
    let strictError = null;
    try { workDelivery.notificationsForActor(actor, { limit: 80, nowMs: now, env: process.env, strictReconciled: true }); } catch (error) { strictError = error; }
    assert.ok(strictError, 'strictReconciled 必须在对账失败时抛错');
    assert.equal(strictError.code, NOTIF_CODES.WRITE_FAILED);
    // 宽容路径（inbox 旧行为）仍返回既有列表；readInboxView 200 + degraded:true，不把同步不完整冒充正常
    const tolerant = workDelivery.notificationsForActor(actor, { limit: 80, nowMs: now, env: process.env });
    assert.equal(tolerant.total, 2, '默认宽容读口行为不破坏（inbox 可展示旧列表并标降级）');
    const inbox = views.readInboxView(actor, { nowMs: now });
    assert.equal(inbox.status, 200);
    assert.equal(inbox.body.degraded, true);
    assert.equal(inbox.body.items.length, 2);
  } finally {
    fs.renameSync = realRename;
    delete process.env.PUSH_PROVIDER;
  }
  // 恢复：正常撤销旧通知并推有效提醒
  spy = installSpyProvider('nlspyf1b');
  try {
    const recovered = await workDelivery.pushDueReminders({ now, actors: [actor], env: process.env });
    assert.equal(recovered.ok, true, JSON.stringify(recovered));
    assert.equal(recovered.errors, 0);
    assert.equal(recovered.sent, 1, '恢复后仅有效提醒被推送');
    assert.equal(spy.length, 1, '旧已删日程不推，有效日程推 1 次');
    assert.equal(spy[0].target, '/tomorrow.html?notif=' + encodeURIComponent(vNotice.id));
    assert.equal(spy.some((x) => x.target.includes(dNotice.id)), false, '已删日程旧通知绝不推送');
    const strictAfter = workDelivery.notificationsForActor(actor, { limit: 80, nowMs: now, env: process.env, strictReconciled: true });
    assert.equal(strictAfter.total, 1);
    assert.equal(strictAfter.items[0].refId, evV.body.event.id);
    assert.equal(active(actor).items.some((x) => x.id === dNotice.id), false, '恢复后旧通知已作废');
  } finally {
    delete process.env.PUSH_PROVIDER;
  }
});

test('F2 collect ok:false（新通知落盘 rename 失败）：pushDueReminders 不推 + errors；恢复后正常新增并推送', async () => {
  const NOW = Date.parse('2026-12-31T10:00:00.000Z');
  const actor = 'nl-fail-collect';
  subscribe(actor);
  setConsent(actor, { enabled: true, pushNow: true, pushBrief: true, pushRemind: true });
  const ev = schedule.createEventFor(actor, { title: '落盘失败期间的提醒', start: new Date(NOW - 2 * MIN).toISOString(), reminders: [0] });
  assert.equal(ev.status, 201);
  const realRename = fs.renameSync;
  let spy = installSpyProvider('nlspyf2');
  fs.renameSync = function patchedRename(from, to) {
    if (String(to) === NOTIF_FILE) { const error = new Error('injected notification write failure'); error.code = 'EIO'; throw error; }
    return realRename.apply(fs, arguments);
  };
  try {
    const pushed = await workDelivery.pushDueReminders({ now: NOW, actors: [actor], env: process.env });
    assert.equal(pushed.ok, false, 'collect ok:false 必须 fail-closed: ' + JSON.stringify(pushed));
    assert.ok(pushed.errors >= 1);
    assert.equal(pushed.sent, 0);
    assert.deepEqual(spy, [], 'collect 失败时 deliver 0 次');
    assert.equal(active(actor).total, 0, '落盘失败不应有通知可推');
  } finally {
    fs.renameSync = realRename;
    delete process.env.PUSH_PROVIDER;
  }
  spy = installSpyProvider('nlspyf2b');
  try {
    const pushed = await workDelivery.pushDueReminders({ now: NOW, actors: [actor], env: process.env });
    assert.equal(pushed.ok, true, JSON.stringify(pushed));
    assert.equal(pushed.errors, 0);
    assert.equal(pushed.sent, 1);
    assert.equal(spy.length, 1);
    assert.equal(active(actor).total, 1);
    const strict = workDelivery.notificationsForActor(actor, { limit: 80, nowMs: NOW, env: process.env, strictReconciled: true });
    assert.equal(strict.total, 1);
  } finally {
    delete process.env.PUSH_PROVIDER;
  }
});

test('F3 来源读取失败（日程表不可读）→ reconcile ok:false：strict 抛错、push 不推 + errors；宽容读口保留旧列表；恢复后正常推', async () => {
  const NOW = Date.parse('2027-01-01T10:00:00.000Z');
  const actor = 'nl-fail-source';
  subscribe(actor);
  setConsent(actor, { enabled: true, pushNow: true, pushBrief: true, pushRemind: true });
  const ev = schedule.createEventFor(actor, { title: '源读失败期间的旧提醒', start: new Date(NOW - 2 * MIN).toISOString(), reminders: [0] });
  assert.equal(ev.status, 201);
  const setup = workDelivery.collectDueDeliveries(actor, { nowMs: NOW, env: process.env });
  assert.equal(setup.ok, true, JSON.stringify(setup));
  assert.equal(setup.added, 1);
  const now = NOW + 30 * 1000;
  const db = ensureSqlite();
  let spy = installSpyProvider('nlspyf3');
  db.exec('ALTER TABLE tomorrow_schedule_events RENAME TO nl_tse_hidden');
  try {
    const pushed = await workDelivery.pushDueReminders({ now, actors: [actor], env: process.env });
    assert.equal(pushed.ok, false, '源读失败（对账 errors>0）必须 fail-closed: ' + JSON.stringify(pushed));
    assert.ok(pushed.errors >= 1);
    assert.equal(pushed.sent, 0);
    assert.deepEqual(spy, [], '对账来源读取失败时 deliver 0 次');
    let strictError = null;
    try { workDelivery.notificationsForActor(actor, { limit: 80, nowMs: now, env: process.env, strictReconciled: true }); } catch (error) { strictError = error; }
    assert.ok(strictError, 'strict 必须在对账来源读取失败时抛错');
    assert.equal(strictError.code, 'work_delivery.reconcile_failed');
    const tolerant = workDelivery.notificationsForActor(actor, { limit: 80, nowMs: now, env: process.env });
    assert.equal(tolerant.total, 1, '宽容读口仍返回旧列表（inbox 既有行为不破坏）');
  } finally {
    db.exec('ALTER TABLE nl_tse_hidden RENAME TO tomorrow_schedule_events');
    delete process.env.PUSH_PROVIDER;
  }
  spy = installSpyProvider('nlspyf3b');
  try {
    const pushed = await workDelivery.pushDueReminders({ now, actors: [actor], env: process.env });
    assert.equal(pushed.ok, true, JSON.stringify(pushed));
    assert.equal(pushed.errors, 0);
    assert.equal(pushed.sent, 1);
    assert.equal(spy.length, 1);
  } finally {
    delete process.env.PUSH_PROVIDER;
  }
});

test('F4 collect 成功后二次对账/严格读列表失败（通知读故障注入）→ 仍不推 + errors；无故障正常推', async () => {
  const NOW = Date.parse('2027-01-02T10:00:00.000Z');
  const actor = 'nl-fail-second';
  subscribe(actor);
  setConsent(actor, { enabled: true, pushNow: true, pushBrief: true, pushRemind: true });
  const ev = schedule.createEventFor(actor, { title: '二次对账读失败', start: new Date(NOW - 2 * MIN).toISOString(), reminders: [0] });
  assert.equal(ev.status, 201);
  const seeded = workDelivery.collectDueDeliveries(actor, { nowMs: NOW, env: process.env });
  assert.equal(seeded.ok, true, JSON.stringify(seeded));
  assert.equal(seeded.added, 1);
  const now = NOW + 30 * 1000;
  const spy = installSpyProvider('nlspyf4');
  const realRead = fs.readFileSync;
  let strictReads = 0;
  let failStrictReadAt = 0;
  // 只对 notificationsForActor 调用栈内的通知文件读注入失败（collect 自己的 record/reconcile 读不受影响）
  fs.readFileSync = function patchedRead(file, ...args) {
    if (String(file) === NOTIF_FILE && String((new Error().stack) || '').includes('notificationsForActor')) {
      strictReads += 1;
      if (failStrictReadAt && strictReads === failStrictReadAt) { const error = new Error('injected notification read failure'); error.code = 'EIO'; throw error; }
    }
    return realRead.call(fs, file, ...args);
  };
  try {
    // (a) strict 读口：对账阶段读失败 → 抛 code=read_failed
    strictReads = 0; failStrictReadAt = 1;
    let strictError = null;
    try { workDelivery.notificationsForActor(actor, { limit: 80, nowMs: now, env: process.env, strictReconciled: true }); } catch (error) { strictError = error; }
    assert.ok(strictError, 'strict 读取失败必须抛错');
    assert.equal(strictError.code, NOTIF_CODES.READ_FAILED, String(strictError && strictError.code));
    assert.ok(strictReads >= 1, '失败注入应命中 strict 对账读: ' + strictReads);
    // (b) collect 成功后，二次对账（strict reconcile 的通知读）失败 → push 不推
    strictReads = 0; failStrictReadAt = 1;
    let pushed = await workDelivery.pushDueReminders({ now, actors: [actor], env: process.env });
    assert.equal(pushed.ok, false, '二次对账失败必须 fail-closed: ' + JSON.stringify(pushed));
    assert.ok(pushed.errors >= 1);
    assert.equal(pushed.sent, 0);
    assert.deepEqual(spy, [], '二次对账失败时 deliver 0 次');
    assert.ok(strictReads >= 1, '失败注入应命中 strict 对账读: ' + strictReads);
    // (c) collect 成功且二次对账通过，但严格读列表失败 → 仍不推
    strictReads = 0; failStrictReadAt = 2;
    pushed = await workDelivery.pushDueReminders({ now, actors: [actor], env: process.env });
    assert.equal(pushed.ok, false, '严格读列表失败必须 fail-closed: ' + JSON.stringify(pushed));
    assert.ok(pushed.errors >= 1);
    assert.equal(pushed.sent, 0);
    assert.deepEqual(spy, [], '严格读列表失败时 deliver 0 次');
    assert.ok(strictReads >= 2, '应依次执行 strict reconcile + list 两次通知读: ' + strictReads);
    // (d) 无故障：正常推送一次
    strictReads = 0; failStrictReadAt = 0;
    pushed = await workDelivery.pushDueReminders({ now, actors: [actor], env: process.env });
    assert.equal(pushed.ok, true, JSON.stringify(pushed));
    assert.equal(pushed.errors, 0);
    assert.equal(pushed.sent, 1);
    assert.equal(spy.length, 1);
    assert.equal(spy[0].target, '/tomorrow.html?notif=' + encodeURIComponent(active(actor).items[0].id));
    assert.ok(strictReads >= 2, '正常路径 strict 仍执行 reconcile+list 两次通知读: ' + strictReads);
  } finally {
    fs.readFileSync = realRead;
    delete process.env.PUSH_PROVIDER;
  }
});
