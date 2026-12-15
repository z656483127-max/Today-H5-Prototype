// server/tomorrow/adminConfig.test.mjs —— 管理台配置中心（B3A）验收：
// allowlist/边界/敏感掩码、set/reset/rollback、重启/新模块实例加载、CAS 冲突、非 allowlist、
// reason/value 校验、损坏/未知键/非法值容忍、审计写入与审计失败回滚、路由鉴权/同源/错误信封。
// 全部使用临时 STORE_DATA_DIR + 临时 authn DB，不写主数据；process.env 变更在 t.after 还原。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { loginAccount, provisionAccount } from './authn/index.js';
import { updateAccountRole, withAuthDatabase } from './authn/store.js';
import { ADMIN_TUNABLES, normalizeTunableValue } from './contracts/adminTunables.js';
import {
  adminOverridesPath, applyOverride, loadRuntimeOverrides, readRuntimeOverridesState, resetOverride,
} from './runtimeOverrides.js';
import { getAdminConfig, updateAdminConfig } from './application/adminConfig.js';
import { GET as getConfigRoute, POST as postConfigRoute } from '../../app/api/admin/config/route.js';

const base = 'https://tomorrow.test';
const password = 'admin-fixture-password';
const NOW = Date.parse('2026-12-15T10:00:00Z');
const NOW_ISO = new Date(NOW).toISOString();
const ALLOWLIST_ENV = ['TOMORROW_RELATION_EXTRACT', 'TOMORROW_PROACTIVE_SHADOW', 'TOMORROW_VERIFIER', 'TCK_DAILY_LIMIT', 'PUSH_JUDGE_DRYRUN', 'TOMORROW_HABITS'];
const WATCH_ENV = [
  ...ALLOWLIST_ENV, 'STORE_DATA_DIR', 'TOMORROW_AUTHN_ENABLED', 'TOMORROW_AUTHN_DB',
  'DEEPSEEK_API_KEY', 'BIND_HOST', 'TOMORROW_ADMIN_UNKNOWN_TEST',
];

// 临时目录 + 临时 authn DB + 注入 env（同步设置 process.env，t.after 完整还原）。
function fixture(t, { allowlist = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tomorrow-admin-config-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const saved = new Map();
  for (const key of WATCH_ENV) saved.set(key, Object.hasOwn(process.env, key) ? process.env[key] : undefined);
  t.after(() => {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  for (const key of WATCH_ENV) delete process.env[key];
  const env = {
    STORE_DATA_DIR: dir,
    TOMORROW_AUTHN_ENABLED: '1',
    TOMORROW_AUTHN_DB: path.join(dir, 'authn.sqlite'),
  };
  for (const [key, value] of Object.entries(allowlist)) {
    env[key] = value;
    process.env[key] = value;
  }
  Object.assign(process.env, {
    STORE_DATA_DIR: env.STORE_DATA_DIR,
    TOMORROW_AUTHN_ENABLED: env.TOMORROW_AUTHN_ENABLED,
    TOMORROW_AUTHN_DB: env.TOMORROW_AUTHN_DB,
  });
  return { dir, env, file: path.join(dir, 'admin-runtime-overrides.json') };
}

async function seedAccounts(env) {
  const admin = await provisionAccount({ username: 'root-admin', password }, { env });
  assert.ok(admin.ok, JSON.stringify(admin));
  withAuthDatabase(env, (db) => updateAccountRole(db, admin.ownerId, 'admin'));
  const member = await provisionAccount({ username: 'member', password }, { env });
  assert.ok(member.ok, JSON.stringify(member));
  return { admin, member };
}

async function loginCookie(env, username) {
  const result = await loginAccount({ username, password }, { env });
  assert.ok(result.ok, JSON.stringify(result));
  return 'tomorrow_session=' + result.token;
}

function readState(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function readAudit(env) {
  const db = new DatabaseSync(env.TOMORROW_AUTHN_DB, { readOnly: true });
  try {
    return db.prepare('SELECT at, actor_owner_id, action, target_owner_id, detail, ip FROM audit_logs ORDER BY id').all();
  } finally {
    db.close();
  }
}

function request(pathname, { cookie } = {}) {
  return new Request(base + pathname, { headers: cookie ? { Cookie: cookie } : {} });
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

// 一次合法 set 的简写（默认管理员 actor + 固定 now）。
function setConfig(key, value, expectedRevision, extra = {}) {
  return updateAdminConfig({
    actor: 'own-admin-fixture', actorName: 'root-admin', key, action: 'set', value,
    reason: '测试变更原因', expectedRevision, now: NOW, ...extra,
  });
}

function adminTrigger(env, sql) {
  const db = new DatabaseSync(env.TOMORROW_AUTHN_DB);
  try {
    db.exec(sql);
  } finally {
    db.close();
  }
}

// ---------------------------------------------------------------------------
// 1) allowlist 元数据 + 规范化校验
// ---------------------------------------------------------------------------
test('allowlist 元数据：6 个热改参数、bool/int 类型与边界（拒绝 NaN/小数/越界/非法开关）', () => {
  assert.deepEqual(ADMIN_TUNABLES.map((t) => t.key), ALLOWLIST_ENV);
  const byKey = new Map(ADMIN_TUNABLES.map((t) => [t.key, t]));
  // 关系抽取/主动影子/检查员代码与 env-registry 默认均为关；部署的 1 由 env 注入（source=env）。
  assert.deepEqual(ADMIN_TUNABLES.map((t) => t.default), ['0', '0', '0', '12', '1', '0']);
  assert.deepEqual(ADMIN_TUNABLES.map((t) => t.risk), ['低', '低', '低', '中', '高', '低']);
  assert.equal(byKey.get('TCK_DAILY_LIMIT').type, 'int');
  assert.equal(byKey.get('TCK_DAILY_LIMIT').min, 1);
  assert.equal(byKey.get('TCK_DAILY_LIMIT').max, 100);
  for (const tunable of ADMIN_TUNABLES) {
    assert.ok(typeof tunable.label === 'string' && tunable.label.length > 0, tunable.key + ' label');
    assert.ok(typeof tunable.description === 'string' && tunable.description.length > 0, tunable.key + ' description');
    if (tunable.type === 'bool') {
      assert.equal(tunable.min, undefined, tunable.key + ' bool 不应有 min');
      assert.deepEqual(normalizeTunableValue(tunable, '1'), { ok: true, value: '1' });
      assert.deepEqual(normalizeTunableValue(tunable, '0'), { ok: true, value: '0' });
      assert.deepEqual(normalizeTunableValue(tunable, true), { ok: true, value: '1' });
      assert.deepEqual(normalizeTunableValue(tunable, false), { ok: true, value: '0' });
      assert.deepEqual(normalizeTunableValue(tunable, 1), { ok: true, value: '1' });
      assert.deepEqual(normalizeTunableValue(tunable, ' 0 '), { ok: true, value: '0' });
      for (const bad of ['yes', '2', '', '  ', null, undefined, [], {}, 2, -1]) {
        assert.equal(normalizeTunableValue(tunable, bad).ok, false, tunable.key + ' 应拒绝 ' + JSON.stringify(bad));
      }
    }
  }
  const daily = byKey.get('TCK_DAILY_LIMIT');
  for (const [raw, expected] of [[1, '1'], [100, '100'], [12, '12'], ['12', '12'], [' 100 ', '100']]) {
    assert.deepEqual(normalizeTunableValue(daily, raw), { ok: true, value: expected });
  }
  for (const bad of [0, 101, -1, 1.5, NaN, Infinity, '12.5', 'abc', '', '  ', '1e2', true, null, undefined, []]) {
    assert.equal(normalizeTunableValue(daily, bad).ok, false, '应拒绝 ' + JSON.stringify(bad));
  }
});

// ---------------------------------------------------------------------------
// 2) GET 清单：合并、敏感掩码、editable/source
// ---------------------------------------------------------------------------
test('GET 清单：env-registry + runtime-switches 合并；敏感键只给 masked/configured、绝不返回值；allowlist/editable 标记', (t) => {
  const { env } = fixture(t, { allowlist: { TOMORROW_VERIFIER: '1' } });
  process.env.DEEPSEEK_API_KEY = 'sk-super-secret-value-123';
  const registry = JSON.parse(fs.readFileSync(new URL('../../docs/env-registry.json', import.meta.url), 'utf8'));
  const switches = JSON.parse(fs.readFileSync(new URL('../../scripts/ops/runtime-switches.json', import.meta.url), 'utf8'));
  const cfg = getAdminConfig({ now: NOW });

  assert.equal(cfg.ok, true);
  assert.equal(cfg.object, 'admin-config');
  assert.equal(cfg.revision, 0);
  assert.equal(cfg.updatedAt, null);
  assert.equal(cfg.generatedAt, NOW_ISO);
  assert.deepEqual(cfg.recentChanges, []);

  // 合并口径：registry 291 + runtime-switches 中未登记的键；allowlist 6 键全部在清单内且不重复。
  const expectedKeys = new Set([...registry.vars.map((v) => v.name), ...Object.keys(switches.switches)]);
  for (const tunable of ADMIN_TUNABLES) expectedKeys.add(tunable.key);
  assert.equal(cfg.items.length, expectedKeys.size);
  assert.equal(new Set(cfg.items.map((i) => i.key)).size, cfg.items.length, 'items 不应重复');
  assert.deepEqual(cfg.items.map((i) => i.key), [...expectedKeys].sort());
  assert.equal(cfg.allowlist.length, 6);
  assert.deepEqual(cfg.allowlist.map((a) => a.key), ALLOWLIST_ENV);

  // allowlist 元数据 + 当前 effective/source（页面可直接用）。
  const allowByKey = new Map(cfg.allowlist.map((a) => [a.key, a]));
  assert.deepEqual(allowByKey.get('TOMORROW_VERIFIER'), {
    key: 'TOMORROW_VERIFIER', label: '检查员抽查', type: 'bool', risk: '低', default: '0',
    description: ADMIN_TUNABLES.find((x) => x.key === 'TOMORROW_VERIFIER').description,
    effective: '1', source: 'env',
  });
  const daily = allowByKey.get('TCK_DAILY_LIMIT');
  assert.equal(daily.type, 'int');
  assert.equal(daily.min, 1);
  assert.equal(daily.max, 100);
  assert.equal(daily.default, '12');
  assert.equal(daily.effective, '12');
  assert.equal(daily.source, 'default');
  assert.equal('min' in allowByKey.get('TOMORROW_VERIFIER'), false, 'bool allowlist 条目不带 min');

  // editable 标记：只有 6 个 allowlist 可热改，其余只读且 restartRequired=true。
  const editableKeys = cfg.items.filter((i) => i.editable).map((i) => i.key);
  assert.deepEqual(editableKeys, [...ALLOWLIST_ENV].sort(), 'items 按 key 排序；editable 集合 = allowlist 6 键');
  for (const item of cfg.items) {
    assert.equal(typeof item.label, 'string');
    assert.equal(typeof item.description, 'string');
    assert.equal(typeof item.category, 'string');
    assert.ok(['bool', 'int', 'string'].includes(item.type), item.key + ' type');
    assert.ok(['override', 'env', 'default'].includes(item.source), item.key + ' source');
    assert.equal(item.restartRequired, !item.editable, item.key + ' restartRequired');
    assert.equal(typeof item.configured, 'boolean');
    assert.equal(typeof item.sensitive, 'boolean');
  }
  const verifier = cfg.items.find((i) => i.key === 'TOMORROW_VERIFIER');
  assert.equal(verifier.editable, true);
  assert.equal(verifier.sensitive, false);
  assert.equal(verifier.risk, '低');
  assert.equal(verifier.owner, 'cc');
  assert.equal(verifier.stage, 'beta');
  assert.equal(verifier.reviewBy, '2027-03-10');
  assert.equal(verifier.effective, '1');
  assert.equal(verifier.source, 'env');
  const authnFlag = cfg.items.find((i) => i.key === 'TOMORROW_AUTHN_ENABLED');
  assert.equal(authnFlag.editable, false);
  assert.equal(authnFlag.restartRequired, true);
  assert.equal(authnFlag.effective, '1');
  assert.equal(authnFlag.source, 'env');
  const bindHost = cfg.items.find((i) => i.key === 'BIND_HOST');
  assert.equal(bindHost.effective, null);
  assert.equal(bindHost.source, 'default');
  assert.equal(bindHost.configured, false);

  // 敏感键：只回 configured/掩码，默认值也不回。
  const secret = cfg.items.find((i) => i.key === 'DEEPSEEK_API_KEY');
  assert.equal(secret.sensitive, true);
  assert.equal(secret.effective, null);
  assert.equal(secret.default, null);
  assert.equal(secret.configured, true);
  assert.equal(secret.category, 'secret');
  const unsetSecret = cfg.items.find((i) => i.key === 'DASHSCOPE_API_KEY');
  assert.equal(unsetSecret.sensitive, true);
  assert.equal(unsetSecret.effective, null);
  assert.equal(unsetSecret.configured, false);
  // 其它 secret 类别也必须掩码（不论名字）。
  for (const name of ['GUARDIAN_TOKEN', 'P5_SESSION_SECRET', 'PUSH_VAPID_PRIVATE', 'TOMORROW_AUTHN_PROXY_KEY', 'LOOP_ALERT_WEBHOOK']) {
    const item = cfg.items.find((i) => i.key === name);
    assert.equal(item.sensitive, true, name);
    assert.equal(item.effective, null, name);
  }
  assert.equal(JSON.stringify(cfg).includes('sk-super-secret-value-123'), false, 'GET 响应绝不能包含密钥值');
  assert.equal(env.STORE_DATA_DIR.length > 0, true);
});

// ---------------------------------------------------------------------------
// 3) set：规范化 + 文件 + env + 审计 + GET/recentChanges
// ---------------------------------------------------------------------------
test('set：新 revision + 原子写文件 + 更新 env + 写审计；GET 显示 override 与倒序 recentChanges', async (t) => {
  const { env, file } = fixture(t, { allowlist: { TCK_DAILY_LIMIT: '12', TOMORROW_VERIFIER: '1' } });
  const { admin } = await seedAccounts(env);

  const setDaily = await setConfig('TCK_DAILY_LIMIT', 20, 0, {
    actor: admin.ownerId, ip: '203.0.113.9', reason: '  压测前临时提高上限  ',
  });
  assert.deepEqual(setDaily, {
    ok: true, object: 'admin-config-result', key: 'TCK_DAILY_LIMIT', effective: '20', source: 'override', revision: 1, changedAt: NOW_ISO,
  });
  assert.equal(process.env.TCK_DAILY_LIMIT, '20');
  assert.equal(process.env.TOMORROW_VERIFIER, '1', '未修改的 allowlist 键不应被动');
  assert.equal(adminOverridesPath(env), file);

  const state = readState(file);
  assert.equal(state.version, 1);
  assert.equal(state.revision, 1);
  assert.equal(state.updatedAt, NOW_ISO);
  assert.equal(state.updatedBy, admin.ownerId);
  assert.equal(state.baselines.TCK_DAILY_LIMIT, '12');
  assert.equal(state.baselines.TOMORROW_VERIFIER, '1');
  assert.equal(state.baselines.TOMORROW_RELATION_EXTRACT, null, '未设 env 的 allowlist 键基线为 null');
  assert.deepEqual(Object.keys(state.baselines).sort(), [...ALLOWLIST_ENV].sort());
  assert.deepEqual(state.values.TCK_DAILY_LIMIT, {
    value: '20', baseline: '12', updatedAt: NOW_ISO, updatedBy: admin.ownerId, reason: '压测前临时提高上限',
  });
  assert.equal(state.history.length, 1);
  assert.deepEqual(state.history[0], {
    revision: 1, key: 'TCK_DAILY_LIMIT', action: 'set', actor: admin.ownerId, actorName: 'root-admin',
    reason: '压测前临时提高上限', beforeValue: '12', beforeSource: 'env',
    afterValue: '20', afterSource: 'override', at: NOW_ISO,
  });

  const audit = readAudit(env);
  assert.equal(audit.length, 1);
  assert.equal(audit[0].action, 'admin.config.update');
  assert.equal(audit[0].actor_owner_id, admin.ownerId);
  assert.equal(audit[0].target_owner_id, null);
  assert.equal(audit[0].ip, '203.0.113.9');
  assert.equal(audit[0].at, NOW);
  const detail = JSON.parse(audit[0].detail);
  assert.equal(detail.key, 'TCK_DAILY_LIMIT');
  assert.equal(detail.op, 'set');
  assert.equal(detail.before, '12');
  assert.equal(detail.after, '20');
  assert.equal(detail.reason, '压测前临时提高上限');
  assert.equal(detail.revision, 1);

  // 再设一个 bool → revision 2；recentChanges 新→旧。
  const setVerifier = await setConfig('TOMORROW_VERIFIER', '0', 1);
  assert.deepEqual(setVerifier, {
    ok: true, object: 'admin-config-result', key: 'TOMORROW_VERIFIER', effective: '0', source: 'override', revision: 2, changedAt: NOW_ISO,
  });
  assert.equal(process.env.TOMORROW_VERIFIER, '0');
  const after = getAdminConfig({ now: NOW });
  assert.equal(after.revision, 2);
  assert.equal(after.updatedAt, NOW_ISO);
  assert.equal(after.allowlist.find((a) => a.key === 'TCK_DAILY_LIMIT').effective, '20');
  assert.equal(after.allowlist.find((a) => a.key === 'TCK_DAILY_LIMIT').source, 'override');
  assert.equal(after.items.find((i) => i.key === 'TOMORROW_VERIFIER').effective, '0');
  assert.equal(after.items.find((i) => i.key === 'TOMORROW_VERIFIER').source, 'override');
  assert.equal(after.recentChanges.length, 2);
  assert.deepEqual(after.recentChanges[0], {
    revision: 2, key: 'TOMORROW_VERIFIER', action: 'set', actor: 'own-admin-fixture', actorName: 'root-admin',
    reason: '测试变更原因', beforeValue: '1', afterValue: '0', at: NOW_ISO,
  });
  assert.equal(after.recentChanges[1].key, 'TCK_DAILY_LIMIT');
  assert.equal(after.recentChanges[1].beforeValue, '12');
  assert.equal(after.recentChanges[1].afterValue, '20');
  assert.equal(readAudit(env).length, 2);
});

// ---------------------------------------------------------------------------
// 4) reset：回到 env 基线 / 无基线回到默认值；无 override 400
// ---------------------------------------------------------------------------
test('reset：恢复 env 基线（baseline=null 时回落默认值并删 env 键）；无 override 时 400 admin.config_no_override', async (t) => {
  const { env, file } = fixture(t, { allowlist: { TCK_DAILY_LIMIT: '12', TOMORROW_HABITS: '1' } });
  const { admin } = await seedAccounts(env);

  assert.equal(setConfig('TCK_DAILY_LIMIT', 30, 0).ok, true);
  const reset = updateAdminConfig({
    actor: admin.ownerId, actorName: 'root-admin', key: 'TCK_DAILY_LIMIT', action: 'reset',
    reason: '恢复默认上限', expectedRevision: 1, now: NOW,
  });
  assert.deepEqual(reset, {
    ok: true, object: 'admin-config-result', key: 'TCK_DAILY_LIMIT', effective: '12', source: 'env', revision: 2, changedAt: NOW_ISO,
  });
  assert.equal(process.env.TCK_DAILY_LIMIT, '12');
  const state = readState(file);
  assert.equal(Object.hasOwn(state.values, 'TCK_DAILY_LIMIT'), false);
  assert.equal(state.baselines.TCK_DAILY_LIMIT, '12');
  assert.equal(state.history.length, 2);
  assert.equal(state.history[1].action, 'reset');
  assert.equal(state.history[1].beforeValue, '30');
  assert.equal(state.history[1].beforeSource, 'override');
  assert.equal(state.history[1].afterValue, '12');
  assert.equal(state.history[1].afterSource, 'env');
  const audit = readAudit(env);
  assert.equal(audit.length, 2);
  assert.equal(JSON.parse(audit[1].detail).op, 'reset');
  assert.equal(JSON.parse(audit[1].detail).after, '12');

  // 已无 override：再 reset → 400，不写审计、不改 revision。
  const again = updateAdminConfig({
    actor: admin.ownerId, actorName: 'root-admin', key: 'TCK_DAILY_LIMIT', action: 'reset',
    reason: '重复恢复', expectedRevision: 2, now: NOW,
  });
  assert.equal(again.ok, false);
  assert.equal(again.status, 400);
  assert.equal(again.code, 'admin.config_no_override');
  assert.equal(readState(file).revision, 2);
  assert.equal(readAudit(env).length, 2);

  // baseline=null（env 原本未设）：set 后 reset → 删 env 键并回落代码/registry 默认值 '0'。
  assert.equal(setConfig('TOMORROW_RELATION_EXTRACT', '0', 2).ok, true);
  assert.equal(process.env.TOMORROW_RELATION_EXTRACT, '0');
  assert.equal(readState(file).values.TOMORROW_RELATION_EXTRACT.baseline, null);
  const resetDefault = updateAdminConfig({
    actor: admin.ownerId, actorName: 'root-admin', key: 'TOMORROW_RELATION_EXTRACT', action: 'reset',
    reason: '回到代码默认值', expectedRevision: 3, now: NOW,
  });
  assert.deepEqual(resetDefault, {
    ok: true, object: 'admin-config-result', key: 'TOMORROW_RELATION_EXTRACT', effective: '0', source: 'default', revision: 4, changedAt: NOW_ISO,
  });
  assert.equal(Object.hasOwn(process.env, 'TOMORROW_RELATION_EXTRACT'), false, 'baseline=null 时应删除 env 键');
  const after = getAdminConfig({ now: NOW });
  const item = after.items.find((i) => i.key === 'TOMORROW_RELATION_EXTRACT');
  assert.equal(item.effective, '0');
  assert.equal(item.source, 'default');
  assert.equal(after.recentChanges[0].action, 'reset');
  assert.equal(after.recentChanges[0].beforeValue, '0');
  assert.equal(after.recentChanges[0].afterValue, '0');
  assert.equal(readState(file).history.at(-1).afterSource, 'default');
});

// ---------------------------------------------------------------------------
// 5) rollback：beforeSource=override → set 回上一档；env/default → reset 回基线
// ---------------------------------------------------------------------------
test('rollback：beforeSource=override 时 set 回上一档；env/default 时 reset 回基线；无 override/无历史 400', async (t) => {
  const { env, file } = fixture(t, { allowlist: { TCK_DAILY_LIMIT: '12', TOMORROW_VERIFIER: '1' } });
  const { admin } = await seedAccounts(env);
  const rollback = (key, expectedRevision) => updateAdminConfig({
    actor: admin.ownerId, actorName: 'root-admin', key, action: 'rollback', reason: '回滚上一次变更', expectedRevision, now: NOW,
  });

  // 连续两次 set：20（before env=12）→ 30（before override=20）。
  assert.equal(setConfig('TCK_DAILY_LIMIT', 20, 0).ok, true);
  assert.equal(setConfig('TCK_DAILY_LIMIT', 30, 1).ok, true);
  // rollback：#2 的 before 是 override=20 → set 回 20（仍是 override）。
  const roll1 = rollback('TCK_DAILY_LIMIT', 2);
  assert.deepEqual(roll1, {
    ok: true, object: 'admin-config-result', key: 'TCK_DAILY_LIMIT', effective: '20', source: 'override', revision: 3, changedAt: NOW_ISO,
  });
  assert.equal(process.env.TCK_DAILY_LIMIT, '20');
  assert.equal(readState(file).values.TCK_DAILY_LIMIT.value, '20');
  let state = readState(file);
  assert.equal(state.history.at(-1).action, 'rollback');
  assert.equal(state.history.at(-1).beforeValue, '30');
  assert.equal(state.history.at(-1).beforeSource, 'override');
  assert.equal(state.history.at(-1).afterValue, '20');
  assert.equal(state.history.at(-1).afterSource, 'override');
  let audit = readAudit(env);
  assert.equal(JSON.parse(audit.at(-1).detail).op, 'rollback');
  assert.equal(JSON.parse(audit.at(-1).detail).before, '30');
  assert.equal(JSON.parse(audit.at(-1).detail).after, '20');

  // 首次 set（beforeSource=env）后 rollback → reset 回 env 基线 1。
  assert.equal(setConfig('TOMORROW_VERIFIER', '0', 3).ok, true);
  const roll2 = rollback('TOMORROW_VERIFIER', 4);
  assert.deepEqual(roll2, {
    ok: true, object: 'admin-config-result', key: 'TOMORROW_VERIFIER', effective: '1', source: 'env', revision: 5, changedAt: NOW_ISO,
  });
  assert.equal(process.env.TOMORROW_VERIFIER, '1');
  state = readState(file);
  assert.equal(Object.hasOwn(state.values, 'TOMORROW_VERIFIER'), false);
  assert.equal(state.history.at(-1).action, 'rollback');
  assert.equal(state.history.at(-1).beforeSource, 'override');
  assert.equal(state.history.at(-1).afterValue, '1');
  assert.equal(state.history.at(-1).afterSource, 'env');

  // env 未设（beforeSource=default）后 rollback → reset 回默认值 0，并删 env 键。
  assert.equal(setConfig('TOMORROW_HABITS', '1', 5).ok, true);
  assert.equal(process.env.TOMORROW_HABITS, '1');
  const roll3 = rollback('TOMORROW_HABITS', 6);
  assert.deepEqual(roll3, {
    ok: true, object: 'admin-config-result', key: 'TOMORROW_HABITS', effective: '0', source: 'default', revision: 7, changedAt: NOW_ISO,
  });
  assert.equal(Object.hasOwn(process.env, 'TOMORROW_HABITS'), false);
  state = readState(file);
  assert.equal(state.history.at(-1).afterSource, 'default');
  assert.equal(state.history.at(-1).afterValue, '0');

  // 当前无 override：rollback → 400。
  const noOverride = rollback('TOMORROW_HABITS', 7);
  assert.equal(noOverride.ok, false);
  assert.equal(noOverride.status, 400);
  assert.equal(noOverride.code, 'admin.config_no_override');
  assert.equal(readAudit(env).length, 7);

  // 有 override 但无历史（例如手写状态文件）：rollback → 400 admin.config_no_history。
  fs.writeFileSync(file, JSON.stringify({
    version: 1, revision: 0, updatedAt: null, updatedBy: null,
    baselines: { TOMORROW_VERIFIER: '1' },
    values: { TOMORROW_VERIFIER: { value: '0', baseline: '1', updatedAt: null, updatedBy: null, reason: 'hand' } },
    history: [],
  }));
  process.env.TOMORROW_VERIFIER = '1';
  const noHistory = rollback('TOMORROW_VERIFIER', 0);
  assert.equal(noHistory.ok, false);
  assert.equal(noHistory.status, 400);
  assert.equal(noHistory.code, 'admin.config_no_history');
  assert.equal(process.env.TOMORROW_VERIFIER, '1');
  assert.equal(readAudit(env).length, 7);
});

// ---------------------------------------------------------------------------
// 6) revision 冲突
// ---------------------------------------------------------------------------
test('revision 冲突：旧 expectedRevision → 409 admin.config_conflict，文件/env/审计均不变；非法 expectedRevision → 400', async (t) => {
  const { env, file } = fixture(t, { allowlist: { TCK_DAILY_LIMIT: '12' } });
  const { admin } = await seedAccounts(env);
  assert.equal(setConfig('TCK_DAILY_LIMIT', 20, 0).ok, true);
  const rawBefore = fs.readFileSync(file, 'utf8');

  const stale = updateAdminConfig({
    actor: admin.ownerId, actorName: 'root-admin', key: 'TCK_DAILY_LIMIT', action: 'set', value: 30,
    reason: '基于旧版本的修改', expectedRevision: 0, now: NOW,
  });
  assert.equal(stale.ok, false);
  assert.equal(stale.status, 409);
  assert.equal(stale.code, 'admin.config_conflict');
  assert.match(stale.message, /刷新/);
  assert.equal(process.env.TCK_DAILY_LIMIT, '20');
  assert.equal(fs.readFileSync(file, 'utf8'), rawBefore, '冲突时配置文件不应变化');
  assert.equal(readAudit(env).length, 1);
  assert.equal(getAdminConfig({ now: NOW }).revision, 1);

  // 不存在的 revision 同样 409；缺失/非法的 expectedRevision 是 400（不能当成 0 放行）。
  for (const rev of [0, 99, 2]) {
    const r = updateAdminConfig({
      actor: admin.ownerId, actorName: 'root-admin', key: 'TCK_DAILY_LIMIT', action: 'set', value: 30,
      reason: '旧版本修改', expectedRevision: rev, now: NOW,
    });
    assert.equal(r.status, 409, 'expectedRevision=' + rev);
    assert.equal(r.code, 'admin.config_conflict');
  }
  for (const rev of [undefined, null, -1, 1.5, 'abc', '', true, NaN, Infinity]) {
    const r = updateAdminConfig({
      actor: admin.ownerId, actorName: 'root-admin', key: 'TCK_DAILY_LIMIT', action: 'set', value: 30,
      reason: '非法 revision', expectedRevision: rev, now: NOW,
    });
    assert.equal(r.status, 400, 'expectedRevision=' + String(rev));
    assert.equal(r.code, 'admin.config_invalid');
  }
  assert.equal(fs.readFileSync(file, 'utf8'), rawBefore);
  assert.equal(process.env.TCK_DAILY_LIMIT, '20');
  assert.equal(readAudit(env).length, 1);
});

// ---------------------------------------------------------------------------
// 7) 非 allowlist / 非法输入
// ---------------------------------------------------------------------------
test('非 allowlist 403 admin.config_not_editable；非法 action/reason/value 400 admin.config_invalid；全部无副作用', async (t) => {
  const { env, file } = fixture(t, { allowlist: { TCK_DAILY_LIMIT: '12' } });
  const { admin } = await seedAccounts(env);
  process.env.DEEPSEEK_API_KEY = 'sk-keep-untouched';
  const baseArgs = {
    actor: admin.ownerId, actorName: 'root-admin', reason: '尝试修改只读项', expectedRevision: 0, now: NOW,
  };

  // 非 allowlist：密钥、只读开关、未知键都 403；env/文件/审计不变。
  for (const key of ['DEEPSEEK_API_KEY', 'TOMORROW_AUTHN_ENABLED', 'NOT_A_REAL_KEY', 'TOMORROW_ADMIN_UNKNOWN_TEST']) {
    const r = updateAdminConfig({ ...baseArgs, key, action: 'set', value: '1' });
    assert.equal(r.ok, false, key);
    assert.equal(r.status, 403, key);
    assert.equal(r.code, 'admin.config_not_editable', key);
  }
  assert.equal(process.env.DEEPSEEK_API_KEY, 'sk-keep-untouched');
  assert.equal(process.env.TCK_DAILY_LIMIT, '12');
  assert.equal(fs.existsSync(file), false, '被拒绝的修改不应创建覆盖文件');
  assert.equal(readAudit(env).length, 0);

  // 非法 action。
  for (const action of ['toggle', 'SET', 'delete', 1]) {
    const r = updateAdminConfig({ ...baseArgs, key: 'TCK_DAILY_LIMIT', action, value: '20' });
    assert.equal(r.status, 400, 'action=' + String(action));
    assert.equal(r.code, 'admin.config_invalid');
  }
  // reason 必填（trim 后 2–200 字）。
  for (const reason of [undefined, null, '', '  ', 'x', ' a ', 123, 'a'.repeat(201)]) {
    const r = updateAdminConfig({ ...baseArgs, key: 'TCK_DAILY_LIMIT', action: 'set', value: '20', reason });
    assert.equal(r.status, 400, 'reason=' + JSON.stringify(reason));
    assert.equal(r.code, 'admin.config_invalid');
  }
  // 边界：恰好 200 字与前后空白应通过（此处只验证不被 reason 拒绝）。
  const twoHundred = updateAdminConfig({
    actor: admin.ownerId, actorName: 'root-admin', key: 'TCK_DAILY_LIMIT', action: 'set', value: '20',
    reason: ' ' + '好'.repeat(200) + ' ', expectedRevision: 0, now: NOW,
  });
  assert.equal(twoHundred.ok, true, JSON.stringify(twoHundred));
  assert.equal(readState(file).history[0].reason.length, 200);
  // 恢复到 0 状态继续验证非法 value（revision 已是 1，先把文件与 env 复位）。
  fs.rmSync(file, { force: true });
  process.env.TCK_DAILY_LIMIT = '12';

  // 非法 value：bool 只收 1/0（及等价 true/false/1/0）；int 拒绝 NaN/小数/越界/空串。
  for (const value of ['yes', '2', '', '  ', null, undefined, [], {}, 2]) {
    const r = updateAdminConfig({ ...baseArgs, key: 'TOMORROW_VERIFIER', action: 'set', value });
    assert.equal(r.status, 400, 'bool value=' + JSON.stringify(value));
    assert.equal(r.code, 'admin.config_invalid');
  }
  for (const value of [0, 101, -1, 1.5, NaN, Infinity, '12.5', '', 'abc', '1e2', true, null, undefined, []]) {
    const r = updateAdminConfig({ ...baseArgs, key: 'TCK_DAILY_LIMIT', action: 'set', value });
    assert.equal(r.status, 400, 'int value=' + JSON.stringify(value));
    assert.equal(r.code, 'admin.config_invalid');
  }
  assert.equal(fs.existsSync(file), false);
  assert.equal(process.env.TCK_DAILY_LIMIT, '12');
  assert.equal(process.env.TOMORROW_VERIFIER, undefined);
  assert.equal(readAudit(env).length, 1, '只有上面 200 字 reason 的成功变更写了审计');

  // 无 override 时 reset / rollback → 400。
  for (const action of ['reset', 'rollback']) {
    const r = updateAdminConfig({ ...baseArgs, key: 'TCK_DAILY_LIMIT', action, reason: '没有覆盖值' });
    assert.equal(r.status, 400, action);
    assert.equal(r.code, 'admin.config_no_override', action);
  }
});

// ---------------------------------------------------------------------------
// 8) 损坏文件 / 未知键 / 非法持久化值容忍
// ---------------------------------------------------------------------------
test('损坏/未知键/非法值容忍：load 不抛错、未知键永不应用、非法覆盖值丢弃、损坏文件备份后恢复', async (t) => {
  const { env, file } = fixture(t, { allowlist: { TOMORROW_VERIFIER: '1', TCK_DAILY_LIMIT: '12' } });
  const { admin } = await seedAccounts(env);
  process.env.TOMORROW_ADMIN_UNKNOWN_TEST = 'keep-me';

  // A) 损坏 JSON：load 不抛错，备份损坏文件并重建基线；GET 仍可用；之后可正常 set。
  fs.writeFileSync(file, '{ this is not json');
  const loaded = loadRuntimeOverrides({ now: NOW });
  assert.equal(loaded.ok, true);
  assert.equal(loaded.recovered, true);
  assert.ok(loaded.backupPath && fs.existsSync(loaded.backupPath), '损坏文件应先备份再重建');
  assert.equal(fs.readFileSync(loaded.backupPath, 'utf8'), '{ this is not json');
  assert.equal(loaded.revision, 0);
  assert.deepEqual(loaded.applied, []);
  assert.equal(process.env.TOMORROW_VERIFIER, '1');
  assert.equal(process.env.TCK_DAILY_LIMIT, '12');
  const recovered = readState(file);
  assert.equal(recovered.version, 1);
  assert.equal(recovered.revision, 0);
  assert.equal(recovered.baselines.TOMORROW_VERIFIER, '1');
  assert.equal(recovered.baselines.TCK_DAILY_LIMIT, '12');
  assert.equal(recovered.baselines.PUSH_JUDGE_DRYRUN, null);
  const getAfterCorrupt = getAdminConfig({ now: NOW });
  assert.equal(getAfterCorrupt.ok, true);
  assert.equal(getAfterCorrupt.revision, 0);
  assert.deepEqual(getAfterCorrupt.recentChanges, []);
  assert.equal(getAfterCorrupt.items.length > 290, true);
  assert.equal(setConfig('TCK_DAILY_LIMIT', 30, 0, { actor: admin.ownerId }).ok, true);
  assert.equal(readState(file).revision, 1);

  // B) 有效 JSON 但含未知键/非法值/未知历史：只应用合法 allowlist 覆盖，未知 env 不被触碰，文件被清洗。
  process.env.TOMORROW_VERIFIER = '1';
  process.env.TCK_DAILY_LIMIT = '12';
  fs.writeFileSync(file, JSON.stringify({
    version: 1,
    revision: 7,
    updatedAt: '2026-12-15T09:00:00.000Z',
    updatedBy: 'someone',
    baselines: { TOMORROW_VERIFIER: '1', TOMORROW_ADMIN_UNKNOWN_TEST: 'x', TOMORROW_HABITS: 42 },
    values: {
      TOMORROW_ADMIN_UNKNOWN_TEST: { value: '1', baseline: 'x', updatedAt: null, updatedBy: null, reason: 'unknown' },
      TOMORROW_HABITS: { value: 'maybe', baseline: null, updatedAt: null, updatedBy: null, reason: 'invalid value' },
      TOMORROW_VERIFIER: { value: '0', baseline: '1', updatedAt: '2026-12-15T09:00:00.000Z', updatedBy: 'someone', reason: 'old' },
      TCK_DAILY_LIMIT: { value: '999', baseline: '12', updatedAt: null, updatedBy: null, reason: 'out of range' },
    },
    history: [
      { revision: 6, key: 'TOMORROW_ADMIN_UNKNOWN_TEST', action: 'set', actor: 'x', actorName: 'X', reason: 'unknown', beforeValue: '0', beforeSource: 'env', afterValue: '1', afterSource: 'override', at: '2026-12-15T08:00:00.000Z' },
      { revision: 7, key: 'TOMORROW_VERIFIER', action: 'set', actor: 'someone', actorName: 'Someone', reason: 'old', beforeValue: '1', beforeSource: 'env', afterValue: '0', afterSource: 'override', at: '2026-12-15T09:00:00.000Z' },
    ],
  }));
  const loaded2 = loadRuntimeOverrides({ now: NOW });
  assert.equal(loaded2.ok, true);
  assert.equal(loaded2.recovered, false);
  assert.deepEqual(loaded2.applied, ['TOMORROW_VERIFIER']);
  assert.equal(loaded2.revision, 7);
  assert.equal(process.env.TOMORROW_VERIFIER, '0', '合法 override 应被应用');
  assert.equal(process.env.TCK_DAILY_LIMIT, '12', '越界持久化值不得应用');
  assert.equal(process.env.TOMORROW_HABITS, undefined, '非法 bool 值不得应用');
  assert.equal(process.env.TOMORROW_ADMIN_UNKNOWN_TEST, 'keep-me', '未知键 env 不得被改写');
  const sanitized = readState(file);
  assert.deepEqual(Object.keys(sanitized.values), ['TOMORROW_VERIFIER']);
  assert.equal(sanitized.values.TOMORROW_VERIFIER.value, '0');
  assert.equal(sanitized.values.TOMORROW_VERIFIER.baseline, '1');
  assert.equal(Object.hasOwn(sanitized.baselines, 'TOMORROW_ADMIN_UNKNOWN_TEST'), false);
  assert.equal(Object.hasOwn(sanitized.baselines, 'TOMORROW_HABITS'), true, '非法基线值丢弃后由 env 重新捕获（null）');
  assert.equal(sanitized.baselines.TOMORROW_HABITS, null);
  assert.equal(sanitized.history.length, 1);
  assert.equal(sanitized.history[0].key, 'TOMORROW_VERIFIER');
  const cfg = getAdminConfig({ now: NOW });
  assert.equal(cfg.revision, 7);
  assert.equal(cfg.recentChanges.length, 1);
  assert.equal(cfg.recentChanges[0].key, 'TOMORROW_VERIFIER');
  assert.equal(cfg.recentChanges[0].beforeValue, '1');
  assert.equal(cfg.recentChanges[0].afterValue, '0');
  assert.equal(cfg.items.find((i) => i.key === 'TOMORROW_VERIFIER').source, 'override');
  assert.equal(cfg.items.find((i) => i.key === 'TOMORROW_HABITS').effective, '0');
  assert.equal(cfg.items.find((i) => i.key === 'TOMORROW_HABITS').source, 'default');
  assert.equal(cfg.items.find((i) => i.key === 'TCK_DAILY_LIMIT').effective, '12');
  assert.equal(cfg.items.find((i) => i.key === 'TCK_DAILY_LIMIT').source, 'env', '越界 override 被丢弃后回到 env 原值 12');
  assert.equal(cfg.items.some((i) => i.key === 'TOMORROW_ADMIN_UNKNOWN_TEST'), false);

  // C) 不支持的版本：当损坏文件容错（备份 + 重建），不抛错、不应用。
  fs.writeFileSync(file, JSON.stringify({ version: 2, revision: 9, values: { TOMORROW_VERIFIER: { value: '0' } } }));
  const loaded3 = loadRuntimeOverrides({ now: NOW });
  assert.equal(loaded3.ok, true);
  assert.equal(loaded3.recovered, true);
  assert.equal(loaded3.revision, 0);
  assert.deepEqual(loaded3.applied, []);
  assert.equal(process.env.TOMORROW_ADMIN_UNKNOWN_TEST, 'keep-me');
});

// ---------------------------------------------------------------------------
// 9) 重启 / 新模块实例：load 捕获基线并应用持久化覆盖；清 env 后重新加载幂等且基线保留
// ---------------------------------------------------------------------------
test('重启/新模块加载：loadRuntimeOverrides 捕获 env 基线并应用持久化覆盖；清 env 后再 load 幂等且基线存文件', async (t) => {
  const { env, file } = fixture(t, { allowlist: { TCK_DAILY_LIMIT: '12', TOMORROW_VERIFIER: '1' } });
  const { admin } = await seedAccounts(env);

  // 首次 boot：无文件 → 创建基线（revision 0），不改变 env 原值。
  const booted = loadRuntimeOverrides({ now: NOW });
  assert.equal(booted.ok, true);
  assert.equal(booted.recovered, false);
  assert.deepEqual(booted.applied, []);
  assert.equal(booted.revision, 0);
  assert.equal(fs.existsSync(file), true, 'boot 应落盘基线');
  assert.equal(readState(file).baselines.TCK_DAILY_LIMIT, '12');
  assert.equal(readState(file).baselines.TOMORROW_VERIFIER, '1');
  assert.equal(readState(file).baselines.TOMORROW_HABITS, null);
  assert.equal(process.env.TCK_DAILY_LIMIT, '12');
  assert.equal(process.env.TOMORROW_VERIFIER, '1');

  // 两次修改（20 与 0）→ revision 2，写入文件与 env。
  assert.equal(setConfig('TCK_DAILY_LIMIT', 25, 0, { actor: admin.ownerId }).ok, true);
  assert.equal(setConfig('TOMORROW_VERIFIER', '0', 1, { actor: admin.ownerId }).ok, true);
  assert.equal(process.env.TCK_DAILY_LIMIT, '25');
  assert.equal(process.env.TOMORROW_VERIFIER, '0');
  const snapshot = readState(file);
  assert.equal(snapshot.revision, 2);
  assert.equal(snapshot.baselines.TCK_DAILY_LIMIT, '12');
  assert.equal(snapshot.baselines.TOMORROW_VERIFIER, '1');

  // 模拟重启/新模块实例：清掉 env 里的 override 值，用全新模块实例 loadRuntimeOverrides。
  delete process.env.TCK_DAILY_LIMIT;
  delete process.env.TOMORROW_VERIFIER;
  delete env.TCK_DAILY_LIMIT;
  delete env.TOMORROW_VERIFIER;
  const fresh = await import('./runtimeOverrides.js?fresh=' + Date.now());
  const reloaded = fresh.loadRuntimeOverrides({ now: NOW });
  assert.equal(reloaded.ok, true);
  assert.deepEqual(reloaded.applied, ['TOMORROW_VERIFIER', 'TCK_DAILY_LIMIT']);
  assert.equal(reloaded.revision, 2);
  assert.equal(process.env.TCK_DAILY_LIMIT, '25', '持久化 override 应重新应用到 env');
  assert.equal(process.env.TOMORROW_VERIFIER, '0');
  assert.equal(reloaded.baselines.TCK_DAILY_LIMIT, '12', '基线来自文件，不被 override 值覆盖');
  assert.equal(reloaded.baselines.TOMORROW_VERIFIER, '1');

  // 幂等：同一进程重复 load 不重写文件、不推进 revision、不覆盖基线。
  const rawAfterReload = fs.readFileSync(file, 'utf8');
  const reloadedAgain = fresh.loadRuntimeOverrides({ now: NOW });
  assert.equal(reloadedAgain.revision, 2);
  assert.equal(reloadedAgain.baselines.TCK_DAILY_LIMIT, '12');
  assert.equal(reloadedAgain.baselines.TOMORROW_VERIFIER, '1');
  assert.equal(fs.readFileSync(file, 'utf8'), rawAfterReload, '幂等 load 不应改变状态文件');

  // 原模块实例 reset：回到文件里保存的基线（12 / 1），证明跨实例共享同一份状态。
  const resetDaily = updateAdminConfig({
    actor: admin.ownerId, actorName: 'root-admin', key: 'TCK_DAILY_LIMIT', action: 'reset',
    reason: '重启后恢复基线', expectedRevision: 2, now: NOW,
  });
  assert.deepEqual(resetDaily, {
    ok: true, object: 'admin-config-result', key: 'TCK_DAILY_LIMIT', effective: '12', source: 'env', revision: 3, changedAt: NOW_ISO,
  });
  assert.equal(process.env.TCK_DAILY_LIMIT, '12');
  const resetVerifier = updateAdminConfig({
    actor: admin.ownerId, actorName: 'root-admin', key: 'TOMORROW_VERIFIER', action: 'reset',
    reason: '重启后恢复基线', expectedRevision: 3, now: NOW,
  });
  assert.deepEqual(resetVerifier, {
    ok: true, object: 'admin-config-result', key: 'TOMORROW_VERIFIER', effective: '1', source: 'env', revision: 4, changedAt: NOW_ISO,
  });
  assert.equal(process.env.TOMORROW_VERIFIER, '1');
  assert.equal(readState(file).revision, 4);
  assert.deepEqual(Object.keys(readState(file).values), []);
  assert.equal(readAudit(env).length, 4, '两次 set + 两次 reset 都有审计');

  // 部署基线上调（env 原值变化、当前无 override）：boot 重新捕获基线，避免未来 reset 回到过期值。
  process.env.TCK_DAILY_LIMIT = '15';
  const rebased = loadRuntimeOverrides({ now: NOW });
  assert.equal(rebased.revision, 4);
  assert.equal(rebased.baselines.TCK_DAILY_LIMIT, '15');
  assert.equal(readState(file).baselines.TCK_DAILY_LIMIT, '15');

  // 覆盖存在时部署基线再次变化：boot 仍按 env 原值刷新基线，override 继续生效；reset 回到新基线。
  assert.equal(setConfig('TCK_DAILY_LIMIT', 20, 4, { actor: admin.ownerId }).ok, true);
  assert.equal(readState(file).revision, 5);
  process.env.TCK_DAILY_LIMIT = '18';
  const rebasedWithOverride = loadRuntimeOverrides({ now: NOW });
  assert.equal(rebasedWithOverride.revision, 5);
  assert.equal(rebasedWithOverride.baselines.TCK_DAILY_LIMIT, '18');
  assert.equal(rebasedWithOverride.applied.includes('TCK_DAILY_LIMIT'), true);
  assert.equal(process.env.TCK_DAILY_LIMIT, '20', '基线刷新不改变 override 生效值');
  assert.equal(readState(file).values.TCK_DAILY_LIMIT.baseline, '18');
  const resetToNewBaseline = updateAdminConfig({
    actor: admin.ownerId, actorName: 'root-admin', key: 'TCK_DAILY_LIMIT', action: 'reset',
    reason: '回到新基线', expectedRevision: 5, now: NOW,
  });
  assert.equal(resetToNewBaseline.effective, '18');
  assert.equal(resetToNewBaseline.source, 'env');
  assert.equal(process.env.TCK_DAILY_LIMIT, '18');
  assert.equal(readAudit(env).length, 6);
});

// ---------------------------------------------------------------------------
// 10) 审计失败回滚（已有覆盖文件）
// ---------------------------------------------------------------------------
test('审计失败回滚：set/reset 写审计失败 → 503 admin.config_audit_failed，文件/env/revision 原样恢复，修复后重试成功', async (t) => {
  const { env, file } = fixture(t, { allowlist: { TCK_DAILY_LIMIT: '12', TOMORROW_VERIFIER: '1' } });
  const { admin } = await seedAccounts(env);
  assert.equal(setConfig('TCK_DAILY_LIMIT', 20, 0, { actor: admin.ownerId }).ok, true);
  const rawBefore = fs.readFileSync(file, 'utf8');
  assert.equal(readAudit(env).length, 1);

  // 让 audit_logs 插入失败（模拟 authn 存储故障）。
  adminTrigger(env, "CREATE TRIGGER fail_admin_config_audit BEFORE INSERT ON audit_logs WHEN NEW.action = 'admin.config.update' BEGIN SELECT RAISE(ABORT, 'audit down'); END;");

  // set 审计失败：文件/env 回滚到变更前，不推进 revision，不静默成功。
  const failedSet = updateAdminConfig({
    actor: admin.ownerId, actorName: 'root-admin', key: 'TCK_DAILY_LIMIT', action: 'set', value: 30,
    reason: '审计故障时的修改', expectedRevision: 1, ip: '203.0.113.10', now: NOW,
  });
  assert.equal(failedSet.ok, false);
  assert.equal(failedSet.status, 503);
  assert.equal(failedSet.code, 'admin.config_audit_failed');
  assert.match(failedSet.message, /回滚/);
  assert.equal(process.env.TCK_DAILY_LIMIT, '20', 'env 必须回滚到 20');
  assert.equal(fs.readFileSync(file, 'utf8'), rawBefore, '状态文件必须逐字节回滚');
  assert.equal(readState(file).revision, 1);
  assert.equal(readAudit(env).length, 1);
  const getAfterFail = getAdminConfig({ now: NOW });
  assert.equal(getAfterFail.revision, 1);
  assert.equal(getAfterFail.items.find((i) => i.key === 'TCK_DAILY_LIMIT').effective, '20');
  assert.equal(getAfterFail.recentChanges[0].revision, 1);

  // reset 审计失败同样回滚：override 保持有效。
  const failedReset = updateAdminConfig({
    actor: admin.ownerId, actorName: 'root-admin', key: 'TCK_DAILY_LIMIT', action: 'reset',
    reason: '审计故障时的恢复', expectedRevision: 1, now: NOW,
  });
  assert.equal(failedReset.status, 503);
  assert.equal(failedReset.code, 'admin.config_audit_failed');
  assert.equal(process.env.TCK_DAILY_LIMIT, '20');
  assert.equal(fs.readFileSync(file, 'utf8'), rawBefore);
  assert.equal(readState(file).values.TCK_DAILY_LIMIT.value, '20');
  assert.equal(readAudit(env).length, 1);

  // 修复审计存储后，用同一 expectedRevision 重试成功。
  adminTrigger(env, 'DROP TRIGGER fail_admin_config_audit;');
  const retried = updateAdminConfig({
    actor: admin.ownerId, actorName: 'root-admin', key: 'TCK_DAILY_LIMIT', action: 'set', value: 30,
    reason: '审计恢复后的修改', expectedRevision: 1, now: NOW,
  });
  assert.equal(retried.ok, true, JSON.stringify(retried));
  assert.equal(retried.revision, 2);
  assert.equal(retried.effective, '30');
  assert.equal(retried.source, 'override');
  assert.equal(process.env.TCK_DAILY_LIMIT, '30');
  assert.equal(readState(file).revision, 2);
  assert.equal(readAudit(env).length, 2);
  const detail = JSON.parse(readAudit(env)[1].detail);
  assert.equal(detail.revision, 2);
  assert.equal(detail.after, '30');
});

// ---------------------------------------------------------------------------
// 11) 首次变更审计失败：不留下状态文件与 env 变更
// ---------------------------------------------------------------------------
test('首次变更审计失败：回滚删除新建的状态文件，env/revision 不变；修复后重试成功', async (t) => {
  const { env, file } = fixture(t, { allowlist: { TCK_DAILY_LIMIT: '12' } });
  const { admin } = await seedAccounts(env);
  adminTrigger(env, "CREATE TRIGGER fail_admin_config_audit BEFORE INSERT ON audit_logs WHEN NEW.action = 'admin.config.update' BEGIN SELECT RAISE(ABORT, 'audit down'); END;");
  const failed = updateAdminConfig({
    actor: admin.ownerId, actorName: 'root-admin', key: 'TCK_DAILY_LIMIT', action: 'set', value: 30,
    reason: '首次变更审计失败', expectedRevision: 0, now: NOW,
  });
  assert.equal(failed.status, 503);
  assert.equal(failed.code, 'admin.config_audit_failed');
  assert.equal(fs.existsSync(file), false, '首次变更回滚后不应残留配置文件');
  assert.equal(process.env.TCK_DAILY_LIMIT, '12');
  assert.equal(readAudit(env).length, 0);
  assert.equal(getAdminConfig({ now: NOW }).revision, 0);
  assert.equal(getAdminConfig({ now: NOW }).recentChanges.length, 0);

  adminTrigger(env, 'DROP TRIGGER fail_admin_config_audit;');
  const retried = updateAdminConfig({
    actor: admin.ownerId, actorName: 'root-admin', key: 'TCK_DAILY_LIMIT', action: 'set', value: 30,
    reason: '审计恢复后重试', expectedRevision: 0, now: NOW,
  });
  assert.equal(retried.ok, true, JSON.stringify(retried));
  assert.equal(retried.revision, 1);
  assert.equal(process.env.TCK_DAILY_LIMIT, '30');
  assert.equal(readAudit(env).length, 1);
});

// ---------------------------------------------------------------------------
// 12) 路由：鉴权 / 同源 / 仅 JSON / 错误信封 / 成功链路
// ---------------------------------------------------------------------------
test('路由 GET/POST：401/403 鉴权、同源护栏、仅 JSON、错误信封与 400/403/409/413/200/私有缓存头', async (t) => {
  const { env } = fixture(t, { allowlist: { TCK_DAILY_LIMIT: '12', TOMORROW_VERIFIER: '1' } });
  const { admin } = await seedAccounts(env);
  const adminCookie = await loginCookie(env, 'root-admin');
  const memberCookie = await loginCookie(env, 'member');

  const assertEnvelope = async (response, status, code) => {
    assert.equal(response.status, status);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    assert.equal(response.headers.get('vary'), 'Cookie');
    const body = await response.json();
    assert.equal(body.object, 'error');
    assert.equal(body.code, code);
    assert.equal(typeof body.message, 'string');
    assert.ok(body.message.length > 0);
    return body;
  };

  // GET 鉴权。
  await assertEnvelope(await getConfigRoute(request('/api/admin/config')), 401, 'authn.unauthorized');
  await assertEnvelope(await getConfigRoute(request('/api/admin/config', { cookie: memberCookie })), 403, 'admin.forbidden');
  const getOk = await getConfigRoute(request('/api/admin/config', { cookie: adminCookie }));
  assert.equal(getOk.status, 200);
  assert.equal(getOk.headers.get('cache-control'), 'private, no-store');
  assert.equal(getOk.headers.get('vary'), 'Cookie');
  const list = await getOk.json();
  assert.equal(list.ok, true);
  assert.equal(list.object, 'admin-config');
  assert.equal(list.revision, 0);
  assert.equal(list.allowlist.length, 6);
  assert.equal(list.items.length > 290, true);
  const listSecret = list.items.find((i) => i.key === 'DEEPSEEK_API_KEY');
  assert.equal(listSecret.sensitive, true);
  assert.equal(listSecret.effective, null);
  assert.equal(listSecret.configured, false);

  // POST 鉴权：未登录 401、普通用户 403。
  const validSet = { key: 'TCK_DAILY_LIMIT', action: 'set', value: '15', reason: '路由写入测试', expectedRevision: 0 };
  await assertEnvelope(await postConfigRoute(mk('POST', '/api/admin/config', {
    headers: { 'X-Requested-With': 'fetch' }, body: validSet,
  })), 401, 'authn.unauthorized');
  await assertEnvelope(await postConfigRoute(mk('POST', '/api/admin/config', {
    cookie: memberCookie, headers: { 'X-Requested-With': 'fetch' }, body: validSet,
  })), 403, 'admin.forbidden');

  // 同源护栏：缺 fetch 标记 / Origin 跨站 / Sec-Fetch-Site cross-site → 403 authn.origin。
  await assertEnvelope(await postConfigRoute(mk('POST', '/api/admin/config', {
    cookie: adminCookie, headers: { Origin: 'https://evil.test' }, body: validSet,
  })), 403, 'authn.origin');
  await assertEnvelope(await postConfigRoute(mk('POST', '/api/admin/config', {
    cookie: adminCookie, headers: { 'X-Requested-With': 'fetch', 'Sec-Fetch-Site': 'cross-site', Origin: 'https://evil.test' }, body: validSet,
  })), 403, 'authn.origin');
  assert.equal(process.env.TCK_DAILY_LIMIT, '12');

  // 仅 JSON：非法 JSON / 表单编码都 400 demo.invalid_json。
  await assertEnvelope(await postConfigRoute(mk('POST', '/api/admin/config', {
    cookie: adminCookie, headers: { 'X-Requested-With': 'fetch' }, rawBody: '{bad json',
  })), 400, 'demo.invalid_json');
  await assertEnvelope(await postConfigRoute(mk('POST', '/api/admin/config', {
    cookie: adminCookie,
    headers: { 'X-Requested-With': 'fetch', 'Content-Type': 'application/x-www-form-urlencoded' },
    rawBody: 'key=TCK_DAILY_LIMIT&action=set&value=15&reason=form&expectedRevision=0',
  })), 400, 'demo.invalid_json');

  // 业务错误：非 allowlist 403、非法值 400、超大请求体 413；均无副作用。
  await assertEnvelope(await postConfigRoute(mk('POST', '/api/admin/config', {
    cookie: adminCookie, headers: { 'X-Requested-With': 'fetch' },
    body: { key: 'DEEPSEEK_API_KEY', action: 'set', value: 'x', reason: '尝试改密钥', expectedRevision: 0 },
  })), 403, 'admin.config_not_editable');
  await assertEnvelope(await postConfigRoute(mk('POST', '/api/admin/config', {
    cookie: adminCookie, headers: { 'X-Requested-With': 'fetch' },
    body: { key: 'TCK_DAILY_LIMIT', action: 'set', value: '101', reason: '越界值', expectedRevision: 0 },
  })), 400, 'admin.config_invalid');
  await assertEnvelope(await postConfigRoute(mk('POST', '/api/admin/config', {
    cookie: adminCookie, headers: { 'X-Requested-With': 'fetch' },
    rawBody: JSON.stringify({ key: 'TCK_DAILY_LIMIT', action: 'set', value: '15', reason: 'x'.repeat(70 * 1024), expectedRevision: 0 }),
  })), 413, 'demo.payload_too_large');
  assert.equal(process.env.TCK_DAILY_LIMIT, '12');
  assert.equal(readAudit(env).length, 0);

  // 成功 set：200 + admin-config-result 契约 + 私有缓存头 + env/文件/审计。
  const initialGet = await (await getConfigRoute(request('/api/admin/config', { cookie: adminCookie }))).json();
  const setRes = await postConfigRoute(mk('POST', '/api/admin/config', {
    cookie: adminCookie, headers: { 'X-Requested-With': 'fetch', Origin: base }, body: validSet,
  }));
  assert.equal(setRes.status, 200);
  assert.equal(setRes.headers.get('cache-control'), 'private, no-store');
  const setBody = await setRes.json();
  assert.equal(setBody.ok, true);
  assert.equal(setBody.object, 'admin-config-result');
  assert.equal(setBody.key, 'TCK_DAILY_LIMIT');
  assert.equal(setBody.effective, '15');
  assert.equal(setBody.source, 'override');
  assert.equal(setBody.revision, initialGet.revision + 1);
  assert.match(setBody.changedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  assert.equal(process.env.TCK_DAILY_LIMIT, '15');
  const auditAfterSet = readAudit(env);
  assert.equal(auditAfterSet.length, 1);
  assert.equal(auditAfterSet[0].action, 'admin.config.update');
  assert.equal(auditAfterSet[0].actor_owner_id, admin.ownerId);
  assert.equal(auditAfterSet[0].target_owner_id, null);
  const auditDetail = JSON.parse(auditAfterSet[0].detail);
  assert.deepEqual(
    { key: auditDetail.key, op: auditDetail.op, before: auditDetail.before, after: auditDetail.after, reason: auditDetail.reason, revision: auditDetail.revision },
    { key: 'TCK_DAILY_LIMIT', op: 'set', before: '12', after: '15', reason: '路由写入测试', revision: setBody.revision },
  );

  // 409：旧 revision 冲突，不落盘、不写审计。
  await assertEnvelope(await postConfigRoute(mk('POST', '/api/admin/config', {
    cookie: adminCookie, headers: { 'X-Requested-With': 'fetch' },
    body: { key: 'TCK_DAILY_LIMIT', action: 'set', value: '18', reason: '旧版本提交', expectedRevision: 0 },
  })), 409, 'admin.config_conflict');
  assert.equal(process.env.TCK_DAILY_LIMIT, '15');
  assert.equal(readAudit(env).length, 1);

  // reset：200 → 回 env 基线 12。
  const resetRes = await postConfigRoute(mk('POST', '/api/admin/config', {
    cookie: adminCookie, headers: { 'X-Requested-With': 'fetch' },
    body: { key: 'TCK_DAILY_LIMIT', action: 'reset', reason: '路由恢复默认', expectedRevision: setBody.revision },
  }));
  assert.equal(resetRes.status, 200);
  const resetBody = await resetRes.json();
  assert.equal(resetBody.ok, true);
  assert.equal(resetBody.object, 'admin-config-result');
  assert.equal(resetBody.effective, '12');
  assert.equal(resetBody.source, 'env');
  assert.equal(resetBody.revision, setBody.revision + 1);
  assert.equal(process.env.TCK_DAILY_LIMIT, '12');
  assert.equal(readAudit(env).length, 2);

  // 无 override 时 rollback → 400 admin.config_no_override。
  await assertEnvelope(await postConfigRoute(mk('POST', '/api/admin/config', {
    cookie: adminCookie, headers: { 'X-Requested-With': 'fetch' },
    body: { key: 'TCK_DAILY_LIMIT', action: 'rollback', reason: '无覆盖可回滚', expectedRevision: resetBody.revision },
  })), 400, 'admin.config_no_override');

  // GET 最终态：revision 与倒序 recentChanges 与路由写入一致。
  const finalGet = await (await getConfigRoute(request('/api/admin/config', { cookie: adminCookie }))).json();
  assert.equal(finalGet.revision, resetBody.revision);
  assert.equal(finalGet.recentChanges.length, 2);
  assert.equal(finalGet.recentChanges[0].action, 'reset');
  assert.equal(finalGet.recentChanges[0].actor, admin.ownerId);
  assert.equal(finalGet.recentChanges[0].actorName, 'root-admin');
  assert.equal(finalGet.recentChanges[1].action, 'set');
  assert.equal(finalGet.recentChanges[1].key, 'TCK_DAILY_LIMIT');
  assert.equal(finalGet.recentChanges[1].beforeValue, '12');
  assert.equal(finalGet.recentChanges[1].afterValue, '15');
  assert.equal(finalGet.items.find((i) => i.key === 'TCK_DAILY_LIMIT').effective, '12');
  assert.equal(finalGet.items.find((i) => i.key === 'TCK_DAILY_LIMIT').source, 'env');
});

// ---------------------------------------------------------------------------
// 13) 接线静态核对：instrumentation 在调度器前加载 runtimeOverrides；路由复用既有护栏
// ---------------------------------------------------------------------------
test('接线：instrumentation 在 scheduler 之前加载 runtimeOverrides（失败只 warn）；路由复用 requireAdmin/同源/parseJsonObject', () => {
  const instrumentation = fs.readFileSync(new URL('../../instrumentation.js', import.meta.url), 'utf8');
  const loadAt = instrumentation.indexOf('runtimeOverrides.js');
  const loadCallAt = instrumentation.indexOf('loadRuntimeOverrides()');
  const schedulerAt = instrumentation.indexOf('startScheduler()');
  assert.ok(loadAt > 0, 'instrumentation 应加载 runtimeOverrides');
  assert.ok(loadCallAt > 0, 'instrumentation 应调用 loadRuntimeOverrides()');
  assert.ok(schedulerAt > loadCallAt, 'runtimeOverrides 必须在调度器启动前加载');
  assert.match(instrumentation.slice(loadAt, schedulerAt), /catch \(e\) \{ console\.warn\('\[runtime-overrides\] load failed'/,
    'runtimeOverrides 加载失败只能 warn，不得阻断主站');

  const route = fs.readFileSync(new URL('../../app/api/admin/config/route.js', import.meta.url), 'utf8');
  assert.match(route, /import \{ requireAdmin \} from '\.\.\/\.\.\/\.\.\/\.\.\/server\/tomorrow\/application\/admin\.js';/);
  assert.match(route, /isSameOriginMutation/);
  assert.match(route, /parseJsonObject/);
  assert.match(route, /loginClientIp/);
  assert.match(route, /Cache-Control': 'private, no-store'/);
});

// ---------------------------------------------------------------------------
// 附加：runtimeOverrides 低层契约（applyOverride/resetOverride 直接调用仍守 allowlist 与 revision）
// ---------------------------------------------------------------------------
test('runtimeOverrides 低层：直接调用 applyOverride/resetOverride 同样拒绝非 allowlist、非法值、旧 revision；未知键永不写文件', (t) => {
  const { file } = fixture(t);
  for (const key of ['DEEPSEEK_API_KEY', 'TOMORROW_AUTHN_ENABLED', 'UNKNOWN_KEY']) {
    const r = applyOverride({ key, value: '1', expectedRevision: 0, env: process.env });
    assert.equal(r.ok, false);
    assert.equal(r.status, 403);
    assert.equal(r.code, 'admin.config_not_editable');
  }
  assert.equal(fs.existsSync(file), false);

  const bad = applyOverride({ key: 'TCK_DAILY_LIMIT', value: 101, expectedRevision: 0, env: process.env });
  assert.equal(bad.status, 400);
  assert.equal(bad.code, 'admin.config_invalid');
  const applied = applyOverride({ key: 'TCK_DAILY_LIMIT', value: '7', expectedRevision: 0, actor: 'own-a', actorName: 'A', reason: '低层直调', env: process.env });
  assert.equal(applied.ok, true);
  assert.equal(applied.revision, 1);
  assert.equal(process.env.TCK_DAILY_LIMIT, '7');
  assert.equal(readState(file).baselines.TCK_DAILY_LIMIT, null);

  const conflict = applyOverride({ key: 'TCK_DAILY_LIMIT', value: '8', expectedRevision: 0, env: process.env });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.code, 'admin.config_conflict');
  assert.equal(process.env.TCK_DAILY_LIMIT, '7');

  const reset = resetOverride({ key: 'TCK_DAILY_LIMIT', expectedRevision: 1, actor: 'own-a', reason: '低层复位', env: process.env });
  assert.equal(reset.ok, true);
  assert.equal(reset.revision, 2);
  assert.equal(reset.after.source, 'default');
  assert.equal(reset.after.value, '12');
  assert.equal(Object.hasOwn(process.env, 'TCK_DAILY_LIMIT'), false);
  const again = resetOverride({ key: 'TCK_DAILY_LIMIT', expectedRevision: 2, env: process.env });
  assert.equal(again.status, 400);
  assert.equal(again.code, 'admin.config_no_override');
  const snap = readRuntimeOverridesState({ env: process.env });
  assert.equal(snap.state.revision, 2);
  assert.equal(snap.corrupt, false);
});
