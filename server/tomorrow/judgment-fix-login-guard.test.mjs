// judgment-fix-login-guard：P1 用户端登录安全门卫（修复 agent 3 / 任务 2）。
// 验收口径：
//   1. isSameOriginMutation + 安全传输：非 fetch 请求 / 跨站 Origin / Sec-Fetch-Site=cross-site → 403 authn.csrf；
//      非 HTTPS 且非回环 → 403 authn.https_required；
//   2. body 大小上限 4096 字节：content-length 预检与流式读取超限均 400；
//   3. 成功登录写审计（action='login'，actor=owner），失败登录不写审计；
//   4. 响应 body 只回 ownerId/username，token 只进 HttpOnly SameSite cookie；
//   5. 既有登录契约不破：{account, password, remember} 正确凭证 → 200 且会话可用；
//      错误密码 401 PASSWORD_WRONG、账号停用 403 ACCOUNT_SUSPENDED、限流 429、authn 关闭 404。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'tomorrow-login-guard-'));
test.after(() => { try { fs.rmSync(data, { recursive: true, force: true }); } catch {} });
Object.assign(process.env, {
  TOMORROW_AUTHN_ENABLED: '1',
  TOMORROW_AUTHN_DB: path.join(data, 'authn.sqlite'),
  TOMORROW_AUTHN_ALLOW_HTTP_LOOPBACK: '1',
});

module.registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('@/')) {
      const base = path.join(ROOT, specifier.slice(2));
      const resolved = [base, base + '.js', path.join(base, 'index.js')].find((candidate) =>
        fs.existsSync(candidate) && fs.statSync(candidate).isFile());
      if (resolved) return { url: pathToFileURL(resolved).href, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

const { authenticateRequest, provisionAccount } = await import('./authn/index.js');
const { updateAccountStatus } = await import('./authn/store.js');
const { withAuthDatabase } = await import('./authn/store.js');
const { POST } = await import(pathToFileURL(path.join(ROOT, 'app/api/auth/login/password/route.js')).href);

const password = 'login-guard-fixture-password';
const baseOrigin = 'http://127.0.0.1:3912';

function loginRequest({ body, origin = baseOrigin, contentType = 'application/json', headers = {}, url = baseOrigin + '/api/auth/login/password' } = {}) {
  return new Request(url, {
    method: 'POST',
    headers: {
      'content-type': contentType,
      'x-requested-with': 'fetch',
      origin,
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

async function post(request) {
  const response = await POST(request);
  return {
    status: response.status,
    headers: Object.fromEntries(response.headers),
    json: await response.json(),
  };
}

function auditFor(ownerId) {
  const db = new DatabaseSync(process.env.TOMORROW_AUTHN_DB, { readOnly: true });
  const rows = db.prepare('SELECT action, actor_owner_id, target_owner_id FROM audit_logs WHERE actor_owner_id = ?').all(ownerId);
  db.close();
  return rows.map((row) => ({ ...row }));
}

async function provision(username) {
  const created = await provisionAccount({ username, password }, { env: process.env });
  assert.ok(created.ok, JSON.stringify(created));
  return created;
}

test('登录成功：token 只进 HttpOnly cookie，body 只回 ownerId/username，写登录审计，会话可用', async () => {
  const user = await provision('h5alice');
  const result = await post(loginRequest({ body: { account: 'h5alice', password, remember: true } }));

  assert.equal(result.status, 200, JSON.stringify(result));
  assert.deepEqual(result.json, { ok: true, ownerId: user.ownerId, username: 'h5alice' });
  assert.equal('token' in result.json, false, '响应 body 不得包含 token');
  assert.equal('refreshToken' in result.json, false);

  const setCookie = result.headers['set-cookie'];
  assert.match(setCookie, /^tomorrow_session=[A-Za-z0-9_-]{43};/);
  assert.match(setCookie, /HttpOnly/i);
  assert.match(setCookie, /SameSite=Lax/i);

  // cookie 会话可用
  const cookie = setCookie.split(';')[0];
  const session = authenticateRequest(
    new Request(baseOrigin + '/api/tomorrow/tasks', { headers: { Cookie: cookie } }),
    { env: process.env },
  );
  assert.equal(session.ok, true, JSON.stringify(session));
  assert.equal(session.ownerId, user.ownerId);

  // 登录审计（actor=owner，action=login）
  assert.deepEqual(auditFor(user.ownerId), [{ action: 'login', actor_owner_id: user.ownerId, target_owner_id: null }]);
});

test('remember=true：cookie Max-Age 延长 30 天；false/缺省保持 24h；body 不回 token', async () => {
  await provision('h5gina');
  const remembered = await post(loginRequest({ body: { account: 'h5gina', password, remember: true } }));
  assert.equal(remembered.status, 200, JSON.stringify(remembered));
  const longCookie = remembered.headers['set-cookie'];
  assert.ok(longCookie.includes('Max-Age=2592000'), longCookie);
  assert.ok(!longCookie.includes('Max-Age=86400'), longCookie);
  assert.match(longCookie, /HttpOnly/i);
  assert.match(longCookie, /SameSite=Lax/i);

  await provision('h5hank');
  for (const body of [{ account: 'h5hank', password, remember: false }, { account: 'h5hank', password }]) {
    const result = await post(loginRequest({ body }));
    assert.equal(result.status, 200, JSON.stringify(result));
    const cookie = result.headers['set-cookie'];
    assert.ok(cookie.includes('Max-Age=86400'), cookie);
    assert.ok(!cookie.includes('Max-Age=2592000'), cookie);
    assert.equal('token' in result.json, false);
  }
});

test('CSRF 门卫：非 fetch、跨站 Origin、Sec-Fetch-Site=cross-site 一律 403 且不写审计', async () => {
  const user = await provision('h5bob');
  const body = { account: 'h5bob', password };

  const notFetch = await post(loginRequest({ body, headers: { 'x-requested-with': '' } }));
  assert.equal(notFetch.status, 403, JSON.stringify(notFetch));
  assert.equal(notFetch.json.code, 'authn.csrf');

  const crossSiteOrigin = await post(loginRequest({ body, origin: 'https://evil.test' }));
  assert.equal(crossSiteOrigin.status, 403, JSON.stringify(crossSiteOrigin));
  assert.equal(crossSiteOrigin.json.code, 'authn.csrf');

  const crossSiteFetch = await post(loginRequest({ body, headers: { 'sec-fetch-site': 'cross-site' } }));
  assert.equal(crossSiteFetch.status, 403, JSON.stringify(crossSiteFetch));
  assert.equal(crossSiteFetch.json.code, 'authn.csrf');

  // 同源但非 fetch 的 form 风格请求同样拒绝
  const formLike = await post(loginRequest({
    body, contentType: 'application/x-www-form-urlencoded', headers: { 'x-requested-with': '' },
  }));
  assert.equal(formLike.status, 403, JSON.stringify(formLike));

  // 被拒请求不建会话、不写审计
  assert.deepEqual(auditFor(user.ownerId), []);
});

test('body 大小上限：content-length 预检与流式超限均 400', async () => {
  const oversized = await post(loginRequest({
    body: { account: 'h5big', password: 'x'.repeat(5000) },
  }));
  assert.equal(oversized.status, 400, JSON.stringify(oversized).slice(0, 200));
  assert.equal(oversized.json.code, 'authn.invalid_input');

  const declared = await post(loginRequest({
    body: { account: 'h5big', password },
    headers: { 'content-length': '9999' },
  }));
  assert.equal(declared.status, 400);
  assert.equal(declared.json.code, 'authn.invalid_input');

  // 非 JSON content-type 也拒绝
  const plain = await post(loginRequest({
    body: { account: 'h5big', password }, contentType: 'text/plain',
  }));
  assert.equal(plain.status, 400);
  assert.equal(plain.json.code, 'authn.invalid_input');
});

test('失败登录不写审计：错误密码 401 PASSWORD_WRONG；无效输入 400', async () => {
  const user = await provision('h5carol');

  const wrong = await post(loginRequest({ body: { account: 'h5carol', password: 'wrong-password-value' } }));
  assert.equal(wrong.status, 401, JSON.stringify(wrong));
  assert.equal(wrong.json.code, 'PASSWORD_WRONG');

  const empty = await post(loginRequest({ body: { account: 'h5carol', password: '' } }));
  assert.equal(empty.status, 400);
  assert.equal(empty.json.code, 'authn.invalid_input');

  const longPassword = await post(loginRequest({ body: { account: 'h5carol', password: 'y'.repeat(73) } }));
  assert.equal(longPassword.status, 400);
  assert.equal(longPassword.json.code, 'authn.invalid_input');

  assert.deepEqual(auditFor(user.ownerId), [], '失败登录不得写审计');
});

test('安全传输：非 HTTPS 且非回环 → 403 authn.https_required', async () => {
  const user = await provision('h5dave');
  const insecure = await post(loginRequest({
    body: { account: 'h5dave', password },
    origin: 'http://tomorrow.test',
    url: 'http://tomorrow.test/api/auth/login/password',
  }));
  assert.equal(insecure.status, 403, JSON.stringify(insecure));
  assert.equal(insecure.json.code, 'authn.https_required');
  assert.deepEqual(auditFor(user.ownerId), []);
});

test('既有登录契约不破：正确凭证 200；账号停用 403 ACCOUNT_SUSPENDED；authn 关闭 404', async () => {
  const user = await provision('h5erin');
  const ok = await post(loginRequest({ body: { account: 'h5erin', password, remember: false } }));
  assert.equal(ok.status, 200, JSON.stringify(ok));
  assert.equal(ok.json.username, 'h5erin');

  withAuthDatabase(process.env, (db) => updateAccountStatus(db, user.ownerId, 'suspended'));
  try {
    const suspended = await post(loginRequest({ body: { account: 'h5erin', password } }));
    assert.equal(suspended.status, 403, JSON.stringify(suspended));
    assert.equal(suspended.json.code, 'ACCOUNT_SUSPENDED');
  } finally {
    withAuthDatabase(process.env, (db) => updateAccountStatus(db, user.ownerId, 'active'));
  }

  const previous = process.env.TOMORROW_AUTHN_ENABLED;
  process.env.TOMORROW_AUTHN_ENABLED = '0';
  try {
    const disabled = await post(loginRequest({ body: { account: 'h5erin', password } }));
    assert.equal(disabled.status, 404);
    assert.equal(disabled.json.code, 'authn.disabled');
  } finally {
    process.env.TOMORROW_AUTHN_ENABLED = previous;
  }
});

test('限流保持：同账号连续失败 5 次后 429 TOO_MANY_ATTEMPTS', async () => {
  const user = await provision('h5frank');
  for (let i = 0; i < 5; i += 1) {
    const attempt = await post(loginRequest({ body: { account: 'h5frank', password: 'wrong-password-value' } }));
    assert.equal(attempt.status, 401, JSON.stringify(attempt));
  }
  const limited = await post(loginRequest({ body: { account: 'h5frank', password } }));
  assert.equal(limited.status, 429, JSON.stringify(limited));
  assert.equal(limited.json.code, 'TOO_MANY_ATTEMPTS');
  assert.ok(Number(limited.headers['retry-after']) >= 1);
});
