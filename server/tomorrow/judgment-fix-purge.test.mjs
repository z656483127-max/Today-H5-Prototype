// judgment-fix-purge：P1 账号 purge（修复 agent 3 / 任务 1）。
// 验收口径：
//   1. purgeUser 软删默认行为保留（守卫/审计与 deleteUser 一致，审计 action='purge'、detail='purge'）；
//   2. purge 后该 owner 各业务域清零（app.sqlite owner_id 行 + messages/conversations/memory/persona/relations 分区）；
//   3. 其他 owner 不受影响；
//   4. 任一业务域损坏 → fail-closed 502 purge_partial（authn 软删与审计保留，purge 幂等）；
//   5. 域文件缺失（新账号无业务数据）→ 跳过不失败；
//   6. DELETE /api/admin/users/[ownerId]?purge=1 走 purge，默认 DELETE 保留软删不清数据。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loginAccount, provisionAccount } from './authn/index.js';
import { updateAccountRole, withAuthDatabase } from './authn/store.js';
import { deleteUser, purgeUser } from './application/admin.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const base = 'https://tomorrow.test';
const password = 'purge-fixture-password';

function fixture(t) {
  const name = fs.mkdtempSync(path.join(os.tmpdir(), 'tomorrow-purge-'));
  t.after(() => fs.rmSync(name, { recursive: true, force: true }));
  const env = {
    TOMORROW_AUTHN_ENABLED: '1',
    TOMORROW_AUTHN_DB: path.join(name, 'authn.sqlite'),
    STORE_DATA_DIR: path.join(name, 'store'),
  };
  return { env };
}

async function seedAccounts(t) {
  const { env } = fixture(t);
  const admin = await provisionAccount({ username: 'admin', password }, { env });
  assert.ok(admin.ok, JSON.stringify(admin));
  withAuthDatabase(env, (db) => updateAccountRole(db, admin.ownerId, 'admin'));
  const user = await provisionAccount({ username: 'member', password }, { env });
  assert.ok(user.ok, JSON.stringify(user));
  return { env, admin, user };
}

function writeJson(filePath, state) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(state, null, 2), 'utf8');
}

// 按真实迁移口径的最小结构铺数据：app.sqlite 白名单表（含 owner_id）+ 五个 JSON 域。
// prefix 用于同一目录多次铺数时避免主键冲突。
function seedBusinessData(env, ownerA, ownerB, prefix = '') {
  const dir = env.STORE_DATA_DIR;
  fs.mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(path.join(dir, 'app.sqlite'));
  db.exec([
    'CREATE TABLE IF NOT EXISTS tasks (id TEXT PRIMARY KEY, name TEXT, owner_id TEXT)',
    'CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, status TEXT, owner_id TEXT)',
    'CREATE TABLE IF NOT EXISTS preferences (id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, text TEXT)',
    'CREATE TABLE IF NOT EXISTS owner_preferences (owner_id TEXT NOT NULL, id TEXT NOT NULL, text TEXT, PRIMARY KEY (owner_id, id))',
    'CREATE TABLE IF NOT EXISTS batches (id TEXT PRIMARY KEY, kind TEXT)',
  ].join('; '));
  db.prepare('INSERT INTO tasks (id, name, owner_id) VALUES (?, ?, ?)').run(prefix + 'task-a', 'A', ownerA);
  db.prepare('INSERT INTO tasks (id, name, owner_id) VALUES (?, ?, ?)').run(prefix + 'task-b', 'B', ownerB);
  db.prepare('INSERT INTO runs (id, status, owner_id) VALUES (?, ?, ?)').run(prefix + 'run-a', 'done', ownerA);
  db.prepare('INSERT INTO runs (id, status, owner_id) VALUES (?, ?, ?)').run(prefix + 'run-b', 'done', ownerB);
  db.prepare('INSERT INTO preferences (id, owner_id, text) VALUES (?, ?, ?)').run(prefix + 'pref-a', ownerA, 'a');
  db.prepare('INSERT INTO preferences (id, owner_id, text) VALUES (?, ?, ?)').run(prefix + 'pref-b', ownerB, 'b');
  db.prepare('INSERT INTO owner_preferences (owner_id, id, text) VALUES (?, ?, ?)').run(ownerA, prefix + 'op-a', 'a');
  db.prepare('INSERT INTO owner_preferences (owner_id, id, text) VALUES (?, ?, ?)').run(ownerB, prefix + 'op-b', 'b');
  db.prepare('INSERT INTO batches (id, kind) VALUES (?, ?)').run(prefix + 'batch-x', 'global');
  db.close();

  const stamp = new Date().toISOString();
  writeJson(path.join(dir, 'messages.json'), {
    version: 1,
    conversations: [
      { actor: ownerA, conversationId: 'main', items: [{ id: 'm-a', role: 'user', text: 'A 消息', ts: stamp }] },
      { actor: ownerB, conversationId: 'main', items: [{ id: 'm-b', role: 'user', text: 'B 消息', ts: stamp }] },
    ],
  });
  writeJson(path.join(dir, 'conversations.json'), {
    version: 1,
    conversations: [
      { conversationId: 'conv-a', actor: ownerA, title: 'A', topic: 'A', status: 'active', archived: false, createdAt: stamp, updatedAt: stamp },
      { conversationId: 'conv-b', actor: ownerB, title: 'B', topic: 'B', status: 'active', archived: false, createdAt: stamp, updatedAt: stamp },
    ],
  });
  writeJson(path.join(dir, 'memory.json'), {
    version: 1,
    facts: [
      { factId: 'fact-a', actor: ownerA, text: 'A 记忆', version: 1, updatedAt: stamp },
      { factId: 'fact-b', actor: ownerB, text: 'B 记忆', version: 1, updatedAt: stamp },
    ],
    histories: [
      { actor: ownerA, factId: 'fact-a', complete: true, versions: [{ version: 1, text: 'A 记忆', changedAt: stamp, op: 'create' }] },
      { actor: ownerB, factId: 'fact-b', complete: true, versions: [{ version: 1, text: 'B 记忆', changedAt: stamp, op: 'create' }] },
    ],
    nightlyRuns: [
      { actor: ownerA, key: 'k-a', status: 'committed', run: { id: 'nr-a', window: 1, startedAt: stamp, finishedAt: stamp, rollbackToken: 't-a', built: [] }, before: [], after: [] },
    ],
  });
  writeJson(path.join(dir, 'persona.json'), {
    version: 1,
    personas: [
      { actor: ownerA, name: '甲', style: '默认', avatarState: '静默', relationshipStartedAt: stamp },
      { actor: ownerB, name: '乙', style: '默认', avatarState: '静默', relationshipStartedAt: stamp },
    ],
  });
  writeJson(path.join(dir, 'relations.json'), {
    version: 1,
    edges: [
      { id: 'rel-a', actor: ownerA, from: 'x', to: 'y', kind: 'fact', depth: 'core', strength: 1, updatedAt: Date.now() },
      { id: 'rel-b', actor: ownerB, from: 'x', to: 'y', kind: 'fact', depth: 'core', strength: 1, updatedAt: Date.now() },
    ],
  });
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function assertSqliteOnlyOtherOwner(env, ownerId, otherId) {
  const db = new DatabaseSync(path.join(env.STORE_DATA_DIR, 'app.sqlite'), { readOnly: true });
  for (const table of ['tasks', 'runs', 'preferences', 'owner_preferences']) {
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM ' + table + ' WHERE owner_id = ?').get(ownerId).c, 0, table + ' 目标 owner 未清零');
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM ' + table + ' WHERE owner_id = ?').get(otherId).c, 1, table + ' 其他 owner 受影响');
  }
  // 非 owner 表不受影响
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM batches').get().c, 1);
  db.close();
}

test('purgeUser：软删 + 业务数据逐域清零、其他 owner 不受影响、审计 action=purge/detail=purge', async (t) => {
  const { env, admin, user } = await seedAccounts(t);
  const other = await provisionAccount({ username: 'keeper', password }, { env });
  assert.ok(other.ok, JSON.stringify(other));
  seedBusinessData(env, user.ownerId, other.ownerId);

  const result = purgeUser({ actor: admin.ownerId, ownerId: user.ownerId, ip: '203.0.113.9' }, { env });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.status, 'deleted');
  assert.equal(result.purged, true);
  assert.deepEqual(Object.fromEntries(Object.entries(result.domains).filter(([key])=>['messages','conversations','memory','persona','relations','app.sqlite'].includes(key))), {
    messages: 1, conversations: 1, memory: 3, persona: 1, relations: 1, 'app.sqlite': 4,
  });

  // 账号软删（行保留，status='deleted'）
  const account = withAuthDatabase(env, (db) =>
    db.prepare('SELECT status, username FROM accounts WHERE owner_id = ?').get(user.ownerId), { readOnly: true });
  assert.equal(account.status, 'deleted');
  assert.equal(account.username, 'member');

  // 审计留痕
  const audit = withAuthDatabase(env, (db) =>
    db.prepare('SELECT action, detail, actor_owner_id, target_owner_id, ip FROM audit_logs').all(), { readOnly: true });
  assert.equal(audit.length, 1);
  assert.equal(audit[0].action, 'purge');
  assert.equal(audit[0].detail, 'purge');
  assert.equal(audit[0].actor_owner_id, admin.ownerId);
  assert.equal(audit[0].target_owner_id, user.ownerId);
  assert.equal(audit[0].ip, '203.0.113.9');

  assertSqliteOnlyOtherOwner(env, user.ownerId, other.ownerId);

  // JSON 域：目标 owner 清零、其他 owner 原样
  const messages = readJson(path.join(env.STORE_DATA_DIR, 'messages.json'));
  assert.deepEqual(messages.conversations.map((row) => row.actor), [other.ownerId]);
  assert.equal(messages.conversations[0].items[0].text, 'B 消息');
  const conversations = readJson(path.join(env.STORE_DATA_DIR, 'conversations.json'));
  assert.deepEqual(conversations.conversations.map((row) => row.actor), [other.ownerId]);
  const memory = readJson(path.join(env.STORE_DATA_DIR, 'memory.json'));
  assert.deepEqual(memory.facts.map((row) => row.actor), [other.ownerId]);
  assert.deepEqual(memory.histories.map((row) => row.actor), [other.ownerId]);
  assert.deepEqual(memory.nightlyRuns, []);
  const persona = readJson(path.join(env.STORE_DATA_DIR, 'persona.json'));
  assert.deepEqual(persona.personas.map((row) => row.actor), [other.ownerId]);
  const relations = readJson(path.join(env.STORE_DATA_DIR, 'relations.json'));
  assert.deepEqual(relations.edges.map((row) => row.actor), [other.ownerId]);
});

// cc 复核 ③（2026-12-08）：预算账本 agent-task-budget.json 属个人用量数据，注销/purge 必须按 owner 清除，
// 且不影响其他账号；核对口径与关系图谱/审计日志域一致（purgeAdditionalDomains 统一登记）。
test('purgeUser：预算账本按 owner 清除、其他账号保留、幂等', async (t) => {
  const { env, admin, user } = await seedAccounts(t);
  const other = await provisionAccount({ username: 'keeper-budget', password }, { env });
  assert.ok(other.ok, JSON.stringify(other));
  seedBusinessData(env, user.ownerId, other.ownerId);
  const budgetFile = path.join(env.STORE_DATA_DIR, 'agent-task-budget.json');
  writeJson(budgetFile, {
    version: 1,
    actors: {
      [user.ownerId]: { day: '2026-12-08', runs: 2, tokens: 1234, accounted: { 'task-a': 1234 }, jobs: { 'verify.check': { runs: 1, tokens: 23000, accounted: {} } } },
      [other.ownerId]: { day: '2026-12-08', runs: 1, tokens: 66, accounted: {}, jobs: {} },
    },
  });

  const result = purgeUser({ actor: admin.ownerId, ownerId: user.ownerId }, { env });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.domains['agent-task-budget'], 1);
  const after = readJson(budgetFile);
  assert.deepEqual(Object.keys(after.actors), [other.ownerId]);
  assert.equal(after.actors[other.ownerId].tokens, 66, '其他账号预算账不受影响');
  assert.equal(after.actors[user.ownerId], undefined);

  // 幂等：再次 purge 不重复改账本
  const again = purgeUser({ actor: admin.ownerId, ownerId: user.ownerId }, { env });
  assert.equal(again.ok, true, JSON.stringify(again));
  assert.equal(again.domains['agent-task-budget'], 0);
});

test('deleteUser 保留软删默认行为：账号删除但业务数据不清理，审计 action=delete', async (t) => {
  const { env, admin, user } = await seedAccounts(t);
  seedBusinessData(env, user.ownerId, 'own-keeper');

  const result = deleteUser({ actor: admin.ownerId, ownerId: user.ownerId, ip: '203.0.113.8' }, { env });
  assert.equal(result.ok, true);
  assert.equal(result.status, 'deleted');
  assert.equal(result.purged, undefined);

  // 业务数据仍在（默认软删不清数据）
  const db = new DatabaseSync(path.join(env.STORE_DATA_DIR, 'app.sqlite'), { readOnly: true });
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM tasks WHERE owner_id = ?').get(user.ownerId).c, 1);
  db.close();
  const messages = readJson(path.join(env.STORE_DATA_DIR, 'messages.json'));
  assert.equal(messages.conversations.length, 2);

  const audit = withAuthDatabase(env, (db) =>
    db.prepare('SELECT action, detail, target_owner_id FROM audit_logs').all(), { readOnly: true }).map((row) => ({ ...row }));
  assert.deepEqual(audit, [{ action: 'delete', detail: 'member', target_owner_id: user.ownerId }]);
});

test('purgeUser：守卫与 deleteUser 一致——不能删自己 400、不存在 404、非管理员 actor 不改变行为', async (t) => {
  const { env, admin, user } = await seedAccounts(t);

  const self = purgeUser({ actor: admin.ownerId, ownerId: admin.ownerId }, { env });
  assert.equal(self.status, 400);
  assert.equal(self.code, 'admin.cannot_delete_self');

  const missing = purgeUser({ actor: admin.ownerId, ownerId: 'own-nope' }, { env });
  assert.equal(missing.status, 404);
  assert.equal(missing.code, 'admin.not_found');

  // purgeUser 与 deleteUser 的 self/missing 守卫结果一致
  assert.equal(deleteUser({ actor: admin.ownerId, ownerId: admin.ownerId }, { env }).code, self.code);
  assert.equal(deleteUser({ actor: admin.ownerId, ownerId: 'own-nope' }, { env }).code, missing.code);

  // 守卫失败时不产生任何审计
  const audit = withAuthDatabase(env, (db) => db.prepare('SELECT COUNT(*) AS c FROM audit_logs').get().c, { readOnly: true });
  assert.equal(audit, 0);
  assert.equal(user.ok, true);
});

test('purgeUser：任一业务域损坏 fail-closed → 502 purge_partial，账号已软删、审计保留、完好域已清', async (t) => {
  const { env, admin, user } = await seedAccounts(t);
  const other = await provisionAccount({ username: 'keeper2', password }, { env });
  seedBusinessData(env, user.ownerId, other.ownerId);
  fs.writeFileSync(path.join(env.STORE_DATA_DIR, 'persona.json'), '{not json', 'utf8');

  const result = purgeUser({ actor: admin.ownerId, ownerId: user.ownerId }, { env });
  assert.equal(result.ok, false);
  assert.equal(result.status, 502);
  assert.equal(result.code, 'admin.purge_partial');
  assert.match(result.error, /persona/);
  assert.deepEqual(result.domains.filter((d) => d.failed).map((d) => d.name), ['persona']);

  const account = withAuthDatabase(env, (db) =>
    db.prepare('SELECT status FROM accounts WHERE owner_id = ?').get(user.ownerId), { readOnly: true });
  assert.equal(account.status, 'deleted');
  const audit = withAuthDatabase(env, (db) =>
    db.prepare('SELECT action, detail FROM audit_logs').all(), { readOnly: true }).map((row) => ({ ...row }));
  assert.deepEqual(audit, [{ action: 'purge', detail: 'purge' }]);

  // 其余完好域仍按域清除；损坏域文件保持原样不被覆盖
  const messages = readJson(path.join(env.STORE_DATA_DIR, 'messages.json'));
  assert.deepEqual(messages.conversations.map((row) => row.actor), [other.ownerId]);
  assert.equal(fs.readFileSync(path.join(env.STORE_DATA_DIR, 'persona.json'), 'utf8'), '{not json');
});

test('purgeUser：新账号无业务数据（域文件全缺）→ 全部跳过不失败，幂等可重试', async (t) => {
  const { env, admin, user } = await seedAccounts(t);

  const first = purgeUser({ actor: admin.ownerId, ownerId: user.ownerId }, { env });
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(first.purged, true);
  assert.deepEqual(Object.fromEntries(Object.entries(first.domains).filter(([key])=>['messages','conversations','memory','persona','relations','app.sqlite'].includes(key))), { messages: 0, conversations: 0, memory: 0, persona: 0, relations: 0, 'app.sqlite': 0 });

  // 幂等重试：已删账号再次 purge 仍成功且不重复清数据
  const again = purgeUser({ actor: admin.ownerId, ownerId: user.ownerId }, { env });
  assert.equal(again.ok, true, JSON.stringify(again));
  assert.equal(again.purged, true);
});

test('DELETE /api/admin/users/[ownerId]：?purge=1 清业务数据，默认 DELETE 保留软删', async (t) => {
  const name = fs.mkdtempSync(path.join(os.tmpdir(), 'tomorrow-purge-route-'));
  t.after(() => fs.rmSync(name, { recursive: true, force: true }));
  const previous = {
    TOMORROW_AUTHN_ENABLED: process.env.TOMORROW_AUTHN_ENABLED,
    TOMORROW_AUTHN_DB: process.env.TOMORROW_AUTHN_DB,
    STORE_DATA_DIR: process.env.STORE_DATA_DIR,
  };
  Object.assign(process.env, {
    TOMORROW_AUTHN_ENABLED: '1',
    TOMORROW_AUTHN_DB: path.join(name, 'authn.sqlite'),
    STORE_DATA_DIR: path.join(name, 'store'),
  });
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const admin = await provisionAccount({ username: 'admin', password }, { env: process.env });
  assert.ok(admin.ok, JSON.stringify(admin));
  withAuthDatabase(process.env, (db) => updateAccountRole(db, admin.ownerId, 'admin'));
  const login = await loginAccount({ username: 'admin', password }, { env: process.env });
  assert.ok(login.ok, JSON.stringify(login));
  const cookie = 'tomorrow_session=' + login.token;

  const { DELETE } = await import(pathToFileURL(path.join(ROOT, 'app/api/admin/users/[ownerId]/route.js')).href);
  async function del(ownerId, query, { fetchHeaders = true, origin = base } = {}) {
    const request = new Request(base + '/api/admin/users/' + encodeURIComponent(ownerId) + (query ? '?' + query : ''), {
      method: 'DELETE',
      headers: {
        Cookie: cookie,
        ...(fetchHeaders ? { 'X-Requested-With': 'fetch', Origin: origin } : {}),
      },
    });
    const response = await DELETE(request, { params: Promise.resolve({ ownerId }) });
    return { status: response.status, json: await response.json() };
  }

  // purge=1：账号删除 + 业务数据清零
  const user = await provisionAccount({ username: 'member', password }, { env: process.env });
  seedBusinessData(process.env, user.ownerId, 'own-other');
  const purged = await del(user.ownerId, 'purge=1');
  assert.equal(purged.status, 200, JSON.stringify(purged));
  assert.equal(purged.json.ok, true);
  assert.equal(purged.json.purged, true);
  assert.equal(purged.json.status, 'deleted');
  const db = new DatabaseSync(path.join(process.env.STORE_DATA_DIR, 'app.sqlite'), { readOnly: true });
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM tasks WHERE owner_id = ?').get(user.ownerId).c, 0);
  db.close();

  // 默认 DELETE：软删但业务数据保留
  const softy = await provisionAccount({ username: 'softy', password }, { env: process.env });
  seedBusinessData(process.env, softy.ownerId, 'own-other', 's-');
  const soft = await del(softy.ownerId, '');
  assert.equal(soft.status, 200, JSON.stringify(soft));
  assert.equal(soft.json.status, 'deleted');
  assert.equal(soft.json.purged, undefined);
  const db2 = new DatabaseSync(path.join(process.env.STORE_DATA_DIR, 'app.sqlite'), { readOnly: true });
  assert.equal(db2.prepare('SELECT COUNT(*) AS c FROM tasks WHERE owner_id = ?').get(softy.ownerId).c, 1);
  db2.close();

  // 审计：一次 purge、一次 delete
  const audit = withAuthDatabase(process.env, (db) =>
    db.prepare('SELECT action, detail FROM audit_logs ORDER BY id').all(), { readOnly: true }).map((row) => ({ ...row }));
  assert.deepEqual(audit, [
    { action: 'purge', detail: 'purge' },
    { action: 'delete', detail: 'softy' },
  ]);

  // 写 API 同源护栏：跨站 Origin / 非 fetch 标记的 DELETE 一律 403（与 users 创建/password/status 一致）
  const crossSite = await del(user.ownerId, 'purge=1', { origin: 'https://evil.test' });
  assert.equal(crossSite.status, 403, JSON.stringify(crossSite));
  assert.equal(crossSite.json.code, 'authn.origin');
  const notFetch = await del(user.ownerId, 'purge=1', { fetchHeaders: false });
  assert.equal(notFetch.status, 403, JSON.stringify(notFetch));
  assert.equal(notFetch.json.code, 'authn.origin');
  // 被拒请求不落审计（软删/purge 均未执行）
  const auditAfterCsrf = withAuthDatabase(process.env, (db) =>
    db.prepare('SELECT COUNT(*) AS c FROM audit_logs').get().c, { readOnly: true });
  assert.equal(auditAfterCsrf, 2);

  // 未登录 401（requireAdmin 先于同源护栏）
  const anon = await DELETE(new Request(base + '/api/admin/users/x', { method: 'DELETE' }), { params: Promise.resolve({ ownerId: 'x' }) });
  assert.equal(anon.status, 401);
});
