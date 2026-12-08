import { timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import { normalizeUsername } from './config.js';

const IP_WINDOW_MS = 60_000;
const ACCOUNT_WINDOW_MS = 300_000;

// 防爆破口径：只有「失败」的登录尝试才计数。
// allow() 是纯检查（登录前预检，不落桶）；recordFailure() 在凭据失败后落一次失败。
// 成功登录不占防爆破额度；成功操作配额/模型计费各自独立结算，与本限流器无关。
export function createLoginLimiter({ now = Date.now, maxKeys = 20_000 } = {}) {
  const buckets = new Map();

  function prune(time) {
    if (buckets.size < maxKeys) return;
    for (const [name, bucket] of buckets) {
      if (bucket.hits.at(-1) <= time - bucket.windowMs) buckets.delete(name);
    }
  }

  // 只读检查：不新增失败记录；返回还需等待的秒数，0 表示放行。
  function statusOf(key, limit, windowMs, time) {
    const bucket = buckets.get(key);
    if (!bucket) return 0;
    bucket.hits = bucket.hits.filter((stamp) => stamp > time - windowMs);
    if (bucket.hits.length === 0) {
      buckets.delete(key);
      return 0;
    }
    if (bucket.hits.length >= limit) return Math.ceil((bucket.hits[0] + windowMs - time) / 1000);
    return 0;
  }

  function record(key, windowMs, time) {
    if (!buckets.has(key)) {
      prune(time);
      if (buckets.size >= maxKeys) return;
      buckets.set(key, { hits: [], windowMs });
    }
    const bucket = buckets.get(key);
    bucket.hits = bucket.hits.filter((stamp) => stamp > time - windowMs);
    bucket.hits.push(time);
  }

  return {
    allow(ip, username) {
      const time = now();
      const address = normalizeIp(ip) || 'unknown';
      const account = normalizeUsername(username);
      const retryAfter = statusOf(JSON.stringify(['ip', address]), 60, IP_WINDOW_MS, time)
        || (account ? statusOf(JSON.stringify(['account', address, account]), 5, ACCOUNT_WINDOW_MS, time) : 0);
      return { ok: retryAfter === 0, retryAfter };
    },
    // 登录失败（凭据错误/停用等任何未成功结果）后调用：给 IP 与账号各记一次失败。
    recordFailure(ip, username) {
      const time = now();
      const address = normalizeIp(ip) || 'unknown';
      const account = normalizeUsername(username);
      record(JSON.stringify(['ip', address]), IP_WINDOW_MS, time);
      if (account) record(JSON.stringify(['account', address, account]), ACCOUNT_WINDOW_MS, time);
    },
  };
}

function normalizeIp(value) {
  if (typeof value !== 'string') return '';
  const address = value.trim();
  const version = isIP(address);
  if (version === 4) return address;
  if (version === 6 && !address.includes('%')) return new URL('http://[' + address + ']').hostname.slice(1, -1);
  return '';
}

function equalProxyKey(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string' || Buffer.byteLength(right) < 32) return false;
  const expected = Buffer.from(right);
  const supplied = Buffer.from(left);
  return expected.length === supplied.length && timingSafeEqual(expected, supplied);
}

export function loginClientIp(request, env = process.env) {
  // Framework adapters may provide an address. Forwarded headers alone are untrusted.
  const directIp = normalizeIp(request.ip || request.socket?.remoteAddress);
  if (equalProxyKey(request.headers.get('x-tomorrow-proxy-key'), env.TOMORROW_AUTHN_PROXY_KEY)) {
    const proxyIp = normalizeIp(request.headers.get('x-tomorrow-client-ip'));
    if (proxyIp) return proxyIp;
  }
  return directIp;
}

const key = Symbol.for('tomorrow.authn.loginLimiter');
export function defaultLoginLimiter() {
  return globalThis[key] ??= createLoginLimiter();
}
