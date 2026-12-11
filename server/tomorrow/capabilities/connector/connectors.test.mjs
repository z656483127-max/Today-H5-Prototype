// G2 能力层 · 连接器框架全链路验收（2026-12-11，DSH）
// 契约（任务卡 G2-①）：
//   登记（名称/作用域/授权类型）→ 授权状态机（未连/已连/过期/撤销）→ 令牌存取（密钥存储，不落明文）
//   → 撤销后清理 → 连接器动作自动登记进 runtime/catalog.js（带 risk/idempotent）。
//   先只接 0 家外部，用「本地日历」样例跑通：连接 → 调用 → 撤销 → 调用被拒。
// 开关 TOMORROW_CONNECTORS_V1 默认关：关时 connect/call/revoke 全部显式 connectors.disabled、不写库；
// 打开但未配 CONNECTOR_TOKEN_SECRET → 显式 token_key_missing（绝不落明文）。
// 隔离：临时 STORE_DATA_DIR + SQLite（本文件内不读仓库 data/、不联网）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'g2-connectors-'));
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.TOMORROW_CALENDAR_PATH = path.join(dir, 'calendar.json');
process.env.CONNECTOR_TOKEN_SECRET = 'g2-connector-secret-' + 'x'.repeat(40);
fs.mkdirSync(path.join(dir, 'store'), { recursive: true });

const service = await import('./service.js');
const contract = await import('./contract.js');
const store = await import('../../../store/connectors.js');
const { buildCatalog } = await import('../../runtime/catalog.js');
const { ensureSqlite } = await import('../../../store/sqlite.js');

test.after(() => {
  try { globalThis.__todaySqlite?.close?.(); } catch { /* 已关闭 */ }
  delete globalThis.__todaySqlite;
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* Windows 文件仍被占用时留给系统临时目录 */ }
});

const ON = { ...process.env, TOMORROW_CONNECTORS_V1: '1' };
const OFF = { ...process.env, TOMORROW_CONNECTORS_V1: '0' };
const actorOf = (name) => 'g2-' + name + '-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6);
const T0 = 1_800_000_000_000;

function tokenRows(actor) {
  return ensureSqlite().prepare('SELECT owner_id, connector_id, envelope, created_at, expires_at FROM connector_tokens WHERE owner_id=?').all(actor);
}

// ==================================================================================
// 1) 默认关：每个入口都显式拒绝，且不写任何库
// ==================================================================================
test('开关关：connect / call / revoke / status 全部显式 connectors.disabled，库零写入', async () => {
  const actor = actorOf('off');
  const connected = await service.connect({ actor, connectorId: 'local_calendar', env: OFF, now: T0 });
  assert.equal(connected.ok, false);
  assert.equal(connected.code, 'connectors.disabled');
  assert.match(connected.message, /TOMORROW_CONNECTORS_V1/);

  const called = await service.callConnectorAction({ actor, action: 'local_calendar_list', env: OFF, now: T0 });
  assert.equal(called.ok, false);
  assert.equal(called.code, 'connectors.disabled');

  const revoked = await service.revoke({ actor, connectorId: 'local_calendar', env: OFF, now: T0 });
  assert.equal(revoked.ok, false);
  assert.equal(revoked.code, 'connectors.disabled');

  const status = await service.connectorStatus({ actor, connectorId: 'local_calendar', env: OFF, now: T0 });
  assert.equal(status.ok, false);
  assert.equal(status.code, 'connectors.disabled');

  const listed = await service.listConnectorStatuses({ actor, env: OFF, now: T0 });
  assert.equal(listed.ok, false);
  assert.equal(listed.code, 'connectors.disabled');

  assert.deepEqual(tokenRows(actor), [], '关着时不写令牌行');
  const accounts = ensureSqlite().prepare('SELECT * FROM connector_accounts WHERE owner_id=?').all(actor);
  assert.deepEqual(accounts, [], '关着时不写账号行');
});

// ==================================================================================
// 2) 样例连接器全链路：连接 → 调用 → 撤销 → 调用被拒
// ==================================================================================
test('全链路（本地日历）：连接 → 调用 add/list → 撤销 → 令牌被清 → 调用显式被拒', async () => {
  const actor = actorOf('chain');

  const connected = await service.connect({ actor, connectorId: 'local_calendar', env: ON, now: T0 });
  assert.equal(connected.ok, true, JSON.stringify(connected));
  assert.equal(connected.connector.state, 'connected');
  assert.equal(connected.connector.connected, true);
  assert.deepEqual(connected.connector.scopes, ['calendar:read', 'calendar:write'], '默认按声明作用域授权');
  assert.equal(connected.connector.authType, 'local');
  assert.deepEqual(connected.connector.actions.map((a) => a.name).sort(), ['local_calendar_add', 'local_calendar_list']);
  assert.equal(JSON.stringify(connected).includes('grant'), false, '连接结果不回传凭证');

  // 令牌只存密文信封：没有明文字段，解出来的凭证也不在信封里
  const rows = tokenRows(actor);
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].connector_id, 'local_calendar');
  assert.ok(rows[0].envelope.includes('"alg":"aes-256-gcm"'), '落库是 AES-256-GCM 信封');
  const columns = ensureSqlite().prepare("SELECT name FROM pragma_table_info('connector_tokens')").all().map((r) => r.name).sort();
  assert.deepEqual(columns, ['connector_id', 'created_at', 'envelope', 'expires_at', 'owner_id'], '令牌表只有密文信封列，没有明文列');
  const decrypted = store.readConnectorToken({ actor, connectorId: 'local_calendar', env: ON });
  assert.equal(decrypted.ok, true);
  assert.ok(decrypted.token.length >= 32, '授权凭证随机且足够长');
  assert.equal(rows[0].envelope.includes(decrypted.token), false, '信封里不得出现明文凭证');

  // 调用：add 写一条，list 读回来
  const added = await service.callConnectorAction({
    actor, action: 'local_calendar_add', env: ON, now: T0 + 1000,
    args: { title: 'G2 验收会', startAt: '2026-12-12T10:00:00.000Z' },
  });
  assert.equal(added.ok, true, JSON.stringify(added));
  assert.equal(added.created, true);
  assert.equal(added.entry.title, 'G2 验收会');
  assert.equal(added.connector.state, 'connected');

  const listed = await service.callConnectorAction({ actor, action: 'local_calendar_list', env: ON, now: T0 + 2000, args: { limit: 10 } });
  assert.equal(listed.ok, true, JSON.stringify(listed));
  assert.equal(listed.count, 1);
  assert.equal(listed.items[0].title, 'G2 验收会');

  // 撤销：状态转 revoked + 令牌被清 + 留痕
  const revoked = await service.revoke({ actor, connectorId: 'local_calendar', env: ON, now: T0 + 3000 });
  assert.equal(revoked.ok, true, JSON.stringify(revoked));
  assert.equal(revoked.changed, true);
  assert.equal(revoked.connector.state, 'revoked');
  assert.deepEqual(tokenRows(actor), [], '撤销后清理令牌');
  assert.equal(store.readConnectorToken({ actor, connectorId: 'local_calendar', env: ON }).code, 'connector.token_missing');

  // 撤销后调用显式被拒（不是空成功、不是 internals）
  const denied = await service.callConnectorAction({ actor, action: 'local_calendar_list', env: ON, now: T0 + 4000 });
  assert.equal(denied.ok, false);
  assert.equal(denied.code, 'connector.revoked');
  assert.match(denied.message, /撤销/);

  // 留痕：connect → revoke
  const audit = await service.connectorAudit({ actor, connectorId: 'local_calendar', env: ON });
  assert.equal(audit.ok, true);
  assert.deepEqual(audit.events.map((e) => e.event).sort(), ['connect', 'revoke']);
});

// ==================================================================================
// 3) 授权状态机：未连 / 过期
// ==================================================================================
test('状态机：未连调用显式 not_connected；过期后调用 expired 且令牌清理、留痕 expire', async () => {
  const actor = actorOf('expire');
  assert.equal((await service.callConnectorAction({ actor, action: 'local_calendar_list', env: ON, now: T0 })).code, 'connector.not_connected');

  const connected = await service.connect({ actor, connectorId: 'local_calendar', env: ON, now: T0, ttlMs: 60_000 });
  assert.equal(connected.ok, true);

  // 未过期：可调用
  const fresh = await service.callConnectorAction({ actor, action: 'local_calendar_list', env: ON, now: T0 + 30_000 });
  assert.equal(fresh.ok, true);

  // 只读状态：按有效期算 expired，但不改库（连接中）
  const readOnly = await service.connectorStatus({ actor, connectorId: 'local_calendar', env: ON, now: T0 + 61_000 });
  assert.equal(readOnly.connector.state, 'expired');
  assert.equal(tokenRows(actor).length, 1, '只读状态查询不写库');

  // 真正调用：惰性过期落库 + 清令牌 + 拒绝
  const expired = await service.callConnectorAction({ actor, action: 'local_calendar_list', env: ON, now: T0 + 61_000 });
  assert.equal(expired.ok, false);
  assert.equal(expired.code, 'connector.expired');
  assert.deepEqual(tokenRows(actor), [], '过期后令牌清理');
  const row = ensureSqlite().prepare('SELECT state FROM connector_accounts WHERE owner_id=?').get(actor);
  assert.equal(row.state, 'expired');
  const audit = await service.connectorAudit({ actor, connectorId: 'local_calendar', env: ON });
  assert.deepEqual(audit.events.map((e) => e.event).sort(), ['connect', 'expire'], '过期进留痕');

  // 过期后可重连（状态机 connected）
  const reconnected = await service.connect({ actor, connectorId: 'local_calendar', env: ON, now: T0 + 62_000 });
  assert.equal(reconnected.ok, true);
  assert.equal(reconnected.connector.state, 'connected');
});

// ==================================================================================
// 4) 作用域 / 令牌密钥 / 执行器显式失败
// ==================================================================================
test('作用域：只授 read 时写动作显式 scope_denied；越界作用域 connect 直接拒绝', async () => {
  const actor = actorOf('scope');
  const bad = await service.connect({ actor, connectorId: 'local_calendar', env: ON, now: T0, scopes: ['calendar:write', 'gmail:read'] });
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 'connector.invalid_scope');

  const readOnly = await service.connect({ actor, connectorId: 'local_calendar', env: ON, now: T0, scopes: ['calendar:read'] });
  assert.equal(readOnly.ok, true);
  const list = await service.callConnectorAction({ actor, action: 'local_calendar_list', env: ON, now: T0 + 1000 });
  assert.equal(list.ok, true);
  const add = await service.callConnectorAction({ actor, action: 'local_calendar_add', env: ON, now: T0 + 1000, args: { title: 'x', startAt: '2026-12-12T10:00:00.000Z' } });
  assert.equal(add.ok, false);
  assert.equal(add.code, 'connector.scope_denied');
});

test('令牌密钥缺失：开关打开但未配 CONNECTOR_TOKEN_SECRET → 显式 token_key_missing 且不建账号、不落明文', async () => {
  const actor = actorOf('nokey');
  const env = { ...ON, CONNECTOR_TOKEN_SECRET: '' };
  const result = await service.connect({ actor, connectorId: 'local_calendar', env, now: T0 });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'connector.token_key_missing');
  assert.deepEqual(tokenRows(actor), []);
  assert.equal(store.readConnectorAccount({ actor, connectorId: 'local_calendar' }).account, null, '密钥缺失时不写账号行');
});

test('未知连接器/动作显式 unknown；未登记执行器显式 unwired', async () => {
  const actor = actorOf('unknown');
  assert.equal((await service.connect({ actor, connectorId: 'nope', env: ON, now: T0 })).code, 'connector.unknown');
  assert.equal((await service.callConnectorAction({ actor, action: 'nope_action', env: ON, now: T0 })).code, 'connector.unknown_action');

  contract.registerConnector({
    id: 'pending_connector', name: '待接连接器', authType: 'local', scope: ['calendar:read'], description: '测试用未接执行器',
    actions: [{ name: 'pending_ping', description: 'ping', risk: 'read', idempotent: true, scope: 'calendar:read', timeoutMs: 1000, executor: 'pending.ping', schema: { type: 'object', properties: {}, additionalProperties: false } }],
  });
  try {
    assert.equal((await service.connect({ actor, connectorId: 'pending_connector', env: ON, now: T0 })).ok, true);
    const run = await service.callConnectorAction({ actor, action: 'pending_ping', env: ON, now: T0 + 1000 });
    assert.equal(run.ok, false);
    assert.equal(run.code, 'connector.unwired');
  } finally {
    contract.resetRegisteredConnectors();
  }
});

// ==================================================================================
// 5) 登记校验 + 注销清理
// ==================================================================================
test('登记校验：非法 scope / risk / idempotent / 重复动作名一律显式 TypeError；注销清三张表', async () => {
  const base = {
    id: 'bad_connector', name: '坏连接器', authType: 'local', scope: ['calendar:read'], description: 'x',
    actions: [{ name: 'bad_ping', description: 'x', risk: 'read', idempotent: true, scope: 'calendar:read', timeoutMs: 1000, executor: 'bad.ping', schema: { type: 'object', properties: {} } }],
  };
  assert.doesNotThrow(() => contract.validateConnectorDefinition(base));
  assert.throws(() => contract.registerConnector({ ...base, scope: ['nope:read'] }), TypeError);
  assert.throws(() => contract.registerConnector({ ...base, actions: [{ ...base.actions[0], risk: 'whatever' }] }), TypeError);
  assert.throws(() => contract.registerConnector({ ...base, actions: [{ ...base.actions[0], idempotent: 'yes' }] }), TypeError);
  assert.throws(() => contract.registerConnector({ ...base, actions: [{ ...base.actions[0] }, { ...base.actions[0] }] }), TypeError);
  assert.throws(() => contract.registerConnector({ ...base, id: 'local_calendar' }), TypeError, '内置样例 id 不可重登记');
  contract.resetRegisteredConnectors();

  const actor = actorOf('purge');
  assert.equal((await service.connect({ actor, connectorId: 'local_calendar', env: ON, now: T0 })).ok, true);
  const purged = store.purgeConnectorOwner({ actor });
  assert.equal(purged.ok, true);
  assert.equal(store.readConnectorAccount({ actor, connectorId: 'local_calendar' }).account, null);
  assert.deepEqual(tokenRows(actor), []);
  assert.equal((await service.connectorAudit({ actor, env: ON })).events.length, 0);
});

// ==================================================================================
// 6) 动作自动登记进 runtime/catalog.js（risk / idempotent）
// ==================================================================================
test('catalog 自动登记：连接器动作带 kind=connector 与 risk/idempotent；开关关不进模型工具列表', async () => {
  const reg = buildCatalog({});
  for (const [name, risk, idempotent] of [
    ['local_calendar_list', 'read', true],
    ['local_calendar_add', 'self_write', false],
  ]) {
    const cap = reg.get(name);
    assert.ok(cap, name + ' 必须自动登记进 catalog');
    assert.equal(cap.kind, 'connector');
    assert.equal(cap.risk, risk);
    assert.equal(cap.idempotent, idempotent);
    assert.equal(cap.flag, 'TOMORROW_CONNECTORS_V1');
    assert.deepEqual(cap.surfaces, ['chat']);
  }
  const off = reg.toolsFor('chat', { env: OFF }).map((t) => t.function.name);
  const on = reg.toolsFor('chat', { env: ON }).map((t) => t.function.name);
  assert.equal(off.includes('local_calendar_add'), false, '开关关：连接器动作不进模型工具列表');
  assert.ok(on.includes('local_calendar_add') && on.includes('local_calendar_list'), '开关开：动作可见');
});
