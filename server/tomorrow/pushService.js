// P1 Web Push 服务（OWN，VAPID 手写 node:crypto——RFC 8291 消息加密 + RFC 8292 VAPID JWT；不装任何依赖）。
// 结构：
//   VAPID 密钥：PUSH_VAPID_PRIVATE（base64url 32 字节 EC 私钥标量，必填）；PUSH_VAPID_PUBLIC（base64url
//     未压缩点，可选——缺省从私钥推导）。两者皆缺 → configured()=false → 端点 503 push.unconfigured（fail-closed）。
//   订阅存储：JSON 域 push-subscriptions.json（env PUSH_SUBSCRIPTIONS_PATH → STORE_DATA_DIR → cwd/data），
//     原子写（tmp+fsync+rename，复用 feedback.persistStateAtomic）+ .lock 简单互斥；sent[] 存 dedup key（上限 500）。
//   幂等：dedupKey = 'push|<actor>|<taskId>|<YYYY-MM-DD>'，markSent 后同批次不重推。
//   拦截（screenEntry 纯函数）：屏蔽链 checkSuppression 命中 → 不推；时机 timingInfer=not_now → 不推；
//     unknown（规则基线不猜）→ 放行（不冒充真实时机判断）。
//   发送：deliver() 对 actor 全部订阅发 RFC 8291 加密请求；推送端 404/410 → 自动清订阅（权限被拒/订阅失效）。
import crypto from 'node:crypto';
import { withBrake } from './brake.js';
import fs from 'node:fs';
import path from 'node:path';
import { persistStateAtomic } from './feedback.js';
import { checkSuppression } from './suppression.js';
import { timingInfer } from './timingInfer.js';

const b64u = (buf) => Buffer.from(buf).toString('base64url');
const unb64u = (s) => Buffer.from(String(s || ''), 'base64url');

export const PUSH_SUBSCRIPTIONS_FILENAME = 'push-subscriptions.json';
export const PUSH_STORE_VERSION = 1;
export const SENT_CAP = 500;

export function pushStorePath(env = process.env) {
  if (env.PUSH_SUBSCRIPTIONS_PATH) return env.PUSH_SUBSCRIPTIONS_PATH;
  return path.join(env.STORE_DATA_DIR || path.join(process.cwd(), 'data'), PUSH_SUBSCRIPTIONS_FILENAME);
}

export function taskNotificationUrl(taskId) {
  return '/tomorrow.html?tab=tasks&taskId=' + encodeURIComponent(taskId);
}

// ---- VAPID 密钥（node:crypto，无依赖） ----

export function deriveVapidPublic(privateB64) {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.setPrivateKey(unb64u(privateB64));
  return b64u(ecdh.getPublicKey(null, 'uncompressed'));
}

export function vapidKeysFromEnv(env = process.env) {
  const priv = env.PUSH_VAPID_PRIVATE;
  if (typeof priv !== 'string' || !priv) return { ok: false, reason: 'missing PUSH_VAPID_PRIVATE' };
  let scalar;
  try {
    scalar = unb64u(priv);
    if (scalar.length !== 32) throw new Error('bad length');
    crypto.createECDH('prime256v1').setPrivateKey(scalar);
  } catch (_) {
    return { ok: false, reason: 'invalid PUSH_VAPID_PRIVATE（须为 base64url 32 字节标量）' };
  }
  const pub = env.PUSH_VAPID_PUBLIC || deriveVapidPublic(priv);
  return { ok: true, privateKey: priv, publicKey: pub };
}

// SEC1 DER（ECPrivateKey，named curve prime256v1）→ KeyObject；供 ES256 签名/验签
function ecPrivateKeyObject(scalarBuf) {
  const inner = Buffer.concat([Buffer.from([0x04, 0x20]), scalarBuf]);
  const curve = Buffer.from([0xa0, 0x0a, 0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07]);
  const body = Buffer.concat([Buffer.from([0x02, 0x01, 0x01]), inner, curve]);
  const der = Buffer.concat([Buffer.from([0x30, body.length]), body]);
  return crypto.createPrivateKey({ key: der, format: 'der', type: 'sec1' });
}

// D3（RFC 8292/JOSE）：ES256 签名必须裸 r||s（64B）；node:crypto 的 sign 输出 SEC1 DER（约 70B）→ 转 r||s
function derSigToRaw(der) {
  let i = 0;
  if (der[i++] !== 0x30) throw new Error('bad der');
  const seqLen = der[i++];
  if (seqLen >= 0x80) i += seqLen - 0x80;
  if (der[i++] !== 0x02) throw new Error('bad der r');
  const rLen = der[i++];
  const r = der.subarray(i, i + rLen);
  i += rLen;
  if (der[i++] !== 0x02) throw new Error('bad der s');
  const sLen = der[i++];
  const s = der.subarray(i, i + sLen);
  const norm = (v) => (v.length > 32 ? v.subarray(v.length - 32) : Buffer.concat([Buffer.alloc(32 - v.length), v]));
  return Buffer.concat([norm(r), norm(s)]);
}

export function signVapidJwt({ aud, sub, exp, privateB64 }) {
  const header = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const payload = b64u(JSON.stringify({ aud, sub, exp: Number.isFinite(exp) ? exp : Math.floor(Date.now() / 1000) + 12 * 3600 }));
  const der = crypto.sign('sha256', Buffer.from(header + '.' + payload), ecPrivateKeyObject(unb64u(privateB64)));
  const sig = derSigToRaw(der); // ES256 裸 r||s（64B），Web Push 规范形态
  return header + '.' + payload + '.' + b64u(sig);
}

// ---- RFC 8291 消息加密（FIX-P1：D1 info 串 / D2 零长度 AAD / D3 裸 r||s / D4 每消息新 ECDH） ----
// D1（RFC 8291 附录 A 官方向量校准口径 = RFC 8188 §2.2/2.3）：cek_info = "Content-Encoding: aes128gcm" + '\0'、
//   nonce_info = "Content-Encoding: nonce" + '\0'（不带 P-256/公钥——官方向量实测裁定；任务书文字规格的
//   "P-256"+公钥形态与官方附录 A 密文不符，见 FIX-P1-arbitrate.txt）
// D2（RFC 8188 §2）：aes128gcm 记录的 AAD 必须为零长度序列（公钥走 header keyid，不进 AAD）
// D4（RFC 8291 §3.1）：每消息生成新本地 ECDH 密钥对（不做长期密钥 ECDH），keyid 携带该公钥，发送后丢弃
export function encryptPushPayload({ plaintext = '', p256dh, auth, privateB64, asEcdh = null } = {}) {
  const theirPub = unb64u(p256dh);
  const authSecret = unb64u(auth || b64u(Buffer.alloc(16)));
  const local = asEcdh || crypto.createECDH('prime256v1');
  if (!asEcdh) local.generateKeys();
  const ikm = local.computeSecret(theirPub);
  const asPub = local.getPublicKey(null, 'uncompressed');
  const as = crypto.hkdfSync('sha256', ikm, authSecret, Buffer.concat([Buffer.from('WebPush: info\0'), theirPub, asPub]), 32);
  const salt = crypto.randomBytes(16);
  const key = crypto.hkdfSync('sha256', as, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16);
  const nonce = crypto.hkdfSync('sha256', as, salt, Buffer.from('Content-Encoding: nonce\0'), 12);
  const pt = Buffer.concat([Buffer.from(String(plaintext), 'utf8'), Buffer.from([0x02])]);
  const cipher = crypto.createCipheriv('aes-128-gcm', key, nonce);
  cipher.setAAD(Buffer.alloc(0)); // D2：零长度 AAD（RFC 8188 §2）
  const ct = Buffer.concat([cipher.update(pt), cipher.final(), cipher.getAuthTag()]);
  return { ciphertext: b64u(ct), salt, publicKey: b64u(asPub) };
}

// 组装 RFC 8291 请求：salt(16) + rs(4=4096) + keyidlen(1=65) + keyid(65) + ciphertext
export function pushRequestOf({ subscription, payload, vapid, ttl = 60, now = Date.now } = {}) {
  const enc = encryptPushPayload({
    plaintext: JSON.stringify(payload),
    p256dh: subscription.keys.p256dh,
    auth: subscription.keys.auth,
    privateB64: vapid.privateKey,
  });
  const origin = new URL(subscription.endpoint).origin;
  const jwt = signVapidJwt({
    aud: origin,
    sub: vapid.subject || 'mailto:admin@example.com',
    exp: Math.floor((typeof now === 'function' ? now() : now) / 1000) + 12 * 3600,
    privateB64: vapid.privateKey,
  });
  const rs = Buffer.alloc(4);
  rs.writeUInt32BE(4096);
  const keyid = Buffer.from(enc.publicKey, 'base64url'); // D4：header keyid = 每消息新 ECDH 公钥（非长期 VAPID 公钥）
  const body = Buffer.concat([enc.salt, rs, Buffer.from([keyid.length]), keyid, Buffer.from(enc.ciphertext, 'base64url')]);
  return {
    method: 'POST',
    url: subscription.endpoint,
    headers: {
      'Content-Type': 'application/octet-stream',
      'Content-Encoding': 'aes128gcm',
      TTL: String(ttl),
      Authorization: 'vapid t=' + jwt + ', k=' + vapid.publicKey,
      'Crypto-Key': 'dh=' + vapid.publicKey,
    },
    body,
  };
}

// ---- 发送前拦截（纯函数，三条件：屏蔽链 / 时机 / 未订阅由 deliver 层处理） ----

export function screenEntry({ entry, rules = [], scene = 'work', hour = null, now = Date.now } = {}) {
  const supp = checkSuppression(rules, { taskId: entry.taskId, topic: entry.topicKey, theme: entry.topicKey }, { now });
  if (supp.blocked) {
    return withBrake(entry.taskId, { blocked: true, hold: true, code: 'suppressed', reason: '屏蔽链：' + (supp.reason || '命中') + '（可撤回）', suppression: supp });
  }
  const timing = timingInfer({ scene, hour, now });
  if (timing.decision === 'not_now') {
    return withBrake(entry.taskId, { blocked: true, hold: true, code: 'not_now', reason: timing.reason + '（时机不行不推）', timing });
  }
  return { blocked: false, hold: false, code: 'eligible', reason: timing.reason, timing };
}

// ---- 订阅存储与发送服务 ----

function emptyState() {
  return { version: PUSH_STORE_VERSION, subs: [], sent: [] };
}

export function createPushService({ env = process.env, now = Date.now, fetchImpl = fetch } = {}) {
  const filePath = pushStorePath(env);
  const ts = () => (typeof now === 'function' ? now() : now);
  const read = () => {
    try {
      const s = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      if (!s || s.version !== PUSH_STORE_VERSION || !Array.isArray(s.subs) || !Array.isArray(s.sent) || !s.sent.every(key => typeof key === 'string')) throw new Error('invalid push store');
      return { ok: true, state: s };
    } catch (e) {
      if (e?.code === 'ENOENT') return { ok: true, state: emptyState() };
      return { ok: false, error: 'push store 损坏：' + String((e && e.message) || e) };
    }
  };
  const withLock = (fn) => {
    const lockPath = filePath + '.lock';
    // owner 标记：仅当 openSync('wx') 成功后 fd 才非空 = 本写者确实创建并持有锁；
    // busy（EEXIST）时 fd 保持 null，不得进入释放分支。
    let fd = null;
    try {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fd = fs.openSync(lockPath, 'wx');
      const cur = read();
      if (!cur.ok) return { ok: false, code: 'storage_error', message: cur.error };
      const r = fn(cur.state);
      if (!r.ok) return r;
      const w = persistStateAtomic(filePath, cur.state);
      return w.ok ? r : { ok: false, code: 'storage_error', message: w.message };
    } catch (e) {
      return { ok: false, code: 'storage_error', message: e && e.code === 'EEXIST' ? 'push store busy' : String((e && e.message) || e) };
    } finally {
      // 修复 P1-06：只有自己成功创建锁（fd 非空）才 close+unlink；
      // 原 `fd !== undefined` 对 null 恒真，busy 失败写者会删掉他人锁文件 → 后续写者进入原持有者临界区。
      if (fd !== null) { try { fs.closeSync(fd); } catch (_) {} try { fs.unlinkSync(lockPath); } catch (_) {} }
    }
  };

  function validSubscription(s) {
    if (!s || typeof s !== 'object') return false;
    if (typeof s.endpoint !== 'string' || !/^https:\/\//.test(s.endpoint)) return false;
    if (!s.keys || typeof s.keys !== 'object') return false;
    if (typeof s.keys.p256dh !== 'string' || !s.keys.p256dh) return false;
    if (typeof s.keys.auth !== 'string' || !s.keys.auth) return false;
    return true;
  }

  return {
    filePath,
    configured() {
      return vapidKeysFromEnv(env).ok;
    },
    ensureConfigured() {
      const v = vapidKeysFromEnv(env);
      return v.ok ? v : { ok: false, code: 'push.unconfigured', message: v.reason };
    },
    vapidKeys() {
      return vapidKeysFromEnv(env);
    },
    listByActor(actor) {
      const cur = read();
      if (!cur.ok) return [];
      return cur.state.subs.filter((s) => s.actor === actor);
    },
    deliverySnapshot(actor) {
      const cur = read();
      if (!cur.ok) return { ok: false, code: 'push.storage_error', message: '无法核对推送记录，本轮停止发送' };
      return { ok: true, subscriptions: cur.state.subs.filter((s) => s.actor === actor), sentKeys: new Set(cur.state.sent) };
    },
    upsertSubscription({ actor, subscription }) {
      if (!actor || typeof actor !== 'string') return { ok: false, code: 'invalid_input', message: 'actor required' };
      if (!validSubscription(subscription)) return { ok: false, code: 'invalid_input', message: '订阅非法：需 https endpoint 与 keys.p256dh/auth' };
      return withLock((state) => {
        const idx = state.subs.findIndex((s) => s.actor === actor && s.endpoint === subscription.endpoint);
        const rec = {
          actor,
          endpoint: subscription.endpoint,
          p256dh: subscription.keys.p256dh,
          auth: subscription.keys.auth,
          createdAt: idx >= 0 ? state.subs[idx].createdAt : new Date(ts()).toISOString(),
          updatedAt: new Date(ts()).toISOString(),
        };
        if (idx >= 0) state.subs[idx] = rec;
        else state.subs.push(rec);
        return { ok: true, subscription: rec, created: idx < 0 };
      });
    },
    removeSubscription({ actor, endpoint }) {
      if (!actor || typeof endpoint !== 'string' || !endpoint) return { ok: false, code: 'invalid_input', message: 'actor/endpoint required' };
      return withLock((state) => {
        const before = state.subs.length;
        state.subs = state.subs.filter((s) => !(s.actor === actor && s.endpoint === endpoint));
        return { ok: true, removed: state.subs.length < before };
      });
    },
    hasSent(dedupKey) {
      const cur = read();
      return cur.ok && cur.state.sent.includes(dedupKey);
    },
    markSent(dedupKey) {
      return withLock((state) => {
        if (state.sent.includes(dedupKey)) return { ok: true, duplicated: true };
        state.sent.push(dedupKey);
        if (state.sent.length > SENT_CAP) state.sent = state.sent.slice(-SENT_CAP);
        return { ok: true, duplicated: false };
      });
    },
    dedupKeyOf({ actor, taskId, nowMs }) {
      const d = new Date(Number.isFinite(nowMs) ? nowMs : ts());
      return ['push', actor, taskId, d.toLocaleDateString('sv-SE')].join('|');
    },
    async deliver({ actor, payload, target, dedupKey, vapid }) {
      // Recheck just before dispatch, while reading the subscriptions required for that send.
      const snapshot = this.deliverySnapshot(actor);
      if (!snapshot.ok) return snapshot;
      if (snapshot.sentKeys.has(dedupKey)) return { ok: true, sent: 0, reason: 'dedup', removed: 0 };
      const subs = snapshot.subscriptions;
      if (!subs.length) return { ok: true, sent: 0, reason: 'no_subscriptions', removed: 0 };
      const body = { ...payload, url: target };
      let sent = 0;
      let removed = 0;
      const failures = [];
      for (const s of subs) {
        let req;
        try {
          req = pushRequestOf({ subscription: { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload: body, vapid, ttl: 60, now });
        } catch (e) {
          failures.push({ endpoint: s.endpoint, error: 'encrypt failed: ' + String((e && e.message) || e) });
          continue;
        }
        try {
          const res = await fetchImpl(req.url, { method: req.method, headers: req.headers, body: req.body });
          if (res && (res.status === 404 || res.status === 410)) {
            this.removeSubscription({ actor, endpoint: s.endpoint });
            removed += 1;
          } else if (res && res.status >= 200 && res.status < 300) {
            sent += 1;
          } else {
            failures.push({ endpoint: s.endpoint, status: res ? res.status : null });
          }
        } catch (e) {
          failures.push({ endpoint: s.endpoint, error: String((e && e.message) || e) });
        }
      }
      if (sent > 0) this.markSent(dedupKey);
      return { ok: true, sent, removed, failures };
    },
  };
}

export function createDefaultPushService() {
  return createPushService();
}
