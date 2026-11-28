import { createHmac, timingSafeEqual } from 'node:crypto';

// H10 安全加固：签名比较必须近似恒定时间。长度不等先返回 false，避免 timingSafeEqual 抛 ERR_CRYPTO_TIMING_SAFE_EQUAL_LENGTH。
function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const ba = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  if (ba.length !== bb.length) return false;
  return timingSafeEqual(ba, bb);
}

// OWN 最小可信边界：HMAC 会话（签发/失效/绑定 actor）。
// 不是真实登录/凭据验证；文档口径：不宣称"已认证"，仅作服务端签发的会话边界。
function secretOf(opts) {
  const explicit = (opts && opts.secret) || process.env.P5_SESSION_SECRET;
  if (explicit) return explicit;
  if ((opts && opts.allowInsecure) || process.env.P5_SESSION_ALLOW_INSECURE === '1') return 'insecure-test-only';
  return null;
}
export function issueSession(actor, opts = {}) {
  const s = secretOf(opts);
  if (!s) return null; // 缺 secret → 拒绝签发
  const exp = (opts.now || Date.now()) + (opts.ttlMs || 3600e3);
  const payload = Buffer.from(JSON.stringify({ actor, exp })).toString('base64url');
  const sig = createHmac('sha256', s).update(payload).digest('base64url');
  return payload + '.' + sig;
}
export function verifySession(token, opts = {}) {
  const s = secretOf(opts);
  if (!s) return { ok: false, error: 'secret not configured' };
  const now = opts.now || Date.now();
  if (!token || typeof token !== 'string') return { ok: false, error: 'missing session' };
  const parts = token.split('.');
  if (parts.length !== 2) return { ok: false, error: 'malformed session' };
  const [payload, sig] = parts;
  const expect = createHmac('sha256', s).update(payload).digest('base64url');
  if (!safeEqual(sig, expect)) return { ok: false, error: 'bad signature' };
  let data;
  try { data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')); } catch (e) { return { ok: false, error: 'bad payload' }; }
  if (!data || typeof data.actor !== 'string' || !data.actor || typeof data.exp !== 'number') return { ok: false, error: 'bad claims' };
  if (data.exp <= now) return { ok: false, error: 'expired' };
  return { ok: true, actor: data.actor, exp: data.exp };
}
// 路由统一入口：测试隔离显式开启 allowInsecure 时才允许 insecure 会话
export function verifyRequestSession(token, env = process.env) {
  return verifySession(token, { allowInsecure: env.P5_SESSION_ALLOW_INSECURE === '1' });
}
