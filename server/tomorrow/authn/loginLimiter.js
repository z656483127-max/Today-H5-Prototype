import { timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import { normalizeUsername } from './config.js';

const IP_WINDOW_MS = 60_000;
const ACCOUNT_WINDOW_MS = 300_000;

export function createLoginLimiter({ now = Date.now, maxKeys = 20_000 } = {}) {
  const buckets = new Map();

  function admit(key, limit, windowMs, time) {
    if (!buckets.has(key)) {
      if (buckets.size >= maxKeys) {
        for (const [name, bucket] of buckets) {
          if (bucket.hits.at(-1) <= time - bucket.windowMs) buckets.delete(name);
        }
      }
      if (buckets.size >= maxKeys) return 1;
      buckets.set(key, { hits: [], windowMs });
    }
    const bucket = buckets.get(key);
    bucket.hits = bucket.hits.filter((stamp) => stamp > time - windowMs);
    if (bucket.hits.length >= limit) return Math.ceil((bucket.hits[0] + windowMs - time) / 1000);
    bucket.hits.push(time);
    return 0;
  }

  return {
    allow(ip, username) {
      const time = now();
      const address = normalizeIp(ip) || 'unknown';
      const account = normalizeUsername(username);
      const retryAfter = admit(JSON.stringify(['ip', address]), 60, IP_WINDOW_MS, time)
        || (account ? admit(JSON.stringify(['account', address, account]), 10, ACCOUNT_WINDOW_MS, time) : 0);
      return { ok: retryAfter === 0, retryAfter };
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
