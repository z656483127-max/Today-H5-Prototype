// 用户端登录适配层（用户 H5 登录页契约）
// POST /api/auth/login/password  { account, password, remember }
//   → 复用现有 authn 登录（限流/审计/会话），返回用户页需要的 { ok, ownerId, username }。
// 与管理端登录（/api/tomorrow/authn/login, 原生表单+302）并存：
//   本接口面向用户 H5 的 fetch 调用（返回 JSON），管理端仍用表单跳转。
//
// P1 安全门卫（与 server/tomorrow/authn/http.js 的 mutationGuard 同口径）：
//   1. isSameOriginMutation + 安全传输校验（CSRF 防护：须 fetch 同源、非跨站，禁明文 HTTP）；
//   2. 请求体大小上限 4096 字节（流式读取，超限即拒，防大 body 滥用）；
//   3. 成功登录写审计（action='login'，best-effort，失败只记日志不改响应）；
//   4. token 只进 HttpOnly SameSite cookie，响应 body 只回 ownerId/username（不回裸 token）。
import {
  authnEnabled,
  isSameOriginMutation,
  loginAccount,
  secureSessionTransport,
  sessionCookie,
} from '@/server/tomorrow/authn/index.js';
import { authnDbPath, normalizeUsername, SESSION_TTL_SECONDS } from '@/server/tomorrow/authn/config.js';
import { defaultLoginLimiter, loginClientIp } from '@/server/tomorrow/authn/loginLimiter.js';
import { parseJsonObjectText } from '@/server/tomorrow/parseJsonObject.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const PRIVATE = { 'Cache-Control': 'private, no-store', Vary: 'Cookie' };
const MAX_BODY_BYTES = 4096;
// remember=true：会话 cookie 延长至 30 天；false/缺省保持 sessionCookie 默认 24h。
const REMEMBER_TTL_SECONDS = 30 * 24 * 60 * 60;
const limiter = defaultLoginLimiter();

function fail(status, code, message, headers) {
  return Response.json({ ok: false, code, message }, { status, headers: { ...PRIVATE, ...headers } });
}

// 审计写入（与 authn/http.js writeAudit 同口径）：登录主事务已提交后 best-effort，
// 失败只记日志，绝不改变响应。authn/store.js 属 L3 存储层，HTTP 入口（L5）不得直连
// （架构跨级门禁），故此处按 audit_logs 表结构内联写入（表结构冻结于 authn/store.js SCHEMA）。
function writeAudit(env, entry) {
  try {
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
    const db = new DatabaseSync(authnDbPath(env));
    try {
      db.exec('PRAGMA busy_timeout = 1500;');
      db.prepare(
        'INSERT INTO audit_logs (at, actor_owner_id, action, target_owner_id, detail, ip) VALUES (?, ?, ?, ?, ?, ?)',
      ).run(entry.at, entry.actorOwnerId ?? null, entry.action, entry.targetOwnerId ?? null, entry.detail ?? null, entry.ip ?? null);
    } finally {
      db.close();
    }
  } catch (err) {
    console.error('[authn] audit log failed', err);
  }
}

function jsonRequest(request) {
  const type = request.headers.get('content-type');
  return type && type.split(';')[0].trim().toLowerCase() === 'application/json';
}

// 流式读 JSON：content-type + content-length 预检 + 读取途中 4096 字节上限（与 http.js readJson 同口径）。
async function readJson(request) {
  const invalidRequest = { ok: false, status: 400, code: 'authn.invalid_input', message: '请提交有效的 JSON 请求' };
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
    const parsed = parseJsonObjectText(raw + decoder.decode());
    return parsed.ok ? { ok: true, body: parsed.body } : invalidRequest;
  } catch {
    return invalidRequest;
  } finally {
    stream.releaseLock();
  }
}

// 与 http.js mutationGuard 同口径：未启用 404 → 非同源/跨站 403 → 明文传输 403。
function mutationGuard(request) {
  if (!authnEnabled()) return fail(404, 'authn.disabled', '账号登录未启用');
  if (!isSameOriginMutation(request)) return fail(403, 'authn.csrf', '请从同源页面提交');
  if (!secureSessionTransport(request)) return fail(403, 'authn.https_required', '请通过 HTTPS 登录');
  return null;
}

export async function POST(request) {
  const blocked = mutationGuard(request);
  if (blocked) return blocked;

  const parsed = await readJson(request);
  if (!parsed.ok) return fail(parsed.status, parsed.code, parsed.message);
  const body = parsed.body;

  const account = normalizeUsername(body.account);
  const password = typeof body.password === 'string' ? body.password : '';
  if (!account || !password || Buffer.byteLength(password) > 72) {
    return fail(400, 'authn.invalid_input', '请输入有效账号和密码');
  }

  const limit = limiter.allow(loginClientIp(request), account);
  if (!limit.ok) {
    return fail(429, 'TOO_MANY_ATTEMPTS', '尝试次数太多，5 分钟后再试', { 'Retry-After': String(limit.retryAfter) });
  }

  const result = await loginAccount({ username: account, password, mfaCode: body.mfaCode });
  if (!result.ok) {
    // 防爆破只计失败尝试：成功登录不占额度（成功操作配额/模型计费各自独立结算）。
    limiter.recordFailure(loginClientIp(request), account);
    if (result.code === 'authn.factor_required') return fail(401,'MFA_REQUIRED',result.error);
    if (result.status === 503) return fail(503,'AUTH_UNAVAILABLE','登录服务暂不可用');
    // 用户页把"账号不存在/密码错"合并展示；保留具体码供前排障
    const code = result.code === 'authn.account_suspended' ? 'ACCOUNT_SUSPENDED'
      : result.code === 'authn.rate_limited' ? 'TOO_MANY_ATTEMPTS'
      : 'PASSWORD_WRONG';
    return fail(result.status === 403 ? 403 : 401, code, '账号或密码不对，再试一次');
  }

  // 登录审计：成功事件落 audit_logs（best-effort，不改变响应）。
  writeAudit(process.env, { at: Date.now(), actorOwnerId: result.ownerId, action: 'login', ip: loginClientIp(request) });

  // remember=true：把 sessionCookie 默认 24h 的 Max-Age 换成 30 天；false/缺省保持现状。
  // 只读 body.remember，不改动其他 cookie 属性（HttpOnly/SameSite/Secure 逻辑仍在 sessionCookie）。
  const remember = body.remember === true;
  const cookie = remember
    ? sessionCookie(request, result.token, { env: process.env }).replace(
      'Max-Age=' + SESSION_TTL_SECONDS, 'Max-Age=' + REMEMBER_TTL_SECONDS,
    )
    : sessionCookie(request, result.token, { env: process.env });
  // 响应 body 只回 ownerId/username；token 只进 HttpOnly cookie，不回 body。
  return Response.json(
    { ok: true, ownerId: result.ownerId, username: result.username },
    { status: 200, headers: { ...PRIVATE, 'Set-Cookie': cookie } },
  );
}
