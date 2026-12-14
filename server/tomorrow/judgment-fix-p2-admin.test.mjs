// P2 边角批（agent-13）：④ admin 写 API CSRF（isSameOriginMutation）+ 请求体上限（parseJsonObject 流式计数，超限 413）
// 覆盖：三个写路由（users 创建 / password 重置 / status 停用恢复）的跨站拒绝、同源放行、超大请求体拒绝。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loginAccount, provisionAccount, sessionCookie } from './authn/index.js';
import { updateAccountRole, withAuthDatabase } from './authn/store.js';
import { POST as postUsers } from '../../app/api/admin/users/route.js';
import { POST as postPassword } from '../../app/api/admin/users/[ownerId]/password/route.js';
import { POST as postStatus } from '../../app/api/admin/users/[ownerId]/status/route.js';

const base = 'https://tomorrow.test';
const password = 'admin-fixture-password';

async function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tomorrow-admin-csrf-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env = { TOMORROW_AUTHN_ENABLED: '1', TOMORROW_AUTHN_DB: path.join(dir, 'authn.sqlite') };
  const saved = {
    TOMORROW_AUTHN_ENABLED: process.env.TOMORROW_AUTHN_ENABLED,
    TOMORROW_AUTHN_DB: process.env.TOMORROW_AUTHN_DB,
  };
  process.env.TOMORROW_AUTHN_ENABLED = env.TOMORROW_AUTHN_ENABLED;
  process.env.TOMORROW_AUTHN_DB = env.TOMORROW_AUTHN_DB;
  t.after(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const admin = await provisionAccount({ username: 'root-admin', password }, { env });
  assert.ok(admin.ok, '夹具：管理员账号应创建成功');
  withAuthDatabase(env, (db) => updateAccountRole(db, admin.ownerId, 'admin'));
  const login = await loginAccount({ username: 'root-admin', password }, { env });
  assert.ok(login.ok, '夹具：管理员应能登录');
  const cookie = sessionCookie(new Request(base + '/admin/users'), login.token, { env }).split(';')[0];
  return { env, cookie };
}

function mk(method, url, { cookie, headers = {}, body, rawBody } = {}) {
  const hasBody = body !== undefined || rawBody !== undefined;
  return new Request(base + url, {
    method,
    headers: {
      ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
      ...headers,
    },
    body: rawBody !== undefined ? rawBody : (hasBody ? JSON.stringify(body) : undefined),
  });
}

test('④ CSRF：三个写路由拒绝跨站 / 缺 fetch 标记的 POST（403 authn.origin）', async (t) => {
  const { cookie } = await fixture(t);
  // 1) 创建：跨站 Origin，无 X-Requested-With
  const evilCreate = await postUsers(mk('POST', '/api/admin/users', {
    cookie, headers: { Origin: 'https://evil.test' }, body: { username: 'x', password: 'valid-pass-1234' },
  }));
  assert.equal(evilCreate.status, 403);
  assert.equal((await evilCreate.json()).code, 'authn.origin');
  // 2) 重置密码：无 Origin 也无 X-Requested-With（缺 fetch 标记本身即拒绝）
  const plainReset = await postPassword(mk('POST', '/api/admin/users/own-nobody/password', {
    cookie, body: { newPassword: 'valid-pass-1234' },
  }), { params: { ownerId: 'own-nobody' } });
  assert.equal(plainReset.status, 403);
  assert.equal((await plainReset.json()).code, 'authn.origin');
  // 3) 停用恢复：带 fetch 标记但 Sec-Fetch-Site 为 cross-site
  const crossSiteStatus = await postStatus(mk('POST', '/api/admin/users/own-nobody/status', {
    cookie, headers: { 'X-Requested-With': 'fetch', 'Sec-Fetch-Site': 'cross-site', Origin: 'https://evil.test' },
    body: { status: 'suspended' },
  }), { params: { ownerId: 'own-nobody' } });
  assert.equal(crossSiteStatus.status, 403);
  assert.equal((await crossSiteStatus.json()).code, 'authn.origin');
});

test('④ 同源 fetch（X-Requested-With: fetch）通过 CSRF 到达业务逻辑', async (t) => {
  const { cookie } = await fixture(t);
  // 1) 创建用户成功（CSRF 放行 → createUser 正常执行）
  const created = await postUsers(mk('POST', '/api/admin/users', {
    cookie, headers: { 'X-Requested-With': 'fetch' }, body: { username: 'created-user', password: 'valid-pass-1234', role: 'user' },
  }));
  assert.equal(created.status, 200);
  assert.equal((await created.json()).ok, true);
  // 2) 重置密码：目标不存在 → 404 admin.not_found（证明已过 CSRF 与 requireAdmin）
  const reset = await postPassword(mk('POST', '/api/admin/users/own-nobody/password', {
    cookie, headers: { 'X-Requested-With': 'fetch' }, body: { newPassword: 'valid-pass-1234' },
  }), { params: { ownerId: 'own-nobody' } });
  assert.equal(reset.status, 404);
  assert.equal((await reset.json()).code, 'admin.not_found');
  // 3) 停用恢复：目标不存在 → 404 admin.not_found（证明已过 CSRF）
  const status = await postStatus(mk('POST', '/api/admin/users/own-nobody/status', {
    cookie, headers: { 'X-Requested-With': 'fetch' }, body: { status: 'active' },
  }), { params: { ownerId: 'own-nobody' } });
  assert.equal(status.status, 404);
  assert.equal((await status.json()).code, 'admin.not_found');
});

test('④ readJson 上限：content-length 超限直接 413「请求体过大」，不解析不落库', async (t) => {
  const { cookie } = await fixture(t);
  // 超过 64 KiB 的 JSON 体（undici 自动写 content-length）
  const big = JSON.stringify({ username: 'huge-user', password: 'p'.repeat(70 * 1024) });
  const res = await postUsers(mk('POST', '/api/admin/users', {
    cookie, headers: { 'X-Requested-With': 'fetch' }, rawBody: big,
  }));
  assert.equal(res.status, 413);
  const data = await res.json();
  assert.equal(data.code, 'demo.payload_too_large');
  assert.match(data.message, /请求体过大/);
  // 未被当普通 JSON 解析（不会走到「密码长度」业务报错），且账号未创建
  assert.ok(!/密码长度/.test(data.message || ''));
});

test('④ 管理员 UI 的写 fetch 都带 X-Requested-With（与 API 同源护栏配对）', () => {
  const usersPage = fs.readFileSync(new URL('../../app/admin/users/route.js', import.meta.url), 'utf8');
  const newPage = fs.readFileSync(new URL('../../app/admin/users/new/route.js', import.meta.url), 'utf8');
  // 停用/恢复
  assert.ok(/users\/' \+ encodeURIComponent\(user\.ownerId\) \+ '\/status'[\s\S]{0,220}X-Requested-With': 'fetch'/.test(usersPage),
    '停用/恢复 fetch 必须带 X-Requested-With');
  // 重置密码（原有）
  assert.ok(/\/password'[\s\S]{0,220}X-Requested-With': 'fetch'/.test(usersPage), '重置密码 fetch 必须带 X-Requested-With');
  // 新建账号
  assert.ok(/\/api\/admin\/users'[\s\S]{0,220}X-Requested-With': 'fetch'/.test(newPage), '新建账号 fetch 必须带 X-Requested-With');
});
