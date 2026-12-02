// 用户端登录适配层（用户 H5 登录页契约）
// POST /api/auth/login/password  { account, password, remember }
//   → 复用现有 authn 登录（限流/审计/会话），返回用户页需要的 {token, user}
// 与管理端登录（/api/tomorrow/authn/login, 原生表单+302）并存：
//   本接口面向用户 H5 的 fetch 调用（返回 JSON），管理端仍用表单跳转。
import {
  authnEnabled,
  loginAccount,
  sessionCookie,
} from '@/server/tomorrow/authn/index.js';
import { defaultLoginLimiter, loginClientIp } from '@/server/tomorrow/authn/loginLimiter.js';
import { normalizeUsername } from '@/server/tomorrow/authn/config.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const PRIVATE = { 'Cache-Control': 'private, no-store', Vary: 'Cookie' };
const limiter = defaultLoginLimiter();

function fail(status, code, message) {
  return Response.json({ ok: false, code, message }, { status, headers: PRIVATE });
}

export async function POST(request) {
  if (!authnEnabled()) return fail(404, 'authn.disabled', '账号登录未启用');

  let body = null;
  try {
    body = await request.json();
  } catch {
    return fail(400, 'authn.invalid_input', '请求体须为 JSON 对象');
  }
  if (!body || typeof body !== 'object') return fail(400, 'authn.invalid_input', '请求体须为 JSON 对象');

  const account = normalizeUsername(body.account);
  const password = typeof body.password === 'string' ? body.password : '';
  if (!account || !password) return fail(400, 'authn.invalid_input', '请输入有效账号和密码');

  const limit = limiter.allow(loginClientIp(request), account);
  if (!limit.ok) {
    return Response.json(
      { ok: false, code: 'TOO_MANY_ATTEMPTS', message: '尝试次数太多，5 分钟后再试' },
      { status: 429, headers: { ...PRIVATE, 'Retry-After': String(limit.retryAfter) } },
    );
  }

  const result = await loginAccount({ username: account, password });
  if (!result.ok) {
    // 用户页把"账号不存在/密码错"合并展示；保留具体码供前排障
    const code = result.code === 'authn.account_suspended' ? 'ACCOUNT_SUSPENDED'
      : result.code === 'authn.rate_limited' ? 'TOO_MANY_ATTEMPTS'
      : 'PASSWORD_WRONG';
    return fail(result.status === 403 ? 403 : 401, code, '账号或密码不对，再试一次');
  }

  const cookie = sessionCookie(request, result.token, { env: process.env });
  return Response.json(
    {
      ok: true,
      token: result.token,
      refreshToken: null,
      user: {
        id: result.ownerId,
        ownerId: result.ownerId,
        name: result.username,
        phone: null,
      },
    },
    { status: 200, headers: { ...PRIVATE, 'Set-Cookie': cookie } },
  );
}
