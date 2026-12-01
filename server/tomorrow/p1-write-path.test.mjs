import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tomorrow-write-path-'));
const statePath = path.join(dir, 'feedback.json');
const actor = 'write-path-owner';
Object.assign(process.env, {
  STORE_BACKEND: 'sqlite', STORE_DATA_DIR: dir, LEGACY_STORE_DIR: path.join(dir, 'legacy'),
  TOMORROW_STATE_PATH: statePath, P5_STORE_PATH: path.join(dir, 'p5.sqlite'),
  TOMORROW_AUTHN_ENABLED: '0', TOMORROW_AUTHN_DB: path.join(dir, 'authn.sqlite'), TOMORROW_DEMO_ACTOR: actor,
  TOMORROW_AUTHN_ORIGIN: 'https://localhost',
  P5_SESSION_SECRET: 'write-path-test-secret', RATE_LIMIT_MAX: '40',
});
const root = new URL('../../', import.meta.url);
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'next/server') return nextResolve('next/server.js', context);
    if (specifier.startsWith('@/')) return nextResolve(new URL(specifier.slice(2) + '.js', root).href, context);
    return nextResolve(specifier, context);
  },
});

const { issueSession } = await import('../p5/auth.js');
const { ensureSqlite } = await import('../store/sqlite.js');
const { ownerWriteSession } = await import('./ownerRead.js');
const { defaultFeedbackStore, loadState, resolveStatePath } = await import('./feedback.js');
const { recordFeedbackSaved } = await import('./events/ingest.js');
const { recordEvent } = await import('./events/record.js');
const { provisionAccount, loginAccount } = await import('./authn/index.js');
const { POST, DELETE: deleteByBody } = await import('../../app/api/tomorrow/feedback/route.js');
const { DELETE } = await import('../../app/api/tomorrow/feedback/[id]/route.js');
const { POST: changeTaskState } = await import('../../app/api/tomorrow/tasks/[taskId]/state/route.js');
const { DELETE: deleteMemory } = await import('../../app/api/tomorrow/memory/[id]/route.js');
const db = ensureSqlite();
const token = issueSession(actor);
const feedbackPath = '/api/tomorrow/feedback';
const card = { kind: 'dismiss', theme: 'topic' };
const quality = { helpfulness: 'yes', accuracy: 'ok', timing: 'good' };

function request(method, pathname, session = token, body) {
  return new Request(new URL(pathname, 'https://localhost'), {
    method, headers: { 'x-p5-session': session, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}
const post = (body) => POST(request('POST', feedbackPath, token, body));
function withdraw(id, session = token) {
  const path = feedbackPath + '/' + encodeURIComponent(id);
  return DELETE(request('DELETE', path, session), { params: Promise.resolve({ id }) });
}
function withdrawBody(body, headers = {}) {
  const req = request('DELETE', feedbackPath, token, body);
  for (const [name, value] of Object.entries(headers)) req.headers.set(name, value);
  return deleteByBody(req);
}
const observations = () => db.prepare('SELECT count(*) AS n FROM tomorrow_events WHERE actor=?').get(actor).n;
const projectionCount = () => db.prepare('SELECT count(*) AS n FROM tomorrow_projections').get().n;

after(() => {
  db.close();
  delete globalThis.__todaySqlite;
  fs.rmSync(dir, { recursive: true, force: true });
});

test('写端点在 512 放行、513 返回 414；保留只读、鉴权和原端点配额', async () => {
  const exact = '/' + 'a'.repeat(512 - 'POST /'.length);
  for (let i = 0; i < 41; i++) {
    const over = ownerWriteSession(request('POST', exact + 'b'));
    assert.equal(over.response.status, 414);
    assert.equal((await over.response.json()).code, 'demo.uri_too_long');
    assert.equal(over.response.headers.get('retry-after'), null);
  }
  for (let i = 0; i < 40; i++) assert.ok(ownerWriteSession(request('POST', exact + '?page=1')).ok);
  assert.equal(ownerWriteSession(request('POST', exact)).response.status, 429);
  for (const method of ['GET', 'HEAD']) assert.ok(ownerWriteSession(request(method, exact + 'b')).ok);

  const id = 'a'.repeat(660);
  assert.equal((await withdraw(id, 'invalid')).status, 401);
  assert.equal((await withdraw(id, issueSession('someone-else'))).status, 403);
  const response = await withdraw(id);
  assert.equal(response.status, 414);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  assert.match(response.headers.get('vary'), /x-p5-session/i);
  assert.deepEqual(await response.json(), { object: 'error', code: 'demo.uri_too_long', message: '请求路径过长' });
});

test('520 字符的任务状态与记忆删除地址在读取对象前返回 414', async () => {
  const id = 'a'.repeat(520);
  const responses = [
    await changeTaskState(request('POST', '/api/tomorrow/tasks/' + id + '/state', token, { state: 'pending' }),
      { params: Promise.resolve({ taskId: id }) }),
    await deleteMemory(request('DELETE', '/api/tomorrow/memory/' + id, token, { mode: 'clear' }),
      { params: Promise.resolve({ id }) }),
  ];
  for (const response of responses) {
    assert.equal(response.status, 414);
    assert.equal((await response.json()).code, 'demo.uri_too_long');
  }
});

test('两种反馈 ID 在写入反馈、待办、质量计数和 SQLite 投影前校验', async () => {
  const previous = fs.existsSync(statePath) ? fs.readFileSync(statePath) : null;
  const events = observations();
  const links = projectionCount();
  const invalidIds = ['a'.repeat(129), '', ' ', null, 42, '\ud800', 'x\0y'];
  for (const id of invalidIds) {
    for (const alias of ['id', 'feedbackId']) {
      const response = await post({ ...card, quality, [alias]: id });
      assert.equal(response.status, 400);
      assert.equal((await response.json()).code, 'demo.invalid_input');
    }
    assert.equal(defaultFeedbackStore().recordFeedback({ ...card, actor, feedbackId: id },
      { project: recordFeedbackSaved, quality }).code, 'invalid_input');
    assert.equal(recordFeedbackSaved({ actor, fb: { ...card, feedbackId: id } }).code, 'invalid_input');
  }
  for (const fields of [{ id: 'short', feedbackId: 'b'.repeat(129) }, { id: 'one', feedbackId: 'two' }]) {
    assert.equal((await post({ ...card, ...fields })).status, 400);
  }
  assert.deepEqual(fs.existsSync(statePath) ? fs.readFileSync(statePath) : null, previous);
  assert.equal(observations(), events);
  assert.equal(projectionCount(), links);
});

test('128 位、百分号编码后的边界、兼容别名和自动 ID 逐一创建并撤回', async () => {
  const encodedBoundary = '感'.repeat(53) + 'b'.repeat(512 - 'DELETE /api/tomorrow/feedback/'.length - 53 * 9);
  assert.equal(('DELETE ' + feedbackPath + '/' + encodeURIComponent(encodedBoundary)).length, 512);
  for (const fields of [{ id: 'a'.repeat(128) }, { feedbackId: encodedBoundary }, { id: 'same', feedbackId: 'same' }, {}]) {
    const created = await post({ ...card, ...fields });
    assert.equal(created.status, 200);
    const id = (await created.json()).feedback.feedbackId;
    if (fields.id || fields.feedbackId) assert.equal(id, fields.id || fields.feedbackId);
    else assert.match(id, /^fb-/);
    const response = await withdraw(id);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).feedback.feedbackId, id);
    assert.equal(defaultFeedbackStore().listFeedback({ actor }).some((row) => row.feedbackId === id), false);
    assert.equal(db.prepare('SELECT count(*) AS n FROM tomorrow_projections WHERE target_id=? AND removed_at IS NULL').get(id).n, 0);
  }
  for (const id of ['感'.repeat(128), '..', '_NEXTSEP_保留.rsc']) {
    const created = await post({ ...card, id });
    assert.equal(created.status, 200);
    assert.equal((await created.json()).feedback.feedbackId, id);
    const response = await withdrawBody({ id });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).feedback.feedbackId, id);
  }
});

test('旧文件保留超长 ID 的原值，能到达撤回端点的旧行仍能删除', async () => {
  const { state } = loadState(statePath);
  const ids = ['l'.repeat(129), 'l'.repeat(660)];
  state.feedbacks.push(...ids.map((feedbackId) => ({ ...card, feedbackId, actor, taskId: null, createdAt: '2026-01-01T00:00:00Z' })));
  fs.writeFileSync(statePath, JSON.stringify(state));
  assert.equal((await withdraw(ids[0])).status, 200);
  const before = fs.readFileSync(statePath);
  assert.equal((await withdraw(ids[1])).status, 414);
  assert.deepEqual(fs.readFileSync(statePath), before);
  assert.deepEqual(defaultFeedbackStore().listFeedback({ actor }).map((row) => row.feedbackId), [ids[1]]);
  assert.equal((await withdrawBody({ id: ids[1] })).status, 200);
});

test('短地址按登录账号撤回一条旧长 ID，回执仅由同一账号重放', async (t) => {
  process.env.TOMORROW_AUTHN_ENABLED = '1';
  t.after(() => { process.env.TOMORROW_AUTHN_ENABLED = '0'; });
  const accounts = [];
  for (const username of ['first', 'second']) {
    const credentials = { username, password: 'owner-fixture-password' };
    assert.equal((await provisionAccount(credentials)).ok, true);
    const login = await loginAccount(credentials);
    assert.equal(login.ok, true);
    accounts.push({ actor: login.actor, headers: { cookie: 'tomorrow_session=' + login.token,
      'x-requested-with': 'fetch', 'x-tomorrow-withdrawal-receipt': '1', origin: 'https://localhost' } });
  }
  const [first, second] = accounts;
  const shared = 'old'.repeat(230);
  const sibling = shared + '-other';
  const { state } = loadState(resolveStatePath());
  for (const [owner, feedbackId] of [[first, shared], [first, sibling], [second, shared]]) {
    state.feedbacks.push({ ...card, actor: owner.actor, feedbackId });
    assert.equal(recordEvent({ actor: owner.actor, channel: 'feedback', forceNew: true, text: '旧反馈',
      project: [{ target: 'judgment', targetId: feedbackId }] }).ok, true);
  }
  fs.writeFileSync(resolveStatePath(), JSON.stringify(state));
  assert.equal((await withdrawBody({ id: sibling })).status, 401);
  assert.equal((await withdrawBody({ id: sibling }, { ...first.headers, origin: 'https://another.example' })).status, 403);
  assert.equal((await withdrawBody({ id: sibling, actor: first.actor }, second.headers)).status, 404);
  const body = { id: shared };
  const removed = await withdrawBody(body, first.headers);
  assert.equal(removed.status, 200);
  assert.equal((await removed.json()).feedback.actor, first.actor);
  const replay = await withdrawBody(body, first.headers);
  assert.equal(replay.status, 200);
  assert.deepEqual(await replay.json(), { object: 'feedback', removed: true, feedback: null, feedbackId: shared, replayed: true });
  for (const [owner, expected] of [[first, sibling], [second, shared]]) {
    assert.deepEqual(defaultFeedbackStore().listFeedback({ actor: owner.actor }).map((row) => row.feedbackId), [expected]);
    const rows = db.prepare(`SELECT p.target_id AS id FROM tomorrow_projections p JOIN tomorrow_events e USING(event_id)
      WHERE e.actor=? AND p.removed_at IS NULL`).all(owner.actor);
    assert.deepEqual(rows.map((row) => row.id), [expected]);
  }
  assert.equal(db.prepare('SELECT count(*) AS n FROM feedback_withdrawals WHERE feedback_id=? AND actor=?').get(shared, second.actor).n, 0);
});

test('短地址验证 JSON 并按请求记一次配额', async (t) => {
  const other = 'short-delete-quota';
  process.env.TOMORROW_DEMO_ACTOR = other;
  t.after(() => { process.env.TOMORROW_DEMO_ACTOR = actor; });
  const headers = { 'x-p5-session': issueSession(other) };
  const badBodies = [null, [], {}, { id: 1 }];
  for (const body of badBodies) {
    const response = await withdrawBody(body, headers);
    assert.equal(response.status, 400);
    assert.equal((await response.json()).code, 'demo.invalid_input');
  }
  for (let i = badBodies.length; i < 40; i++) assert.equal((await withdrawBody({ id: 'absent' }, headers)).status, 404);
  const limited = await withdrawBody({ id: 'absent' }, headers);
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers.get('retry-after')) >= 1);
});
