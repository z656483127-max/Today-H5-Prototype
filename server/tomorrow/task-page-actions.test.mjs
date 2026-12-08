// task-page-actions.test.mjs —— DSH 任务单 ③④（2026-12-06）：
// ③ 任务页「取消/删除/改时间」路由级验证：
//    cancel → disposition=cancelled + status=canceled（isOpenTask 闭合）、幂等、done 后 409；
//    reschedule → dueAt 更新走版本 CAS（expectedVersion 陈旧 409、缺失/非法 400、done 后 409）；
//    DELETE → 行移除、重复删除 404。
// ④ 推送「办完没有」改用 isOpenTask：duePushTargets 只认开放任务；guardianTick 对已取消任务零投递。
// 直调 route handler + 隔离数据目录（mkdtemp），照 routes-domain.test.mjs 的 demo-session 夹具。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createECDH } from 'node:crypto';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'taskpage-'));
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.LEGACY_STORE_DIR = path.join(dir, 'legacy');
process.env.P5_STORE_PATH = path.join(dir, 'p5.sqlite');
process.env.TOMORROW_STATE_PATH = path.join(dir, 'tomorrow-state.json');
process.env.TOMORROW_MEMORY_PATH = path.join(dir, 'memory.json');
process.env.TOMORROW_SCENE_PATH = path.join(dir, 'scene-state.json');
process.env.TOMORROW_SUPPRESSION_PATH = path.join(dir, 'suppression-rules.json');
process.env.PUSH_SUBSCRIPTIONS_PATH = path.join(dir, 'push-subscriptions.json');
process.env.PUSH_VAPID_PRIVATE = Buffer.alloc(32, 7).toString('base64url');
process.env.P5_SESSION_SECRET = 'taskpage-test-secret';
process.env.TOMORROW_DEMO_SESSION = '1';
process.env.SCHEDULER_ENABLED = '0';
process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED = '0';
delete process.env.TOMORROW_DEMO_ACTOR;
fs.mkdirSync(path.join(dir, 'store'), { recursive: true });
fs.mkdirSync(path.join(dir, 'legacy'), { recursive: true });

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

const auth = await import(pathToFileURL(path.join(ROOT, 'server', 'p5', 'auth.js')).href);
const store = await import(pathToFileURL(path.join(ROOT, 'server', 'store', 'index.js')).href);
const taskRoute = await import(pathToFileURL(path.join(ROOT, 'app', 'api', 'tomorrow', 'tasks', '[taskId]', 'route.js')).href);
const pushRoute = await import(pathToFileURL(path.join(ROOT, 'app', 'api', 'tomorrow', 'push', 'route.js')).href);
const { duePushTargets, guardianTick } = await import('./pushGuardian.js');
const { isOpenTask } = await import('./taskOpen.js');

const ACTOR = 'demo-operator';
const TOKEN = auth.issueSession(ACTOR);
const mk = (method, url, { body, token = TOKEN } = {}) => new Request('http://local' + url, {
  method,
  headers: { ...(token ? { 'x-p5-session': token } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
  body: body === undefined ? undefined : JSON.stringify(body),
});
const call = async (res) => ({ status: res.status, body: await res.json().catch(() => null) });
const pTask = (taskId) => ({ params: Promise.resolve({ taskId }) });
// 计划任务夹具：queued → 认领 → finishRun succeeded（带 result），disposition=pending、版本≥1
function seedTask(text, idPrefix = 'plan-') {
  const id = idPrefix + Math.random().toString(36).slice(2, 10);
  store.store.tasks.create({ id, name: text, description: text, status: 'queued', taskType: 'plan', labels: ['tomorrow-plan'] });
  const claimed = store.store.tasks.claimQueued({ taskId: id, now: Date.now(), leaseMs: 60000, workerId: 'w1' });
  store.store.tasks.finishRun({ taskId: id, leaseToken: claimed.lease_token, status: 'succeeded', result: { title: text, items: [{ what: text }], uncertainties: [], evidence: { sourceText: text, quotes: [text], refs: ['item:0'] }, runId: 'run-x', sourceText: text }, now: Date.now() });
  return store.store.tasks.get(id);
}
const post = async (taskId, body) => call(await taskRoute.POST(mk('POST', '/api/tomorrow/tasks/' + taskId, { body }), pTask(taskId)));
const del = async (taskId) => call(await taskRoute.DELETE(mk('DELETE', '/api/tomorrow/tasks/' + taskId), pTask(taskId)));

test.after(() => {
  try { globalThis.__todaySqlite?.close?.(); } catch { /* ignore */ }
  delete globalThis.__todaySqlite;
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
});

const MIN = 60 * 1000;

// ============ ③ 取消 ============

test('③ 取消：POST action=cancel → 200，disposition=cancelled 且 status=canceled，isOpenTask 闭合', async () => {
  const t = seedTask('取消这条任务');
  const r = await post(t.id, { action: 'cancel' });
  assert.equal(r.status, 200, JSON.stringify(r).slice(0, 400));
  assert.equal(r.body.task.disposition, 'cancelled');
  assert.equal(r.body.task.status, 'canceled');
  const after = store.store.tasks.get(t.id);
  assert.equal(isOpenTask(after), false, '取消后的任务不再是开放任务');
});

test('③ 取消幂等：重复 cancel → 200 unchanged；done 后 cancel → 409；deferred 可 cancel', async () => {
  const t = seedTask('再取消一次');
  assert.equal((await post(t.id, { action: 'cancel' })).status, 200);
  const again = await post(t.id, { action: 'cancel' });
  assert.equal(again.status, 200);
  assert.equal(again.body.unchanged, true);

  const done = seedTask('办完不能再取消');
  assert.equal((await post(done.id, { action: 'complete' })).status, 200);
  const bad = await post(done.id, { action: 'cancel' });
  assert.equal(bad.status, 409);
  assert.equal(bad.body.code, 'demo.illegal_transition');

  const deferred = seedTask('延后的也能取消');
  assert.equal((await post(deferred.id, { action: 'defer' })).status, 200);
  const r = await post(deferred.id, { action: 'cancel' });
  assert.equal(r.status, 200);
  assert.equal(r.body.task.disposition, 'cancelled');
});

// ============ ③ 改时间 ============

test('③ 改时间：dueAt 更新走版本 CAS；陈旧版本 409；缺版本/非法 dueAt 400；done 后 409', async () => {
  const t = seedTask('改时间任务');
  const due = Date.now() + 3600 * 1000;
  const ok = await post(t.id, { action: 'reschedule', dueAt: due, expectedVersion: t.version });
  assert.equal(ok.status, 200, JSON.stringify(ok).slice(0, 400));
  assert.equal(ok.body.task.dueAt, due);

  // 内容变过（version 推进）→ 旧 expectedVersion 必须 409，不盲写
  // 注：D-01 修复后「改时间」本身也推进一次内容版本（task-disposition-cas.test.mjs 验收），
  // 因此这里以改时间后的当前版本作基线，断言「内容变更仍 +1」。
  const versionBeforeRename = store.store.tasks.get(t.id).version;
  const renamed = store.store.tasks.update(t.id, { name: '改了名' });
  assert.ok(renamed.ok && renamed.version === versionBeforeRename + 1, '内容变更应推进权威版本');
  const stale = await post(t.id, { action: 'reschedule', dueAt: due + MIN, expectedVersion: t.version });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.code, 'demo.version_conflict');
  assert.equal(store.store.tasks.get(t.id).dueAt, due, '陈旧版本不得写入');

  // 刷新后带新版本 → 成功
  const fresh = await post(t.id, { action: 'reschedule', dueAt: due + MIN, expectedVersion: store.store.tasks.get(t.id).version });
  assert.equal(fresh.status, 200);
  assert.equal(fresh.body.task.dueAt, due + MIN);

  // 缺/非法 expectedVersion → 400；非法 dueAt → 400
  const noVer = await post(t.id, { action: 'reschedule', dueAt: due + 2 * MIN });
  assert.equal(noVer.status, 400);
  assert.equal(noVer.body.code, 'demo.invalid_input');
  const badVer = await post(t.id, { action: 'reschedule', dueAt: due + 2 * MIN, expectedVersion: 'x' });
  assert.equal(badVer.status, 400);
  const badDue = await post(t.id, { action: 'reschedule', dueAt: 'abc', expectedVersion: t.version + 1 });
  assert.equal(badDue.status, 400);
  assert.equal(badDue.body.code, 'demo.invalid_input');

  // 已办完的不能再改时间
  const done = seedTask('办完不改时间');
  assert.equal((await post(done.id, { action: 'complete' })).status, 200);
  const after = await post(done.id, { action: 'reschedule', dueAt: due, expectedVersion: done.version });
  assert.equal(after.status, 409);
  assert.equal(after.body.code, 'demo.illegal_transition');
});

// ============ ③ 删除 ============

test('③ 删除：DELETE → 200 removed；再读为 null；重复删除 404', async () => {
  const t = seedTask('删除任务');
  const r = await del(t.id);
  assert.equal(r.status, 200, JSON.stringify(r).slice(0, 400));
  assert.equal(r.body.removed, true);
  assert.equal(store.store.tasks.get(t.id), null);
  const again = await del(t.id);
  assert.equal(again.status, 404);
  assert.equal(again.body.code, 'demo.not_found');
});

// ============ ④ 推送「办完没有」用 isOpenTask ============

test('④ duePushTargets：只认开放任务（done/cancelled/后台跑完都不进候选，开放到期进）', () => {
  const now = Date.now();
  const ids = {};
  for (const [key, name] of [['open', '开放到期'], ['done', '办完到期'], ['cancelled', '取消到期']]) {
    ids[key] = seedTask(name, 'due-' + key + '-').id;
    store.store.tasks.update(ids[key], { dueAt: now - 5 * MIN });
  }
  store.store.tasks.update(ids.done, { disposition: 'done' });
  store.store.tasks.update(ids.cancelled, { disposition: 'cancelled', status: 'canceled' });
  // 后台作业跑完（非 plan 且 succeeded）= 事已办完，isOpenTask 闭合
  const bg = 'auto-' + Math.random().toString(36).slice(2, 10);
  store.store.tasks.create({ id: bg, name: '后台作业跑完', status: 'succeeded', taskType: 'automation' });
  store.store.tasks.update(bg, { dueAt: now - 5 * MIN });

  const rows = duePushTargets({ actor: ACTOR, now });
  const hit = rows.map((row) => row.taskId);
  assert.ok(hit.includes(ids.open), '开放到期任务必须进候选');
  assert.ok(!hit.includes(ids.done), '已办完不推（旧契约保持）');
  assert.ok(!hit.includes(ids.cancelled), '已取消不推（isOpenTask 新闭合）');
  assert.ok(!hit.includes(bg), '后台作业跑完不推（isOpenTask 新闭合）');
});

test('④ guardianTick：到点但已取消的任务零投递（发送前复验拦下）', async (t) => {
  // demo 单库：清掉前面用例留下的任务，只留本用例的已取消任务，避免误投其他开放任务
  for (const row of store.store.tasks.list({ limit: -1 })) store.store.tasks.remove(row.id);
  const nowMs = new Date(2026, 0, 8, 8, 30).getTime();
  t.mock.method(Date, 'now', () => nowMs);
  // 订阅（与 routes-domain O14 同口径：走 push 路由建立订阅与同意）
  const clientKey = createECDH('prime256v1');
  clientKey.generateKeys();
  const sub = await call(await pushRoute.POST(mk('POST', '/api/tomorrow/push', {
    body: { endpoint: 'https://push.example/taskpage', keys: { p256dh: clientKey.getPublicKey('base64url'), auth: Buffer.alloc(16, 3).toString('base64url') } },
  })));
  assert.equal(sub.status, 200, JSON.stringify(sub).slice(0, 400));

  const task = seedTask('到点但已取消的提醒');
  store.store.tasks.update(task.id, { dueAt: nowMs - 5 * MIN });
  assert.equal((await post(task.id, { action: 'cancel' })).status, 200);

  const delivery = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 201 }));
  const r = await guardianTick({ actor: ACTOR, nowMs });
  assert.equal(r.ok, true, JSON.stringify(r).slice(0, 400));
  assert.equal((r.sent || []).length, 0, '取消的任务不投递');
  assert.equal(delivery.mock.callCount(), 0, '不产生任何传输调用');
  const skip = (r.skipped || []).find((entry) => entry && entry.taskId === task.id);
  assert.ok(skip, '取消的任务在 skipped 显式可见：' + JSON.stringify(r.skipped).slice(0, 400));
  assert.equal(skip.hold, true);
});
