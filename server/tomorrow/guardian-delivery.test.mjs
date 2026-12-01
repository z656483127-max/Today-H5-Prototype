import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createECDH } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-guardian-delivery-'));
Object.assign(process.env, {
  STORE_BACKEND: 'sqlite', STORE_DATA_DIR: dir, LEGACY_STORE_DIR: dir,
  TOMORROW_AUTHN_ENABLED: '1', SCHEDULER_ENABLED: '0',
  P5_STORE_PATH: path.join(dir, 'p5.sqlite'),
  PUSH_VAPID_PRIVATE: Buffer.alloc(32, 7).toString('base64url'),
});
const { guardianTick } = await import('./pushGuardian.js');
const { createPushService } = await import('./pushService.js');
const { storeForOwner } = await import('./authn/ownerStore.js');
const { acceptRun, confirmRun } = await import('./runService.js');
const { upsertPref } = await import('./preferences.js');
const { bumpDayState, readDayState } = await import('./events/state.js');
const { localDayKey } = await import('./events/identity.js');
const { ensureSqlite } = await import('../store/sqlite.js');
after(() => {
  globalThis.__todaySqlite?.close();
  delete globalThis.__todaySqlite;
  fs.rmSync(dir, { recursive: true, force: true });
});
const at = (hour, minute = 0) => new Date(2026, 0, 8, hour, minute).getTime();
const countAt = (actor, nowMs) => readDayState({ actor, dayKey: localDayKey(nowMs), fields: ['deliveredToday'] }).values.deliveredToday?.count || 0;
async function seed(actor, count) {
  const key = createECDH('prime256v1');
  key.generateKeys();
  assert.ok(createPushService().upsertSubscription({ actor, subscription: {
    endpoint: 'https://push.example/' + actor,
    keys: { auth: Buffer.alloc(16, 5).toString('base64url'), p256dh: key.getPublicKey('base64url') },
  } }).ok);
  const store = storeForOwner(actor);
  for (let i = 0; i < count; i++) {
    const accepted = acceptRun(store, { actor, operationId: actor + '-' + i, text: '整理本周计划 ' + i });
    assert.ok(accepted.ok);
    assert.ok((await confirmRun(store, { actor, runId: accepted.run.id, draftVersion: accepted.draftVersion })).ok);
  }
}

test('17 当日已发4条，三候选及独立进程并发 tick 共发送1条', async (t) => {
  const actor = 'cap-owner', nowMs = at(12);
  await seed(actor, 3);
  assert.ok(bumpDayState({ actor, now: nowMs, field: 'deliveredToday', value: { count: 4, at: new Date(at(9)).toISOString() } }).ok);
  const delivery = t.mock.method(globalThis, 'fetch', async () => {
    const script = `
      globalThis.fetch = () => { throw new Error('unexpected second transport call'); };
      const { guardianTick } = await import('./server/tomorrow/pushGuardian.js');
      const result = await guardianTick(${JSON.stringify({actor, nowMs})});
      console.log(JSON.stringify(result));
    `;
    const child = spawnSync(process.execPath, ['--no-warnings','--input-type=module','-e', script], { encoding: 'utf8', timeout: 10000 });
    assert.equal(child.status, 0, child.stderr);
    const concurrent = JSON.parse(child.stdout.trim());
    assert.ok(concurrent.ok);
    assert.equal(concurrent.sent.length, 0);
    assert.ok(concurrent.skipped.every((entry) => ['delivery_unconfirmed','daily_cap'].includes(entry.reason)));
    return new Response(null, { status: 201 });
  });
  const result = await guardianTick({ actor, nowMs });
  assert.ok(result.ok);
  assert.equal(result.sent.length, 1);
  assert.equal(delivery.mock.callCount(), 1);
  assert.equal(result.dayState.deliveredToday, 5);
  assert.equal(countAt(actor, nowMs), 5);
  assert.equal((await guardianTick({ actor, nowMs: at(15) })).skipped, 'daily_cap');
});

test('17 明确拒绝不占名额；成功后同一批、重复 tick 和跨日90分钟均受间隔约束', async (t) => {
  const actor = 'retry-owner';
  await seed(actor, 3);
  const nowMs = at(23, 48);
  const delivery = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 503 }));
  assert.equal((await guardianTick({ actor, nowMs })).sent.length, 0);
  assert.equal(delivery.mock.callCount(), 3);
  assert.equal(countAt(actor, nowMs), 0);
  delivery.mock.mockImplementation(async () => new Response(null, { status: 201 }));
  const sent = await guardianTick({ actor, nowMs });
  assert.equal(sent.sent.length, 1);
  assert.ok(sent.skipped.every((item) => item.reason === 'interval_throttle'));
  assert.equal((await guardianTick({ actor, nowMs })).skipped, 'interval_throttle');
  const midnight = await guardianTick({ actor, nowMs: nowMs + 20 * 60_000 });
  assert.equal(midnight.sent.length, 0);
  assert.equal(delivery.mock.callCount(), 4);
});

test('17 回执不确定保留预占，当日同任务不再派发', async (t) => {
  const actor = 'unknown-owner', nowMs = at(10);
  await seed(actor, 1);
  const delivery = t.mock.method(globalThis, 'fetch', async () => { throw new Error('response interrupted'); });
  assert.equal((await guardianTick({ actor, nowMs })).skipped[0].reason, 'delivery_unconfirmed');
  assert.equal((await guardianTick({ actor, nowMs: at(14) })).skipped[0].reason, 'delivery_unconfirmed');
  assert.equal(delivery.mock.callCount(), 1);
  assert.equal(countAt(actor, nowMs), 0);
});

test('17 网关超时与明确拒绝区分，确认一次的任务按任务数计账', async (t) => {
  const timeout = 'gateway-owner', partial = 'multi-subscription-owner', nowMs = at(10);
  await seed(timeout, 1);
  await seed(partial, 1);
  const push = createPushService();
  const [existing] = push.listByActor(partial);
  assert.ok(push.upsertSubscription({ actor: partial, subscription: {
    endpoint: 'https://push.example/second-device', keys: { auth: existing.auth, p256dh: existing.p256dh },
  } }).ok);
  const delivery = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 504 }));
  assert.equal((await guardianTick({ actor: timeout, nowMs })).skipped[0].reason, 'delivery_unconfirmed');
  assert.equal((await guardianTick({ actor: timeout, nowMs: at(14) })).skipped[0].reason, 'delivery_unconfirmed');
  assert.equal(delivery.mock.callCount(), 1);
  delivery.mock.mockImplementation(async (url) => new Response(null, { status: url.endsWith('second-device') ? 503 : 201 }));
  const result = await guardianTick({ actor: partial, nowMs });
  assert.equal(result.sent[0].subscriptions, 1);
  assert.equal(countAt(partial, nowMs), 1);
  assert.equal((await guardianTick({ actor: partial, nowMs: at(14) })).skipped[0].reason, 'dedup');
  assert.equal(delivery.mock.callCount(), 3);
});

test('17 成功回执写入日计数失败：预占与日计数同事务回滚，后续 tick 停止重推', async (t) => {
  const actor = 'settlement-owner', nowMs = at(10);
  await seed(actor, 1);
  const db = ensureSqlite();
  db.exec("CREATE TEMP TRIGGER reject_delivery_count BEFORE INSERT ON tomorrow_day_state WHEN NEW.field='deliveredToday' BEGIN SELECT RAISE(ABORT, 'synthetic write failure'); END;");
  const delivery = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 201 }));
  try {
    const result = await guardianTick({ actor, nowMs });
    assert.equal(result.ok, false);
    assert.equal(result.code, 'storage_error');
    assert.equal(countAt(actor, nowMs), 0);
    assert.equal(db.prepare('SELECT state FROM tomorrow_guardian_dispatches WHERE actor=?').get(actor).state, 'pending');
    assert.equal((await guardianTick({ actor, nowMs: at(14) })).sent.length, 0);
    assert.equal(delivery.mock.callCount(), 1);
  } finally { db.exec('DROP TRIGGER reject_delivery_count'); }
});

test('18 正常账号偏好在08点拦住守护，另一账号不受影响，09点放行；读库失败停发', async (t) => {
  const actor = 'pref-owner', other = 'other-owner';
  await seed(actor, 1);
  await seed(other, 1);
  assert.ok(upsertPref(storeForOwner(actor), { actor, text: '明天的事明早9点再推' }).ok);
  const delivery = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 201 }));
  assert.equal((await guardianTick({ actor, nowMs: at(8) })).skipped, 'defer9');
  assert.equal(delivery.mock.callCount(), 0);
  assert.equal((await guardianTick({ actor: other, nowMs: at(8) })).sent.length, 1);
  assert.equal((await guardianTick({ actor, nowMs: at(9) })).sent.length, 1);
  const db = ensureSqlite();
  db.exec('ALTER TABLE owner_preferences RENAME TO pref_unavailable');
  try {
    const failure = await guardianTick({ actor, nowMs: at(12) });
    assert.equal(failure.code, 'storage_error');
    assert.equal(delivery.mock.callCount(), 2);
  } finally { db.exec('ALTER TABLE pref_unavailable RENAME TO owner_preferences'); }
});
