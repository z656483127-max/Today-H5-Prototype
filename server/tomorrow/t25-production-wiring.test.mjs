// T2.5 production seams: real Next handlers, real owner cookies and isolated SQLite.
// Only the final Web Push transport is replaced. Admission, routing and queue reads are real.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import { createECDH } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tomorrow-t25-http-'));
const ENV_KEYS = {
  STORE_DATA_DIR: 'store', LEGACY_STORE_DIR: 'legacy', P5_STORE_PATH: 'p5.sqlite',
  TOMORROW_STATE_PATH: 'feedback.json', TOMORROW_MEMORY_PATH: 'memory.json',
  TOMORROW_MESSAGES_PATH: 'messages.json', TOMORROW_SCENE_PATH: 'scene.json',
  TOMORROW_SUPPRESSION_PATH: 'suppression.json', TOMORROW_CALENDAR_PATH: 'calendar.json',
  TOMORROW_AUTHN_DB: 'authn.sqlite', PUSH_SUBSCRIPTIONS_PATH: 'push.json',
};
for (const [key, relative] of Object.entries(ENV_KEYS)) process.env[key] = path.join(dir, relative);
Object.assign(process.env, {
  STORE_BACKEND: 'sqlite', TOMORROW_AUTHN_ENABLED: '1', TOMORROW_PLANNER_MODE: 'rule',
  SCHEDULER_ENABLED: '0', REAL_EXECUTION: '0', REAL_OBSERVATION: '0', EXTERNAL_ACTION: '0',
  P5_SESSION_SECRET: 't25-isolated-session-secret-not-production',
});
delete process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED;
delete process.env.TOMORROW_DEMO_ACTOR;

// Keep authentication, freshness and both notification entrypoints on the same eligible clock.
const wallClock = Date.now;
const date = new Date();
date.setHours(10, 0, 0, 0);
const NOW = date.getTime();
Date.now = () => NOW;
const originalFetch = globalThis.fetch;
const deliveries = [];
globalThis.fetch = async (...args) => {
  deliveries.push(args);
  return new Response(null, { status: 201 });
};

module.registerHooks({
  resolve(specifier, context, next) {
    // Realpath preserves Node's CJS interop when this checkout shares node_modules through a junction.
    if (specifier === 'next/server') return { url: pathToFileURL(fs.realpathSync(path.join(ROOT, 'node_modules/next/server.js'))).href, shortCircuit: true };
    if (specifier.startsWith('@/')) {
      const base = path.join(ROOT, specifier.slice(2));
      for (const candidate of [base + '.js', path.join(base, 'index.js')]) {
        if (fs.existsSync(candidate)) return { url: pathToFileURL(candidate).href, shortCircuit: true };
      }
    }
    return next(specifier, context);
  },
});

const { ensureSqlite } = await import('../store/sqlite.js');
const { provisionAccount } = await import('./authn/index.js');
const { storeForOwner } = await import('./authn/ownerStore.js');
const { deriveVapidPublic, createPushService } = await import('./pushService.js');
process.env.PUSH_VAPID_PRIVATE = Buffer.alloc(32, 7).toString('base64url');
process.env.PUSH_VAPID_PUBLIC = deriveVapidPublic(process.env.PUSH_VAPID_PRIVATE);
const route = (name) => import(pathToFileURL(path.join(ROOT, 'app/api/tomorrow', name, 'route.js')).href);
const loginRoute = await route('authn/login');
const planRoute = await route('plan');
const confirmRoute = await route('plan/confirm');
const feedRoute = await route('feed');
const taskRoute = await route('tasks/[taskId]');
const runRoute = await route('runs/[runId]');
const pushRoute = await route('push');
const feedbackRoute = await route('feedback');
const feedbackIdRoute = await route('feedback/[id]');
const taskStateRoute = await route('tasks/[taskId]/state');
const suppressionRoute = await route('suppression');
const candidatesRoute = await route('candidates');
const tickRoute = await route('push/tick');
const { middleware } = await import('../../middleware.js');
const { guardianTick } = await import('./pushGuardian.js');

after(() => {
  Date.now = wallClock;
  globalThis.fetch = originalFetch;
  globalThis.__todaySqlite?.close();
  delete globalThis.__todaySqlite;
  fs.rmSync(dir, { recursive: true, force: true });
});

const origin = 'https://tomorrow.test';
let serial = 0;
const request = (method, endpoint, owner, body) => new Request(origin + '/api/tomorrow/' + endpoint, {
  method,
  headers: {
    ...(owner ? { cookie: owner.cookie, 'x-tomorrow-owner': owner.actor } : {}),
    ...(body === undefined ? {} : { 'content-type': 'application/json', 'x-requested-with': 'fetch', origin }),
  },
  body: body === undefined ? undefined : JSON.stringify(body),
});
const read = async response => ({ status: response.status, body: await response.json() });
async function owner() {
  const username = 't25-user-' + (++serial);
  const password = 't25-isolated-owner-password';
  const created = await provisionAccount({ username, password });
  assert.equal(created.ok, true);
  const login = await loginRoute.POST(request('POST', 'authn/login', null, { username, password }));
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie')?.split(';')[0];
  assert.ok(cookie?.startsWith('tomorrow_session='));
  return { actor: created.ownerId, cookie };
}
async function preview(who, suffix = 'default') {
  const result = await read(await planRoute.POST(request('POST', 'plan', who, {
    text: '今天整理验收资料 ' + suffix, operationId: 't25-' + suffix,
  })));
  assert.equal(result.status, 200, JSON.stringify(result.body));
  return result.body;
}
const confirm = (who, draft) => confirmRoute.POST(request('POST', 'plan/confirm', who, {
  runId: draft.runId, draftVersion: draft.draftVersion, decision: 'approved',
}));
const feed = async who => read(await feedRoute.GET(request('GET', 'feed', who)));
async function complete(who, suffix) {
  const draft = await preview(who, suffix);
  const saved = await read(await confirm(who, draft));
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.ok(saved.body.taskId);
  return { draft, saved: saved.body };
}
function rowsFor(who, table) {
  const db = ensureSqlite();
  if (!db.prepare('SELECT name FROM sqlite_master WHERE type=? AND name=?').get('table', table)) return [];
  return db.prepare('SELECT * FROM ' + table + ' WHERE actor=?').all(who.actor);
}
function records(who) {
  return {
    candidates: rowsFor(who, 'tomorrow_admission_candidates'),
    routes: rowsFor(who, 'tomorrow_candidate_routes'),
    queue: rowsFor(who, 'tomorrow_route_queue'),
  };
}
async function subscribe(who) {
  const key = createECDH('prime256v1');
  key.generateKeys();
  const result = await read(await pushRoute.POST(request('POST', 'push', who, {
    endpoint: 'https://push.example/' + who.actor,
    keys: { p256dh: key.getPublicKey('base64url'), auth: Buffer.alloc(16, 3).toString('base64url') },
  })));
  assert.equal(result.status, 200, JSON.stringify(result.body));
}
const manualPush = async who => read(await pushRoute.POST(request('POST', 'push', who, { action: 'send' })));
async function zeroPush(who, taskIds, nowMs = NOW) {
  const before = deliveries.length;
  const manual = await manualPush(who);
  const guardian = await guardianTick({ actor: who.actor, nowMs });
  assert.equal(manual.status, 200, JSON.stringify(manual.body));
  assert.equal(guardian.ok, true, JSON.stringify(guardian));
  for (const id of taskIds) {
    assert.equal(manual.body.sent.some(x => x.taskId === id), false);
    assert.equal(guardian.sent?.some(x => x.taskId === id) ?? false, false);
  }
  assert.equal(deliveries.length, before, 'a configured, subscribed sender must receive zero calls');
}

test('T2.5 default-off: unset and 0 return identical old confirm/feed bytes and do not publish', async () => {
  delete process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED;
  const who = await owner();
  const { draft, saved } = await complete(who, 'disabled');
  const confirmUnset = await (await confirm(who, draft)).text();
  const feedUnset = await (await feedRoute.GET(request('GET', 'feed', who))).text();
  assert.ok(JSON.parse(feedUnset).items.some(x => x.id === saved.taskId));
  process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED = '0';
  assert.equal(await (await confirm(who, draft)).text(), confirmUnset);
  assert.equal(await (await feedRoute.GET(request('GET', 'feed', who))).text(), feedUnset);
  assert.deepEqual(records(who), { candidates: [], routes: [], queue: [] });
});

test('T2.5 enabled: plan/confirm publishes one owned persistent route that Feed consumes after reconnect', async () => {
  process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED = '1';
  const who = await owner();
  const { draft, saved } = await complete(who, 'roundtrip');
  const snapshot = records(who);
  assert.equal(snapshot.candidates.length, 1);
  assert.equal(snapshot.routes.length, 1);
  assert.equal(snapshot.queue.length, 1);
  const [entry] = snapshot.routes;
  assert.equal(entry.actor, who.actor);
  assert.equal(entry.source_kind, 'plan');
  assert.equal(entry.source_id, draft.runId);
  assert.equal(entry.candidate_id, snapshot.candidates[0].id);
  assert.equal(entry.target_type, 'task');
  assert.equal(entry.target_id, saved.taskId);
  assert.ok(['fast', 'queue'].includes(entry.lane));
  assert.equal(snapshot.queue[0].candidate_id, entry.candidate_id);
  const first = await feed(who);
  assert.equal(first.status, 200);
  assert.ok(first.body.items.some(x => x.id === saved.taskId));
  globalThis.__todaySqlite.close();
  delete globalThis.__todaySqlite;
  assert.deepEqual(records(who), snapshot, 'queue must survive reopening its SQLite connection');
  const reopened = await feed(who);
  assert.equal(reopened.status, 200);
  assert.ok(reopened.body.items.some(x => x.id === saved.taskId));
});

test('T2.5 repeated serial and concurrent confirmation converge to one task/candidate/queue entry', async () => {
  process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED = '1';
  const who = await owner();
  const draft = await preview(who, 'retry-concurrent');
  const concurrent = await Promise.all([confirm(who, draft).then(read), confirm(who, draft).then(read)]);
  for (const r of concurrent) assert.ok([200, 409].includes(r.status), JSON.stringify(r.body));
  const success = concurrent.find(r => r.status === 200);
  assert.ok(success, 'at least one confirmation must complete');
  for (let i = 0; i < 2; i++) {
    const retry = await read(await confirm(who, draft));
    assert.equal(retry.status, 200);
    assert.equal(retry.body.taskId, success.body.taskId);
  }
  const persisted = records(who);
  assert.equal(persisted.candidates.length, 1);
  assert.equal(persisted.routes.length, 1);
  assert.equal(persisted.queue.length, 1);
  assert.equal(storeForOwner(who.actor).tasks.list({ limit: 100 }).length, 1);
});

test('T2.5 real A/B login: identical operation IDs remain isolated through confirmation and Feed', async () => {
  process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED = '1';
  const a = await owner();
  const b = await owner();
  const pa = await complete(a, 'shared-operation');
  const pb = await complete(b, 'shared-operation');
  assert.notEqual(pa.saved.taskId, pb.saved.taskId);
  assert.notEqual(pa.draft.runId, pb.draft.runId);
  for (const [viewer, mine, other] of [[a, pa, pb], [b, pb, pa]]) {
    const result = await feed(viewer);
    assert.equal(result.status, 200);
    assert.ok(result.body.items.some(x => x.id === mine.saved.taskId));
    assert.equal(result.body.items.some(x => x.id === other.saved.taskId), false);
    const task = await taskRoute.GET(request('GET', 'tasks/' + other.saved.taskId, viewer), {
      params: Promise.resolve({ taskId: other.saved.taskId }),
    });
    const run = await runRoute.GET(request('GET', 'runs/' + other.draft.runId, viewer), {
      params: Promise.resolve({ runId: other.draft.runId }),
    });
    assert.ok([403, 404].includes(task.status));
    assert.ok([403, 404].includes(run.status));
    assert.ok([403, 404].includes((await confirm(viewer, other.draft)).status));
    const snapshot = records(viewer);
    assert.equal(snapshot.queue.length, 1);
    assert.equal(snapshot.queue[0].target_id, mine.saved.taskId);
  }
});

test('T2.5 expired frozen plan is explicitly refused by real confirm and never reaches Feed or either sender', async () => {
  process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED = '1';
  const who = await owner();
  await subscribe(who);
  const draft = await preview(who, 'expired');
  const frozen = structuredClone(draft.draft);
  frozen.evidence.freshUntil = new Date(NOW - 1).toISOString();
  ensureSqlite().prepare('UPDATE runs SET draft_json=? WHERE id=?').run(JSON.stringify(frozen), draft.runId);
  const denied = await read(await confirm(who, draft));
  assert.ok(denied.status >= 400 && denied.status < 600, JSON.stringify(denied));
  assert.equal(denied.body.ok, false);
  assert.equal(denied.body.reasonCode, 'refused_stale');
  const taskId = storeForOwner(who.actor).runs.get(draft.runId).taskId;
  assert.ok(taskId);
  const persisted = records(who);
  assert.equal(persisted.queue.length, 0);
  assert.equal(persisted.routes[0]?.lane, 'refuse');
  const result = await feed(who);
  assert.equal(result.status, 200);
  assert.equal(result.body.items.some(x => x.id === taskId), false);
  await zeroPush(who, [taskId]);
});

test('T2.5 hard L1 refusals keep already-existing tasks out of Feed and both subscribed push entrypoints', async () => {
  process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED = '1';
  const { publishCandidate } = await import('./candidatePipeline.js');
  const who = await owner();
  await subscribe(who);
  const rejected = [];
  const cases = [
    [{ taboo: true }, 'refused_taboo'], [{ suppressed: true }, 'refused_suppressed'],
    [{ duplicateOf: 'known-existing-candidate' }, 'refused_duplicate'], [{ quality: 'low' }, 'refused_low_quality'],
  ];
  for (const [hints, expected] of cases) {
    process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED = '0';
    const { draft, saved } = await complete(who, 'hard-' + expected);
    process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED = '1';
    const publication = await publishCandidate({
      actor: who.actor, sourceKind: 'plan', sourceId: draft.runId, source: 'confirmed-plan',
      payload: { fact: saved.task.description, evidences: [{ text: saved.task.description, observedAt: new Date(NOW).toISOString() }], freshUntil: new Date(NOW + 3600000).toISOString() },
      routeHints: { score: 100, ...hints }, target: { type: 'task', id: saved.taskId }, now: NOW,
    });
    assert.equal(publication.ok, false, JSON.stringify(publication));
    assert.equal(publication.reasonCode, expected);
    rejected.push(saved.taskId);
  }
  const persisted = records(who);
  assert.equal(persisted.routes.length, cases.length);
  assert.ok(persisted.routes.every(r => r.lane === 'refuse'));
  assert.equal(persisted.queue.length, 0);
  const result = await feed(who);
  assert.equal(result.status, 200);
  for (const id of rejected) assert.equal(result.body.items.some(x => x.id === id), false);
  await zeroPush(who, rejected);
  // Positive control: this exact subscription and transport can deliver an eligible plan.
  const allowed = await complete(who, 'hard-positive-control');
  const before = deliveries.length;
  const sent = await manualPush(who);
  assert.equal(sent.status, 200);
  assert.ok(sent.body.sent.some(x => x.taskId === allowed.saved.taskId));
  assert.equal(deliveries.length, before + 1);
});

test('T2.5 queued evidence expires at the exact boundary; refresh and confirm replay never renew its freshness', async () => {
  process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED = '1';
  const who = await owner();
  await subscribe(who);
  const draft = await preview(who, 'read-time-expiry');
  const frozen = structuredClone(draft.draft);
  frozen.evidence.freshUntil = new Date(NOW + 1).toISOString();
  ensureSqlite().prepare('UPDATE runs SET draft_json=? WHERE id=?').run(JSON.stringify(frozen), draft.runId);
  const saved = await read(await confirm(who, draft));
  assert.equal(saved.status, 200, JSON.stringify(saved));
  assert.ok((await feed(who)).body.items.some(x => x.id === saved.body.taskId));
  const snapshot = records(who);
  Date.now = () => NOW + 1;
  try {
    const expired = await feed(who);
    assert.equal(expired.status, 200);
    assert.equal(expired.body.items.some(x => x.id === saved.body.taskId), false);
    await zeroPush(who, [saved.body.taskId], NOW + 1);
    await confirm(who, draft);
    assert.deepEqual(records(who), snapshot, 'replayed source must not renew its TTL or duplicate the durable queue');
    assert.equal((await feed(who)).body.items.some(x => x.id === saved.body.taskId), false);
  } finally { Date.now = () => NOW; }
});

test('T2.5 revocable feedback, mute, defer and topic suppression never become permanent source refusals', async (t) => {
  for (const kind of ['dismiss', 'not_interested', 'muted', 'deferred', 'theme']) {
    await t.test(kind, async () => {
      process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED = '0';
      const who = await owner();
      await subscribe(who);
      const { draft, saved } = await complete(who, 'reversible-' + kind);
      let revoke;
      if (kind === 'dismiss' || kind === 'not_interested') {
        const created = await read(await feedbackRoute.POST(request('POST', 'feedback', who, { kind, taskId: saved.taskId })));
        assert.equal(created.status, 200, JSON.stringify(created));
        const id = created.body.feedback.feedbackId;
        revoke = () => feedbackIdRoute.DELETE(request('DELETE', 'feedback/' + id, who, {}), { params: Promise.resolve({ id }) });
      } else if (kind === 'theme') {
        const created = await read(await suppressionRoute.POST(request('POST', 'suppression', who, {
          scope: 'theme', topic: saved.task.name, reason: '本次暂缓呈现',
        })));
        assert.equal(created.status, 201, JSON.stringify(created));
        revoke = () => suppressionRoute.DELETE(request('DELETE', 'suppression', who, { id: created.body.rule.id }));
      } else {
        const set = state => taskStateRoute.POST(request('POST', 'tasks/' + saved.taskId + '/state', who, { state }), {
          params: Promise.resolve({ taskId: saved.taskId }),
        });
        assert.equal((await set(kind)).status, 200);
        revoke = () => set('pending');
      }
      process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED = '1';
      const firstPublication = await read(await confirm(who, draft));
      assert.equal(firstPublication.status, 200, JSON.stringify(firstPublication));
      const snapshot = records(who);
      assert.equal(snapshot.routes.length, 1);
      assert.ok(['fast', 'queue'].includes(snapshot.routes[0].lane));
      assert.notEqual(snapshot.routes[0].reason_code, 'refused_suppressed');
      assert.equal(snapshot.queue.length, 1);
      const held = await feed(who);
      assert.equal(held.status, 200);
      const beforeCard = held.body.items.find(x => x.id === saved.taskId);
      assert.equal(['give_now', 'give_brief'].includes(beforeCard?.decision), false);
      await zeroPush(who, [saved.taskId]);
      assert.equal((await revoke()).status, 200);
      const replay = await read(await confirm(who, draft));
      assert.equal(replay.status, 200, JSON.stringify(replay));
      assert.deepEqual(records(who), snapshot, 'retraction changes the live presentation guard, never the source identity');
      const restored = await feed(who);
      assert.equal(restored.status, 200);
      const card = restored.body.items.find(x => x.id === saved.taskId);
      assert.ok(['give_now', 'give_brief'].includes(card?.decision), JSON.stringify(card));
      const beforeSend = deliveries.length;
      const sent = await manualPush(who);
      assert.equal(sent.status, 200, JSON.stringify(sent));
      assert.ok(sent.body.sent.some(x => x.taskId === saved.taskId));
      assert.equal(deliveries.length, beforeSend + 1);
    });
  }
});

test('T2.5 queue INSERT failure fails closed after task commit; exact confirm retry repairs one seam', async () => {
  process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED = '1';
  const who = await owner();
  await subscribe(who);
  const draft = await preview(who, 'queue-write-failure');
  const db = ensureSqlite();
  db.exec("CREATE TEMP TRIGGER t25_block_queue BEFORE INSERT ON tomorrow_route_queue BEGIN SELECT RAISE(ABORT,'t25 queue write denied'); END");
  let taskId;
  try {
    const failed = await read(await confirm(who, draft));
    assert.equal(failed.status, 503, JSON.stringify(failed));
    assert.equal(failed.body.ok, false);
    assert.equal(failed.body.taskCommitted, true);
    assert.equal(typeof failed.body.code, 'string');
    taskId = storeForOwner(who.actor).runs.get(draft.runId).taskId;
    assert.ok(taskId);
    assert.equal(storeForOwner(who.actor).tasks.get(taskId).status, 'succeeded');
    assert.deepEqual(records(who), { candidates: [], routes: [], queue: [] }, 'candidate + route + queue must roll back together');
    const hidden = await feed(who);
    assert.equal(hidden.status, 200);
    assert.equal(hidden.body.items.some(x => x.id === taskId), false);
    await zeroPush(who, [taskId]);
  } finally { db.exec('DROP TRIGGER t25_block_queue'); }
  const recovered = await read(await confirm(who, draft));
  assert.equal(recovered.status, 200, JSON.stringify(recovered));
  assert.equal(recovered.body.taskId, taskId);
  const replay = await read(await confirm(who, draft));
  assert.equal(replay.status, 200);
  assert.equal(replay.body.taskId, taskId);
  const persisted = records(who);
  assert.equal(persisted.candidates.length, 1);
  assert.equal(persisted.routes.length, 1);
  assert.equal(persisted.queue.length, 1);
  assert.ok((await feed(who)).body.items.some(x => x.id === taskId));
});

test('T2.5 persistent queue read failure stops Feed, manual push and guardian; no legacy fallback', async () => {
  process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED = '1';
  const who = await owner();
  await subscribe(who);
  const { saved } = await complete(who, 'queue-read-failure');
  const db = ensureSqlite();
  db.exec('ALTER TABLE tomorrow_route_queue RENAME TO t25_unavailable_queue');
  const before = deliveries.length;
  try {
    const blockedFeed = await feed(who);
    assert.equal(blockedFeed.status, 503, JSON.stringify(blockedFeed));
    assert.equal(blockedFeed.body.ok, false);
    assert.equal(typeof blockedFeed.body.code, 'string');
    const manual = await manualPush(who);
    assert.equal(manual.status, 503, JSON.stringify(manual));
    assert.equal(manual.body.ok, false);
    const guardian = await guardianTick({ actor: who.actor, nowMs: NOW });
    assert.equal(guardian.ok, false, JSON.stringify(guardian));
    assert.equal(deliveries.length, before);
  } finally { db.exec('ALTER TABLE t25_unavailable_queue RENAME TO tomorrow_route_queue'); }
  const restored = await feed(who);
  assert.equal(restored.status, 200);
  assert.ok(restored.body.items.some(x => x.id === saved.taskId));
});

test('T2.5 receipt observation requires login and never exposes the other account candidate/source/target IDs', async () => {
  process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED = '1';
  const a = await owner(), b = await owner();
  await complete(a, 'receipt-a1');
  await complete(a, 'receipt-a2');
  await complete(b, 'receipt-b1');
  const aIds = records(a), bIds = records(b);
  const withoutLogin = await read(await candidatesRoute.GET(request('GET', 'candidates')));
  assert.equal(withoutLogin.status, 401);
  const stale = await read(await candidatesRoute.GET(request('GET', 'candidates', {
    actor: a.actor, cookie: 'tomorrow_session=' + 'x'.repeat(43),
  })));
  assert.equal(stale.status, 401);
  for (const [viewer, mine, other] of [[a, aIds, bIds], [b, bIds, aIds]]) {
    const response = await candidatesRoute.GET(request('GET', 'candidates?actor=' + other.routes[0].actor + '&ownerId=' + other.routes[0].actor, viewer));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    assert.equal(response.headers.get('vary'), 'Cookie, x-tomorrow-owner');
    const raw = await response.text(), result = JSON.parse(raw);
    assert.equal(result.ok, true);
    assert.deepEqual(result.items.map(x => x.candidateId).sort(), mine.candidates.map(x => x.id).sort());
    for (const item of result.items) {
      assert.equal(typeof item.queued, 'boolean');
      assert.equal(item.queued, true);
      assert.equal(item.sourceKind, 'plan');
      assert.equal(item.targetType, 'task');
      for (const key of ['fact', 'evidences', 'payload', 'password', 'token', 'cookie']) assert.equal(key in item, false);
    }
    for (const row of other.routes) {
      assert.equal(raw.includes(row.candidate_id), false);
      assert.equal(raw.includes(row.source_id), false);
      assert.equal(raw.includes(row.target_id), false);
    }
    const mismatch = request('GET', 'candidates', viewer);
    mismatch.headers.set('x-tomorrow-owner', other.routes[0].actor);
    const denied = await read(await candidatesRoute.GET(mismatch));
    assert.equal(denied.status, 403);
    assert.equal(denied.body.code, 'authn.owner_mismatch');
  }
  for (const flag of [undefined, '0']) {
    if (flag === undefined) delete process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED;
    else process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED = flag;
    const disabled = await read(await candidatesRoute.GET(request('GET', 'candidates', a)));
    assert.equal(disabled.status, 404);
    assert.equal(disabled.body.ok, false);
    assert.equal(disabled.body.code, 'candidate.disabled');
    assert.equal('items' in disabled.body, false);
  }
  process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED = '1';
});

test('T2.5 receipt limits reject invalid values and broken storage returns explicit failure without candidate data', async () => {
  process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED = '1';
  const who = await owner();
  await complete(who, 'receipt-limit-1');
  await complete(who, 'receipt-limit-2');
  const before = records(who);
  for (const [limit, count] of [[1, 1], [2, 2], [200, 2]]) {
    const result = await read(await candidatesRoute.GET(request('GET', 'candidates?limit=' + limit, who)));
    assert.equal(result.status, 200);
    assert.equal(result.body.items.length, count);
  }
  for (const value of ['', '0', '-1', '201', '1.5', 'NaN', 'Infinity', 'abc']) {
    const result = await read(await candidatesRoute.GET(request('GET', 'candidates?limit=' + value, who)));
    assert.equal(result.status, 400, JSON.stringify({ value, result }));
    assert.equal(result.body.ok, false);
    assert.equal(typeof result.body.code, 'string');
    assert.equal('items' in result.body, false);
  }
  assert.deepEqual(records(who), before, 'receipt observation is read only');
  const db = ensureSqlite();
  db.exec('ALTER TABLE tomorrow_candidate_routes RENAME TO t25_receipts_unavailable');
  try {
    const response = await candidatesRoute.GET(request('GET', 'candidates', who));
    const raw = await response.text(), body = JSON.parse(raw);
    assert.equal(response.status, 503);
    assert.equal(body.ok, false);
    assert.equal(body.code, 'candidate_queue.storage_error');
    assert.equal('items' in body, false);
    for (const candidate of before.candidates) assert.equal(raw.includes(candidate.id), false);
  } finally { db.exec('ALTER TABLE t25_receipts_unavailable RENAME TO tomorrow_candidate_routes'); }
});

test('T2.5 middleware availability in account mode: candidates is registered in SCOPED_APIS, push/push-tick open only when the switch equals 1', async (t) => {
  t.mock.method(console, 'log', () => {});
  const exact = ['candidates', 'push', 'push/tick'];
  const run = endpoint => middleware(new Request(origin + '/api/tomorrow/' + endpoint));
  const originalAuthn = process.env.TOMORROW_AUTHN_ENABLED;
  const originalFlag = process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED;
  t.after(() => {
    process.env.TOMORROW_AUTHN_ENABLED = originalAuthn;
    if (originalFlag === undefined) delete process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED;
    else process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED = originalFlag;
  });
  process.env.TOMORROW_AUTHN_ENABLED = '1';
  for (const flag of [undefined, '0', 'true', 'false']) {
    if (flag === undefined) delete process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED;
    else process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED = flag;
    // 2026-12-07 接口层修复：candidates 已登记 SCOPED_APIS，可用性不再依赖候选管线开关；
    // 开关关时也应先过可用性门禁、无会话回 401（旧接线 404 route_unavailable 即生产 404 根因）。
    const candidates = await run('candidates');
    assert.equal(candidates.status, 401, 'candidates 已登记：无会话 401（不得再 404）');
    assert.equal((await candidates.json()).code, 'authn.unauthorized');
    // 设备推送回调仍按开关保持 demo contract：开关关 = 可用性门禁 404。
    for (const endpoint of ['push', 'push/tick']) {
      const blocked = await run(endpoint);
      assert.equal(blocked.status, 404);
      assert.equal((await blocked.json()).code, 'authn.route_unavailable');
    }
  }
  process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED = '1';
  // P0 page protection: the switch opens push/push-tick past the availability gate,
  // but an unauthenticated request now answers 401 instead of passing through.
  for (const endpoint of exact) {
    const opened = await run(endpoint);
    assert.equal(opened.status, 401);
    assert.equal((await opened.json()).code, 'authn.unauthorized');
    assert.equal(opened.headers.get('cache-control'), 'private, no-store');
  }
  // 已登记前缀 candidates/* 先过门禁（401）；未登记前缀（含 candidates-extra / push*）仍 404。
  for (const endpoint of ['candidates/', 'candidates/other']) {
    assert.equal((await run(endpoint)).status, 401, endpoint + ' 属已登记 candidates 前缀');
  }
  for (const endpoint of ['candidates-extra', 'push/', 'push/other', 'push/tick/', 'push/tick/other', 'push-other']) {
    assert.equal((await run(endpoint)).status, 404, endpoint);
  }
  assert.equal((await run('feed')).status, 401, 'scoped business APIs answer 401 without a session');
  process.env.TOMORROW_AUTHN_ENABLED = '0';
  delete process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED;
  for (const endpoint of exact) assert.equal((await run(endpoint)).headers.get('x-middleware-next'), '1', 'single-owner legacy middleware remains unchanged');
});

test('T2.5 guardian token is required before actor enumeration; owner cookies cannot authorize global tick', async (t) => {
  process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED = '1';
  const a = await owner(), b = await owner();
  await complete(a, 'guardian-token-a');
  await complete(b, 'guardian-token-b');
  const oldPath = process.env.PUSH_SUBSCRIPTIONS_PATH;
  const oldToken = process.env.GUARDIAN_TOKEN;
  const isolatedPush = path.join(dir, 'guardian-token-test.json');
  process.env.PUSH_SUBSCRIPTIONS_PATH = isolatedPush;
  t.after(() => {
    process.env.PUSH_SUBSCRIPTIONS_PATH = oldPath;
    if (oldToken === undefined) delete process.env.GUARDIAN_TOKEN;
    else process.env.GUARDIAN_TOKEN = oldToken;
  });
  for (const who of [a, b]) {
    const key = createECDH('prime256v1'); key.generateKeys();
    const created = createPushService().upsertSubscription({ actor: who.actor, subscription: {
      endpoint: 'https://push.example/tick-' + who.actor,
      keys: { p256dh: key.getPublicKey('base64url'), auth: Buffer.alloc(16, 9).toString('base64url') },
    } });
    assert.equal(created.ok, true);
  }
  let enumerations = 0;
  const originalRead = fs.readFileSync;
  t.mock.method(fs, 'readFileSync', function (file, ...args) {
    if (String(file) === isolatedPush) enumerations++;
    return originalRead.call(this, file, ...args);
  });
  const callTick = async token => {
    const req = request('POST', 'push/tick', a, {});
    if (token !== undefined) req.headers.set('x-guardian-token', token);
    return read(await tickRoute.POST(req));
  };
  const before = deliveries.length;
  delete process.env.GUARDIAN_TOKEN;
  const unconfigured = await callTick('cannot-enable-guardian');
  assert.equal(unconfigured.status, 503);
  assert.equal(unconfigured.body.ok, false);
  assert.equal(unconfigured.body.code, 'guardian.unconfigured');
  process.env.GUARDIAN_TOKEN = 't25-internal-guardian-control-token';
  for (const token of [undefined, '', 'wrong', process.env.GUARDIAN_TOKEN + 'x', 'x' + process.env.GUARDIAN_TOKEN.slice(1), 'é']) {
    const denied = await callTick(token);
    assert.equal(denied.status, 403);
    assert.equal(denied.body.ok, false);
    assert.equal('actors' in denied.body, false);
    assert.equal('results' in denied.body, false);
    assert.equal(JSON.stringify(denied.body).includes(a.actor), false);
    assert.equal(JSON.stringify(denied.body).includes(b.actor), false);
  }
  assert.equal(enumerations, 0, 'missing or invalid internal token must not inspect the actor/subscription store');
  assert.equal(deliveries.length, before);
  const accepted = await callTick(process.env.GUARDIAN_TOKEN);
  assert.equal(accepted.status, 200, JSON.stringify(accepted));
  assert.equal(accepted.body.actors, 2);
  assert.deepEqual(accepted.body.results.map(x => x.actor).sort(), [a.actor, b.actor].sort());
  assert.ok(accepted.body.results.every(x => x.ok && x.sent.length === 1), JSON.stringify(accepted));
  assert.ok(enumerations > 0);
  assert.equal(deliveries.length, before + 2);
});
