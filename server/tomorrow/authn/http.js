import { normalizeUsername } from './config.js';
import {
  authenticateRequest, authnEnabled, changePassword, isSameOriginMutation, loginAccount, logoutAccount,
  secureSessionTransport, sessionCookie,
} from './index.js';
import { defaultLoginLimiter, loginClientIp } from './loginLimiter.js';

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

function jsonRequest(request) {
  const type = request.headers.get('content-type');
  return type && type.split(';')[0].trim().toLowerCase() === 'application/json';
}

async function readJson(request) {
  if (!jsonRequest(request) || !request.body || Number(request.headers.get('content-length')) > MAX_BODY_BYTES) return null;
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
        return null;
      }
      raw += decoder.decode(value, { stream: true });
    }
    const body = JSON.parse(raw + decoder.decode());
    return body && typeof body === 'object' && !Array.isArray(body) ? body : null;
  } catch {
    return null;
  } finally {
    stream.releaseLock();
  }
}

export function createAuthnHandlers({ env = process.env, now = Date.now, limiter = defaultLoginLimiter() } = {}) {
  return {
    session(request) {
      if (!authnEnabled(env)) return disabled();
      return respond(authenticateRequest(request, { env, now }), request, { env });
    },

    async login(request) {
      const blocked = mutationGuard(request, env);
      if (blocked) return blocked;
      const body = await readJson(request);
      const username = normalizeUsername(body?.username);
      if (!username || typeof body?.password !== 'string' || !body.password || Buffer.byteLength(body.password) > 72) {
        return error(400, 'authn.invalid_input', '请输入有效账号和密码');
      }
      const limit = limiter.allow(loginClientIp(request, env), username);
      if (!limit.ok) return error(429, 'authn.rate_limited', '登录尝试过多，请稍后重试', { 'Retry-After': String(limit.retryAfter) });
      return respond(await loginAccount({ username, password: body.password }, { env, now }), request, { env, rotate: true });
    },

    async logout(request) {
      const blocked = mutationGuard(request, env);
      if (blocked) return blocked;
      if (!await readJson(request)) return error(400, 'authn.invalid_input', '请提交 JSON');
      return respond(logoutAccount(request, { env, now }), request, { env, clear: true });
    },

    async password(request) {
      const blocked = mutationGuard(request, env);
      if (blocked) return blocked;
      const session = authenticateRequest(request, { env, now });
      if (!session.ok) return respond(session, request, { env });
      const body = await readJson(request);
      if (!body) return error(400, 'authn.invalid_input', '请提交 JSON');
      return respond(await changePassword(request, body, { env, now }), request, { env, rotate: true });
    },
  };
}

export const authnHandlers = createAuthnHandlers();
