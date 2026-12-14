// Batch 3 HTTP integration: isolated real owner sessions, task store and brake state.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'batch3-brake-integration-'));
Object.assign(process.env, {
  STORE_BACKEND: 'sqlite', STORE_DATA_DIR: path.join(dir, 'store'), LEGACY_STORE_DIR: path.join(dir, 'legacy'),
  P5_STORE_PATH: path.join(dir, 'p5.sqlite'), TOMORROW_AUTHN_DB: path.join(dir, 'authn.sqlite'),
  TOMORROW_AUTHN_ENABLED: '1', TOMORROW_AUTHN_ALLOW_HTTP_LOOPBACK: '1',
  TOMORROW_STATE_PATH: path.join(dir, 'feedback.json'), TOMORROW_MEMORY_PATH: path.join(dir, 'memory.json'),
  TOMORROW_BRAKE_PATH: path.join(dir, 'brake.json'), TOMORROW_SCENE_PATH: path.join(dir, 'scene.json'),
  TOMORROW_SUPPRESSION_PATH: path.join(dir, 'suppression.json'), TOMORROW_CALENDAR_PATH: path.join(dir, 'calendar.json'),
  TOMORROW_WAKE_PATH: path.join(dir, 'wake.json'), PUSH_SUBSCRIPTIONS_PATH: path.join(dir, 'push.json'),
  TOMORROW_CANDIDATE_PIPELINE_ENABLED: '0', TOMORROW_PUSH_SELECTION_STRATEGY: 'none',
  SCHEDULER_ENABLED: '0', REAL_MODEL_ENABLED: '0', RATE_LIMIT_MAX: '200',
});
fs.mkdirSync(process.env.STORE_DATA_DIR, { recursive: true });
fs.mkdirSync(process.env.LEGACY_STORE_DIR, { recursive: true });
module.registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'next/server') return {
      url: pathToFileURL(path.join(ROOT, 'node_modules/next/server.js')).href, shortCircuit: true,
    };
    if (specifier.startsWith('@/')) {
      const base = path.join(ROOT, specifier.slice(2));
      const found = [base + '.js', path.join(base, 'index.js'), base]
        .find((candidate) => fs.existsSync(candidate) && fs.statSync(candidate).isFile());
      if (found) return { url: pathToFileURL(found).href, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

const { ensureSqlite } = await import('../store/sqlite.js');
const db = ensureSqlite();
const { provisionAccount, loginAccount } = await import('./authn/index.js');
const { storeForOwner } = await import('./authn/ownerStore.js');
const { createSceneStore } = await import('./sceneContext.js');
const { readPushCandidates, recheckPushCandidate } = await import('./pushCandidates.js');
const feed = await import('../../app/api/tomorrow/feed/route.js');
const feedback = await import('../../app/api/tomorrow/feedback/route.js');
const brakes = await import('../../app/api/tomorrow/brakes/route.js');
const override = await import('../../app/api/tomorrow/brakes/override/route.js');
const taskRoute = await import('../../app/api/tomorrow/tasks/[taskId]/route.js');

async function account(username) {
  const password = 'batch3-fixture-only';
  assert.equal((await provisionAccount({ username, password })).ok, true);
  const session = await loginAccount({ username, password });
  assert.equal(session.ok, true);
  return { actor: session.actor, cookie: 'tomorrow_session=' + session.token };
}
const A = await account('brake-owner-a');
const B = await account('brake-owner-b');
const origin = 'http://127.0.0.1:3912';
const stateHeader = 'capacity=ok;context=work;relation=core;timing=yes';
async function call(handler, url, { owner = A, method = 'GET', body, params = {}, headers = {} } = {}) {
  const request = new Request(origin + url, {
    method, headers: { cookie: owner.cookie, 'x-tomorrow-owner': owner.actor, 'x-tomorrow-state': stateHeader,
      ...(method === 'GET' ? {} : { 'content-type': 'application/json', 'x-requested-with': 'fetch', origin }), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const response = await handler[method](request, { params: Promise.resolve(params) });
  const raw = await response.text();
  return { status: response.status, body: JSON.parse(raw), raw };
}
async function accepted(handler, url, options) {
  const result = await call(handler, url, options);
  assert.equal(result.status, 200, result.raw);
  return result.body;
}
let seq = 0;
function seedTask({ owner = A, title = '核对会议安排', status = 'succeeded' } = {}) {
  const id = 'batch3-brake-task-' + ++seq;
  const tasks = storeForOwner(owner.actor).tasks;
  assert.equal(tasks.create({ id, name: title, description: title, taskType: 'plan', status: 'queued' }).ok, true);
  const claimed = tasks.claimQueued({ taskId: id, now: Date.now(), leaseMs: 60000, workerId: 'batch3-brake-test' });
  assert.ok(claimed);
  const result = { title, items: [{ what: title }], uncertainties: [], sourceText: title,
    evidence: { sourceText: title, quotes: [title], refs: ['item:0'] }, runId: 'fixture-brake-run' };
  assert.equal(tasks.finishRun({ taskId: id, leaseToken: claimed.lease_token, status, result, now: Date.now() }).ok, true);
  return id;
}
const setScene = (scene, owner = A) => assert.equal(createSceneStore().set(owner.actor, scene).ok, true);
const dismiss = (taskId, owner = A) => accepted(feedback, '/api/tomorrow/feedback', { owner, method: 'POST', body: { taskId, kind: 'dismiss' } });
const acceptOverride = (taskId, owner = A) => accepted(override, '/api/tomorrow/brakes/override', { owner, method: 'POST', body: { taskId } });
const getFeed = (owner = A, headers = {}) => accepted(feed, '/api/tomorrow/feed', { owner, headers });
const cardOf = (body, id) => {
  const card = body.items.find((item) => item.id === id);
  assert.ok(card, 'expected a feed record for ' + id);
  return card;
};
const pushOf = (owner = A) => {
  const plan = readPushCandidates({ actor: owner.actor, now: Date.now() });
  assert.equal(plan.ok, true, JSON.stringify(plan));
  return plan;
};
function assertBrake(record, taskId) {
  assert.ok(record, 'held item must expose brake details');
  assert.equal(record.taskId, taskId);
  assert.equal(record.hold, true);
  assert.match(record.brakeRuleId, /^brake-\d{2}$/);
  assert.equal(typeof record.reason, 'string');
  assert.ok(record.reason.trim().length > 3);
  assert.equal(record.negotiable, true);
  assert.equal(record.feedbackAction.label, '这条其实该告诉我');
  assert.equal(record.feedbackAction.method, 'POST');
  assert.equal(record.feedbackAction.path, '/api/tomorrow/brakes/override');
  assert.equal(record.feedbackAction.body.taskId, taskId);
}
after(() => {
  db.close();
  delete globalThis.__todaySqlite;
  fs.rmSync(dir, { recursive: true, force: true });
});

test('B3 integration: dismiss → explainable hold → HTTP override → visible/eligible → DELETE restores hold', async () => {
  setScene('work');
  const id = seedTask();
  const feedbackRecord = await dismiss(id);
  const before = await getFeed();
  assert.equal(cardOf(before, id).decision, 'skip');
  assertBrake(cardOf(before, id).brake, id);
  assert.equal(before.recipe.slots.some((slot) => slot.candidateId === id), false);
  const held = pushOf();
  assert.equal(held.entries.some((entry) => entry.taskId === id), false);
  assertBrake(held.held.find((item) => item.taskId === id), id);
  const listed = await accepted(brakes, '/api/tomorrow/brakes');
  assertBrake(listed.items.find((item) => item.taskId === id), id);

  const acceptedOverride = await acceptOverride(id);
  assert.equal(acceptedOverride.ok, true);
  assert.equal(acceptedOverride.scope, 'task_current_constraints');
  assert.ok(acceptedOverride.note.includes('24小时'));
  const ttl = Date.parse(acceptedOverride.override.expiresAt) - Date.parse(acceptedOverride.override.acceptedAt);
  assert.ok(ttl > 0 && ttl <= 24 * 3600 * 1000, 'HTTP overrides expire within 24 hours');
  const resumed = await getFeed();
  assert.ok(['give_now', 'give_brief'].includes(cardOf(resumed, id).decision));
  assert.equal(cardOf(resumed, id).brake.overridden, true);
  assert.equal(cardOf(resumed, id).feedbackItems.some((item) => item.id === feedbackRecord.feedback.feedbackId), true,
    'a task-local exception must retain the original feedback');
  assert.equal(resumed.recipe.slots.some((slot) => slot.candidateId === id), true);
  assert.equal(pushOf().entries.some((entry) => entry.taskId === id), true);
  const dispatchBefore = recheckPushCandidate({ actor: A.actor, taskId: id });
  assert.equal(dispatchBefore.ok, true);
  assert.equal(dispatchBefore.hold, false);
  const brakeBeforeRead = fs.readFileSync(process.env.TOMORROW_BRAKE_PATH, 'utf8');
  await getFeed();
  await accepted(brakes, '/api/tomorrow/brakes');
  assert.equal(fs.readFileSync(process.env.TOMORROW_BRAKE_PATH, 'utf8'), brakeBeforeRead, 'GETs cannot mutate override records');

  const removed = await accepted(override, '/api/tomorrow/brakes/override', { method: 'DELETE', body: { taskId: id } });
  assert.equal(removed.removed, true);
  assert.equal(cardOf(await getFeed(), id).decision, 'skip');
  assertBrake(pushOf().held.find((item) => item.taskId === id), id);
  const dispatchAfter = recheckPushCandidate({ actor: A.actor, taskId: id });
  assert.equal(dispatchAfter.ok, true);
  assertBrake(dispatchAfter, id);
});

test('B3 integration: selected home scene shares one override context across HTTP, feed and push recheck', async () => {
  setScene('home');
  try {
    const id = seedTask({ title: '在家核对资料' });
    await dismiss(id);
    await acceptOverride(id);
    const body = await getFeed(A, { 'x-tomorrow-state': stateHeader.replace('context=work', 'context=home') });
    assert.equal(body.recipe.scene, 'home');
    assert.ok(['give_now', 'give_brief'].includes(cardOf(body, id).decision));
    assert.equal(cardOf(body, id).brake.overridden, true);
    assert.equal(pushOf().entries.some((entry) => entry.taskId === id), true);
    const dispatch = recheckPushCandidate({ actor: A.actor, taskId: id });
    assert.equal(dispatch.ok, true);
    assert.equal(dispatch.hold, false);
    assert.equal(dispatch.overridden, true);
  } finally { setScene('work'); }
});

test('B3 integration: a task override does not bypass current explicit timing or place a deferred card in recipe', async () => {
  setScene('work');
  const id = seedTask({ title: '核对会议材料' });
  await dismiss(id);
  await acceptOverride(id);
  const deferred = await getFeed(A, { 'x-tomorrow-state': stateHeader.replace('timing=yes', 'timing=no') });
  assert.equal(cardOf(deferred, id).decision, 'later');
  assert.equal(cardOf(deferred, id).brake.overridden, true);
  assert.equal(deferred.recipe.slots.some((slot) => slot.candidateId === id), false);
  assert.equal(Object.hasOwn(cardOf(deferred, id), 'presentationForm'), false);
  const timely = await getFeed();
  assert.ok(['give_now', 'give_brief'].includes(cardOf(timely, id).decision));
  assert.equal(timely.recipe.slots.some((slot) => slot.candidateId === id), true);
});

test('B3 integration: a task override cannot bypass an explicit context mismatch', async () => {
  setScene('work');
  const id = seedTask({ title: '核对工作会议材料' });
  await dismiss(id);
  await acceptOverride(id);
  const mismatch = await getFeed(A, { 'x-tomorrow-state': stateHeader.replace('context=work', 'context=home') });
  const deferred = cardOf(mismatch, id);
  assert.equal(deferred.brake.overridden, true);
  assert.equal(deferred.decision, 'later', deferred.reason);
  assert.equal(mismatch.recipe.slots.some((slot) => slot.candidateId === id), false);
  assert.ok(['give_now', 'give_brief'].includes(cardOf(await getFeed(), id).decision));
});

test('B3 integration: foreign owner cannot read a task, see its brake or mutate its override', async () => {
  setScene('work');
  const id = seedTask({ title: '甲账号私有会议记录' });
  await dismiss(id);
  await acceptOverride(id);
  const snapshot = fs.readFileSync(process.env.TOMORROW_BRAKE_PATH, 'utf8');
  const foreignTask = await call(taskRoute, '/api/tomorrow/tasks/' + id, { owner: B, params: { taskId: id } });
  assert.ok([403, 404].includes(foreignTask.status));
  for (const method of ['POST', 'DELETE']) {
    const denied = await call(override, '/api/tomorrow/brakes/override', { owner: B, method,
      body: { taskId: id, actor: A.actor } });
    assert.ok([403, 404].includes(denied.status), method + ': ' + denied.raw);
    assert.equal(fs.readFileSync(process.env.TOMORROW_BRAKE_PATH, 'utf8'), snapshot);
  }
  for (const [handler, url] of [[feed, '/api/tomorrow/feed'], [brakes, '/api/tomorrow/brakes']]) {
    const foreignRead = await call(handler, url, { owner: B });
    assert.equal(foreignRead.status, 200);
    assert.equal(foreignRead.raw.includes(id), false);
    assert.equal(foreignRead.raw.includes('甲账号私有会议记录'), false);
  }
  assert.equal(pushOf(B).entries.some((entry) => entry.taskId === id), false);
  assert.equal(pushOf(B).held.some((entry) => entry.taskId === id), false);
});

test('B3 integration: failed execution cannot be overridden, including after an earlier accepted override', async () => {
  setScene('work');
  const id = seedTask();
  await dismiss(id);
  await acceptOverride(id);
  assert.equal(storeForOwner(A.actor).tasks.update(id, { status: 'failed' }).ok, true);
  const denied = await call(override, '/api/tomorrow/brakes/override', { method: 'POST', body: { taskId: id } });
  assert.equal(denied.status, 409);
  assert.equal(denied.body.code, 'brake.execution_incomplete');
  const failedFeed = await getFeed();
  assert.equal(cardOf(failedFeed, id).decision, 'skip');
  assert.equal(failedFeed.recipe.slots.some((slot) => slot.candidateId === id), false);
  const held = pushOf();
  assert.equal(held.entries.some((entry) => entry.taskId === id), false);
  assert.equal(held.held.find((entry) => entry.taskId === id).code, 'exec_failed');
});

test('B3 integration: new feedback invalidates the old override until explicitly reviewed again', async () => {
  setScene('work');
  const id = seedTask();
  await dismiss(id);
  await acceptOverride(id);
  assert.equal(pushOf().entries.some((entry) => entry.taskId === id), true);
  await dismiss(id);
  assert.equal(cardOf(await getFeed(), id).decision, 'skip');
  assert.equal(pushOf().entries.some((entry) => entry.taskId === id), false);
  assertBrake(pushOf().held.find((entry) => entry.taskId === id), id);
  assertBrake(recheckPushCandidate({ actor: A.actor, taskId: id }), id);
  await acceptOverride(id);
  assert.ok(['give_now', 'give_brief'].includes(cardOf(await getFeed(), id).decision));
  assert.equal(pushOf().entries.some((entry) => entry.taskId === id), true);
});

test('B3 integration: corrupt brake storage fails closed for feed, listing, mutation and push candidates', async () => {
  setScene('work');
  const id = seedTask();
  await dismiss(id);
  await acceptOverride(id);
  const saved = fs.readFileSync(process.env.TOMORROW_BRAKE_PATH, 'utf8');
  fs.writeFileSync(process.env.TOMORROW_BRAKE_PATH, '{broken-json');
  try {
    for (const [handler, url, options] of [
      [feed, '/api/tomorrow/feed', {}], [brakes, '/api/tomorrow/brakes', {}],
      [override, '/api/tomorrow/brakes/override', { method: 'POST', body: { taskId: id } }],
      [override, '/api/tomorrow/brakes/override', { method: 'DELETE', body: { taskId: id } }],
    ]) {
      const failed = await call(handler, url, options);
      assert.equal(failed.status, 503, failed.raw);
      assert.ok(failed.body.ok === false || failed.body.object === 'error', JSON.stringify(failed.body)); // 统一信封后错误为 {object:'error'}，旧路径仍 ok:false
    }
    const candidates = readPushCandidates({ actor: A.actor });
    assert.equal(candidates.ok, false);
    assert.equal((candidates.entries || []).length, 0);
    assert.equal(fs.readFileSync(process.env.TOMORROW_BRAKE_PATH, 'utf8'), '{broken-json');
  } finally { fs.writeFileSync(process.env.TOMORROW_BRAKE_PATH, saved); }
});

test('B3 integration: enabling the candidate pipeline cannot revive an unrouted task through an earlier override', async () => {
  setScene('work');
  const id = seedTask();
  await dismiss(id);
  await acceptOverride(id);
  assert.equal(pushOf().entries.some((entry) => entry.taskId === id), true);
  process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED = '1';
  try {
    const denied = await call(override, '/api/tomorrow/brakes/override', { method: 'POST', body: { taskId: id } });
    assert.equal(denied.status, 409);
    assert.equal(denied.body.code, 'brake.candidate_ineligible');
    assert.equal(pushOf().entries.some((entry) => entry.taskId === id), false);
    assert.equal((await getFeed()).items.some((item) => item.id === id), false);
    const dispatch = recheckPushCandidate({ actor: A.actor, taskId: id });
    assert.equal(dispatch.ok, true);
    assertBrake(dispatch, id);
    assert.equal(dispatch.code, 'candidate_ineligible');
    assert.equal(dispatch.canOverride, false);
  } finally { process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED = '0'; }
});

test('B3 integration: recipe uses only final deliverable cards and never expands a guarded one-line form', async () => {
  setScene('work');
  const normal = seedTask({ title: '核对合同附件' });
  const guarded = seedTask({ title: '你必须核对会议安排' });
  const skipped = seedTask({ title: '核对已忽略的会议记录' });
  await dismiss(skipped);
  const body = await getFeed();
  assert.equal(body.recipeStatus.ok, true);
  assert.equal(body.recipe.scene, 'work');
  const presentedIds = body.items.filter((item) => ['give_now', 'give_brief'].includes(item.decision)).map((item) => item.id).sort();
  assert.deepEqual(body.recipe.slots.map((slot) => slot.candidateId).sort(), presentedIds);
  assert.equal(body.recipe.slots.some((slot) => slot.candidateId === normal), true);
  assert.equal(body.recipe.slots.some((slot) => slot.candidateId === skipped), false);
  const guardedCard = cardOf(body, guarded);
  assert.equal(guardedCard.safety.filtered, true);
  assert.equal(guardedCard.decision, 'give_brief');
  assert.equal(guardedCard.judgment.form, 'one');
  assert.equal(guardedCard.presentationForm, 'one');
  assert.equal(body.recipe.slots.find((slot) => slot.candidateId === guarded).form, 'one');
  assert.equal(Object.hasOwn(cardOf(body, skipped), 'presentationForm'), false);
});

test('B3 integration: absent selected scene yields explicit recipe.invalid_scene without defaulting to work', async () => {
  setScene(null);
  const body = await getFeed();
  assert.equal(body.recipe, null);
  assert.equal(body.recipeStatus.ok, false);
  assert.equal(body.recipeStatus.code, 'recipe.invalid_scene');
  assert.ok(body.items.length > 0, 'legacy feed remains readable when no scene was selected');
  setScene('work');
});
