import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { authenticateRequest, isSameOriginFormPost, isSameOriginMutation, provisionAccount, tokenHash } from './index.js';
import { acceptedOrigins, requestOrigin, requestOriginFromRequest } from './config.js';
import { createAuthnHandlers } from './http.js';
import { deleteUser, resetUserPassword, setUserStatus } from '../application/admin.js';
import { createLoginLimiter, loginClientIp } from './loginLimiter.js';

const base = 'https://tomorrow.test';
const password = 'first-fixture-password';
const changed = 'second-fixture-password';

function request(endpoint, { baseUrl = base, body, cookie, headers } = {}) {
  return new Request(baseUrl + '/api/tomorrow/authn/' + endpoint, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      ...(body === undefined ? {} : { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }),
      ...(cookie ? { Cookie: cookie } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

function fixture(t) {
  const name = fs.mkdtempSync(path.join(os.tmpdir(), 'tomorrow-authn-'));
  t.after(() => fs.rmSync(name, { recursive: true, force: true }));
  const env = { TOMORROW_AUTHN_ENABLED: '1', TOMORROW_AUTHN_DB: path.join(name, 'authn.sqlite') };
  return { env, handlers: createAuthnHandlers({ env, limiter: createLoginLimiter() }) };
}

test('authn defaults off and does not open the database', async (t) => {
  const { env } = fixture(t);
  delete env.TOMORROW_AUTHN_ENABLED;
  const handlers = createAuthnHandlers({ env });
  const response = await handlers.login(request('login', { body: { username: 'a', password } }));
  assert.equal(response.status, 404);
  assert.equal((await response.json()).code, 'authn.disabled');
  assert.equal(handlers.session(request('session')).status, 404);
  assert.equal(fs.existsSync(env.TOMORROW_AUTHN_DB), false);
});

test('bcrypt accounts persist only hashes, and independent sessions cannot select another owner', async (t) => {
  const { env, handlers } = fixture(t);
  const a = await provisionAccount({ username: '  Alice ', password }, { env });
  const b = await provisionAccount({ username: 'Bob', password }, { env });
  assert.ok(a.ok && b.ok);
  assert.notEqual(a.ownerId, b.ownerId);
  assert.equal((await provisionAccount({ username: 'ALICE', password }, { env })).status, 409);
  assert.equal((await provisionAccount({ username: 'c', password: '中'.repeat(25) }, { env })).status, 400);
  assert.equal((await handlers.login(request('login', { body: { username: 'alice', password: 'wrong' } }))).status, 401);
  assert.equal((await handlers.login(request('login', { body: { username: 'absent', password: 'wrong' } }))).status, 401);
  const aLogin = await handlers.login(request('login', { body: { username: 'ALICE', password } }));
  const bLogin = await handlers.login(request('login', { body: { username: 'bob', password } }));
  assert.equal(aLogin.status, 200);
  assert.equal(bLogin.status, 200);
  const aSet = aLogin.headers.get('set-cookie');
  const bCookie = bLogin.headers.get('set-cookie').split(';')[0];
  assert.match(aSet, /^tomorrow_session=[A-Za-z0-9_-]{43}; Path=\/; Max-Age=86400; HttpOnly; SameSite=Lax; Secure$/);
  const aCookie = aSet.split(';')[0];
  const aToken = aCookie.slice(aCookie.indexOf('=') + 1);
  assert.deepEqual(await aLogin.json(), { ok: true, ownerId: a.ownerId, username: 'alice' });
  assert.deepEqual(await handlers.session(request('session', { cookie: bCookie })).json(),
    { ok: true, ownerId: b.ownerId, username: 'bob' });
  assert.equal(handlers.session(request('session', { cookie: aCookie, headers: { 'X-Tomorrow-Owner': b.ownerId } })).status, 403);

  const db = new DatabaseSync(env.TOMORROW_AUTHN_DB, { readOnly: true });
  const account = db.prepare('SELECT password_hash FROM accounts WHERE owner_id = ?').get(a.ownerId);
  assert.match(account.password_hash, /^\$2b\$12\$/);
  const session = db.prepare('SELECT token_hash FROM sessions WHERE owner_id = ?').get(a.ownerId);
  assert.equal(session.token_hash, tokenHash(aToken));
  assert.notEqual(session.token_hash, aToken);
  db.close();
});

test('device sessions coexist, and concurrent password change, expiration and logout revoke sessions', async (t) => {
  const { env } = fixture(t);
  let time = 5_000;
  const now = () => time;
  const handlers = createAuthnHandlers({ env, now, limiter: createLoginLimiter({ now }) });
  const user = await provisionAccount({ username: 'pilot', password }, { env });
  const login = async (value) => handlers.login(request('login', { body: { username: 'pilot', password: value } }));
  const cookie = (res) => res.headers.get('set-cookie').split(';')[0];
  const auth = (value) => authenticateRequest(request('session', { cookie: value }), { env, now });
  const original = cookie(await login(password));
  const current = cookie(await login(password));
  assert.equal(auth(original).ownerId, user.ownerId);
  assert.equal(auth(current).ownerId, user.ownerId);
  assert.equal(handlers.session(request('session', { cookie: current + '; ' + current })).status, 401);
  const change = (old, next, c = current) => handlers.password(request('password', {
    cookie: c, body: { currentPassword: old, newPassword: next },
  }));
  assert.equal((await change('bad-password', changed)).status, 401);
  assert.equal(auth(current).ownerId, user.ownerId);
  const changes = await Promise.all([change(password, changed), change(password, changed)]);
  assert.deepEqual(changes.map((res) => res.status).sort(), [200, 401]);
  const rotated = cookie(changes.find((res) => res.ok));
  assert.equal(auth(original).status, 401);
  assert.equal(auth(current).status, 401);
  assert.equal(auth(rotated).ownerId, user.ownerId);
  assert.equal((await login(password)).status, 401);
  const logout = await handlers.logout(request('logout', { body: {}, cookie: rotated }));
  assert.equal(logout.status, 200);
  assert.match(logout.headers.get('set-cookie'), /^tomorrow_session=; Path=\/; Max-Age=0; HttpOnly; SameSite=Lax; Secure$/);
  assert.equal(auth(rotated).status, 401);
  const last = cookie(await login(changed));
  time += 86_400_000;
  assert.equal(auth(last).status, 401);
});


test('admin reset, suspend and delete revoke both devices, while logout revokes only the requesting device', async t => {
  const { env, handlers } = fixture(t);
  const user = await provisionAccount({ username: 'devices', password }, { env });
  const admin = await provisionAccount({ username: 'device-admin', password }, { env });
  assert.ok(user.ok && admin.ok);
  const actor = admin.ownerId;
  const ownerId = user.ownerId;
  let pair = await loginPair(password);
  assert.equal((await handlers.logout(request('logout', { body: {}, cookie: pair[0] }))).status, 200);
  assert.equal(read(pair[0]).status, 401);
  assert.equal(read(pair[1]).ownerId, ownerId);
  assert.equal((await resetUserPassword({ ownerId, newPassword: changed }, { env, actor })).ok, true);
  assert.equal(read(pair[1]).status, 401);

  for (const [revoke, reactivate] of [
    [() => resetUserPassword({ ownerId, newPassword: changed }, { env, actor }), false],
    [() => setUserStatus({ ownerId, status: 'suspended' }, { env, actor }), true],
    [() => deleteUser({ ownerId, actor }, { env }), false],
  ]) {
    // Use independent limiter instances to represent separate time windows.
    pair = await loginPair(changed, createAuthnHandlers({ env, limiter: createLoginLimiter() }));
    assert.equal((await revoke()).ok, true);
    assert.deepEqual(pair.map(cookie => read(cookie).status), [401, 401]);
    if (reactivate) assert.equal((await setUserStatus({ ownerId, status: 'active' }, { env, actor })).ok, true);
  }

  function read(cookie) {
    return authenticateRequest(request('session', { cookie }), { env });
  }

  async function loginPair(value, endpoint = handlers) {
    const pair = [];
    for (let device = 0; device < 2; device++) {
      const response = await endpoint.login(request('login', { body: { username: 'devices', password: value } }));
      assert.equal(response.status, 200);
      const cookie = response.headers.get('set-cookie').split(';')[0];
      assert.equal(read(cookie).ownerId, ownerId);
      pair.push(cookie);
    }
    assert.notEqual(pair[0], pair[1]);
    assert.deepEqual(pair.map(cookie => read(cookie).ownerId), [ownerId, ownerId]);
    return pair;
  }
});

test('a pre-upgrade valid cookie stays alive when a second device migrates the SQLite schema', async t => {
  const { env, handlers } = fixture(t);
  const user = await provisionAccount({ username: 'upgrade', password }, { env });
  assert.ok(user.ok);
  const oldToken = 'A'.repeat(43);
  const db = new DatabaseSync(env.TOMORROW_AUTHN_DB);
  try {
    db.exec(`
      DROP TABLE sessions;
      CREATE TABLE sessions (
        owner_id TEXT PRIMARY KEY REFERENCES accounts(owner_id),
        token_hash TEXT NOT NULL UNIQUE, expires_at INTEGER NOT NULL
      ) STRICT;
    `);
    db.prepare('INSERT INTO sessions VALUES (?, ?, ?)').run(user.ownerId, tokenHash(oldToken), Date.now() + 60_000);
  } finally {
    db.close();
  }
  const old = request('session', { cookie: 'tomorrow_session=' + oldToken });
  assert.equal(authenticateRequest(old, { env }).ownerId, user.ownerId);
  const second = await handlers.login(request('login', { body: { username: 'upgrade', password } }));
  assert.equal(second.status, 200);
  assert.equal(authenticateRequest(old, { env }).ownerId, user.ownerId);
  const secondCookie = second.headers.get('set-cookie').split(';')[0];
  assert.equal(authenticateRequest(request('session', { cookie: secondCookie }), { env }).ownerId, user.ownerId);
});

test('login limiter counts only failed attempts and enforces the IP and account windows', () => {
  let clock = 0;
  const limiter = createLoginLimiter({ now: () => clock });
  // 成功尝试（仅 allow 预检）不落桶：再多也不触发任何上限。
  for (let i = 0; i < 200; i++) assert.equal(limiter.allow('2001:db8::1', 'User').ok, true);
  for (let i = 0; i < 5; i++) limiter.recordFailure('2001:db8::1', ' User ');
  assert.deepEqual(limiter.allow('2001:0db8:0:0:0:0:0:1', 'user'), { ok: false, retryAfter: 300 });
  assert.equal(limiter.allow('2001:db8::2', 'user').ok, true);
  for (let i = 0; i < 55; i++) limiter.recordFailure('2001:db8::1', 'name' + i);
  assert.deepEqual(limiter.allow('2001:db8::1', 'different'), { ok: false, retryAfter: 60 });
  clock = 60_000;
  assert.equal(limiter.allow('2001:db8::1', 'different').ok, true);
  assert.deepEqual(limiter.allow('2001:db8::1', 'user'), { ok: false, retryAfter: 240 });
  clock = 300_000;
  assert.equal(limiter.allow('2001:db8::1', 'user').ok, true);
});

test('login handler counts failures only: successes never trip the brute-force limit', async (t) => {
  const { env, handlers } = fixture(t);
  assert.equal((await provisionAccount({ username: 'limited', password }, { env })).ok, true);
  const attempt = (value) => handlers.login(request('login', { body: { username: 'limited', password: value } }));
  for (let i = 0; i < 3; i++) assert.equal((await attempt(password)).status, 200);
  for (let i = 0; i < 4; i++) assert.equal((await attempt('wrong')).status, 401);
  assert.equal((await attempt(password)).status, 200); // 成功不计数
  assert.equal((await attempt('wrong')).status, 401); // 第 5 次失败：本次放行、落桶
  const blocked = await attempt('wrong');
  assert.equal(blocked.status, 429);
  assert.equal((await blocked.json()).code, 'authn.rate_limited');
  assert.ok(Number(blocked.headers.get('retry-after')) > 0);
});

test('IPv4 and IPv6 source headers only influence limits after trusted ingress verification', () => {
  const key = 'fixture-proxy-key-longer-than-32-bytes';
  const headers = { 'X-Forwarded-For': '192.0.2.123', 'X-Tomorrow-Client-IP': '192.0.2.124' };
  assert.equal(loginClientIp(request('session', { headers }), { TOMORROW_AUTHN_PROXY_KEY: key }), '');
  assert.equal(loginClientIp(request('session', { headers: { ...headers, 'X-Tomorrow-Proxy-Key': key } }),
    { TOMORROW_AUTHN_PROXY_KEY: key }), '192.0.2.124');
  assert.equal(loginClientIp(request('session', { headers: { ...headers, 'X-Tomorrow-Proxy-Key': 'wrong' } }),
    { TOMORROW_AUTHN_PROXY_KEY: key }), '');
});

test('only a valid login POST reaches the limiter, including on real 429', async (t) => {
  const { env } = fixture(t);
  let attempts = 0;
  const limiter = { allow: () => (++attempts, { ok: false, retryAfter: 52 }) };
  const handlers = createAuthnHandlers({ env, limiter });
  assert.equal(handlers.session(request('session')).status, 401);
  assert.equal((await handlers.password(request('password', { body: {} }))).status, 401);
  assert.equal((await handlers.logout(request('logout', { body: {} }))).status, 401);
  const body = { username: 'account', password };
  const csrf = request('login', { body, headers: { Origin: 'https://another.test' } });
  assert.equal((await handlers.login(csrf)).status, 403);
  assert.equal((await handlers.login(request('login', { body: {}, headers: { 'Sec-Fetch-Site': 'cross-site' } }))).status, 403);
  assert.equal((await handlers.login(request('login', { body: {} }))).status, 400);
  assert.equal((await handlers.login(request('login', { body: { ...body, extra: 'x'.repeat(4500) } }))).status, 400);
  assert.equal((await handlers.login(request('login', { body, baseUrl: 'http://public.test' }))).status, 403);
  assert.equal(attempts, 0);
  const response = await handlers.login(request('login', { body, headers: { Origin: base } }));
  assert.equal(response.status, 429);
  assert.equal(response.headers.get('retry-after'), '52');
  assert.equal(attempts, 1);
});

// ==================================================================================
// 2026-12-10 稳定性线：cpolar 换域不再 403（配置/请求双来源 + 同源双列表）
// ==================================================================================
test('origin 解析：显式 authn > public 配置 > 请求实际（含 x-forwarded 隧道头）', () => {
  const req = new Request('http://127.0.0.1:3803/api/tomorrow/authn/login', {
    method: 'POST',
    headers: { 'x-forwarded-proto': 'https', 'x-forwarded-host': 'new-tunnel.example' },
  });
  assert.equal(requestOrigin(req, { TOMORROW_AUTHN_ORIGIN: 'https://old.example' }).origin, 'https://old.example');
  assert.equal(requestOrigin(req, { TOMORROW_AUTHN_ORIGIN: 'auto', TOMORROW_PUBLIC_ORIGIN: 'https://public.example' }).origin, 'https://public.example');
  assert.equal(requestOrigin(req, {}).origin, 'https://new-tunnel.example');
  assert.equal(requestOriginFromRequest(req).origin, 'https://new-tunnel.example');
  const accepted = acceptedOrigins(req, { TOMORROW_AUTHN_ORIGIN: 'https://old.example' });
  assert.ok(accepted.has('https://old.example'), '配置的旧域仍可作为显式同源');
  assert.ok(accepted.has('https://new-tunnel.example'), '请求实际域名也接受（换隧道后可登录）');
  assert.ok(!accepted.has('https://evil.example'), '未声明域名不在集合内');
});

test('同源校验：env 残留旧 cpolar 域时，新隧道域的 Origin 不再 403；跨站仍拒绝', () => {
  const env = { TOMORROW_AUTHN_ORIGIN: 'https://31529052.r3.cpolar.cn' };
  const mutation = (origin, extra = {}) => new Request('https://6c3676ad.r16.cpolar.top/api/tomorrow/authn/login', {
    method: 'POST',
    headers: { 'X-Requested-With': 'fetch', Origin: origin, ...extra },
  });
  assert.equal(isSameOriginMutation(mutation('https://6c3676ad.r16.cpolar.top'), { env }), true, '新隧道域同源放行');
  assert.equal(isSameOriginMutation(mutation('https://31529052.r3.cpolar.cn'), { env }), true, '显式配置旧域仍放行');
  assert.equal(isSameOriginMutation(mutation('https://evil.example'), { env }), false, '未声明域拒绝');
  assert.equal(isSameOriginMutation(mutation('https://6c3676ad.r16.cpolar.top', { 'Sec-Fetch-Site': 'cross-site' }), { env }), false, 'cross-site 一律拒绝');
  const form = (origin) => new Request('https://6c3676ad.r16.cpolar.top/api/tomorrow/authn/login', {
    method: 'POST', headers: { Origin: origin, 'Sec-Fetch-Site': 'same-origin' },
  });
  assert.equal(isSameOriginFormPost(form('https://6c3676ad.r16.cpolar.top'), { env }), true);
  assert.equal(isSameOriginFormPost(form('https://evil.example'), { env }), false);
});

test('MFA RFC 6238 truncation and session-bound enrollment, login replay, single-use recovery and step-up',async t=>{
  const {randomBytes}=await import('node:crypto');
  const {totp}=await import('./mfa.js');
  const {adminFactor,loginAccount,sessionCookie}=await import('./index.js');
  assert.equal(totp(Buffer.from('12345678901234567890'),1),'287082');
  const {env}=fixture(t);
  env.BOOTSTRAP_ADMIN_USERNAME='mfapilot';
  env.TOMORROW_MFA_KEY=randomBytes(32).toString('hex');
  const user={username:'mfapilot',password};
  const owner=await provisionAccount(user,{env});
  const admin={ok:true,ownerId:owner.ownerId};
  let at=Date.now();
  const now=()=>at;
  const login=async mfaCode=>loginAccount({...user,mfaCode},{env,now});
  const session=async()=>{
    const result=await login();
    assert.equal(result.ok,true);
    return request('mfa',{cookie:sessionCookie(request('login'),result.token,{env}).split(';')[0],body:{}});
  };
  const req=await session(),other=await session();
  const enroll=(r,body)=>adminFactor(r,admin,{password,...body},{env,now});
  const step=mfaCode=>adminFactor(req,admin,{mfaCode},{env,now,stepUp:true});
  assert.equal((await step()).ok,false);
  const start=await enroll(req,{action:'begin'});
  assert.equal(start.ok,true);
  const bits=[...start.secret].map(c=>'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5,'0')).join('');
  const key=Buffer.from(bits.match(/.{8}/g).map(b=>parseInt(b,2)));
  const current=()=>totp(key,Math.floor(at/30000));
  const confirm={action:'confirm',challenge:start.challenge,code:current()};
  assert.equal((await enroll(other,confirm)).ok,false);
  const bound=await enroll(req,confirm);
  assert.equal(bound.ok,true);
  assert.equal(bound.codes.length,8);
  assert.equal(authenticateRequest(other,{env,now}).ok,false);
  assert.equal((await login()).ok,false);
  assert.equal((await login(current())).ok,false);
  at+=30000;
  assert.equal((await login(current())).ok,true);
  assert.equal((await step(current())).ok,false);
  at+=30000;
  assert.equal((await step(current())).ok,true);
  assert.equal((await login(bound.codes[0])).ok,true);
  assert.equal((await login(bound.codes[0])).ok,false);
  const bytes=fs.readFileSync(env.TOMORROW_AUTHN_DB);
  assert.equal(bytes.includes(start.secret)||bytes.includes(key)||bytes.includes(bound.codes[1]),false);
  delete env.TOMORROW_MFA_KEY;
  assert.equal((await login(bound.codes[1])).status,503);
  assert.equal((await step(bound.codes[1])).ok,false);
});
