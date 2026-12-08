import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { ensureBootstrapAdmin, provisionAccount } from './index.js';
import { createAuthnHandlers, safeNext } from './http.js';
import { createLoginLimiter } from './loginLimiter.js';
import {
  accountByOwnerId, ensureAdminSchema, listAccounts, listAuditLogs, updateAccountStatus, withAuthDatabase,
} from './store.js';

const base = 'https://tomorrow.test';
const password = 'first-fixture-password';

function request(endpoint, { baseUrl = base, body, form, cookie, headers } = {}) {
  const hasBody = body !== undefined || form !== undefined;
  return new Request(baseUrl + '/api/tomorrow/authn/' + endpoint, {
    method: hasBody ? 'POST' : 'GET',
    headers: {
      ...(hasBody
        ? (form !== undefined
          ? { 'Content-Type': 'application/x-www-form-urlencoded' }
          : { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' })
        : {}),
      ...(cookie ? { Cookie: cookie } : {}),
      ...headers,
    },
    body: body === undefined ? (form === undefined ? undefined : form) : JSON.stringify(body),
  });
}

function fixture(t) {
  const name = fs.mkdtempSync(path.join(os.tmpdir(), 'tomorrow-authn-admin-'));
  t.after(() => fs.rmSync(name, { recursive: true, force: true }));
  const env = { TOMORROW_AUTHN_ENABLED: '1', TOMORROW_AUTHN_DB: path.join(name, 'authn.sqlite') };
  return { env, handlers: createAuthnHandlers({ env, limiter: createLoginLimiter() }) };
}

test('ensureAdminSchema adds the five account columns once and is idempotent', (t) => {
  const name = fs.mkdtempSync(path.join(os.tmpdir(), 'tomorrow-authn-legacy-'));
  t.after(() => fs.rmSync(name, { recursive: true, force: true }));
  const file = path.join(name, 'authn.sqlite');
  const legacy = new DatabaseSync(file);
  legacy.exec(
    'CREATE TABLE accounts (owner_id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL) STRICT; '
    + 'CREATE TABLE sessions (owner_id TEXT PRIMARY KEY REFERENCES accounts(owner_id), token_hash TEXT NOT NULL UNIQUE, expires_at INTEGER NOT NULL) STRICT;',
  );
  legacy.close();
  const env = { TOMORROW_AUTHN_ENABLED: '1', TOMORROW_AUTHN_DB: file };
  assert.deepEqual(
    withAuthDatabase(env, (db) => ensureAdminSchema(db)),
    ['role', 'status', 'display_name', 'last_login_at', 'created_at'],
  );
  assert.deepEqual(withAuthDatabase(env, (db) => ensureAdminSchema(db)), []);
  const columns = withAuthDatabase(env, (db) => db.prepare('PRAGMA table_info(accounts)').all().map((row) => row.name),
    { readOnly: true });
  for (const column of ['role', 'status', 'display_name', 'last_login_at', 'created_at']) assert.ok(columns.includes(column));
  const tables = withAuthDatabase(env, (db) => db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => row.name),
    { readOnly: true });
  assert.ok(tables.includes('audit_logs'));
  assert.ok(tables.includes('invite_codes'));
});

test('suspended accounts cannot log in and live sessions stop working', async (t) => {
  const { env, handlers } = fixture(t);
  const user = await provisionAccount({ username: 'alice', password }, { env });
  const login = await handlers.login(request('login', { body: { username: 'alice', password } }));
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  assert.equal(handlers.session(request('session', { cookie })).status, 200);
  withAuthDatabase(env, (db) => updateAccountStatus(db, user.ownerId, 'suspended'));
  assert.equal(handlers.session(request('session', { cookie })).status, 401);
  const denied = await handlers.login(request('login', { body: { username: 'alice', password } }));
  assert.equal(denied.status, 403);
  assert.deepEqual(await denied.json(), { ok: false, code: 'authn.account_suspended', message: '账号已被停用，请联系管理员' });
  withAuthDatabase(env, (db) => updateAccountStatus(db, user.ownerId, 'active'));
  assert.equal((await handlers.login(request('login', { body: { username: 'alice', password } }))).status, 200);
});

test('successful login records last_login_at', async (t) => {
  const { env, handlers } = fixture(t);
  const before = Date.now();
  const user = await provisionAccount({ username: 'alice', password }, { env });
  assert.equal((await handlers.login(request('login', { body: { username: 'alice', password } }))).status, 200);
  const row = withAuthDatabase(env, (db) => accountByOwnerId(db, user.ownerId), { readOnly: true });
  assert.equal(typeof row.last_login_at, 'number');
  assert.ok(row.last_login_at >= before && row.last_login_at <= Date.now());
});

test('form POST login redirects on success and failure, and rejects cross-site posts', async (t) => {
  const { env, handlers } = fixture(t);
  const user = await provisionAccount({ username: 'alice', password }, { env });
  const form = (value) => 'username=alice&password=' + encodeURIComponent(value) + '&next=/tomorrow.html';
  const ok = await handlers.login(request('login', { form: form(password) }));
  assert.equal(ok.status, 302);
  assert.equal(ok.headers.get('location'), '/tomorrow.html');
  assert.match(ok.headers.get('set-cookie'), /^tomorrow_session=[A-Za-z0-9_-]{43}/);
  const bad = await handlers.login(request('login', { form: form('wrong-password') }));
  assert.equal(bad.status, 302);
  assert.equal(bad.headers.get('location'), '/login?error=authn.invalid_credentials&next=%2Ftomorrow.html');
  assert.equal(bad.headers.get('set-cookie'), null);
  const evil = await handlers.login(request('login', {
    form: form(password), headers: { Origin: 'https://evil.test' },
  }));
  assert.equal(evil.status, 403);
  const json = await handlers.login(request('login', { body: { username: 'alice', password } }));
  assert.equal(json.status, 200);
  assert.deepEqual(await json.json(), { ok: true, ownerId: user.ownerId, username: 'alice' });
});

test('safeNext only allows same-site relative paths', () => {
  assert.equal(safeNext('/tomorrow.html'), '/tomorrow.html');
  assert.equal(safeNext('/'), '/');
  assert.equal(safeNext('https://evil.test/x'), '/');
  assert.equal(safeNext('//evil.test/x'), '/');
  assert.equal(safeNext('javascript://x'), '/');
  assert.equal(safeNext(undefined), '/');
  assert.equal(safeNext(''), '/');
  // Backslash is a slash under WHATWG URL parsing: '/\evil.com' resolves to
  // '//evil.com', so any backslash must fall back to '/' (review M-1).
  assert.equal(safeNext('/\\evil.com'), '/');
  assert.equal(safeNext('/tomorrow.html?next=/\\evil.com'), '/');
  assert.equal(safeNext('/foo\\bar'), '/');
});

test('login and logout write audit rows with the right actor', async (t) => {
  const { env, handlers } = fixture(t);
  const user = await provisionAccount({ username: 'alice', password }, { env });
  const login = await handlers.login(request('login', { body: { username: 'alice', password } }));
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const logout = await handlers.logout(request('logout', { body: {}, cookie }));
  assert.equal(logout.status, 200);
  const logs = withAuthDatabase(env, (db) => listAuditLogs(db, { limit: 10, offset: 0 }), { readOnly: true });
  assert.equal(logs.total, 2);
  assert.deepEqual(logs.rows.map((row) => row.action).sort(), ['login', 'logout']);
  assert.ok(logs.rows.every((row) => row.actor_owner_id === user.ownerId));
});

test('listAccounts searches by username and counts', async (t) => {
  const { env } = fixture(t);
  await provisionAccount({ username: 'alice', password }, { env });
  await provisionAccount({ username: 'bob', password }, { env });
  const all = withAuthDatabase(env, (db) => listAccounts(db, {}), { readOnly: true });
  assert.equal(all.total, 2);
  assert.deepEqual(all.rows.map((row) => row.username), ['alice', 'bob']);
  const found = withAuthDatabase(env, (db) => listAccounts(db, { search: 'ali' }), { readOnly: true });
  assert.equal(found.total, 1);
  assert.equal(found.rows[0].username, 'alice');
});

test('ensureBootstrapAdmin reports states and promotes an existing user', async (t) => {
  const { env } = fixture(t);
  assert.deepEqual(ensureBootstrapAdmin(env), { ok: false, reason: 'unset' });
  const adminEnv = { ...env, BOOTSTRAP_ADMIN_USERNAME: 'alice' };
  assert.deepEqual(ensureBootstrapAdmin(adminEnv), { ok: false, reason: 'no-db' });
  assert.deepEqual(ensureBootstrapAdmin({ ...adminEnv, TOMORROW_AUTHN_ENABLED: '0' }), { ok: false, reason: 'disabled' });
  await provisionAccount({ username: 'bob', password }, { env });
  assert.deepEqual(ensureBootstrapAdmin(adminEnv), { ok: false, reason: 'missing-account' });
  const user = await provisionAccount({ username: 'alice', password }, { env });
  assert.deepEqual(ensureBootstrapAdmin(adminEnv), { ok: true });
  const row = withAuthDatabase(env, (db) => accountByOwnerId(db, user.ownerId), { readOnly: true });
  assert.equal(row.role, 'admin');
  assert.deepEqual(ensureBootstrapAdmin(adminEnv), { ok: true, already: true });
});

test('BOOTSTRAP_ADMIN_USERNAME promotes the named account on first login only', async (t) => {
  const { env } = fixture(t);
  await provisionAccount({ username: 'bob', password }, { env });
  await provisionAccount({ username: 'alice', password }, { env });
  const boot = createAuthnHandlers({ env: { ...env, BOOTSTRAP_ADMIN_USERNAME: 'Bob' }, limiter: createLoginLimiter() });
  const bobLogin = await boot.login(request('login', { body: { username: 'bob', password } }));
  assert.equal(bobLogin.status, 200);
  const bobRow = withAuthDatabase(env, (db) => db.prepare('SELECT role FROM accounts WHERE username = ?').get('bob'), { readOnly: true });
  assert.equal(bobRow.role, 'admin');
  // A second login keeps the role, and an unnamed account is not promoted.
  assert.equal((await boot.login(request('login', { body: { username: 'bob', password } }))).status, 200);
  assert.equal((await boot.login(request('login', { body: { username: 'alice', password } }))).status, 200);
  const aliceRow = withAuthDatabase(env, (db) => db.prepare('SELECT role FROM accounts WHERE username = ?').get('alice'), { readOnly: true });
  assert.equal(aliceRow.role, 'user');
});
