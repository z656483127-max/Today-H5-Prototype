// P1 Web Push 服务（OWN，VAPID 手写 node:crypto——RFC 8291 消息加密 + RFC 8292 VAPID JWT；不装任何依赖）。
// 结构：
//   VAPID 密钥：PUSH_VAPID_PRIVATE（base64url 32 字节 EC 私钥标量，必填）；PUSH_VAPID_PUBLIC（base64url
//     未压缩点，可选——缺省从私钥推导）。两者皆缺 → configured()=false → 端点 503 push.unconfigured（fail-closed）。
//   订阅存储：JSON 域 push-subscriptions.json（env PUSH_SUBSCRIPTIONS_PATH → STORE_DATA_DIR → cwd/data），
//     授权、发送预占和确认记录同锁原子写入。待核对预占（delivery_unconfirmed）超时释放：30 分钟未确认
//     释放且当日可重试一次（去重键按天，次日自然换新键）；确认记录保留本日和最近 500 条。
//   幂等：dedupKey = 'push|<actor>|<taskId>|<YYYY-MM-DD>'，取得持久化预占后才派发。
//   拦截（screenEntry 纯函数）：屏蔽链 checkSuppression 命中 → 不推；时机 timingInfer=not_now → 不推；
//     unknown（规则基线不猜）→ 放行（不冒充真实时机判断）。
//   发送：deliver() 对 actor 全部订阅发 RFC 8291 加密请求；推送端 404/410 → 自动清订阅（权限被拒/订阅失效）。
//   通道预留（cc 指派 ②）：PUSH_PROVIDER 选择推送通道 provider，默认 vapid；
//     apns/fcm 是预留扩展位——未注入实现时 ensureConfigured/deliver 返回显式"未实现"错误（不静默），
//     注入（registerPushProvider）后 deliver 委托给 provider.send（契约见文件末尾）。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { persistStateAtomic } from '../../lib/atomicJson.js';
import { recordAccomplishment } from './memory/accomplishments.js';
export { screenEntry } from './application/notificationScreen.js';

const b64u = (buf) => Buffer.from(buf).toString('base64url');
const unb64u = (s) => Buffer.from(String(s || ''), 'base64url');

export const PUSH_SUBSCRIPTIONS_FILENAME = 'push-subscriptions.json';
export const PUSH_STORE_VERSION = 1;
export const SENT_CAP = 500;
// P1 推送到期判据配套：delivery_unconfirmed 预占 30 分钟未确认 → 释放；当日最多重试一次
// （首次派发 + 一次重试）。attempts 与 claimedAt 随预占条目同锁原子落盘，跨进程/重启不丢。
export const PENDING_RELEASE_MS = 30 * 60 * 1000;
export const PENDING_MAX_ATTEMPTS = 2;

// 预占条目 = 旧版字符串 key 或 { key, claimedAt, attempts }；其它形状一律判损坏（fail-closed）。
function isPendingEntry(item) {
  if (typeof item === 'string' && item) return true;
  return !!item && typeof item === 'object' && typeof item.key === 'string' && !!item.key &&
    Number.isFinite(item.claimedAt) && Number.isSafeInteger(item.attempts) && item.attempts >= 1;
}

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

// ---- 订阅存储与发送服务 ----

function emptyState() {
  return { version: PUSH_STORE_VERSION, subs: [], sent: [], pending: [], consents: [] };
}

const CONSENT_FLAGS = ['enabled', 'pushNow', 'pushBrief', 'pushRemind'];
const NOTIFICATION_CATEGORIES = CONSENT_FLAGS.slice(1);
const SUBSCRIPTION_DEFAULTS = { enabled: true, pushNow: true, pushBrief: true, pushRemind: true };
function consentFor(state, actor) {
  const saved = state.consents.find(row => row.actor === actor);
  const { enabled, pushNow, pushBrief, pushRemind } = saved || SUBSCRIPTION_DEFAULTS;
  return { enabled, pushNow, pushBrief, pushRemind, explicit: !!saved };
}

function endpointOwner(state, { actor, endpoint, recipient }) {
  if (!endpoint) return null;
  const owners = state.subs.filter(item => item.endpoint === endpoint);
  if (recipient !== undefined) return actor && recipient === actor && owners.some(item => item.actor === actor) ? actor : null;
  if (owners.length !== 1 || (actor && owners[0].actor !== actor)) return null;
  return owners[0].actor;
}

function recordConfirmed(state, key) {
  if (state.sent.includes(key)) return;
  state.sent.push(key);
  if (state.sent.length > SENT_CAP) {
    const currentDay = key.slice(key.lastIndexOf('|'));
    state.sent = state.sent.filter((value, index) => index >= state.sent.length - SENT_CAP || value.endsWith(currentDay));
  }
}

export function createPushService({ env = process.env, now = Date.now, fetchImpl = fetch } = {}) {
  const filePath = pushStorePath(env);
  const ts = () => (typeof now === 'function' ? now() : now);
  const read = () => {
    try {
      const s = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      if (!s || s.version !== PUSH_STORE_VERSION || !Array.isArray(s.subs) || !Array.isArray(s.sent) || !s.sent.every(key => typeof key === 'string')) throw new Error('invalid push store');
      // Version 1 stores predating consent and pre-dispatch claims have only subs/sent.
      if (s.consents === undefined) s.consents = [];
      if (s.pending === undefined) s.pending = [];
      if (!Array.isArray(s.pending) || !s.pending.every(isPendingEntry) ||
          !Array.isArray(s.consents) || !s.consents.every(row => row && typeof row.actor === 'string' &&
            CONSENT_FLAGS.every(key => typeof row[key] === 'boolean'))) throw new Error('invalid push consent or claims');
      // P1 预占超时释放：旧版字符串预占没有时龄——按「已过释放窗口」归一（当日可重试一次），
      // 让升级前卡死的 delivery_unconfirmed 预占获得一次重试机会，而不是永久锁死。
      s.pending = s.pending.map(item => typeof item === 'string'
        ? { key: item, claimedAt: ts() - PENDING_RELEASE_MS - 1, attempts: 1 }
        : item);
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
      if (!r.ok || r.reason) return r;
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
      // 非 vapid 通道：未注入 → 显式未实现；已注入 → 通道配置由 provider 自持（契约见 send）。
      const resolved = resolvePushProvider({ env });
      if (resolved.kind !== 'vapid') {
        return resolved.provider
          ? { ok: true, provider: resolved.kind }
          : { ok: false, code: 'push.unimplemented', message: pushProviderUnimplementedError(resolved.kind).message };
      }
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
      return { ok: true, subscriptions: cur.state.subs.filter((s) => s.actor === actor), sentKeys: new Set(cur.state.sent), consent: consentFor(cur.state, actor) };
    },
    getConsent(actor) {
      const snapshot = this.deliverySnapshot(actor);
      if (!snapshot.ok) return snapshot;
      return { ok: true, ...snapshot.consent, subscribed: snapshot.subscriptions.length > 0 };
    },
    mayDisplay({ actor, endpoint, recipient, category = 'pushNow' }) {
      const cur = read();
      if (!cur.ok) return { ok: false, code: 'push.storage_error', message: '无法核对通知设置' };
      const consent = consentFor(cur.state, actor);
      // Older encrypted payloads omitted their recipient. They remain usable only
      // when this endpoint unambiguously belongs to the current session.
      const allowed = endpointOwner(cur.state, { actor, endpoint, recipient }) === actor &&
        !!actor && consent.enabled && NOTIFICATION_CATEGORIES.includes(category) && consent[category];
      return { ok: true, allowed };
    },
    interactionOwner(input) {
      const cur = read();
      return cur.ok ? endpointOwner(cur.state, input) : null;
    },
    setConsent(actor, patch) {
      if (typeof actor !== 'string' || !actor || typeof patch?.enabled !== 'boolean' ||
          CONSENT_FLAGS.some(key => key in patch && typeof patch[key] !== 'boolean')) {
        return { ok: false, code: 'invalid_input', message: '推送设置须为布尔值' };
      }
      return withLock(state => {
        const row = { actor };
        const previous = consentFor(state, actor);
        for (const key of CONSENT_FLAGS) row[key] = patch[key] ?? previous[key];
        state.consents = state.consents.filter(item => item.actor !== actor);
        state.consents.push(row);
        return { ok: true, ...consentFor(state, actor), subscribed: state.subs.some(item => item.actor === actor) };
      });
    },
    upsertSubscription({ actor, subscription }) {
      if (!actor || typeof actor !== 'string') return { ok: false, code: 'invalid_input', message: 'actor required' };
      if (!validSubscription(subscription)) return { ok: false, code: 'invalid_input', message: '订阅非法：需 https endpoint 与 keys.p256dh/auth' };
      const initialConsent = subscription.consent;
      if (initialConsent !== undefined && !CONSENT_FLAGS.every(key => typeof initialConsent?.[key] === 'boolean'))
        return { ok: false, code: 'invalid_input', message: '初始推送设置须包含四项布尔值' };
      return withLock((state) => {
        if (initialConsent && !state.consents.some(row => row.actor === actor)) {
          const choice = { actor };
          for (const key of CONSENT_FLAGS) choice[key] = initialConsent[key];
          state.consents.push(choice);
        }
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
        recordConfirmed(state, dedupKey);
        return { ok: true, duplicated: false };
      });
    },
    dedupKeyOf({ actor, taskId, nowMs }) {
      const d = new Date(Number.isFinite(nowMs) ? nowMs : ts());
      return ['push', actor, taskId, d.toLocaleDateString('sv-SE')].join('|');
    },
    async deliver({ actor, payload, target, dedupKey, vapid, category = 'pushNow', nowMs } = {}) {
      if (!actor || typeof dedupKey !== 'string' || !dedupKey || !NOTIFICATION_CATEGORIES.includes(category))
        return { ok: false, code: 'push.invalid_input', message: '推送缺少有效归属、去重键或类型' };
      // 通道预留（cc 指派 ②）：PUSH_PROVIDER 非 vapid 时走 provider 分派——
      //   未注入 → 显式"未实现"（在触碰订阅存储之前返回，零副作用、不静默）；
      //   已注入 → 委托 provider.send（订阅/幂等语义由 provider 实现自持，契约见文件末尾）。
      const resolved = resolvePushProvider({ env });
      if (resolved.kind !== 'vapid') {
        if (!resolved.provider) return pushProviderUnimplementedError(resolved.kind);
        try {
          const result = await resolved.provider.send({ actor, payload, target, dedupKey, category, nowMs });
          if (result && typeof result === 'object' && (result.ok === true || result.ok === false)) return result;
          return { ok: false, code: 'push.provider_error', message: '推送 provider 返回非法结果（需 {ok, ...}）' };
        } catch (e) {
          return { ok: false, code: 'push.provider_error', message: String((e && e.message) || e) };
        }
      }
      const skip = reason => ({ ok: true, sent: 0, removed: 0, reason });
      // P1 同轮统一时钟：预占时龄一律取调用方时钟（nowMs），缺省退回本服务注入时钟。
      const claimNow = Number.isFinite(nowMs) ? nowMs : ts();
      // Persist the claim before any remote call. An interrupted transport or receipt
      // leaves this key reserved across requests, workers, and process restarts.
      // 待核对预占超时释放（P1）：同键预占 30 分钟未确认 → 释放且当日可重试一次（attempts 上限 2）；
      // 重试后仍不确定 → 当日不再派发；无订阅不消耗重试次数。
      const claim = withLock(state => {
        const consent = consentFor(state, actor);
        if (!consent.enabled || !consent[category]) return skip('consent_blocked');
        if (state.sent.includes(dedupKey)) return skip('dedup');
        const idx = state.pending.findIndex(item => (typeof item === 'string' ? item : item.key) === dedupKey);
        if (idx >= 0) {
          const prior = typeof state.pending[idx] === 'string'
            ? { key: state.pending[idx], claimedAt: claimNow - PENDING_RELEASE_MS - 1, attempts: 1 }
            : state.pending[idx];
          if (claimNow - prior.claimedAt < PENDING_RELEASE_MS || prior.attempts >= PENDING_MAX_ATTEMPTS) {
            return skip('delivery_unconfirmed');
          }
          const subs = state.subs.filter(item => item.actor === actor);
          if (!subs.length) return skip('no_subscriptions');
          state.pending[idx] = { key: dedupKey, claimedAt: claimNow, attempts: prior.attempts + 1 };
          return { ok: true, subs };
        }
        const subs = state.subs.filter(item => item.actor === actor);
        if (!subs.length) return skip('no_subscriptions');
        state.pending.push({ key: dedupKey, claimedAt: claimNow, attempts: 1 });
        return { ok: true, subs };
      });
      if (!claim.ok) return { ...claim, code: 'push.storage_error' };
      if (claim.reason) return claim;
      const body = { ...payload, url: target, recipient: actor, category };
      let sent = 0;
      let removed = 0;
      let uncertain = false;
      let blocked = false;
      const failures = [];
      for (const s of claim.subs) {
        const current = this.deliverySnapshot(actor);
        if (!current.ok) return { ok: false, code: 'push.delivery_unconfirmed', message: '无法核对推送设置与回执，本轮停止' };
        if (!current.consent.enabled || !current.consent[category]) { blocked = true; break; }
        if (!current.subscriptions.some(sub => sub.endpoint === s.endpoint)) continue;
        let req;
        try {
          req = pushRequestOf({ subscription: { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload: body, vapid, ttl: 60, now });
        } catch (e) {
          failures.push({ endpoint: s.endpoint, error: 'encrypt failed: ' + String((e && e.message) || e) });
          continue;
        }
        try {
          const controller = new AbortController();
          const configured = Number(env.PUSH_TRANSPORT_TIMEOUT_MS);
          const timeoutMs = Number.isFinite(configured) && configured > 0 ? Math.min(configured, 60000) : 15000;
          let timer;
          let res;
          try {
            const timeout = new Promise((_, reject) => {
              timer = setTimeout(() => { controller.abort(); reject(new Error('push.transport_timeout')); }, timeoutMs);
            });
            res = await Promise.race([fetchImpl(req.url, { method: req.method, headers: req.headers, body: req.body, signal: controller.signal }), timeout]);
          } finally { clearTimeout(timer); }
          if (res?.body) res.body.cancel().catch(() => {});
          if (res && (res.status === 404 || res.status === 410)) {
            if (this.removeSubscription({ actor, endpoint: s.endpoint }).removed) removed += 1;
          } else if (res && res.status >= 200 && res.status < 300) {
            sent += 1;
          } else {
            failures.push({ endpoint: s.endpoint, status: res ? res.status : null });
            if (!res?.status || res.status === 408 || res.status === 504) uncertain = true;
          }
        } catch (e) {
          uncertain = true;
          failures.push({ endpoint: s.endpoint, error: String((e && e.message) || e) });
        }
      }
      if (!sent && uncertain) return { ok: true, sent, removed, failures, reason: 'delivery_unconfirmed' };
      const receipt = withLock(state => {
        state.pending = state.pending.filter(item => (typeof item === 'string' ? item : item.key) !== dedupKey);
        if (sent) recordConfirmed(state, dedupKey);
        return { ok: true };
      });
      if (!receipt.ok) return { ok: false, code: 'push.delivery_unconfirmed', message: '推送回执未保存，等待核对' };
      // U9 它替你办成的事：推送端确认送达（2xx）才记；「不确定」与「没有订阅」都不记。best-effort，不影响回执。
      if (sent > 0) {
        try { recordAccomplishment(actor, 'reminder_delivered', { title: (payload && (payload.title || payload.body)) || dedupKey }); }
        catch { /* 记忆失败不阻断推送回执 */ }
      }
      if (!sent && blocked) return { ...skip('consent_blocked'), removed, failures };
      return { ok: true, sent, removed, failures };
    },
  };
}

export function createDefaultPushService() {
  return createPushService();
}

// ---- 推送通道 provider 接口（预留，cc 指派 ②）----
// 现状：只有 vapid（Web Push）。PUSH_PROVIDER 选择通道，默认 vapid；
//   apns/fcm 是预留扩展位——未注入实现时显式"未实现"，绝不静默回落（fail-closed）。
// provider 契约形状（send/payload）：
//   provider.send({ actor, payload, target, dedupKey, category, nowMs }) →
//     { ok:true, sent, removed, failures?, reason? } | { ok:false, code, message }
//   payload 形状：{ title, body, url, recipient, category }（与 vapid deliver 同形）。
export const PUSH_PROVIDER_KINDS = Object.freeze(['vapid', 'apns', 'fcm']);
export const RESERVED_PUSH_PROVIDERS = Object.freeze(['apns', 'fcm']);

const pushProviders = new Map();

export function pushProviderUnimplementedError(provider) {
  return {
    ok: false,
    code: 'push.unimplemented',
    message: '推送通道 ' + String(provider || '?') + ' 未实现（预留扩展位）：请通过 registerPushProvider 注入实现，或使用默认 vapid',
  };
}

export function registerPushProvider(name, impl) {
  if (!impl || typeof impl !== 'object' || typeof impl.send !== 'function') {
    throw new TypeError('registerPushProvider(' + String(name) + '): provider 必须提供 send({actor,payload,target,dedupKey,category,nowMs}) 方法');
  }
  pushProviders.set(name, impl);
}

export function registeredPushProvider(name) {
  return pushProviders.get(name) || null;
}

export function listRegisteredPushProviders() {
  return [...pushProviders.keys()];
}

export function resolvePushProvider({ env = process.env } = {}) {
  const requested = String(env.PUSH_PROVIDER || 'vapid').trim().toLowerCase() || 'vapid';
  const kind = requested;
  if (kind === 'vapid') return { kind: 'vapid', provider: createPushService({ env }), send: null };
  const injected = pushProviders.get(kind) || null;
  return { kind, provider: injected, send: injected ? injected.send : null };
}

// 2026-12-15（R8.7）：引导选完的第一条信息推送 —— 首推钩子。
// 每个 actor 只发一次（firstPushDedupKey）；文案带称呼/先盯什么，并以「明天第一眼先看什么？点开就知道」作钩子，
// 点击落到 Today 页（/tomorrow.html?from=first-push）。纯函数，便于单测；实际发送复用 deliver 的 consent/dedup 语义。
export function firstPushDedupKey(actor) {
  return 'first-push|' + String(actor || '');
}
export function firstPushPayload({ name, focus, identity } = {}) {
  const clip = (v, n) => String(v == null ? '' : v).replace(/[\r\n\t]+/g, ' ').trim().slice(0, n);
  const nm = clip(name, 12);
  const fc = clip(focus, 18);
  const id = clip(identity, 12);
  const title = (nm ? nm + '，' : '') + '你不在的时候，我替你盯着';
  const who = fc ? '你选的「' + fc + '」我先盯住了；' : (id ? '按你「' + id + '」的日子，我先替你排着；' : '你在引导里选的，我都记下了；');
  const body = who + '明天第一眼先看什么？点开就知道——有新的判断结果，我第一个推给你。';
  return { title, body, tag: 'tomorrow-first-push' };
}
