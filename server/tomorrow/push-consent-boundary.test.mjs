import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { createECDH } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tomorrow-consent-boundary-'));
Object.assign(process.env, { STORE_BACKEND: 'sqlite', STORE_DATA_DIR: dir, LEGACY_STORE_DIR: dir,
  P5_STORE_PATH: path.join(dir, 'p5.sqlite'), PUSH_SUBSCRIPTIONS_PATH: path.join(dir, 'push.json'),
  PUSH_VAPID_PRIVATE: Buffer.alloc(32, 7).toString('base64url') });
const { createPushService } = await import('./pushService.js');
const { markRead, markInterrupted } = await import('./pushGuardian.js');
const { ensureSqlite } = await import('../store/sqlite.js');
const { readDayState } = await import('./events/state.js');
const pair = createECDH('prime256v1');
pair.generateKeys();
const keys = { auth: Buffer.alloc(16).toString('base64url'), p256dh: pair.getPublicKey('base64url') };
after(() => {
  globalThis.__todaySqlite?.close();
  delete globalThis.__todaySqlite;
  fs.rmSync(dir, { recursive: true, force: true });
});

test('确认关闭后重新订阅仍关闭；按消息类型派发，第二设备发送前复查', async () => {
  const actor = 'category';
  const sent = [];
  const push = createPushService({ fetchImpl: async url => {
    sent.push(url);
    assert.ok(push.setConsent(actor, { enabled: false }).ok);
    return { status: 201 };
  } });
  assert.ok(push.setConsent(actor, { enabled: false, pushNow: false, pushBrief: true }).ok);
  for (const suffix of ['one', 'two']) assert.ok(push.upsertSubscription({ actor, subscription: {
    endpoint: 'https://push.test/' + suffix, keys, consent: { enabled: true, pushNow: true, pushBrief: true, pushRemind: true },
  } }).ok);
  const fresh = createPushService().getConsent(actor);
  assert.equal(fresh.enabled, false);
  assert.equal(fresh.pushNow, false);
  assert.ok(push.setConsent(actor, { enabled: true }).ok);
  const opts = { actor, payload: {}, target: '/', dedupKey: 'push|category|t|a', vapid: push.vapidKeys() };
  assert.equal((await push.deliver(opts)).reason, 'consent_blocked');
  assert.equal((await push.deliver({ ...opts, category: 'pushBrief' })).sent, 1);
  assert.deepEqual(sent, ['https://push.test/one']);
});

test('已到浏览器的消息按当前账号/设备复核，旧消息歧义、服务不可用均停止展示', async () => {
  const push = createPushService();
  const actor = 'display-owner', other = 'other-viewer', endpoint = 'https://push.test/shared';
  assert.ok(push.upsertSubscription({ actor, subscription: { endpoint, keys } }).ok);
  let listener, pending, offline = false;
  const shown = [];
  const self = { addEventListener: (name, fn) => { if (name === 'push') listener = fn; },
    registration: { pushManager: { getSubscription: async () => ({ endpoint }) },
      showNotification: async (title, opts) => { shown.push(opts.data); } } };
  const fetch = async (url, options) => {
    if (offline) throw Error('offline');
    assert.equal(url, '/api/tomorrow/push');
    assert.equal(options.credentials, 'same-origin');
    assert.equal(options.headers['X-Requested-With'], 'fetch');
    const body = JSON.parse(options.body);
    assert.equal(body.action, 'may_display');
    return Response.json(push.mayDisplay({ actor, ...body }));
  };
  vm.runInNewContext(fs.readFileSync(new URL('../../public/sw.js', import.meta.url), 'utf8'), { self, fetch, URL });
  async function receive(payload) {
    listener({ data: { json: () => payload }, waitUntil: p => { pending = p; } });
    await pending;
  }
  await receive({ recipient: actor, category: 'pushNow' });
  await receive({}); // legacy message + unique endpoint
  assert.equal(shown.length, 2);
  assert.ok(push.setConsent(actor, { enabled: false }).ok);
  await receive({ recipient: actor });
  assert.ok(push.setConsent(actor, { enabled: true }).ok);
  assert.ok(push.upsertSubscription({ actor: other, subscription: { endpoint, keys } }).ok);
  await receive({ recipient: other });
  await receive({});
  offline = true;
  await receive({ recipient: actor });
  assert.equal(shown.length, 2);
  assert.equal(shown[0].recipient, actor);
});

test('共享设备点击与滑掉按当前会话及消息归属记账，换号与不明旧消息零写', () => {
  ensureSqlite();
  const push = createPushService();
  const a = 'callback-a', b = 'callback-b', endpoint = 'https://push.test/callback';
  for (const actor of [a,b]) assert.ok(push.upsertSubscription({ actor, subscription: { endpoint, keys } }).ok);
  for (const record of [markRead, markInterrupted]) {
    assert.equal(record({ actor: b, endpoint, recipient: a }).ok, false);
    assert.equal(record({ actor: b, endpoint }).ok, false);
    assert.equal(record({ endpoint, recipient: a }).ok, false);
    assert.equal(record({ endpoint }).ok, false);
    assert.equal(record({ actor: b, endpoint, recipient: b }).ok, true);
  }
  const fields = ['readToday','interrupted'];
  assert.deepEqual(readDayState({ actor: a, fields }).values, {});
  const counts = readDayState({ actor: b, fields }).values;
  assert.equal(counts.readToday.count, 1);
  assert.equal(counts.interrupted.count, 1);
});
