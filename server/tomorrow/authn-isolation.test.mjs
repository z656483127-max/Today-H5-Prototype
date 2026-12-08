import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'tomorrow-authn-routes-'));
Object.assign(process.env, {
  STORE_BACKEND: 'sqlite',
  STORE_DATA_DIR: path.join(data, 'store'),
  LEGACY_STORE_DIR: path.join(data, 'legacy'),
  P5_STORE_PATH: path.join(data, 'p5.sqlite'),
  TOMORROW_AUTHN_DB: path.join(data, 'authn.sqlite'),
  TOMORROW_AUTHN_ALLOW_HTTP_LOOPBACK: '1',
  TOMORROW_DEMO_SESSION: '1',
  TOMORROW_DEMO_ACTOR: 'demo-operator',
  TOMORROW_STATE_PATH: path.join(data, 'state.json'),
  TOMORROW_MEMORY_PATH: path.join(data, 'memory.json'),
  TOMORROW_MESSAGES_PATH: path.join(data, 'messages.json'),
  TOMORROW_SUPPRESSION_PATH: path.join(data, 'suppression.json'),
  TOMORROW_SCENE_PATH: path.join(data, 'scene.json'),
  TOMORROW_CALENDAR_PATH: path.join(data, 'calendar.json'),
  P5_SESSION_SECRET: 'fixture-only-authn-routes',
  SCHEDULER_ENABLED: '0',
  TOMORROW_PLANNER_MODE: 'rule',
  REAL_MODEL_ENABLED: '0',
  RATE_LIMIT_MAX: '8',
});
delete process.env.TOMORROW_AUTHN_ENABLED;
fs.mkdirSync(process.env.STORE_DATA_DIR, { recursive: true });
fs.mkdirSync(process.env.LEGACY_STORE_DIR, { recursive: true });

module.registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'next/server') {
      return { url: pathToFileURL(path.join(ROOT, 'node_modules', 'next', 'server.js')).href, shortCircuit: true };
    }
    if (specifier.startsWith('@/')) {
      const base = path.join(ROOT, specifier.slice(2));
      const resolved = [base, base + '.js', path.join(base, 'index.js')].find((candidate) =>
        fs.existsSync(candidate) && fs.statSync(candidate).isFile());
      if (resolved) return { url: pathToFileURL(resolved).href, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

const { issueSession } = await import('../p5/auth.js');
const { provisionAccount } = await import('./authn/index.js');
const paths = {
  login: '/api/tomorrow/authn/login',
  authSession: '/api/tomorrow/authn/session',
  feed: '/api/tomorrow/feed',
  tasks: '/api/tomorrow/tasks',
  task: '/api/tomorrow/tasks/[taskId]',
  taskState: '/api/tomorrow/tasks/[taskId]/state',
  memory: '/api/tomorrow/memory',
  fact: '/api/tomorrow/memory/[id]',
  plan: '/api/tomorrow/plan',
  confirm: '/api/tomorrow/plan/confirm',
  runs: '/api/tomorrow/runs',
  run: '/api/tomorrow/runs/[runId]',
  legacyTasks: '/api/tasks',
  legacyTask: '/api/tasks/[taskId]',
  feedback: '/api/tomorrow/feedback',
  suppression: '/api/tomorrow/suppression',
  taboos: '/api/tomorrow/taboos',
  withdraw: '/api/tomorrow/feedback/[id]',
};
const handlers = Object.fromEntries(await Promise.all(Object.entries(paths).map(async ([name, urlPath]) => [
  name, await import(pathToFileURL(path.join(ROOT, 'app', urlPath.slice(1), 'route.js')).href),
])));

async function call(name, { method = 'GET', cookie, token, body, params = {} } = {}) {
  const origin = 'http://127.0.0.1:3912';
  const urlPath = paths[name].replace(/\[(\w+)]/g, (_, key) => encodeURIComponent(params[key]));
  const query = name === 'memory' && method === 'GET' ? '?scope=global' : '';
  const headers = {
    ...(cookie ? { cookie } : {}),
    ...(token ? { 'x-p5-session': token } : {}),
    ...(method === 'GET' ? {} : {
      'content-type': 'application/json',
      'x-requested-with': 'fetch',
      origin,
    }),
  };
  const request = new Request(origin + urlPath + query, {
    method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const response = await handlers[name][method](request, { params: Promise.resolve(params) });
  const raw = await response.text();
  return { status: response.status, headers: Object.fromEntries(response.headers), raw, json: JSON.parse(raw) };
}

async function accepted(name, options) {
  const r = await call(name, options);
  assert.equal(r.status, 200, name + ' ' + r.raw);
  return r;
}

async function denied(name, options, foreignText) {
  const r = await call(name, options);
  assert.ok(r.status === 403 || r.status === 404, name + ' status=' + r.status);
  assert.ok(!r.raw.includes(foreignText), name + ' disclosed another owner’s object');
}

async function addPlan(text, auth, operationId) {
  const { json: preview } = await accepted('plan', { ...auth, method: 'POST', body: { text, operationId } });
  assert.match(preview.runId, /^run-[a-f0-9]+$/);
  const { json: previewReplay } = await accepted('plan', {
    ...auth, method: 'POST', body: { text, operationId: preview.operationId },
  });
  assert.equal(previewReplay.runId, preview.runId);
  assert.equal(previewReplay.operationId, preview.operationId);
  assert.equal(previewReplay.duplicate, true);
  const decision = { operationId: preview.operationId, decision: 'approved', draftVersion: preview.draftVersion };
  const { json: confirmed } = await accepted('confirm', { ...auth, method: 'POST', body: decision });
  assert.equal(confirmed.runId, preview.runId);
  assert.match(confirmed.taskId, /^plan-[a-f0-9]+$/);
  const { json: replay } = await accepted('confirm', { ...auth, method: 'POST', body: { ...decision, operationId } });
  assert.equal(replay.taskId, confirmed.taskId);
  assert.equal(replay.duplicate, true);
  return { runId: preview.runId, taskId: confirmed.taskId, draftVersion: preview.draftVersion, operationId: preview.operationId };
}

async function assertScopedOperationEcho(text, auth) {
  const { json: preview } = await accepted('plan', {
    ...auth, method: 'POST', body: { text, conversationId: 'main', turnId: 'scoped-operation-echo' },
  });
  assert.match(preview.operationId, /^plan-[a-f0-9]{64}$/);
  const { json: confirmed } = await accepted('confirm', {
    ...auth, method: 'POST', body: { operationId: preview.operationId, decision: 'approved', draftVersion: preview.draftVersion },
  });
  assert.equal(confirmed.runId, preview.runId);
  assert.match(confirmed.taskId, /^plan-[a-f0-9]+$/);
}

async function addFact(text, auth) {
  const { json } = await accepted('memory', { ...auth, method: 'POST', body: { text, scope: 'global' } });
  return json.fact;
}

async function assertOwnLists(own, other) {
  for (const [route, id, field] of [['feed', own.plan.taskId, 'id'], ['tasks', own.plan.taskId, 'id'],
    ['memory', own.fact.factId, 'factId'], ['runs', own.plan.runId, 'id']]) {
    const r = await accepted(route, own.auth);
    assert.ok(r.json.items.some((item) => item[field] === id), route + ' own object omitted');
    assert.ok(!r.raw.includes(other.marker), route + ' shows other owner text');
    for (const foreignId of [other.plan.taskId, other.plan.runId, other.fact.factId]) {
      assert.ok(!r.raw.includes(foreignId), route + ' shows other owner ID');
    }
  }

  const legacy = await call('legacyTasks', own.auth);
  assert.ok([200,403,404,410].includes(legacy.status), 'legacy tasks status=' + legacy.status);
  assert.ok(!legacy.raw.includes(other.marker));
  assert.ok(!legacy.raw.includes(other.plan.taskId));

  const created = await call('suppression', { ...own.auth, method: 'POST', body: {
    scope: 'task', taskId: own.plan.taskId, reason: '本人不再提醒',
  } });
  assert.equal(created.status, 201, created.raw);
  const { json: taboos, raw } = await accepted('taboos', own.auth);
  assert.ok(taboos.find((entry) => entry.id === created.json.rule.id)?.text.includes(own.marker));
  assert.ok(!raw.includes(other.marker));
  await accepted('suppression', { ...own.auth, method: 'DELETE', body: { id: created.json.rule.id } });
}

async function assertForeignObjectsDenied(own, other) {
  const { taskId, runId, draftVersion } = other.plan;
  const { factId: id, version } = other.fact;
  for (const [name, parms, mutation, payload] of [
    ['task', { taskId }, 'POST', { action: 'complete' }],
    ['fact', { id }, 'PATCH', { text: own.marker, scope: 'global', version }],
    ['run', { runId }, 'POST', { action: 'cancel' }],
  ]) {
    await denied(name, { ...own.auth, params: parms }, other.marker);
    await denied(name, { ...own.auth, params: parms, method: mutation, body: payload }, other.marker);
  }
  await denied('taskState', { ...own.auth, params: { taskId }, method: 'POST', body: { state: 'muted' } }, other.marker);
  await denied('feedback', { ...own.auth, method: 'POST', body: { taskId, kind: 'dismiss' } }, other.marker);
  await denied('confirm', { ...own.auth, method: 'POST', body: { runId, draftVersion, decision: 'rejected' } }, other.marker);
  await denied('confirm', { ...own.auth, method: 'POST', body: {
    operationId: other.plan.operationId, draftVersion, decision: 'rejected',
  } }, other.marker);
  await denied('fact', { ...own.auth, params: { id }, method: 'DELETE', body: { version } }, other.marker);
  const legacy = await call('legacyTask', { ...own.auth, params: { taskId } });
  assert.ok([403,404,410].includes(legacy.status), 'legacy task status=' + legacy.status);
  assert.ok(!legacy.raw.includes(other.marker));
}

test.after(() => { try { fs.rmSync(data, { recursive: true, force: true }); } catch {} });

test('authn 关闭：原单 owner 401/403 信封按字节兼容，启用值只能是 1', async () => {
  const ownerToken = issueSession('demo-operator');
  const wrongOwner = issueSession('elsewhere');
  const missing = '{"object":"error","code":"demo.unauthorized","message":"missing session"}';
  const forbidden = '{"object":"error","code":"demo.forbidden","message":"非预期操作者（单 owner 边界）"}';
  const routes = ['tasks', 'feed', 'memory', 'runs'];
  const baseline = {};
  for (const name of routes) {
    const noSession = await call(name);
    const wrongSession = await call(name, { token: wrongOwner });
    assert.deepEqual([noSession.status, noSession.raw], [401, missing], name);
    assert.deepEqual([wrongSession.status, wrongSession.raw], [403, forbidden], name);
    baseline[name] = await accepted(name, { token: ownerToken });
  }
  process.env.TOMORROW_AUTHN_ENABLED = '0';
  try {
    for (const name of routes) {
      const response = await accepted(name, { token: ownerToken, cookie: 'tomorrow_session=invalid-off-cookie' });
      assert.equal(response.raw, baseline[name].raw, name);
      assert.deepEqual(response.headers, baseline[name].headers, name);
    }
    assert.equal((await call('authSession')).status, 404);
    assert.equal(fs.existsSync(process.env.TOMORROW_AUTHN_DB), false);
  } finally {
    delete process.env.TOMORROW_AUTHN_ENABLED;
  }
});

test('authn 双 owner：列表、直查、写入和回退模式都隔离', async () => {
  const demo = { token: issueSession('demo-operator') };
  const demoPlan = await addPlan('明天整理固定演示档案', demo, 'authn-legacy-ops');
  const demoFact = await addFact('固定演示环境记忆', demo);
  const operationId = 'same-legacy-operation';
  const password = 'isolated-fixture-passphrase';

  process.env.TOMORROW_AUTHN_ENABLED = '1';
  const owners = [];
  try {
    assert.equal((await call('authSession')).status, 401);
    assert.equal((await call('tasks', demo)).status, 401);
    assert.equal((await call('tasks', { ...demo, cookie: 'tomorrow_session=revoked' })).status, 401);
    for (const [username, marker] of [['integration-a', '青陶隔离'], ['integration-b', '杉木隔离']]) {
      const created = await provisionAccount({ username, password });
      assert.equal(created.ok, true);
      const login = await accepted('login', { method: 'POST', body: { username, password } });
      const setCookie = login.headers['set-cookie'];
      assert.match(setCookie, /(?:^|;\s*)HttpOnly(?:;|$)/i);
      const auth = { cookie: setCookie.split(';', 1)[0] };
      const { json: identity } = await accepted('authSession', auth);
      assert.equal(identity.ownerId, created.ownerId);
      for (let i = 0; i < 9; i++) {
        const rejected = await call('memory', { ...demo, method: 'POST', body: { text: '匿名写入不应消耗账号额度' } });
        assert.equal(rejected.status, 401);
      }
      await assertScopedOperationEcho('明天整理' + marker + '键盘草案', auth);
      owners.push({
        auth, marker, ownerId: identity.ownerId,
        plan: await addPlan('明天整理' + marker + '档案', auth, operationId),
        fact: await addFact(marker + '私人记忆', auth),
      });
    }
    const [a, b] = owners;
    assert.notEqual(a.ownerId, b.ownerId);
    assert.notEqual(a.plan.runId, b.plan.runId);
    assert.notEqual(a.plan.taskId, b.plan.taskId);
    assert.notEqual(a.fact.factId, b.fact.factId);
    for (const [own, other] of [[a, b], [b, a]]) {
      await assertOwnLists(own, other);
      await assertForeignObjectsDenied(own, other);
      const { json: task } = await accepted('task', { ...own.auth, params: { taskId: own.plan.taskId } });
      assert.equal(task.task.disposition, 'pending');
      const { json: fact } = await accepted('fact', { ...own.auth, params: { id: own.fact.factId } });
      assert.equal(fact.fact.text, own.fact.text);
      const { json: run } = await accepted('run', { ...own.auth, params: { runId: own.plan.runId } });
      assert.equal(run.run.status, 'succeeded');
    }
    await Promise.all(owners.map((owner) => accepted('feedback', { ...owner.auth, method: 'POST', body: {
      id: 'same-feedback-id', kind: 'dismiss', taskId: owner.plan.taskId,
    } })));
    for (const owner of owners) {
      const held = await accepted('feed', owner.auth);
      assert.equal(held.json.items.find((item) => item.id === owner.plan.taskId)?.decision, 'skip');
    }
    for (const owner of owners) {
      const tasks = await accepted('tasks', owner.auth);
      const memory = await accepted('memory', owner.auth);
      assert.ok(!tasks.raw.includes(demoPlan.taskId));
      assert.ok(!memory.raw.includes(demoFact.factId));
    }
  } finally {
    delete process.env.TOMORROW_AUTHN_ENABLED;
  }

  const legacyTasks = await accepted('tasks', demo);
  const legacyMemory = await accepted('memory', demo);
  const legacyRuns = await accepted('runs', demo);
  assert.ok(legacyTasks.json.items.some((item) => item.id === demoPlan.taskId));
  assert.ok(legacyMemory.json.items.some((item) => item.factId === demoFact.factId));
  assert.ok(legacyRuns.json.items.some((item) => item.id === demoPlan.runId));
  for (const owner of owners) {
    assert.ok(!legacyTasks.raw.includes(owner.plan.taskId));
    assert.ok(!legacyMemory.raw.includes(owner.fact.factId));
    assert.ok(!legacyRuns.raw.includes(owner.plan.runId));
    await denied('task', { ...demo, params: { taskId: owner.plan.taskId } }, owner.marker);
  }

  const shared = 'same-feedback-id';
  assert.equal((await call('withdraw', { ...demo, method: 'DELETE', params: { id: shared } })).status, 404);
  const body = { id: shared, kind: 'dismiss', taskId: demoPlan.taskId };
  await accepted('feedback', { ...demo, method: 'POST', body });
  assert.equal((await call('feedback', { ...demo, method: 'POST', body })).status, 409);
  const { json: removedDemo } = await accepted('withdraw', { ...demo, method: 'DELETE', params: { id: shared } });
  assert.equal(removedDemo.feedback.taskId, demoPlan.taskId);

  process.env.TOMORROW_AUTHN_ENABLED = '1';
  try {
    const [a, b] = owners;
    for (const owner of owners) {
      const held = await accepted('feed', owner.auth);
      assert.equal(held.json.items.find((item) => item.id === owner.plan.taskId)?.decision, 'skip');
    }
    const { json: removedA } = await accepted('withdraw', { ...a.auth, method: 'DELETE', params: { id: shared } });
    assert.equal(removedA.feedback.taskId, a.plan.taskId);
    assert.equal((await call('withdraw', { ...a.auth, method: 'DELETE', params: { id: shared } })).status, 404);
    const stillHeld = await accepted('feed', b.auth);
    assert.equal(stillHeld.json.items.find((item) => item.id === b.plan.taskId)?.decision, 'skip');
  } finally {
    delete process.env.TOMORROW_AUTHN_ENABLED;
  }
});
