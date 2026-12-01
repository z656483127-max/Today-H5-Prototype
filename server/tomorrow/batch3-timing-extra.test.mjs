import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'batch3-timing-extra-'));
Object.assign(process.env, {
  STORE_BACKEND: 'sqlite', STORE_DATA_DIR: path.join(dir, 'store'),
  LEGACY_STORE_DIR: path.join(dir, 'legacy'), P5_STORE_PATH: path.join(dir, 'p5.sqlite'),
  TOMORROW_STATE_PATH: path.join(dir, 'state.json'), TOMORROW_MEMORY_PATH: path.join(dir, 'memory.json'),
  TOMORROW_SCENE_PATH: path.join(dir, 'scene.json'), TOMORROW_AUTHN_ENABLED: '0',
  TOMORROW_DEMO_SESSION: '1', TOMORROW_DEMO_ACTOR: 'demo-operator',
  P5_SESSION_SECRET: 'batch3-timing-extra-fixture', SCHEDULER_ENABLED: '0', RATE_LIMIT_MAX: '200',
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
        .find((p) => fs.existsSync(p) && fs.statSync(p).isFile());
      if (found) return { url: pathToFileURL(found).href, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});
const { ensureSqlite } = await import('../store/sqlite.js');
const db = ensureSqlite();
const { issueSession } = await import('../p5/auth.js');
const { createFeedbackStore, FEEDBACK_AXES, pickFeedbackAxes } = await import('./feedback.js');
const { cardFeedbackItem } = await import('./cardFeedbackReasons.js');
const { recordFeedbackSaved } = await import('./events/ingest.js');
const { retireFeedbackProjection } = await import('./events/record.js');
const route = await import('../../app/api/tomorrow/feedback/route.js');
const withdraw = await import('../../app/api/tomorrow/feedback/[id]/route.js');
const actor = 'demo-operator';
const token = issueSession(actor);
const axes = { helpfulness: 'partial', factualAccuracy: 'incorrect', timing: 'too_early' };
const quality = { helpfulness: 'yes', accuracy: 'ok', timing: 'good' };
const stateFile = process.env.TOMORROW_STATE_PATH;
const state = () => JSON.parse(fs.readFileSync(stateFile, 'utf8'));
const votes = () => state().qualityLogs[actor]?.helpfulness?.yes || 0;
const visible = (id) => state().feedbacks.find((row) => row.feedbackId === id);
const pending = (id) => state().pendingFeedbacks.find((row) => row.feedback.feedbackId === id);
const active = (id, owner = actor) => db.prepare(
  "SELECT count(*) AS n FROM tomorrow_projections p JOIN tomorrow_events e ON e.event_id=p.event_id WHERE e.actor=? AND p.target='judgment' AND p.target_id=? AND p.removed_at IS NULL"
).get(owner, id).n;
const request = (method, body, session = token) => new Request('http://local/api/tomorrow/feedback', {
  method, headers: { 'x-p5-session': session, 'content-type': 'application/json' },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});
const result = async (res) => ({ status: res.status, body: await res.json() });
const post = async (body, session) => result(await route.POST(request('POST', body, session)));
const remove = async (id, session) => result(await withdraw.DELETE(request('DELETE', undefined, session), {
  params: Promise.resolve({ id }),
}));
after(() => {
  db.close();
  delete globalThis.__todaySqlite;
  fs.rmSync(dir, { recursive: true, force: true });
});

test('B3 timing extra: all kinds preserve every optional axis value across fresh stores', () => {
  const filePath = path.join(dir, 'all-kinds.json');
  const fb = createFeedbackStore({ filePath });
  let seq = 0;
  for (const kind of ['not_interested', 'dismiss', 'rating', 'reaction']) {
    for (const [axis, values] of Object.entries(FEEDBACK_AXES)) {
      for (const value of values) {
        const feedbackId = 'axis-kind-' + ++seq;
        const written = fb.recordFeedback({ feedbackId, actor, kind, theme: 'topic',
          msgId: feedbackId, rating: 'up', emoji: '👍', [axis]: value });
        assert.equal(written.ok, true);
        assert.deepEqual(pickFeedbackAxes(written.feedback), { [axis]: value });
        const fresh = createFeedbackStore({ filePath }).fresh().listFeedback({ actor });
        const row = fresh.find((f) => f.feedbackId === feedbackId);
        assert.deepEqual(pickFeedbackAxes(row), { [axis]: value });
        assert.deepEqual(cardFeedbackItem(row), { id: feedbackId, kind, [axis]: value });
      }
    }
  }
  assert.equal(fb.listFeedback().length, 32);
});

test('B3 timing extra: every invalid axis rejects before any record, projection, pending intent or quality vote', async () => {
  assert.equal((await post({ id: 'invalid-baseline', kind: 'dismiss', theme: 'topic' })).status, 200);
  const baseline = fs.readFileSync(stateFile, 'utf8');
  const eventCount = db.prepare('SELECT count(*) AS n FROM tomorrow_events').get().n;
  for (const [axis, values] of Object.entries(FEEDBACK_AXES)) {
    for (const value of [null, '', false, 1, [], {}, [values[0]], values[0].toUpperCase(),
      ' ' + values[0], values[0] + ' ', 'unknown']) {
      const rejected = await post({ kind: 'dismiss', theme: 'topic', quality, ...axes, [axis]: value });
      assert.equal(rejected.status, 400, axis + ': ' + JSON.stringify(value));
      assert.equal(rejected.body.ok, false);
      assert.equal(rejected.body.code, 'demo.invalid_input');
      assert.equal(Object.hasOwn(rejected.body, 'feedbackId'), false);
      assert.equal(fs.readFileSync(stateFile, 'utf8'), baseline);
    }
    const filePath = path.join(dir, 'undefined-' + axis + '.json');
    const fb = createFeedbackStore({ filePath });
    let projected = false;
    const rejected = fb.recordFeedback({ actor, kind: 'dismiss', theme: 'topic', ...axes, [axis]: undefined }, {
      quality, project: () => { projected = true; return { ok: true }; },
    });
    assert.equal(rejected.code, 'invalid_input');
    assert.equal(fs.existsSync(filePath), false, 'explicit undefined must not be silently omitted');
    assert.equal(projected, false);
  }
  assert.equal(db.prepare('SELECT count(*) AS n FROM tomorrow_events').get().n, eventCount);
});

test('B3 timing extra: reaction replay is bound to presence and values of every axis', async () => {
  const body = { id: 'reaction-axes', kind: 'reaction', msgId: 'message-axes', emoji: '👍', ...axes };
  const first = await post(body);
  assert.equal(first.status, 200);
  assert.deepEqual(pickFeedbackAxes(first.body.feedback), axes);
  const replay = await post(body);
  assert.equal(replay.status, 200);
  assert.equal(replay.body.created, false);
  for (const [axis, values] of Object.entries(FEEDBACK_AXES)) {
    const changed = { ...body, [axis]: values.find((v) => v !== axes[axis]) };
    assert.equal((await post(changed)).status, 409);
    const omitted = { ...body };
    delete omitted[axis];
    assert.equal((await post(omitted)).status, 409);
  }
  assert.deepEqual(pickFeedbackAxes(visible(body.id)), axes);
  assert.equal(active(body.id), 1);
});

test('B3 timing extra: SQLite failure retains hidden axes and only matching retry publishes/counts once', async () => {
  const body = { id: 'axis-sql-failure', kind: 'dismiss', theme: 'topic', quality, ...axes };
  const countBefore = votes();
  db.exec(`CREATE TEMP TRIGGER reject_axis_projection BEFORE INSERT ON tomorrow_projections
    WHEN NEW.target_id='axis-sql-failure' BEGIN SELECT RAISE(ABORT, 'axis fixture failure'); END`);
  try {
    const failed = await post(body);
    assert.equal(failed.status, 503);
    assert.equal(failed.body.feedbackId, body.id);
  } finally { db.exec('DROP TRIGGER reject_axis_projection'); }
  assert.equal(visible(body.id), undefined);
  assert.deepEqual(pickFeedbackAxes(pending(body.id).feedback), axes);
  assert.equal(active(body.id), 0);
  assert.equal(votes(), countBefore);
  for (const [axis, values] of Object.entries(FEEDBACK_AXES)) {
    assert.equal((await post({ ...body, [axis]: values.find((v) => v !== axes[axis]) })).status, 409);
    const omitted = { ...body };
    delete omitted[axis];
    assert.equal((await post(omitted)).status, 409);
  }
  assert.equal((await post(body)).status, 200);
  assert.equal((await post(body)).status, 409, 'existing dismiss replay semantics stay unchanged');
  assert.deepEqual(pickFeedbackAxes(visible(body.id)), axes);
  assert.equal(pending(body.id), undefined);
  assert.equal(votes(), countBefore + 1);
  assert.equal(active(body.id), 1);
});

test('B3 timing extra: JSON failure before intent or after projection never publishes half a feedback', async () => {
  for (const failAt of [1, 2]) {
    const body = { id: 'axis-json-failure-' + failAt, kind: 'dismiss', theme: 'topic', quality, ...axes };
    const countBefore = votes();
    const before = fs.readFileSync(stateFile, 'utf8');
    const rename = fs.renameSync;
    let writes = 0;
    fs.renameSync = function (source, dest) {
      if (dest === stateFile && ++writes === failAt) throw new Error('axis JSON rename fixture failure');
      return rename.call(this, source, dest);
    };
    try {
      assert.equal((await post(body)).status, 503);
    } finally { fs.renameSync = rename; }
    assert.equal(visible(body.id), undefined);
    assert.equal(votes(), countBefore);
    if (failAt === 1) {
      assert.equal(fs.readFileSync(stateFile, 'utf8'), before);
      assert.equal(active(body.id), 0);
    } else {
      assert.deepEqual(pickFeedbackAxes(pending(body.id).feedback), axes);
      assert.equal(active(body.id), 1);
      assert.equal((await post({ ...body, timing: 'right_time' })).status, 409);
    }
    assert.equal((await post(body)).status, 200);
    assert.deepEqual(pickFeedbackAxes(visible(body.id)), axes);
    assert.equal(pending(body.id), undefined);
    assert.equal(active(body.id), 1);
    assert.equal(votes(), countBefore + 1);
  }
});

test('B3 timing extra: withdrawal failures retain axes for retry and retired ID cannot resurrect', async () => {
  const body = { id: 'axes-withdrawal', kind: 'dismiss', theme: 'topic', ...axes };
  assert.equal((await post(body)).status, 200);
  db.exec(`CREATE TEMP TRIGGER reject_axis_withdraw BEFORE UPDATE OF removed_at ON tomorrow_projections
    WHEN OLD.target_id='axes-withdrawal' BEGIN SELECT RAISE(ABORT, 'axis withdrawal fixture failure'); END`);
  try {
    assert.equal((await remove(body.id)).status, 503);
  } finally { db.exec('DROP TRIGGER reject_axis_withdraw'); }
  assert.deepEqual(pickFeedbackAxes(visible(body.id)), axes);
  assert.equal(active(body.id), 1);
  const rename = fs.renameSync;
  fs.renameSync = function (source, dest) {
    if (dest === stateFile) throw new Error('axis withdrawal rename fixture failure');
    return rename.call(this, source, dest);
  };
  try {
    assert.equal((await remove(body.id)).status, 503);
  } finally { fs.renameSync = rename; }
  assert.deepEqual(pickFeedbackAxes(visible(body.id)), axes);
  assert.equal(active(body.id), 0);
  assert.equal((await remove(body.id)).status, 200);
  assert.equal(visible(body.id), undefined);
  assert.equal((await post(body)).status, 409);
  assert.equal((await post({ ...body, timing: 'right_time' })).status, 409);
  assert.equal(visible(body.id), undefined);
  assert.equal(pending(body.id), undefined);
});

test('B3 timing extra: body actor cannot grant ownership; same ID is isolated in account mode', async () => {
  const body = { id: 'axes-owner', kind: 'dismiss', theme: 'topic', actor: 'forged-owner', ...axes };
  const saved = await post(body);
  assert.equal(saved.status, 200);
  assert.equal(saved.body.feedback.actor, actor);
  assert.equal((await remove(body.id, issueSession('foreign-owner'))).status, 403);
  assert.deepEqual(pickFeedbackAxes(visible(body.id)), axes);

  process.env.TOMORROW_AUTHN_ENABLED = '1';
  try {
    const fb = createFeedbackStore({ filePath: path.join(dir, 'account-axes.json') });
    const shared = { feedbackId: 'account-axis-id', kind: 'dismiss', theme: 'topic' };
    assert.equal(fb.recordFeedback({ ...shared, actor: 'owner-a', ...axes }, { project: recordFeedbackSaved }).ok, true);
    assert.equal(fb.recordFeedback({ ...shared, actor: 'owner-b', timing: 'right_time' }, { project: recordFeedbackSaved }).ok, true);
    assert.deepEqual(pickFeedbackAxes(fb.fresh().listFeedback({ actor: 'owner-a' })[0]), axes);
    assert.deepEqual(pickFeedbackAxes(fb.fresh().listFeedback({ actor: 'owner-b' })[0]), { timing: 'right_time' });
    assert.equal(fb.revokeFeedback({ feedbackId: shared.feedbackId, actor: 'owner-c' }, { retire: retireFeedbackProjection }).code, 'not_found');
    assert.equal(fb.revokeFeedback({ feedbackId: shared.feedbackId, actor: 'owner-a' }, { retire: retireFeedbackProjection }).ok, true);
    assert.deepEqual(fb.listFeedback({ actor: 'owner-a' }), []);
    assert.equal(active(shared.feedbackId, 'owner-a'), 0);
    assert.equal(active(shared.feedbackId, 'owner-b'), 1);
    assert.deepEqual(pickFeedbackAxes(fb.listFeedback({ actor: 'owner-b' })[0]), { timing: 'right_time' });
    assert.equal(fb.recordFeedback({ ...shared, actor: 'owner-a', ...axes }, { project: recordFeedbackSaved }).code, 'conflict');
  } finally { process.env.TOMORROW_AUTHN_ENABLED = '0'; }
});

test('B3 timing extra: event recovery digest binds each axis without mapping into quality counters', () => {
  const fb = { feedbackId: 'axis-digest', actor, kind: 'dismiss', theme: 'topic',
    createdAt: '2026-12-01T10:00:00.000Z', ...axes };
  const before = votes();
  const saved = recordFeedbackSaved({ actor, fb, allowReplay: false });
  assert.equal(saved.ok, true);
  for (const [axis, values] of Object.entries(FEEDBACK_AXES)) {
    const changed = { ...fb, [axis]: values.find((v) => v !== axes[axis]) };
    assert.equal(recordFeedbackSaved({ actor, fb: changed, allowReplay: true }).code, 'conflict');
    const omitted = { ...fb };
    delete omitted[axis];
    assert.equal(recordFeedbackSaved({ actor, fb: omitted, allowReplay: true }).code, 'conflict');
  }
  assert.equal(recordFeedbackSaved({ actor, fb, allowReplay: true }).replayed, true);
  assert.equal(db.prepare('SELECT observation_count FROM tomorrow_events WHERE event_id=?').get(saved.eventId).observation_count, 1);
  assert.equal(votes(), before);
});
