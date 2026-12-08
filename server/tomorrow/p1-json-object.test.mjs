import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { parseJsonObject } from './parseJsonObject.js';

const root = path.resolve(import.meta.dirname, '../..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tomorrow-json-object-'));
const actor = 'demo-operator';
Object.assign(process.env, {
  STORE_BACKEND: 'sqlite',
  STORE_DATA_DIR: path.join(tmp, 'store'),
  LEGACY_STORE_DIR: path.join(tmp, 'legacy'),
  P5_STORE_PATH: path.join(tmp, 'p5.sqlite'),
  TOMORROW_STATE_PATH: path.join(tmp, 'feedback.json'),
  P5_SESSION_SECRET: 'json-object-test-secret',
  TOMORROW_DEMO_ACTOR: actor,
  TOMORROW_AUTHN_ENABLED: '0',
  SCHEDULER_ENABLED: '0',
  RATE_LIMIT_MAX: '120',
});
fs.mkdirSync(process.env.STORE_DATA_DIR);
fs.mkdirSync(process.env.LEGACY_STORE_DIR);
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'next/server') return nextResolve('next/server.js', context);
    if (specifier.startsWith('@/')) {
      const base = path.join(root, specifier.slice(2));
      const file = [base + '.js', path.join(base, 'index.js')].find(p => fs.existsSync(p));
      if (file) return { url: pathToFileURL(file).href, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

const { issueSession } = await import('../p5/auth.js');
const { store } = await import('../store/index.js');
const token = issueSession(actor);
const wrongOwner = issueSession('another-owner');
const nonObjects = ['null', '[]', '["item"]', '"text"', '42', 'true', 'false'];

function request(route, body, sessionToken = token, method = 'POST') {
  const headers = { 'content-type': 'application/json' };
  if (sessionToken) headers['x-p5-session'] = sessionToken;
  return new Request('http://local/api/tomorrow/' + route, { method, headers, body });
}

test.after(() => {
  globalThis.__todaySqlite?.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('parseJsonObject distinguishes absent optional bodies, malformed syntax and non-object JSON', async () => {
  for (const optional of [false, true]) {
    for (const value of nonObjects) {
      const result = await parseJsonObject(request('test', value), { optional });
      assert.equal(result.status, 400, value);
      assert.equal(result.error.code, 'demo.invalid_input', value);
    }
    for (const value of [' ', '{', '\uFEFF']) {
      const result = await parseJsonObject(request('test', value), { optional });
      assert.equal(result.error.code, 'demo.invalid_json');
    }
    const body = { evidence: null, items: [1, 'x'] };
    assert.deepEqual(await parseJsonObject(request('test', JSON.stringify(body)), { optional }), { ok: true, body });
    assert.deepEqual(await parseJsonObject(request('test', '\uFEFF' + JSON.stringify(body)), { optional }), { ok: true, body });
  }
  for (const value of [undefined, '']) {
    assert.deepEqual(await parseJsonObject(request('test', value), { optional: true }), { ok: true, body: {} });
    assert.equal((await parseJsonObject(request('test', value))).error.code, 'demo.invalid_json');
  }
});

test('owner writes reject non-objects before mutation and retain valid preference, task and feedback writes', async () => {
  const taskId = 'json-guard-task';
  store.tasks.create({ id: taskId, name: '核对状态', status: 'queued', taskType: 'plan' });
  const params = { params: Promise.resolve({ taskId }) };
  const cases = [
    ['preferences', { text: '优先事项' }, 'preference'],
    ['tasks/[taskId]', { action: 'defer' }, 'task'],
    ['tasks/[taskId]/state', { state: 'muted' }, 'taskState'],
    ['feedback', { taskId, kind: 'dismiss' }, 'feedback'],
  ];
  const snapshot = () => ({
    prefs: store.explicitPrefs.listByOwner(actor),
    task: store.tasks.get(taskId),
    feedbackAndStates: fs.readFileSync(process.env.TOMORROW_STATE_PATH, 'utf8'),
    eventCount: globalThis.__todaySqlite.prepare('SELECT COUNT(*) AS n FROM tomorrow_events').get().n,
  });
  for (const [name, value, object] of cases) {
    const { POST } = await import('../../app/api/tomorrow/' + name + '/route.js');
    const url = name.replace('[taskId]', taskId);
    const response = await POST(request(url, JSON.stringify(value)), params);
    assert.equal(response.status, 200, name);
    assert.equal((await response.json()).object, object, name);
  }
  const before = snapshot();
  assert.equal(before.prefs.length, 1);
  assert.equal(before.task.disposition, 'deferred');
  assert.ok(before.eventCount > 0);
  for (const [name] of cases) {
    const { POST } = await import('../../app/api/tomorrow/' + name + '/route.js');
    const url = name.replace('[taskId]', taskId);
    for (const raw of [...nonObjects, '{']) {
      const response = await POST(request(url, raw), params);
      const error = await response.json();
      assert.equal(response.status, 400, name + ' ' + raw);
      assert.equal(error.object, 'error');
      assert.equal(error.code, raw === '{' ? 'demo.invalid_json' : 'demo.invalid_input', name + ' ' + raw);
    }
    for (const [credential, status] of [[null, 401], [wrongOwner, 403]]) {
      const req = request(url, 'null', credential);
      assert.equal((await POST(req, params)).status, status, name);
      assert.equal(req.bodyUsed, false, name);
    }
  }
  assert.deepEqual(snapshot(), before);
});

test('optional interrupted write accepts an absent body and rejects invalid bodies without increasing the count', async () => {
  const route = 'push/interrupted';
  const { POST } = await import('../../app/api/tomorrow/push/interrupted/route.js');
  const forbidden = request(route, 'null', wrongOwner);
  assert.equal((await POST(forbidden)).status, 403);
  assert.equal(forbidden.bodyUsed, false);
  const anonymous = await POST(request(route, '{"endpoint":"unused"}', null));
  assert.equal(anonymous.status, 404);
  assert.equal((await anonymous.json()).code, 'demo.not_found');
  const first = await POST(request(route, undefined));
  assert.equal(first.status, 200);
  assert.equal((await first.json()).interrupted, 1);
  for (const raw of [...nonObjects, '{']) {
    const rejected = await POST(request(route, raw));
    assert.equal(rejected.status, 400);
    assert.equal((await rejected.json()).code, raw === '{' ? 'demo.invalid_json' : 'demo.invalid_input');
  }
  const bomOnly = await POST(request(route, '\uFEFF'));
  assert.equal(bomOnly.status, 400);
  assert.equal((await bomOnly.json()).code, 'demo.invalid_json');
  const second = await POST(request(route, '\uFEFF{}'));
  assert.equal(second.status, 200);
  assert.equal((await second.json()).interrupted, 2);
});

test('bounded auth JSON rejects invalid bodies before login, logout or password changes', async () => {
  const { createAuthnHandlers } = await import('./authn/http.js');
  const { provisionAccount } = await import('./authn/index.js');
  const env = { TOMORROW_AUTHN_ENABLED: '1', TOMORROW_AUTHN_DB: path.join(tmp, 'accounts.sqlite') };
  let attempts = 0;
  const handlers = createAuthnHandlers({ env, limiter: { allow() { attempts++; return { ok: true }; } } });
  const credentials = { username: 'pilot', password: 'json-bounds-password' };
  assert.ok((await provisionAccount(credentials, { env })).ok);
  const authRequest = (name, raw, cookie = '') => new Request('https://tomorrow.test/api/tomorrow/authn/' + name, {
    method: 'POST', body: raw,
    headers: { 'content-type': 'application/json', 'x-requested-with': 'fetch', cookie },
  });
  const login = await handlers.login(authRequest('login', JSON.stringify(credentials)));
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  for (const name of ['login', 'password', 'logout']) {
    for (const raw of [...nonObjects, '{']) {
      const rejected = await handlers[name](authRequest(name, raw, cookie));
      assert.equal(rejected.status, 400, name + ' ' + raw);
      assert.equal((await rejected.json()).code, raw === '{' ? 'demo.invalid_json' : 'demo.invalid_input');
      assert.equal(rejected.headers.get('set-cookie'), null);
    }
  }
  for (const raw of ['{}', JSON.stringify({ ...credentials, extra: 'x'.repeat(4096) }), new Uint8Array([255])]) {
    const badInput = await handlers.login(authRequest('login', raw));
    assert.equal(badInput.status, 400);
    assert.equal((await badInput.json()).code, 'authn.invalid_input');
  }
  assert.equal(attempts, 1);
  assert.equal(handlers.session(authRequest('session', undefined, cookie)).status, 200);
  const noSession = authRequest('password', 'null');
  assert.equal((await handlers.password(noSession)).status, 401);
  assert.equal(noSession.bodyUsed, false);
});

test('bounded TTS JSON keeps length checks and calls the provider only for a valid text object', async () => {
  const { createVoiceHandler } = await import('./voiceHttp.js');
  const inputs = [];
  const tts = createVoiceHandler('tts', ({ text }) => {
    inputs.push(text);
    return { audio: new Uint8Array([1]), contentType: 'audio/mpeg' };
  }, { TOMORROW_TTS_ENABLED: '1' });
  const call = (raw, length = Buffer.byteLength(raw)) => {
    const req = request('voice/tts', raw);
    req.headers.set('content-length', String(length));
    req.headers.set('x-turn-id', 'json-turn');
    return tts(req);
  };
  for (const raw of [...nonObjects, '{', '{}', '{"text":4}']) {
    const response = await call(raw);
    const error = await response.json();
    assert.equal(response.status, 400);
    assert.equal(error.turnId, 'json-turn');
    assert.equal(error.code, raw === '{' ? 'demo.invalid_json' : nonObjects.includes(raw) ? 'demo.invalid_input' : 'voice.invalid_input');
  }
  assert.equal((await call('null', 8193)).status, 413);
  assert.equal((await call('x'.repeat(8193), 4)).status, 413);
  assert.deepEqual(inputs, []);
  const read = await call(JSON.stringify({ text: '  正常文本  ' }));
  assert.equal(read.status, 200);
  assert.equal(read.headers.get('content-type'), 'audio/mpeg');
  assert.deepEqual(inputs, ['正常文本']);
});
