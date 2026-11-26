import { createHmac } from 'node:crypto';

// OWN 最小可信边界：HMAC 会话（签发/失效/绑定 actor）。
// 不是真实登录/凭据验证；文档口径：不宣称"已认证"，仅作服务端签发的会话边界。
function secretOf(opts) { return (opts && opts.secret) || process.env.P5_SESSION_SECRET || 'dev-insecure'; }
export function issueSession(actor, opts = {}) {
  const s = secretOf(opts);
  const exp = (opts.now || Date.now()) + (opts.ttlMs || 3600e3);
  const payload = Buffer.from(JSON.stringify({ actor, exp })).toString('base64url');
  const sig = createHmac('sha256', s).update(payload).digest('base64url');
  return payload + '.' + sig;
}
export function verifySession(token, opts = {}) {
  const s = secretOf(opts);
  const now = opts.now || Date.now();
  if (!token || typeof token !== 'string') return { ok: false, error: 'missing session' };
  const parts = token.split('.');
  if (parts.length !== 2) return { ok: false, error: 'malformed session' };
  const [payload, sig] = parts;
  const expect = createHmac('sha256', s).update(payload).digest('base64url');
  if (sig !== expect) return { ok: false, error: 'bad signature' };
  let data;
  try { data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')); } catch (e) { return { ok: false, error: 'bad payload' }; }
  if (!data || typeof data.actor !== 'string' || !data.actor || typeof data.exp !== 'number') return { ok: false, error: 'bad claims' };
  if (data.exp <= now) return { ok: false, error: 'expired' };
  return { ok: true, actor: data.actor, exp: data.exp };
}