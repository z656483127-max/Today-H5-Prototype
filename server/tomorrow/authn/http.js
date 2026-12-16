import { normalizeUsername } from './config.js';
import {
  authenticateRequest, authnEnabled, changePassword, isSameOriginFormPost, isSameOriginMutation, loginAccount, logoutAccount,
  secureSessionTransport, sessionCookie,
} from './index.js';
import { defaultLoginLimiter, loginClientIp } from './loginLimiter.js';
import { insertAuditLog, withAuthDatabase } from './store.js';
import { parseJsonObjectText } from '../parseJsonObject.js';

const PRIVATE = { 'Cache-Control': 'private, no-store', Vary: 'Cookie' };
const MAX_BODY_BYTES = 4096;

function json(body, { status = 200, cookie, headers } = {}) {
  return Response.json(body, {
    status,
    headers: { ...PRIVATE, ...headers, ...(cookie === undefined ? {} : { 'Set-Cookie': cookie }) },
  });
}

const error = (status, code, message, headers) => json({ ok: false, code, message }, { status, headers });
const disabled = () => error(404, 'authn.disabled', '账号登录未启用');

// Only same-site relative paths are valid login destinations. Anything else
// (absolute URL, protocol-relative URL, scheme, or any backslash — a
// backslash is treated as a slash by WHATWG URL parsing, so '/\evil.com'
// would resolve to '//evil.com') falls back to '/'.
export function safeNext(value) {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//') || value.includes('://') || value.includes('\\')) return '/';
  return value;
}

function redirectLogin(code, next, headers) {
  const location = '/login?error=' + encodeURIComponent(code)
    + (typeof next === 'string' && next && safeNext(next) === next ? '&next=' + encodeURIComponent(next) : '');
  return new Response(null, { status: 302, headers: { ...PRIVATE, Location: location, ...headers } });
}

function redirectLoginSuccess(request, result, next, env) {
  return new Response(null, {
    status: 302,
    headers: { ...PRIVATE, Location: safeNext(next), 'Set-Cookie': sessionCookie(request, result.token, { env }) },
  });
}

// Best-effort audit write: it runs after the main transaction has committed
// and must never change the response, so failures are only logged.
function writeAudit(env, entry) {
  try {
    withAuthDatabase(env, (db) => insertAuditLog(db, entry));
  } catch (err) {
    console.error('[authn] audit log failed', err);
  }
}

function respond(result, request, { env, rotate = false, clear = false } = {}) {
  if (!result.ok) return error(result.status, result.code, result.error);
  const body = rotate || result.ownerId
    ? { ok: true, ownerId: result.ownerId, username: result.username }
    : { ok: true };
  const cookie = rotate || clear ? sessionCookie(request, result.token, { env }) : undefined;
  return json(body, { cookie });
}

function mutationGuard(request, env) {
  if (!authnEnabled(env)) return disabled();
  if (!isSameOriginMutation(request, { env })) return error(403, 'authn.csrf', '请从同源页面提交');
  if (!secureSessionTransport(request, env)) return error(403, 'authn.https_required', '请通过 HTTPS 登录');
  return null;
}

function formGuard(request, env) {
  if (!authnEnabled(env)) return disabled();
  if (!isSameOriginFormPost(request, { env })) return error(403, 'authn.csrf', '请从同源页面提交');
  if (!secureSessionTransport(request, env)) return error(403, 'authn.https_required', '请通过 HTTPS 登录');
  return null;
}

function jsonRequest(request) {
  const type = request.headers.get('content-type');
  return type && type.split(';')[0].trim().toLowerCase() === 'application/json';
}

function formRequest(request) {
  const type = request.headers.get('content-type');
  return type && type.split(';')[0].trim().toLowerCase() === 'application/x-www-form-urlencoded';
}

async function readJson(request) {
  const invalidRequest = { ok: false, status: 400, error: { code: 'authn.invalid_input', message: '请提交有效的 JSON 请求' } };
  if (!jsonRequest(request) || !request.body || Number(request.headers.get('content-length')) > MAX_BODY_BYTES) return invalidRequest;
  const stream = request.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let length = 0;
  let raw = '';
  try {
    while (true) {
      const { done, value } = await stream.read();
      if (done) break;
      length += value.byteLength;
      if (length > MAX_BODY_BYTES) {
        await stream.cancel();
        return invalidRequest;
      }
      raw += decoder.decode(value, { stream: true });
    }
    return parseJsonObjectText(raw + decoder.decode());
  } catch {
    return invalidRequest;
  } finally {
    stream.releaseLock();
  }
}

async function readFormBody(request) {
  const invalidRequest = { ok: false, status: 400, error: { code: 'authn.invalid_input', message: '请提交有效的表单请求' } };
  if (!request.body || Number(request.headers.get('content-length')) > MAX_BODY_BYTES) return invalidRequest;
  const stream = request.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let length = 0;
  let raw = '';
  try {
    while (true) {
      const { done, value } = await stream.read();
      if (done) break;
      length += value.byteLength;
      if (length > MAX_BODY_BYTES) {
        await stream.cancel();
        return invalidRequest;
      }
      raw += decoder.decode(value, { stream: true });
    }
    raw += decoder.decode();
  } catch {
    return invalidRequest;
  } finally {
    stream.releaseLock();
  }
  const params = new URLSearchParams(raw);
  const body = {};
  for (const key of ['username', 'password', 'mfaCode', 'next']) {
    const value = params.get(key);
    if (value !== null) body[key] = value;
  }
  return { ok: true, body };
}

// Login accepts JSON (API clients) and urlencoded form posts (native <form>).
// The parsed body is always a plain object { username, password, next? }.
async function readLoginBody(request) {
  if (jsonRequest(request)) return readJson(request);
  if (formRequest(request)) return readFormBody(request);
  return { ok: false, status: 400, error: { code: 'authn.invalid_input', message: '请提交有效的登录请求' } };
}

export function createAuthnHandlers({ env = process.env, now = Date.now, limiter = defaultLoginLimiter() } = {}) {
  return {
    session(request) {
      if (!authnEnabled(env)) return disabled();
      return respond(authenticateRequest(request, { env, now }), request, { env });
    },

    async login(request) {
      const form = formRequest(request);
      const blocked = form ? formGuard(request, env) : mutationGuard(request, env);
      if (blocked) return blocked;
      const parsed = await readLoginBody(request);
      if (!parsed.ok) {
        if (form) return redirectLogin(parsed.error.code, null);
        return error(parsed.status, parsed.error.code, parsed.error.message);
      }
      const { body } = parsed;
      const username = normalizeUsername(body.username);
      if (!username || typeof body.password !== 'string' || !body.password || Buffer.byteLength(body.password) > 72) {
        if (form) return redirectLogin('authn.invalid_input', body.next);
        return error(400, 'authn.invalid_input', '请输入有效账号和密码');
      }
      const limit = limiter.allow(loginClientIp(request, env), username);
      if (!limit.ok) {
        const headers = { 'Retry-After': String(limit.retryAfter) };
        if (form) return redirectLogin('authn.rate_limited', body.next, headers);
        return error(429, 'authn.rate_limited', '登录尝试过多，请稍后重试', headers);
      }
      const result = await loginAccount({ username, password: body.password, mfaCode: body.mfaCode }, { env, now });
      if (!result.ok) {
        // 防爆破只计失败尝试：成功登录不占额度；成功后配额/计费各自独立结算。
        limiter.recordFailure?.(loginClientIp(request, env), username);
        if (form) return redirectLogin(result.code, body.next);
        return error(result.status, result.code, result.error);
      }
      writeAudit(env, { at: now(), actorOwnerId: result.ownerId, action: 'login', ip: loginClientIp(request, env) });
      if (form) return redirectLoginSuccess(request, result, body.next, env);
      return respond(result, request, { env, rotate: true });
    },

    async logout(request) {
      const blocked = mutationGuard(request, env);
      if (blocked) return blocked;
      const parsed = await readJson(request);
      if (!parsed.ok) return error(parsed.status, parsed.error.code, parsed.error.message);
      const session = authenticateRequest(request, { env, now });
      const result = logoutAccount(request, { env, now });
      if (result.ok && session.ok) {
        writeAudit(env, { at: now(), actorOwnerId: session.ownerId, action: 'logout', ip: loginClientIp(request, env) });
      }
      return respond(result, request, { env, clear: true });
    },

    async password(request) {
      const blocked = mutationGuard(request, env);
      if (blocked) return blocked;
      const session = authenticateRequest(request, { env, now });
      if (!session.ok) return respond(session, request, { env });
      const parsed = await readJson(request);
      if (!parsed.ok) return error(parsed.status, parsed.error.code, parsed.error.message);
      return respond(await changePassword(request, parsed.body, { env, now }), request, { env, rotate: true });
    },
  };
}

export const authnHandlers = createAuthnHandlers();
