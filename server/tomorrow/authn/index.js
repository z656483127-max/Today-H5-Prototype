import { createHash, randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { verifyFactor, enrollFactor } from './mfa.js';
import { defaultLoginLimiter, loginClientIp } from './loginLimiter.js';
import bcrypt from 'bcryptjs';
import {
  allowsLoopbackHttp, AUTHN_COOKIE, authnDbPath, authnEnabled, normalizeUsername, requestOrigin, acceptedOrigins, SESSION_TTL_SECONDS, validPassword,
} from './config.js';
import {
  accountFor, addSession, ensureAdminSchema, revokeSessions, sessionFor, transaction, updateAccountRole, withAuthDatabase,
} from './store.js';

export { authnEnabled } from './config.js';

const BCRYPT_COST = 12;
const DUMMY_HASH = '$2b$12$02w7O8RvNhTwfV9A3dqAWep7GFQivY6w3IKm3zMOf/3jAquXMSm0a';
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

const fail = (status, code, error) => ({ ok: false, status, code, error });
const unavailable = () => fail(503, 'authn.unavailable', '登录服务暂时不可用');
const unauthorized = () => fail(401, 'authn.unauthorized', '未登录或会话已过期');
const invalidCredentials = () => fail(401, 'authn.invalid_credentials', '账号或密码错误');
const invalidPassword = () => fail(400, 'authn.invalid_password', '密码长度须为 8–72 个 UTF-8 字节');
const identityOf = (row) => ({ ok: true, ownerId: row.owner_id, actor: row.owner_id, username: row.username });

export function tokenHash(token) {
  return createHash('sha256').update(token).digest('hex');
}

function newSession() {
  const token = randomBytes(32).toString('base64url');
  return { token, hash: tokenHash(token) };
}

function readToken(request) {
  const cookies = request.headers.get('cookie') || '';
  let token = null;
  for (const part of cookies.split(';')) {
    const separator = part.indexOf('=');
    if (separator < 0 || part.slice(0, separator).trim() !== AUTHN_COOKIE) continue;
    const value = part.slice(separator + 1).trim();
    if (token !== null || !TOKEN_PATTERN.test(value)) return null;
    token = value;
  }
  return token;
}

function checkOwner(request, identity) {
  const expectedOwner = request.headers.get('x-tomorrow-owner');
  return expectedOwner && expectedOwner !== identity.ownerId
    ? fail(403, 'authn.owner_mismatch', '登录账号已切换，请刷新页面')
    : identity;
}

export function isSameOriginMutation(request, { env = process.env } = {}) {
  if (request.headers.get('x-requested-with') !== 'fetch' || request.headers.get('sec-fetch-site') === 'cross-site') return false;
  const origin = request.headers.get('origin');
  if (origin === null) return true;
  // 配置的 origin（authn/public）与请求实际 origin 都接受：隧道换域后不必改 env + 重启；
  // 跨站请求仍被上面的 Sec-Fetch-Site / X-Requested-With 双层拦下。
  return acceptedOrigins(request, env).has(origin);
}

// Native form posts carry no X-Requested-With header, so they use the
// browser's own origin signals instead: the Origin header (when present)
// must match this site, and Sec-Fetch-Site (when present) must be same-origin.
export function isSameOriginFormPost(request, { env = process.env } = {}) {
  const site = request.headers.get('sec-fetch-site');
  if (site !== null && site !== 'same-origin') return false;
  const origin = request.headers.get('origin');
  if (origin === null) return true;
  return acceptedOrigins(request, env).has(origin);
}

// Promote the bootstrap account to admin on startup. Never throws: every
// outcome is reported as a plain result so startup can never be blocked.
export function ensureBootstrapAdmin(env = process.env) {
  try {
    if (!authnEnabled(env)) return { ok: false, reason: 'disabled' };
    const account = normalizeUsername(env.BOOTSTRAP_ADMIN_USERNAME);
    if (!account) return { ok: false, reason: 'unset' };
    if (!fs.existsSync(authnDbPath(env))) return { ok: false, reason: 'no-db' };
    return withAuthDatabase(env, (db) => {
      ensureAdminSchema(db);
      const row = accountFor(db, account);
      if (!row) return { ok: false, reason: 'missing-account' };
      if (row.role === 'admin') return { ok: true, already: true };
      updateAccountRole(db, row.owner_id, 'admin');
      return { ok: true };
    });
  } catch (error) {
    return { ok: false, reason: 'error', error: String(error) };
  }
}

export function sessionCookie(request, token, { env = process.env } = {}) {
  const origin = requestOrigin(request, env);
  const loopback = allowsLoopbackHttp(origin, env);
  const maxAge = token ? SESSION_TTL_SECONDS : 0;
  return AUTHN_COOKIE + '=' + (token || '') + '; Path=/; Max-Age=' + maxAge + '; HttpOnly; SameSite=Lax'
    + (loopback ? '' : '; Secure');
}

export function secureSessionTransport(request, env = process.env) {
  const origin = requestOrigin(request, env);
  return origin?.protocol === 'https:' || allowsLoopbackHttp(origin, env);
}

export function authenticateRequest(request, { env = process.env, now = Date.now } = {}) {
  if (!authnEnabled(env)) return fail(404, 'authn.disabled', '账号登录未启用');
  const token = readToken(request);
  if (!token || !secureSessionTransport(request, env)) return unauthorized();
  try {
    const row = withAuthDatabase(env, (db) => sessionFor(db, tokenHash(token), now()), { readOnly: true });
    return row ? checkOwner(request, identityOf(row)) : unauthorized();
  } catch {
    return unavailable();
  }
}

export async function provisionAccount({ username, password }, { env = process.env } = {}) {
  const account = normalizeUsername(username);
  if (!account) return fail(400, 'authn.invalid_username', '账号格式无效');
  if (!validPassword(password)) return invalidPassword();
  try {
    const ownerId = 'own-' + randomUUID();
    const passwordHash = await bcrypt.hash(password, BCRYPT_COST);
    const result = withAuthDatabase(env, (db) => db.prepare(
      'INSERT INTO accounts (owner_id, username, password_hash, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(username) DO NOTHING'
    ).run(ownerId, account, passwordHash, Date.now()), { create: true });
    if (!result.changes) return fail(409, 'authn.account_exists', '账号已存在');
    return { ok: true, ownerId, actor: ownerId, username: account };
  } catch {
    return unavailable();
  }
}

export async function loginAccount({ username, password, mfaCode }, { env = process.env, now = Date.now } = {}) {
  const account = normalizeUsername(username);
  if (!account || typeof password !== 'string' || !password || Buffer.byteLength(password) > 72) return invalidCredentials();
  try {
    const row = withAuthDatabase(env, (db) => accountFor(db, account), { readOnly: true });
    const matches = await bcrypt.compare(password, row?.password_hash || DUMMY_HASH);
    if (!row || !matches) return invalidCredentials();
    if (row.status === 'suspended') return fail(403, 'authn.account_suspended', '账号已被停用，请联系管理员');
  // 已删除账号按"账号或密码错误"处理（不泄露账号曾存在）
  if (row.status === 'deleted') return invalidCredentials();

    const session = newSession();
    return withAuthDatabase(env, (db) => transaction(db, () => {
      const current = accountFor(db, account);
      if (current?.password_hash !== row.password_hash) return invalidCredentials();
      if (current?.status === 'suspended') return fail(403, 'authn.account_suspended', '账号已被停用，请联系管理员');
      // BOOTSTRAP_ADMIN_USERNAME: first-admin promotion at login. A startup
      // hook cannot do this (instrumentation.js is edge-bundled and cannot
      // import the authn store), so the named account is promoted on its
      // first successful login instead — exact username match only.
      if (current?.role === 'user' && normalizeUsername(env.BOOTSTRAP_ADMIN_USERNAME || '') === account) {
        db.prepare("UPDATE accounts SET role = 'admin' WHERE owner_id = ?").run(row.owner_id);
      }
      const issuedAt = now();
      if (!verifyFactor(db,row.owner_id,mfaCode,issuedAt,env)) {
        return fail(401,'authn.factor_required','请输入未使用的动态码或恢复码');
      }
      addSession(db, row.owner_id, session.hash, issuedAt + SESSION_TTL_SECONDS * 1000, issuedAt);
      db.prepare('UPDATE accounts SET last_login_at = ? WHERE owner_id = ?').run(issuedAt, row.owner_id);
      return { ...identityOf(row), token: session.token };
    }));
  } catch {
    return unavailable();
  }
}

export function logoutAccount(request, { env = process.env, now = Date.now } = {}) {
  const token = readToken(request);
  if (!token) return unauthorized();
  try {
    const hash = tokenHash(token);
    return withAuthDatabase(env, (db) => transaction(db, () => {
      const row = sessionFor(db, hash, now());
      if (!row) return unauthorized();
      const identity = checkOwner(request, identityOf(row));
      if (!identity.ok) return identity;
      db.prepare('DELETE FROM sessions WHERE owner_id = ? AND token_hash = ?').run(row.owner_id, hash);
      return { ok: true };
    }));
  } catch {
    return unavailable();
  }
}

export async function changePassword(request, { currentPassword, newPassword }, { env = process.env, now = Date.now } = {}) {
  const token = readToken(request);
  if (!token) return unauthorized();
  try {
    const hash = tokenHash(token);
    const row = withAuthDatabase(env, (db) => sessionFor(db, hash, now()), { readOnly: true });
    if (!row) return unauthorized();
    const identity = checkOwner(request, identityOf(row));
    if (!identity.ok) return identity;
    if (!validPassword(newPassword)) return invalidPassword();
    if (!validPassword(currentPassword) || !await bcrypt.compare(currentPassword, row.password_hash)) return invalidCredentials();

    const passwordHash = await bcrypt.hash(newPassword, BCRYPT_COST);
    const session = newSession();
    return withAuthDatabase(env, (db) => transaction(db, () => {
      const current = sessionFor(db, hash, now());
      if (current?.owner_id !== row.owner_id || current.password_hash !== row.password_hash) return unauthorized();
      db.prepare('UPDATE accounts SET password_hash = ? WHERE owner_id = ?').run(passwordHash, row.owner_id);
      revokeSessions(db, row.owner_id);
      const issuedAt = now();
      addSession(db, row.owner_id, session.hash, issuedAt + SESSION_TTL_SECONDS * 1000, issuedAt);
      return { ...identity, token: session.token };
    }));
  } catch {
    return unavailable();
  }
}

// Enrollment requires fresh password verification. Both paths re-check the same live admin
// session in the transaction that consumes a code, including after password hashing.
export async function adminFactor(request,admin,body,{env=process.env,now=Date.now,stepUp=false}={}) {
  const denied=()=>fail(403,'authn.factor_required','请先绑定验证器，再输入尚未使用的动态码或恢复码。');
  const token=readToken(request);
  if(!admin?.ok || !token || !isSameOriginMutation(request,{env}) || !secureSessionTransport(request,env)) return denied();
  const hash=tokenHash(token);
  const address=loginClientIp(request,env);
  const limiter=defaultLoginLimiter();
  try {
    const row=withAuthDatabase(env,db=>sessionFor(db,hash,now()),{readOnly:true});
    if(!row || row.owner_id!==admin.ownerId) return denied();
    if(!limiter.allow(address,row.username).ok) return fail(429,'authn.rate_limited','尝试过多，请稍后重试');
    if(!stepUp) {
      if(!env.TOMORROW_MFA_KEY) return fail(503,'authn.factor_unconfigured','请由运维先配置验证器加密密钥。');
      if(typeof body.password!=='string'||Buffer.byteLength(body.password)>72||!await bcrypt.compare(body.password,row.password_hash)) {
        limiter.recordFailure(address,row.username);
        return denied();
      }
    }
    const result=withAuthDatabase(env,db=>transaction(db,()=>{
      const at=now();
      const live=sessionFor(db,hash,at);
      const account=accountFor(db,row.username);
      if(!live || account?.role!=='admin' || live.owner_id!==row.owner_id ||
        account.owner_id!==live.owner_id || live.password_hash!==row.password_hash) return null;
      if(stepUp) return verifyFactor(db,live.owner_id,body.mfaCode,at,env,true)?{ok:true}:null;
      return enrollFactor(db,live.owner_id,hash,body,at,env);
    }));
    if(!result) limiter.recordFailure(address,row.username);
    return result||denied();
  } catch {return unavailable();}
}
