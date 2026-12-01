import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import { randomUUID, createECDH } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't25-consumers-'));
const NOW = new Date(2026, 11, 1, 12).getTime();
Object.assign(process.env, {
  STORE_BACKEND: 'sqlite', STORE_DATA_DIR: dir, LEGACY_STORE_DIR: dir,
  P5_STORE_PATH: path.join(dir, 'p5.sqlite'), SCHEDULER_ENABLED: '0',
  TOMORROW_AUTHN_ENABLED: '1', TOMORROW_AUTHN_DB: path.join(dir, 'authn.sqlite'),
  TOMORROW_AUTHN_ORIGIN: 'https://tomorrow.test', TOMORROW_CANDIDATE_PIPELINE_ENABLED: '1',
  TOMORROW_STATE_PATH: path.join(dir, 'feedback.json'), TOMORROW_MEMORY_PATH: path.join(dir, 'memory.json'),
  TOMORROW_SUPPRESSION_PATH: path.join(dir, 'suppression.json'), TOMORROW_SCENE_PATH: path.join(dir, 'scene.json'),
  PUSH_SUBSCRIPTIONS_PATH: path.join(dir, 'push.json'), PUSH_VAPID_PRIVATE: Buffer.alloc(32, 7).toString('base64url'),
});
delete process.env.PUSH_VAPID_PUBLIC;
delete process.env.TOMORROW_PUSH_SELECTION_STRATEGY;
const originalFetch = globalThis.fetch;
const transport = { send: async () => { throw new Error('No external transport is permitted in this test'); } };
globalThis.fetch = (...args) => transport.send(...args);
module.registerHooks({ resolve(specifier, context, nextResolve) {
  if (specifier === 'next/server') return { url: pathToFileURL(path.join(ROOT, 'node_modules/next/server.js')).href, shortCircuit: true };
  if (specifier.startsWith('@/')) {
    const base = path.join(ROOT, specifier.slice(2));
    for (const file of [base + '.js', path.join(base, 'index.js'), base]) {
      if (fs.existsSync(file)) return { url: pathToFileURL(file).href, shortCircuit: true };
    }
  }
  return nextResolve(specifier, context);
} });

const { provisionAccount, loginAccount } = await import('./authn/index.js');
const { storeForOwner } = await import('./authn/ownerStore.js');
const { ensureSqlite } = await import('../store/sqlite.js');
const { publishCandidate } = await import('./candidatePipeline.js');
const { readPushCandidates, recheckRoutedPushCandidate } = await import('./pushCandidates.js');
const { createPushService } = await import('./pushService.js');
const { defaultFeedbackStore } = await import('./feedback.js');
const { guardianTick } = await import('./pushGuardian.js');
const feedRoute = await import('../../app/api/tomorrow/feed/route.js');
const pushRoute = await import('../../app/api/tomorrow/push/route.js');

after(() => {
  globalThis.fetch = originalFetch;
  globalThis.__todaySqlite?.close();
  delete globalThis.__todaySqlite;
  fs.rmSync(dir, { recursive: true, force: true });
});

async function account(t) {
  const clock = { now: NOW };
  t.mock.method(Date, 'now', () => clock.now);
  const username = 'consumer-' + randomUUID();
  const password = 'isolated-test-password';
  const created = await provisionAccount({ username, password });
  assert.ok(created.ok, JSON.stringify(created));
  const logged = await loginAccount({ username, password }, { now: () => clock.now });
  assert.ok(logged.ok, JSON.stringify(logged));
  return { actor: logged.actor, token: logged.token, clock };
}

function request(user, method = 'GET', body) {
  return new Request('https://tomorrow.test/api/tomorrow/' + (method === 'GET' ? 'feed' : 'push'), {
    method, headers: { cookie: 'tomorrow_session=' + user.token, 'x-requested-with': 'fetch',
      'content-type': 'application/json', 'x-tomorrow-state': 'capacity=ok;context=work;timing=yes' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

function seed(actor, title, { route = true, routeHints = {}, freshUntil = NOW + 3_600_000 } = {}) {
  const taskStore = storeForOwner(actor);
  const id = 'plan-' + randomUUID(), runId = 'run-' + randomUUID();
  const at = new Date(NOW).toISOString(), until = new Date(freshUntil).toISOString();
  assert.ok(taskStore.tasks.create({ id, name: title, description: title, taskType: 'plan', status: 'queued', createdAt: at }).ok);
  const claimed = taskStore.tasks.claimQueued({ taskId: id, now: NOW, leaseMs: 60_000, workerId: 't25-test' });
  assert.ok(claimed?.lease_token);
  assert.ok(taskStore.tasks.finishRun({ taskId: id, leaseToken: claimed.lease_token, status: 'succeeded', now: NOW,
    result: { runId, title, items: [{ what: title }], uncertainties: [], sourceText: title,
      evidence: { sourceText: title, quotes: [title], refs: ['item:0'], occurredAt: at, freshUntil: until } } }).ok);
  let published;
  if (route) {
    published = publishCandidate({ actor, sourceKind: 'plan', sourceId: runId, source: { id: runId, name: '本地计划' },
      payload: { fact: title, evidences: [{ text: title, observedAt: at }], freshUntil: until },
      routeHints, target: { type: 'task', id }, now: NOW });
    assert.ok(published.ok, JSON.stringify(published));
  }
  return { id, runId, published };
}

function subscribe(actor) {
  const ec = createECDH('prime256v1'); ec.generateKeys();
  assert.ok(createPushService().upsertSubscription({ actor, subscription: {
    endpoint: 'https://push.example/' + actor,
    keys: { p256dh: ec.getPublicKey('base64url'), auth: Buffer.alloc(16, 4).toString('base64url') },
  } }).ok);
}

test('T2.5 关闭时损坏路由表不触发读取，Feed 和旧推送候选保持原响应', async (t) => {
  const user = await account(t);
  seed(user.actor, '关闭开关时仍可读取旧任务', { route: false });
  process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED = '0';
  t.after(() => { process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED = '1'; });
  const before = await (await feedRoute.GET(request(user))).json();
  const pushBefore = readPushCandidates({ actor: user.actor, now: NOW });
  const db = ensureSqlite();
  db.exec('ALTER TABLE tomorrow_route_queue RENAME TO consumer_queue_unavailable');
  try {
    assert.deepEqual(await (await feedRoute.GET(request(user))).json(), before);
    assert.deepEqual(readPushCandidates({ actor: user.actor, now: NOW }), pushBefore);
    process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED = '1';
    assert.equal((await feedRoute.GET(request(user))).status, 503);
    assert.equal(readPushCandidates({ actor: user.actor, now: NOW }).ok, false);
  } finally { db.exec('ALTER TABLE consumer_queue_unavailable RENAME TO tomorrow_route_queue'); }
});

test('T2.5 读取后新增忽略：发送前复验拦住，并在撤回后重新消费当前路由', async (t) => {
  const user = await account(t), item = seed(user.actor, '发送前要读取最新反馈');
  const initial = readPushCandidates({ actor: user.actor, now: NOW });
  assert.ok(initial.entries.some(e => e.taskId === item.id));
  const feedback = defaultFeedbackStore().recordFeedback({ actor: user.actor, taskId: item.id, kind: 'dismiss' });
  assert.ok(feedback.ok);
  const blocked = recheckRoutedPushCandidate({ actor: user.actor, taskId: item.id, now: NOW });
  assert.equal(blocked.hold, true); assert.equal(blocked.code, 'user_dismiss');
  assert.ok(defaultFeedbackStore().revokeFeedback({ actor: user.actor, feedbackId: feedback.feedback.feedbackId }).ok);
  assert.equal(recheckRoutedPushCandidate({ actor: user.actor, taskId: item.id, now: NOW }).hold, false);
});

test('T2.5 手动推送在首条网络请求期间收到忽略，后续任务零发送', async (t) => {
  const user = await account(t);
  const first = seed(user.actor, '先发送这条'), second = seed(user.actor, '随后被忽略这条');
  subscribe(user.actor);
  const send = t.mock.method(transport, 'send', async () => {
    assert.ok(defaultFeedbackStore().recordFeedback({ actor: user.actor, taskId: second.id, kind: 'dismiss' }).ok);
    return new Response(null, { status: 201 });
  });
  const response = await pushRoute.POST(request(user, 'POST', { action: 'send' }));
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  assert.equal(send.mock.callCount(), 1);
  assert.deepEqual(body.sent.map(e => e.taskId), [first.id]);
  assert.ok(body.skipped.some(e => e.taskId === second.id && e.hold === true && e.code === 'user_dismiss'));
});

test('T2.5 守护首条发送失败后时效跨界，第二条发送前过期即拦住', async (t) => {
  const user = await account(t);
  seed(user.actor, '先失败的发送');
  const expiring = seed(user.actor, '途中到期的候选', { freshUntil: NOW + 1000 });
  subscribe(user.actor);
  const send = t.mock.method(transport, 'send', async () => {
    user.clock.now += 1000;
    return new Response(null, { status: 503 });
  });
  const result = await guardianTick({ actor: user.actor, nowMs: NOW });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(send.mock.callCount(), 1);
  assert.ok(result.skipped.some(e => e.taskId === expiring.id && e.hold === true && e.code === 'candidate_ineligible'));
});

test('T2.5 已在候选快照中的路由转为拒绝后不得派发，也不能跨 actor 使用 taskId', async (t) => {
  const user = await account(t), item = seed(user.actor, '路由随后被撤销');
  assert.ok(readPushCandidates({ actor: user.actor, now: NOW }).entries.some(e => e.taskId === item.id));
  assert.equal(recheckRoutedPushCandidate({ actor: 'another-actor', taskId: item.id, now: NOW }).hold, true);
  ensureSqlite().prepare("UPDATE tomorrow_candidate_routes SET lane='refuse', reason_code='refused_taboo' WHERE actor=? AND candidate_id=?").run(user.actor, item.published.candidateId);
  const after = recheckRoutedPushCandidate({ actor: user.actor, taskId: item.id, now: NOW });
  assert.ok(after.ok === false || after.hold === true);
});

test('T2.5 反馈存储损坏：启用的 Feed 和两个发送入口均显式停发', async (t) => {
  const user = await account(t); seed(user.actor, '损坏时不准放行'); subscribe(user.actor);
  const file = defaultFeedbackStore().filePath;
  const previous = fs.existsSync(file) ? fs.readFileSync(file) : null;
  const send = t.mock.method(transport, 'send', async () => { throw new Error('must not send'); });
  fs.writeFileSync(file, '{');
  try {
    const feed = await feedRoute.GET(request(user));
    assert.equal(feed.status, 503); assert.equal((await feed.json()).code, 'feedback.storage_error');
    assert.equal((await pushRoute.POST(request(user, 'POST', { action: 'send' }))).status, 503);
    assert.equal((await guardianTick({ actor: user.actor, nowMs: NOW })).ok, false);
    assert.equal(send.mock.callCount(), 0);
  } finally { if (previous) fs.writeFileSync(file, previous); else fs.unlinkSync(file); }
});
