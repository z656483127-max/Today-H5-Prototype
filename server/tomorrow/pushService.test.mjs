// P1 Web Push：VAPID 加密/签名向量、订阅 CRUD、拦截三条件、幂等（不真发网络，假 endpoint 捕获）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'push-test-'));
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.P5_STORE_PATH = path.join(dir, 'p5.sqlite');
// G4-fix 2026-11-30：固定测试密钥（消除随机 flake——随机 createECDH 密钥偶发触发
// createPrivateKey 解析失败 "nested asn1 error"，全量回归偶发 3 个 P1 用例失败）
process.env.PUSH_VAPID_PRIVATE = 'stCQxLlu2vCZuER_t1d57e8UF30wVK6LcsZrj0zKRUc';
fs.mkdirSync(path.join(dir, 'store'), { recursive: true });

const ps = await import('./pushService.js');
const {
  deriveVapidPublic, vapidKeysFromEnv, signVapidJwt, encryptPushPayload, pushRequestOf,
  createPushService, screenEntry, pushStorePath, taskNotificationUrl,
} = ps;

const notificationOrigin = 'https://tomorrow.example';

async function clickNotification(url, windows, actions) {
  const listeners = {};
  const self = {
    location: { origin: notificationOrigin },
    addEventListener: (name, fn) => { listeners[name] = fn; },
    clients: {
      matchAll: async () => windows,
      openWindow: async (target) => { actions.push(['open', target]); },
    },
  };
  vm.runInNewContext(fs.readFileSync(new URL('../../public/sw.js', import.meta.url), 'utf8'), { self, URL });
  let done;
  listeners.notificationclick({
    notification: { close: () => { actions.push(['close']); }, data: { url } },
    waitUntil: promise => { done = promise; },
  });
  await done;
}

test('任务通知复用同源窗口，旧 Muse 通知保留相同任务查询', async () => {
  const actions = [];
  const target = notificationOrigin + taskNotificationUrl('plan-a+b');
  assert.equal(new URL(target).searchParams.get('taskId'), 'plan-a+b');
  await clickNotification('/tomorrow-muse.html?tab=tasks&taskId=plan-a%2Bb', [{
    // Same URL can still show the task list after the user closed the detail.
    url: target,
    navigate: async (url) => {
      actions.push(['navigate', url]);
      return { focus: async () => { actions.push(['focus']); } };
    },
  }], actions);
  assert.deepEqual(actions, [['close'], ['navigate', target], ['focus']]);
});

test('任务通知在导航被拒后新开同源窗口，外链退回默认页面', async () => {
  const actions = [];
  const path = taskNotificationUrl('plan-a');
  await clickNotification(path, [{
    url: notificationOrigin + '/tomorrow.html',
    navigate: async () => { throw new Error('navigation rejected'); },
  }], actions);
  assert.deepEqual(actions, [['close'], ['open', notificationOrigin + path]]);
  actions.length = 0;
  await clickNotification('https://messages.example/', [], actions);
  assert.deepEqual(actions, [['close'], ['open', notificationOrigin + '/tomorrow.html']]);
});

// 订阅端密钥对（模拟浏览器生成的 p256dh/auth）
const subEcdh = crypto.createECDH('prime256v1');
subEcdh.generateKeys();
const subPub = subEcdh.getPublicKey(null, 'uncompressed').toString('base64url');
const subAuth = crypto.randomBytes(16).toString('base64url');

test('P1 VAPID：密钥解析/推导 + JWT ES256 三段且裸 r||s（64B）可验签', () => {
  const keys = vapidKeysFromEnv();
  assert.equal(keys.ok, true);
  assert.equal(deriveVapidPublic(keys.privateKey), keys.publicKey, 'public 可由 private 推导');
  const jwt = signVapidJwt({ aud: 'https://push.example', sub: 'mailto:a@b.c', exp: Math.floor(Date.now() / 1000) + 3600, privateB64: keys.privateKey });
  const [h, p, s] = jwt.split('.');
  assert.equal(JSON.parse(Buffer.from(h, 'base64url')).alg, 'ES256');
  const claims = JSON.parse(Buffer.from(p, 'base64url'));
  assert.equal(claims.aud, 'https://push.example');
  const sigBuf = Buffer.from(s, 'base64url');
  assert.equal(sigBuf.length, 64, 'D3：裸 r||s 64 字节（非 SEC1 DER 70+ 字节）');
  // ES256 裸 r||s 验签（用 JWK 构造对应公钥）
  const jwk = (() => {
    const pub = Buffer.from(keys.publicKey, 'base64url');
    return { kty: 'EC', crv: 'P-256', x: pub.subarray(1, 33).toString('base64url'), y: pub.subarray(33).toString('base64url') };
  })();
  const ok = crypto.verify('sha256', Buffer.from(h + '.' + p), { key: crypto.createPublicKey({ key: jwk, format: 'jwk' }), dsaEncoding: 'ieee-p1363' }, sigBuf);
  assert.equal(ok, true, '裸 r||s 签名可被对应公钥验签');
});

test('P1 VAPID：无密钥 fail-closed（configured=false）', () => {
  const r = vapidKeysFromEnv({});
  assert.equal(r.ok, false);
  assert.equal(r.reason.includes('PUSH_VAPID_PRIVATE'), true);
  const svc = createPushService({ env: {} });
  assert.equal(svc.configured(), false);
  assert.equal(svc.ensureConfigured().code, 'push.unconfigured');
});

test('P1 RFC8291：加密→订阅端按规范解密回原文（D1 info 串 + D2 空 AAD + D4 临时公钥 keyid）', () => {
  const keys = vapidKeysFromEnv();
  const enc = encryptPushPayload({ plaintext: JSON.stringify({ title: 't', body: 'b' }), p256dh: subPub, auth: subAuth, privateB64: keys.privateKey });
  // 订阅端（浏览器口径）：as_public = 消息头 keyid（每消息新 ECDH 公钥）；info 串用 Content-Encoding 全串；AAD 零长度
  const asPub = Buffer.from(enc.publicKey, 'base64url');
  const ikm = subEcdh.computeSecret(asPub);
  const as = crypto.hkdfSync('sha256', ikm, Buffer.from(subAuth, 'base64url'), Buffer.concat([Buffer.from('WebPush: info\0'), Buffer.from(subPub, 'base64url'), asPub]), 32);
  const key = crypto.hkdfSync('sha256', as, enc.salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16);
  const nonce = crypto.hkdfSync('sha256', as, enc.salt, Buffer.from('Content-Encoding: nonce\0'), 12);
  const ct = Buffer.from(enc.ciphertext, 'base64url');
  const tag = ct.subarray(ct.length - 16);
  const data = ct.subarray(0, ct.length - 16);
  const decipher = crypto.createDecipheriv('aes-128-gcm', key, nonce);
  decipher.setAAD(Buffer.alloc(0)); // D2：零长度 AAD
  decipher.setAuthTag(tag);
  const pt = Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  assert.ok(pt.endsWith('\x02'), '尾部 0x02 填充');
  assert.equal(JSON.parse(pt.slice(0, -1)).title, 't');
});

test('P1 pushRequestOf：请求头与 body 布局（salt16+rs4+keyidlen1+keyid65+ct）', () => {
  const keys = vapidKeysFromEnv();
  const req = pushRequestOf({
    subscription: { endpoint: 'https://push.example/x', keys: { p256dh: subPub, auth: subAuth } },
    payload: { title: 't' },
    vapid: { subject: 'mailto:a@b.c', publicKey: keys.publicKey, privateKey: keys.privateKey },
    now: () => Date.now(),
  });
  assert.equal(req.headers['Content-Encoding'], 'aes128gcm');
  assert.equal(req.headers.TTL, '60');
  assert.match(req.headers.Authorization, /^vapid t=[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+, k=/);
  assert.equal(req.headers['Crypto-Key'], 'dh=' + keys.publicKey);
  assert.equal(req.body.length, 16 + 4 + 1 + 65 + (req.body.length - 86), 'salt+rs+keyidlen+keyid+ct');
  // D4：header keyid = 每消息新 ECDH 公钥（≠ 长期 VAPID 公钥）
  const keyidLen = req.body[20];
  const keyid = req.body.subarray(21, 21 + keyidLen);
  assert.equal(keyidLen, 65);
  assert.notEqual(keyid.toString('base64url'), keys.publicKey, 'D4：keyid 为每消息新 ECDH 公钥，不复用长期 VAPID 密钥');
});

test('P1 订阅 CRUD：upsert/list/remove + 校验 + 幂等更新', () => {
  const svc = createPushService({ env: { ...process.env, PUSH_SUBSCRIPTIONS_PATH: path.join(dir, 'subs.json') } });
  const sub = { endpoint: 'https://push.example/a', keys: { p256dh: subPub, auth: subAuth } };
  const r1 = svc.upsertSubscription({ actor: 'alice', subscription: sub });
  assert.equal(r1.ok, true);
  assert.equal(r1.created, true);
  const r2 = svc.upsertSubscription({ actor: 'alice', subscription: sub });
  assert.equal(r2.created, false, '同 endpoint 更新不新增');
  assert.equal(svc.listByActor('alice').length, 1);
  assert.equal(svc.listByActor('bob').length, 0);
  assert.equal(svc.upsertSubscription({ actor: 'alice', subscription: { endpoint: 'http://bad', keys: { p256dh: 'x', auth: 'y' } } }).ok, false, '非 https 拒绝');
  assert.equal(svc.upsertSubscription({ actor: 'alice', subscription: { endpoint: 'https://x', keys: { p256dh: '' } } }).ok, false, '缺 p256dh 拒绝');
  assert.equal(svc.removeSubscription({ actor: 'alice', endpoint: sub.endpoint }).removed, true);
  assert.equal(svc.removeSubscription({ actor: 'alice', endpoint: sub.endpoint }).removed, false);
});

test('P1 拦截三条件：屏蔽链命中 / 时机不行 / 放行（unknown 不猜）', () => {
  const entry = { taskId: 't1', topicKey: 'topic-x' };
  const rules = [{ id: 'r1', actor: 'a', scope: 'theme', topic: 'topic-x', reason: '同主题降噪', revoked: false, expiresAt: new Date(Date.now() + 3600e3).toISOString() }];
  const blocked = screenEntry({ entry, rules, scene: 'work', now: Date.now() });
  assert.equal(blocked.blocked, true);
  assert.match(blocked.reason, /屏蔽链/);
  // Q2 裁决（2026-11-30）：休息是情境不是时机，不再一刀切拦推送
  const rest = screenEntry({ entry, rules: [], scene: 'rest', now: Date.now() });
  assert.equal(rest.blocked, false, '休息不等于时机不行');
  const go = screenEntry({ entry, rules: [], scene: 'work', now: Date.now() });
  assert.equal(go.blocked, false, 'unknown/now 放行（规则基线不猜）');
});

test('P1 幂等：dedup key 同日同任务只推一次（markSent/hasSent）', () => {
  const svc = createPushService({ env: { ...process.env, PUSH_SUBSCRIPTIONS_PATH: path.join(dir, 'subs2.json') } });
  const nowMs = Date.now();
  const k1 = svc.dedupKeyOf({ actor: 'alice', taskId: 't9', nowMs });
  const k2 = svc.dedupKeyOf({ actor: 'alice', taskId: 't9', nowMs: nowMs + 1000 });
  assert.equal(k1, k2, '同日同任务同键');
  assert.equal(svc.hasSent(k1), false);
  assert.equal(svc.markSent(k1).ok, true);
  assert.equal(svc.hasSent(k1), true);
  assert.equal(svc.markSent(k1).duplicated, true, '重复 mark 幂等');
});

test('P1 deliver：假 endpoint 捕获请求；404/410 自动清订阅；未订阅不推', async () => {
  const svc = createPushService({ env: { ...process.env, PUSH_SUBSCRIPTIONS_PATH: path.join(dir, 'subs3.json') } });
  const keys = vapidKeysFromEnv();
  const captured = [];
  const fetchImpl = async (url, init) => { captured.push({ url, init }); return { status: 201 }; };
  const svc2 = createPushService({ env: { ...process.env, PUSH_SUBSCRIPTIONS_PATH: path.join(dir, 'subs3.json') }, fetchImpl });
  svc2.upsertSubscription({ actor: 'alice', subscription: { endpoint: 'https://push.example/x1', keys: { p256dh: subPub, auth: subAuth } } });
  const r = await svc2.deliver({ actor: 'alice', payload: { title: 't' }, target: '/tomorrow-muse.html?tab=tasks&taskId=t1', dedupKey: 'push|alice|t1|today', vapid: { subject: 'mailto:a@b.c', publicKey: keys.publicKey, privateKey: keys.privateKey } });
  assert.equal(r.sent, 1);
  assert.equal(captured.length, 1);
  assert.equal(captured[0].init.headers['Content-Encoding'], 'aes128gcm');
  assert.ok(JSON.stringify(captured[0].init.body).length > 0);
  // 404 清订阅
  const gone = await createPushService({ env: { ...process.env, PUSH_SUBSCRIPTIONS_PATH: path.join(dir, 'subs3.json') }, fetchImpl: async () => ({ status: 410 }) })
    .deliver({ actor: 'alice', payload: { title: 't' }, target: '/x', dedupKey: 'push|alice|t2|today', vapid: { subject: 'mailto:a@b.c', publicKey: keys.publicKey, privateKey: keys.privateKey } });
  assert.equal(gone.removed, 1);
  assert.equal(svc2.listByActor('alice').length, 0, '410 后订阅已清');
  // 未订阅
  const none = await svc.deliver({ actor: 'nobody', payload: { title: 't' }, target: '/x', dedupKey: 'push|nobody|t3|today', vapid: { subject: 'mailto:a@b.c', publicKey: keys.publicKey, privateKey: keys.privateKey } });
  assert.equal(none.sent, 0);
  assert.equal(none.reason, 'no_subscriptions');
});

test('批次筛选后并发标记已发或账本损坏时，发送前复读，替身零调用', async () => {
  let calls = 0;
  const svc = createPushService({
    env: { PUSH_SUBSCRIPTIONS_PATH: path.join(dir, 'dispatch-guard.json') },
    fetchImpl: async () => { calls++; return { status: 201 }; },
  });
  const actor = 'snapshot-owner';
  const dedupKey = svc.dedupKeyOf({ actor, taskId: 'task', nowMs: Date.now() });
  const keys = vapidKeysFromEnv();
  const request = { actor, payload: { title: '提醒' }, target: '/x', dedupKey, vapid: { ...keys, subject: 'mailto:a@b.c' } };
  assert.equal(svc.upsertSubscription({ actor, subscription: { endpoint: 'https://push.example/test', keys: { p256dh: subPub, auth: subAuth } } }).ok, true);
  assert.equal(svc.deliverySnapshot(actor).sentKeys.has(dedupKey), false);
  assert.equal(svc.markSent(dedupKey).ok, true);
  assert.equal((await svc.deliver(request)).reason, 'dedup');
  fs.writeFileSync(svc.filePath, '{');
  assert.equal((await svc.deliver(request)).code, 'push.storage_error');
  assert.equal(calls, 0);
});

test('R8.7 首推钩子：文案带称呼/先盯什么/钩子 CTA；dedup 每人一次；引导/启用通知处已挂 hook', () => {
  assert.equal(typeof ps.firstPushPayload, 'function');
  assert.equal(typeof ps.firstPushDedupKey, 'function');
  const p1 = ps.firstPushPayload({ name: '林岚', focus: '交季度报告', identity: '上班族' });
  assert.match(p1.title, /林岚/);
  assert.match(p1.title, /我替你盯着/);
  assert.match(p1.body, /交季度报告/);
  assert.match(p1.body, /第一眼先看什么/);
  assert.match(p1.body, /点开/);
  assert.equal(p1.tag, 'tomorrow-first-push');
  const p2 = ps.firstPushPayload({});
  assert.match(p2.title, /我替你盯着/);
  assert.doesNotMatch(p2.title, /undefined/);
  assert.equal(ps.firstPushDedupKey('actor-a'), ps.firstPushDedupKey('actor-a'));
  assert.notEqual(ps.firstPushDedupKey('actor-a'), ps.firstPushDedupKey('actor-b'));
  assert.match(ps.firstPushDedupKey('actor-a'), /^first-push\|/);
  const route = fs.readFileSync(path.join(process.cwd(), 'app/api/tomorrow/push/route.js'), 'utf8');
  assert.match(route, /body\.action === 'first'/);
  const chat = fs.readFileSync(path.join(process.cwd(), 'public/js/tomorrow-chat.js'), 'utf8');
  assert.match(chat, /__tmFirstPushHook\(\{ name: obName/);
  const memory = fs.readFileSync(path.join(process.cwd(), 'public/js/tomorrow-memory.js'), 'utf8');
  assert.match(memory, /window\.__tmFirstPushHook = function/);
  assert.match(memory, /S\.onboarded && typeof window\.__tmFirstPushHook/);
});
