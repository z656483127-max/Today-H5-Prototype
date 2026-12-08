import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'batch3-brake-safety-'));
Object.assign(process.env, {
  STORE_BACKEND: 'sqlite', STORE_DATA_DIR: path.join(dir, 'store'),
  LEGACY_STORE_DIR: path.join(dir, 'legacy'), P5_STORE_PATH: path.join(dir, 'p5.sqlite'),
  TOMORROW_STATE_PATH: path.join(dir, 'feedback.json'), TOMORROW_AUTHN_ENABLED: '0',
  TOMORROW_BRAKE_PATH: path.join(dir, 'brake.json'), SCHEDULER_ENABLED: '0',
});
const { createBrakeStore } = await import('./brake.js');
const { reviewNotificationBrake } = await import('./brakePolicy.js');
const NOW = Date.parse('2026-12-01T12:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
const actor = 'safety-owner';
const taskId = 'safety-task';
const gate = { hold: true, code: 'user_muted', reason: '你已将这条任务设为静音', contextKey: 'context-v1' };
const fixture = (name, now = () => NOW) => {
  const filePath = path.join(dir, name + '.json');
  return { filePath, store: createBrakeStore({ filePath, now }) };
};
const read = (filePath) => fs.readFileSync(filePath, 'utf8');
after(() => {
  try { globalThis.__todaySqlite?.close?.(); } catch {}
  delete globalThis.__todaySqlite;
  fs.rmSync(dir, { recursive: true, force: true });
});

test('B3 brake safety: an unbound override cannot act as a wildcard for a new production constraint', () => {
  const { store } = fixture('unbound');
  assert.equal(store.acceptManualOverride({ actor, taskId }).ok, true);
  assert.equal(store.listOverrides({ actor })[0].contextKey, null);
  assert.equal(store.evaluate({ actor, taskId, gate }).hold, true);
  assert.equal(store.evaluate({ actor, taskId, gate: { ...gate, code: 'suppressed', contextKey: 'new-suppression' } }).hold, true);
  const legacyGate = { hold: true, code: 'user_muted', reason: gate.reason };
  assert.equal(store.evaluate({ actor, taskId, gate: legacyGate }).overridden, true,
    'the frozen context-free store contract still works with a context-free gate');
});

test('B3 brake safety: context survives refresh, exact replay does not renew TTL, expiry is strict', () => {
  let now = NOW;
  const { filePath, store } = fixture('expiry', () => now);
  const expiresAt = new Date(NOW + DAY).toISOString();
  const first = store.acceptManualOverride({ actor, taskId, gate, expiresAt });
  assert.equal(first.ok, true);
  now += DAY - 1;
  const fresh = createBrakeStore({ filePath, now: () => now });
  assert.equal(fresh.evaluate({ actor, taskId, gate }).hold, false);
  const replay = fresh.acceptManualOverride({ actor, taskId, gate, expiresAt: new Date(now + DAY).toISOString() });
  assert.equal(replay.duplicate, true);
  assert.equal(replay.override.acceptedAt, first.override.acceptedAt);
  assert.equal(replay.override.expiresAt, expiresAt, 'repeated requests cannot silently extend the original exception');
  now = NOW + DAY;
  assert.equal(fresh.evaluate({ actor, taskId, gate }).hold, true);
  assert.equal(fresh.listOverrides({ actor }).length, 1, 'expiry preserves the reviewable record');
});

test('B3 brake safety: owner/task/context boundaries and later user constraints invalidate an exception', () => {
  const { store } = fixture('context-boundaries');
  const task = { id: taskId, status: 'succeeded', disposition: 'pending' };
  const feedbacks = [{ actor, taskId, feedbackId: 'dismiss-1', kind: 'dismiss' }];
  const taskState = { actor, taskId, state: 'muted', updatedAt: new Date(NOW).toISOString() };
  const ctx = { actor, now: NOW, suppressionRules: [], fbS: {
    getTaskState: () => taskState,
    feedbackKindsFor: () => feedbacks.map((row) => row.kind),
    listFeedback: () => feedbacks,
  } };
  const current = reviewNotificationBrake(task, ctx, { store });
  assert.equal(current.hold, true);
  assert.equal(current.overrideScope, 'task_current_constraints');
  assert.match(current.negotiationNote, /当前.*软约束/);
  assert.equal(store.acceptManualOverride({ actor, taskId, gate: current, expiresAt: new Date(NOW + DAY).toISOString() }).ok, true);
  assert.equal(reviewNotificationBrake(task, ctx, { store }).hold, false);
  assert.equal(store.evaluate({ actor: 'another-owner', taskId, gate: current }).hold, true);
  assert.equal(store.evaluate({ actor, taskId: 'another-task', gate: current }).hold, true);
  feedbacks.push({ actor, taskId, feedbackId: 'dismiss-2', kind: 'dismiss' });
  assert.equal(reviewNotificationBrake(task, ctx, { store }).hold, true, 'new feedback cannot be erased by an old exception');
  feedbacks.pop();
  ctx.suppressionRules.push({ actor, scope: 'task', taskId, reason: '新的明确屏蔽',
    id: 'new-rule', expiresAt: new Date(NOW + DAY).toISOString(), revokedAt: null });
  assert.equal(reviewNotificationBrake(task, ctx, { store }).hold, true, 'a new lower-priority rule must also invalidate the old snapshot');
  assert.equal(store.listOverrides({ actor: 'another-owner' }).length, 0);
});

test('B3 brake safety: corrupt JSON and invalid/duplicate records fail closed without overwriting evidence', () => {
  const { filePath, store } = fixture('corrupt');
  const row = { actor, taskId, acceptedAt: new Date(NOW).toISOString(), contextKey: gate.contextKey, expiresAt: null };
  const invalid = ['{broken-json', JSON.stringify({ version: 2, overrides: [] }),
    JSON.stringify({ version: 1, overrides: null }),
    JSON.stringify({ version: 1, overrides: [{ ...row, actor: '' }] }),
    JSON.stringify({ version: 1, overrides: [{ ...row, acceptedAt: 'not-a-date' }] }),
    JSON.stringify({ version: 1, overrides: [{ ...row, contextKey: {} }] }),
    JSON.stringify({ version: 1, overrides: [{ ...row, expiresAt: 'not-a-date' }] }),
    JSON.stringify({ version: 1, overrides: [row, row] })];
  for (const bytes of invalid) {
    fs.writeFileSync(filePath, bytes);
    assert.throws(() => store.evaluate({ actor, taskId, gate }));
    assert.throws(() => store.listOverrides({ actor }));
    assert.equal(store.acceptManualOverride({ actor, taskId, gate }).code, 'brake.storage_error');
    assert.equal(store.revoke({ actor, taskId }).code, 'brake.storage_error');
    assert.equal(read(filePath), bytes);
  }
});

test('B3 brake safety: a live write lock prevents a new exception and cannot be stolen', () => {
  const { filePath, store } = fixture('lock');
  const lockPath = filePath + '.lock';
  fs.writeFileSync(lockPath, String(process.pid));
  try {
    const rejected = store.acceptManualOverride({ actor, taskId, gate });
    assert.equal(rejected.ok, false);
    assert.equal(rejected.code, 'brake.storage_error');
    assert.equal(fs.existsSync(filePath), false);
    assert.equal(read(lockPath), String(process.pid));
    assert.equal(store.evaluate({ actor, taskId, gate }).hold, true);
  } finally { fs.unlinkSync(lockPath); }
  assert.equal(store.acceptManualOverride({ actor, taskId, gate }).ok, true);
  assert.equal(store.evaluate({ actor, taskId, gate }).hold, false);
});

test('B3 brake safety: failed atomic rename neither grants a new exception nor loses another owner', () => {
  const { filePath, store } = fixture('rename');
  assert.equal(store.acceptManualOverride({ actor: 'other-owner', taskId, gate }).ok, true);
  const before = read(filePath);
  const rename = fs.renameSync;
  fs.renameSync = function (source, dest) {
    if (dest === filePath) throw new Error('injected brake rename failure');
    return rename.call(this, source, dest);
  };
  try {
    assert.equal(store.acceptManualOverride({ actor, taskId, gate }).code, 'brake.storage_error');
  } finally { fs.renameSync = rename; }
  assert.equal(read(filePath), before);
  assert.equal(store.evaluate({ actor, taskId, gate }).hold, true);
  assert.equal(store.evaluate({ actor: 'other-owner', taskId, gate }).hold, false);
  assert.equal(fs.readdirSync(dir).some((name) => name.startsWith('rename.json.tmp-')), false);
  assert.equal(fs.existsSync(filePath + '.lock'), false);
  assert.equal(store.acceptManualOverride({ actor, taskId, gate }).ok, true);
  assert.equal(createBrakeStore({ filePath }).listOverrides({ actor }).length, 1);
});

test('B3 brake safety: invalid owner/task/expiry rejects before creating a state file', () => {
  const { filePath, store } = fixture('invalid');
  for (const input of [{}, { actor }, { taskId }, { actor: '', taskId }, { actor, taskId: ' ' },
    { actor, taskId: 'bad\0id' }, { actor, taskId, expiresAt: 'not-a-date' }]) {
    assert.equal(store.acceptManualOverride({ ...input, gate }).code, 'brake.invalid_input');
    assert.equal(fs.existsSync(filePath), false);
  }
});
