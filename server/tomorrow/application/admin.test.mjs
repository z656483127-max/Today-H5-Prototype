import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { authenticateRequest, loginAccount, provisionAccount } from '../authn/index.js';
import { updateAccountRole, updateAccountStatus, withAuthDatabase } from '../authn/store.js';
import { createUser, listAudit, listUsers, requireAdmin, resetUserPassword, setUserStatus } from './admin.js';

const base = 'https://tomorrow.test';
const password = 'admin-fixture-password';
const changed = 'second-fixture-password';

function request(pathname, { cookie } = {}) {
  return new Request(base + pathname, {
    headers: cookie ? { Cookie: cookie } : {},
  });
}

function fixture(t) {
  const name = fs.mkdtempSync(path.join(os.tmpdir(), 'tomorrow-admin-'));
  t.after(() => fs.rmSync(name, { recursive: true, force: true }));
  const env = { TOMORROW_AUTHN_ENABLED: '1', TOMORROW_AUTHN_DB: path.join(name, 'authn.sqlite') };
  return { env };
}

async function seed(t) {
  const { env } = fixture(t);
  const admin = await provisionAccount({ username: 'admin', password }, { env });
  assert.ok(admin.ok, JSON.stringify(admin));
  withAuthDatabase(env, (db) => updateAccountRole(db, admin.ownerId, 'admin'));
  const user = await provisionAccount({ username: 'member', password }, { env });
  assert.ok(user.ok, JSON.stringify(user));
  return { env, admin, user };
}

async function loginCookie(env, username, value = password) {
  const result = await loginAccount({ username, password: value }, { env });
  assert.ok(result.ok, JSON.stringify(result));
  return 'tomorrow_session=' + result.token;
}

function openDb(env) {
  return new DatabaseSync(env.TOMORROW_AUTHN_DB, { readOnly: true });
}

test('requireAdmin：未登录 401，普通用户 403，管理员通过，已停用管理员 401', async (t) => {
  const { env, admin, user } = await seed(t);
  const anon = requireAdmin(request('/api/admin/users'), { env });
  assert.equal(anon.ok, false);
  assert.equal(anon.status, 401);

  const memberCookie = await loginCookie(env, 'member');
  const member = requireAdmin(request('/api/admin/users', { cookie: memberCookie }), { env });
  assert.equal(member.ok, false);
  assert.equal(member.status, 403);
  assert.equal(member.code, 'admin.forbidden');

  const adminCookie = await loginCookie(env, 'admin');
  const ok = requireAdmin(request('/api/admin/users', { cookie: adminCookie }), { env });
  assert.deepEqual(ok, { ok: true, ownerId: admin.ownerId, username: 'admin', role: 'admin' });

  withAuthDatabase(env, (db) => updateAccountStatus(db, admin.ownerId, 'suspended'));
  const suspended = requireAdmin(request('/api/admin/users', { cookie: adminCookie }), { env });
  assert.equal(suspended.ok, false);
  assert.equal(suspended.status, 401);
  assert.equal(user.ok, true);
});

test('listUsers：分页、搜索与总数，非法分页 400', async (t) => {
  const { env, admin } = await seed(t);
  for (const name of ['anna', 'bob', 'carol']) {
    const created = await createUser({ username: name, password }, { env, actor: admin.ownerId });
    assert.ok(created.ok, JSON.stringify(created));
  }
  const first = listUsers({ page: 1, pageSize: 2 }, { env });
  assert.equal(first.ok, true);
  assert.equal(first.users.length, 2);
  assert.equal(first.total, 5);
  assert.equal(first.page, 1);
  assert.equal(first.pageSize, 2);
  const second = listUsers({ page: 3, pageSize: 2 }, { env });
  assert.equal(second.users.length, 1);
  const searched = listUsers({ search: 'ann' }, { env });
  assert.equal(searched.total, 1);
  assert.equal(searched.users[0].username, 'anna');
  // Created via createUser after migration 046 + created_at (review M-3).
  assert.equal(typeof searched.users[0].createdAt, 'number');
  assert.ok(searched.users[0].createdAt > 0);
  assert.equal(listUsers({ page: 0 }, { env }).status, 400);
  assert.equal(listUsers({ page: 0 }, { env }).code, 'admin.invalid_input');
  assert.equal(listUsers({ pageSize: 101 }, { env }).status, 400);
  assert.equal(listUsers({ pageSize: 0 }, { env }).status, 400);
});

test('createUser：成功落库为 bcrypt 哈希并写审计；重复 409；弱密码与非法角色 400', async (t) => {
  const { env, admin } = await seed(t);
  const created = await createUser(
    { username: '  NewUser ', password, displayName: '新人', role: 'user' },
    { env, actor: admin.ownerId, ip: '203.0.113.7' },
  );
  assert.equal(created.ok, true);
  assert.equal(created.username, 'newuser');
  assert.equal(created.displayName, '新人');
  assert.equal(created.role, 'user');
  assert.equal(created.status, 'active');

  const db = openDb(env);
  const row = db.prepare('SELECT password_hash, role, status, display_name, created_at FROM accounts WHERE owner_id = ?').get(created.ownerId);
  assert.match(row.password_hash, /^\$2b\$12\$/);
  assert.equal(await bcrypt.compare(password, row.password_hash), true);
  assert.equal(row.role, 'user');
  assert.equal(row.status, 'active');
  assert.equal(row.display_name, '新人');
  assert.equal(typeof row.created_at, 'number');
  const audit = db.prepare("SELECT action, actor_owner_id, target_owner_id, detail, ip FROM audit_logs WHERE action = 'create'").all();
  assert.equal(audit.length, 1);
  assert.equal(audit[0].actor_owner_id, admin.ownerId);
  assert.equal(audit[0].target_owner_id, created.ownerId);
  assert.equal(audit[0].detail, 'newuser');
  assert.equal(audit[0].ip, '203.0.113.7');
  db.close();

  const duplicate = await createUser({ username: 'NEWUSER', password }, { env, actor: admin.ownerId });
  assert.equal(duplicate.ok, false);
  assert.equal(duplicate.status, 409);
  assert.equal(duplicate.code, 'admin.account_exists');

  const weak = await createUser({ username: 'weak', password: 'short' }, { env, actor: admin.ownerId });
  assert.equal(weak.status, 400);
  assert.equal(weak.code, 'admin.invalid_input');
  const badRole = await createUser({ username: 'badrole', password, role: 'super' }, { env, actor: admin.ownerId });
  assert.equal(badRole.status, 400);
  assert.equal(badRole.code, 'admin.invalid_input');
});

test('resetUserPassword：新密码可登录、旧密码失效、旧会话失效、不存在 404', async (t) => {
  const { env, admin, user } = await seed(t);
  const before = await loginCookie(env, 'member');
  assert.equal(authenticateRequest(request('/api/admin/users', { cookie: before }), { env }).ok, true);

  const reset = await resetUserPassword({ ownerId: user.ownerId, newPassword: changed }, { env, actor: admin.ownerId });
  assert.deepEqual(reset, { ok: true, ownerId: user.ownerId, username: 'member' });

  assert.equal(authenticateRequest(request('/api/admin/users', { cookie: before }), { env }).status, 401);
  assert.equal((await loginAccount({ username: 'member', password }, { env })).status, 401);
  const after = await loginCookie(env, 'member', changed);
  assert.equal(authenticateRequest(request('/api/admin/users', { cookie: after }), { env }).ownerId, user.ownerId);

  const missing = await resetUserPassword({ ownerId: 'own-nope', newPassword: changed }, { env, actor: admin.ownerId });
  assert.equal(missing.status, 404);
  assert.equal(missing.code, 'admin.not_found');
});

test('setUserStatus：停用后登录 403 且旧会话 401；恢复后可登录；自停用 400；不存在 404', async (t) => {
  const { env, admin, user } = await seed(t);
  const cookie = await loginCookie(env, 'member');

  const suspended = setUserStatus({ ownerId: user.ownerId, status: 'suspended' }, { env, actor: admin.ownerId });
  assert.deepEqual(suspended, { ok: true, ownerId: user.ownerId, username: 'member', status: 'suspended' });
  const login = await loginAccount({ username: 'member', password }, { env });
  assert.equal(login.status, 403);
  assert.equal(login.code, 'authn.account_suspended');
  assert.equal(authenticateRequest(request('/api/admin/users', { cookie }), { env }).status, 401);

  const active = setUserStatus({ ownerId: user.ownerId, status: 'active' }, { env, actor: admin.ownerId });
  assert.equal(active.status, 'active');
  const relogin = await loginCookie(env, 'member');
  assert.equal(authenticateRequest(request('/api/admin/users', { cookie: relogin }), { env }).ownerId, user.ownerId);

  const self = setUserStatus({ ownerId: admin.ownerId, status: 'suspended' }, { env, actor: admin.ownerId });
  assert.equal(self.status, 400);
  assert.equal(self.code, 'admin.invalid_input');
  assert.match(self.error, /不能停用自己的账号/);

  const missing = setUserStatus({ ownerId: 'own-nope', status: 'suspended' }, { env, actor: admin.ownerId });
  assert.equal(missing.status, 404);
  assert.equal(missing.code, 'admin.not_found');
  const badStatus = setUserStatus({ ownerId: user.ownerId, status: 'locked' }, { env, actor: admin.ownerId });
  assert.equal(badStatus.status, 400);
});

test('listAudit：新建、重置与停用记录按时间倒序出现', async (t) => {
  const { env, admin } = await seed(t);
  const created = await createUser({ username: 'audited', password }, { env, actor: admin.ownerId });
  assert.ok(created.ok);
  const reset = await resetUserPassword({ ownerId: created.ownerId, newPassword: changed }, { env, actor: admin.ownerId });
  assert.ok(reset.ok);
  const suspended = setUserStatus({ ownerId: created.ownerId, status: 'suspended' }, { env, actor: admin.ownerId });
  assert.ok(suspended.ok);

  const all = listAudit({}, { env });
  assert.equal(all.ok, true);
  assert.equal(all.total, 3);
  assert.deepEqual(all.entries.map((entry) => entry.action), ['suspend', 'reset', 'create']);
  assert.equal(all.entries[0].actorOwnerId, admin.ownerId);
  assert.equal(all.entries[0].targetOwnerId, created.ownerId);
  assert.equal(all.entries[2].detail, 'audited');

  const filtered = listAudit({ action: 'reset' }, { env });
  assert.equal(filtered.total, 1);
  assert.equal(filtered.entries[0].action, 'reset');
  assert.equal(listAudit({ page: 0 }, { env }).status, 400);
});
