// P0 G1/G2 回归：七个遗留 M7 路由不得再返回全局 fixture；退出登录必须由服务端确认。
// 运行方式与 legacy-global-owner-gate.test.mjs 一致：临时 authn 库 + 两个真实账号，
// 直接调用 route handler（绕过 middleware 的第二道自守卫），并检查 middleware 首道门。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tomorrowPageSource } from '../../scripts/lib/page-source.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'legacy-actor-scope-'));
Object.assign(process.env, {
  STORE_DATA_DIR: path.join(dir, 'store'),
  LEGACY_STORE_DIR: path.join(dir, 'legacy'),
  STORE_BACKEND: 'sqlite',
  TOMORROW_AUTHN_ENABLED: '1',
  TOMORROW_AUTHN_DB: path.join(dir, 'authn.sqlite'),
  TOMORROW_AUTHN_ORIGIN: 'http://127.0.0.1:3914',
  TOMORROW_AUTHN_ALLOW_HTTP_LOOPBACK: '1',
  P5_SESSION_SECRET: 'legacy-actor-scope-secret',
  P5_STORE_PATH: path.join(dir, 'p5.sqlite'),
  RATE_LIMIT_MAX: '500',
});
fs.mkdirSync(process.env.STORE_DATA_DIR, { recursive: true });
fs.mkdirSync(process.env.LEGACY_STORE_DIR, { recursive: true });

module.registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'next/server') {
      return { url: pathToFileURL(path.join(ROOT, 'node_modules', 'next', 'server.js')).href, shortCircuit: true };
    }
    if (specifier.startsWith('@/')) {
      const base = path.join(ROOT, specifier.slice(2));
      for (const file of [base, base + '.js', path.join(base, 'index.js')]) {
        if (fs.existsSync(file) && fs.statSync(file).isFile()) return { url: pathToFileURL(file).href, shortCircuit: true };
      }
    }
    return nextResolve(specifier, context);
  },
});

const ORIGIN = 'http://127.0.0.1:3914';
const COOKIE = 'tomorrow_session';
const FIXTURE_OWNER = 'zpkpzbz40COhHQ5x2t7AYk1FOeQaFkNy';
const FIXTURE_MARKERS = [FIXTURE_OWNER, 'yeezy', '181****4996', 'Valid until 2027.02.14', '你使用的设备是 iOS'];

const { provisionAccount, loginAccount, authenticateRequest } = await import('./authn/index.js');
const { withAuthDatabase } = await import('./authn/store.js');
const { middleware } = await import('../../middleware.js');

const paths = {
  usersMe: '/api/users/me',
  bffProfile: '/api/bff/profile',
  agent: '/api/agent',
  pricing: '/api/pricing/status',
  messages: '/api/messages',
  conversations: '/api/conversations/messages?isMainChat=true&limit=100',
  search: '/api/search',
};
const routes = {
  usersMe: (await import('../../app/api/users/me/route.js')).GET,
  bffProfile: (await import('../../app/api/bff/profile/route.js')).GET,
  agent: (await import('../../app/api/agent/route.js')).GET,
  pricing: (await import('../../app/api/pricing/status/route.js')).GET,
  messages: (await import('../../app/api/messages/route.js')).GET,
  conversations: (await import('../../app/api/conversations/messages/route.js')).GET,
  search: (await import('../../app/api/search/route.js')).GET,
};
const logoutRoute = (await import('../../app/api/tomorrow/authn/logout/route.js')).POST;
const sessionRoute = (await import('../../app/api/tomorrow/authn/session/route.js')).GET;

const request = (urlPath, { cookie, owner } = {}) => new Request(ORIGIN + urlPath, {
  headers: {
    ...(cookie ? { cookie } : {}),
    ...(owner ? { 'x-tomorrow-owner': owner } : {}),
  },
});
const readBody = async (res) => JSON.parse(await res.text());
const cookieFor = (token) => COOKIE + '=' + token;

const setup = async () => {
  const beta = await provisionAccount({ username: 'beta05', password: 'LegacyTestOnly-20261215' });
  const george = await provisionAccount({ username: 'george', password: 'LegacyTestOnly-20261215' });
  assert.equal(beta.ok, true);
  assert.equal(george.ok, true);
  const betaLogin = await loginAccount({ username: 'beta05', password: 'LegacyTestOnly-20261215' });
  const georgeLogin = await loginAccount({ username: 'george', password: 'LegacyTestOnly-20261215' });
  assert.equal(betaLogin.ok, true);
  assert.equal(georgeLogin.ok, true);
  return {
    beta: { ownerId: beta.ownerId, cookie: cookieFor(betaLogin.token) },
    george: { ownerId: george.ownerId, cookie: cookieFor(georgeLogin.token) },
  };
};
const accounts = await setup();

test('七个遗留接口：无 session 一律 401（middleware 与路由自守卫同码）', async () => {
  for (const [name, urlPath] of Object.entries(paths)) {
    const res = await routes[name](request(urlPath));
    assert.equal(res.status, 401, name);
    assert.equal((await readBody(res)).code, 'authn.unauthorized', name);
    assert.match(res.headers.get('cache-control') || '', /private, no-store/, name);

    const guarded = await middleware(request(urlPath));
    assert.equal(guarded.status, 401, name + ' middleware');
    assert.equal((await readBody(guarded)).code, 'authn.unauthorized', name + ' middleware');
  }
});

test('七个遗留接口：cookie A + 伪造 owner B 一律 403，且响应不含任何账号数据', async () => {
  for (const [name, urlPath] of Object.entries(paths)) {
    const res = await routes[name](request(urlPath, { cookie: accounts.beta.cookie, owner: accounts.george.ownerId }));
    assert.equal(res.status, 403, name);
    const body = await readBody(res);
    assert.equal(body.code, 'authn.owner_mismatch', name);
    const raw = JSON.stringify(body);
    for (const marker of FIXTURE_MARKERS) assert.ok(!raw.includes(marker), name + ' leaked ' + marker);
    assert.ok(!raw.includes(accounts.george.ownerId), name + ' leaked george ownerId');
  }
});

test('账号模式：beta05/george 各自只拿到自己的派生视图，不再出现全局 fixture', async () => {
  for (const [name, urlPath] of Object.entries(paths)) {
    const beta = await routes[name](request(urlPath, { cookie: accounts.beta.cookie }));
    const george = await routes[name](request(urlPath, { cookie: accounts.george.cookie }));
    assert.equal(beta.status, 200, name + ' beta');
    assert.equal(george.status, 200, name + ' george');
    const betaRaw = await beta.text();
    const georgeRaw = await george.text();
    for (const marker of FIXTURE_MARKERS) {
      assert.ok(!betaRaw.includes(marker), name + ' beta leaked ' + marker);
      assert.ok(!georgeRaw.includes(marker), name + ' george leaked ' + marker);
    }
    assert.ok(!betaRaw.includes(accounts.george.ownerId), name + ' beta leaked george ownerId');
    assert.ok(!georgeRaw.includes(accounts.beta.ownerId), name + ' george leaked beta ownerId');
  }

  const betaMe = await readBody(await routes.usersMe(request(paths.usersMe, { cookie: accounts.beta.cookie })));
  const georgeMe = await readBody(await routes.usersMe(request(paths.usersMe, { cookie: accounts.george.cookie })));
  assert.equal(betaMe.id, accounts.beta.ownerId);
  assert.equal(betaMe.preferredName, 'beta05');
  assert.equal(georgeMe.id, accounts.george.ownerId);
  assert.equal(georgeMe.preferredName, 'george');

  const betaProfile = await readBody(await routes.bffProfile(request(paths.bffProfile, { cookie: accounts.beta.cookie })));
  assert.equal(betaProfile.me.id, accounts.beta.ownerId);
  assert.deepEqual(betaProfile.sections.diaries.items, []);
  assert.deepEqual(betaProfile.sections.devices.items, []);
  assert.equal(betaProfile.counters.skills, 0);

  const betaAgent = await readBody(await routes.agent(request(paths.agent, { cookie: accounts.beta.cookie })));
  assert.equal(betaAgent.ownerId, accounts.beta.ownerId);
  assert.equal(betaAgent.agentName, '');
  assert.equal(betaAgent.aboutMe, '');

  const betaPricing = await readBody(await routes.pricing(request(paths.pricing, { cookie: accounts.beta.cookie })));
  assert.equal(betaPricing.ownerId, accounts.beta.ownerId);
  assert.equal(betaPricing.data.status.plan, 'free');

  for (const [name, urlPath] of [['messages', paths.messages], ['conversations', paths.conversations], ['search', paths.search]]) {
    const body = await readBody(await routes[name](request(urlPath, { cookie: accounts.beta.cookie })));
    assert.equal(body.ownerId, accounts.beta.ownerId, name);
    assert.equal(body.data.length ?? body.data.items.length, 0, name + ' list must be empty');
  }
});

test('demo 模式保持原 fixture 契约（账号模式修复不回退 demo）', async () => {
  process.env.TOMORROW_AUTHN_ENABLED = '0';
  try {
    const me = await readBody(await routes.usersMe(request(paths.usersMe)));
    assert.equal(me.id, FIXTURE_OWNER);
    assert.equal(me.preferredName, 'george');
    const messages = await readBody(await routes.messages(request(paths.messages)));
    assert.equal(messages.object, 'list');
    assert.ok(Array.isArray(messages.data) && messages.data.length > 0);
    const agent = await readBody(await routes.agent(request(paths.agent)));
    assert.equal(agent.agentName, 'yeezy');
  } finally {
    process.env.TOMORROW_AUTHN_ENABLED = '1';
  }
});

test('logout：服务端删除 DB session 且清 cookie；之后 session 接口 401', async () => {
  const res = await logoutRoute(new Request(ORIGIN + '/api/tomorrow/authn/logout', {
    method: 'POST',
    headers: {
      cookie: accounts.beta.cookie,
      'content-type': 'application/json',
      'x-requested-with': 'fetch',
      origin: ORIGIN,
    },
    body: '{}',
  }));
  assert.equal(res.status, 200);
  assert.equal((await readBody(res)).ok, true);
  assert.match(res.headers.get('set-cookie') || '', new RegExp('^' + COOKIE + '=; Path=/; Max-Age=0;'));
  assert.equal(authenticateRequest(request(paths.usersMe, { cookie: accounts.beta.cookie })).status, 401);
  const session = await sessionRoute(request('/api/tomorrow/authn/session', { cookie: accounts.beta.cookie }));
  assert.equal(session.status, 401);
  const rows = withAuthDatabase(process.env, (db) => db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE owner_id = ?').get(accounts.beta.ownerId), { readOnly: true });
  assert.equal(rows.n, 0);
});

test('logout：伪造 owner header 不能注销别人；本人会话仍有效', async () => {
  const res = await logoutRoute(new Request(ORIGIN + '/api/tomorrow/authn/logout', {
    method: 'POST',
    headers: {
      cookie: accounts.george.cookie,
      'x-tomorrow-owner': accounts.beta.ownerId,
      'content-type': 'application/json',
      'x-requested-with': 'fetch',
      origin: ORIGIN,
    },
    body: '{}',
  }));
  assert.equal(res.status, 403);
  assert.equal(authenticateRequest(request(paths.usersMe, { cookie: accounts.george.cookie })).ok, true);
});

test('前端退出：只有服务端 ok 才跳登录页；失败留在原页并提示（源码冻结）', () => {
  const html = tomorrowPageSource();
  const start = html.indexOf('var logoutRow = $("#logoutRow");');
  const end = html.indexOf('/* 点居中形象进形象页', start);
  assert.ok(start > 0 && end > start, 'logout block found');
  const block = html.slice(start, end);
  assert.match(block, /body && body\.ok === true/, 'waits for server ok');
  assert.match(block, /退出没成功/, 'failure toast');
  assert.match(block, /location\.href = "\/user-login\.html"/, 'navigates after success');
  assert.doesNotMatch(block, /\.then\(done, done\)/, 'failure is not treated as success');

  // server.js 的 gzip 快路径绕过了 Next/middleware，必须自己验 DB 会话；
  // 只检查 cookie 存在会让已注销的旧 cookie 继续拿到产品页。
  const serverSrc = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  assert.match(serverSrc, /gzipSessionAllowed/, 'gzip path has a session gate');
  assert.match(serverSrc, /authenticateRequest\(probe\)\.ok === true/, 'gzip path checks authn DB session');
});

test.after(async () => {
  const { ensureSqlite } = await import('../store/sqlite.js');
  try { ensureSqlite().close(); } catch { /* already closed */ }
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
});
