// E0 第 3 批：用量账 SQLite 版与 JSON 版逐字一致；双写零差异；导入 / 清除；聊天预算闸与管理台花费按模式读。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { recordUsage, usageSummary, readUsageState, importUsageToSqlite, purgeUsageSqlite, usageStoreMode, USAGE_KEEP } from './usageLedger.js';
import { dailyChatTokens } from './chatGate.js';
import { parityStats } from './storage/parity.js';
import { closeTomorrowDb } from './storage/tomorrowDb.js';

function envOf(mode) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-sql-'));
  return { dir, env: { TOMORROW_USAGE_PATH: path.join(dir, 'usage.json'), TOMORROW_SQLITE_PATH: path.join(dir, 'tomorrow.sqlite'), TOMORROW_STORE_USAGE: mode } };
}
const T0 = Date.UTC(2026, 11, 11, 2, 0, 0);
function script(env) {
  const out = [];
  out.push(dailyChatTokens({ actor: 'u1', now: T0, env }));
  out.push(recordUsage({ actor: 'u1', kind: 'chat', model: 'deepseek-flash', inputTokens: 1200, outputTokens: 300, env, now: T0 }));
  out.push(recordUsage({ actor: 'u1', kind: 'search', inputTokens: 800, outputTokens: 50, env, now: T0 + 1000 }));
  out.push(recordUsage({ actor: 'u1', kind: 'tts', chars: 1500, env, now: T0 + 2000 }));
  out.push(recordUsage({ actor: 'u1', kind: 'fetch', requests: 3, env, now: T0 + 3000 }));
  out.push(recordUsage({ actor: 'u2', kind: 'asr', seconds: 42, env, now: T0 + 4000 }));
  out.push(recordUsage({ actor: 'u1', kind: 'bogus', env, now: T0 }));
  out.push(usageSummary({ actor: 'u1', env, now: T0 }));
  out.push(usageSummary({ actor: 'u2', env, now: T0 }));
  out.push(usageSummary({ actor: 'nobody', env, now: T0 }));
  out.push(dailyChatTokens({ actor: 'u1', now: T0, env }));
  return JSON.parse(JSON.stringify(out));
}

test('SQLite 版与 JSON 版：记账 / 汇总 / 每日预算闸结果逐字一致；sqlite 模式不写 JSON', () => {
  const j = envOf('json'); const s = envOf('sqlite');
  assert.deepEqual(script(s.env), script(j.env));
  assert.equal(fs.existsSync(s.env.TOMORROW_USAGE_PATH), false);
  closeTomorrowDb(s.env.TOMORROW_SQLITE_PATH);
});

test('每人只留最近 2000 条：两种后端裁剪一致', () => {
  const j = envOf('json'); const s = envOf('sqlite');
  for (const e of [j.env, s.env]) for (let i = 0; i < USAGE_KEEP + 5; i++) recordUsage({ actor: 'u1', kind: 'chat', inputTokens: i, env: e, now: T0 + i });
  const a = readUsageState(j.env).state.actors.u1.events; const b = readUsageState(s.env).state.actors.u1.events;
  assert.equal(b.length, USAGE_KEEP);
  assert.deepEqual(b, a);
  assert.equal(b[0].inputTokens, 5, '最早的 5 条被裁掉');
  closeTomorrowDb(s.env.TOMORROW_SQLITE_PATH);
});

test('双写：整串零差异；导入幂等 / --resync；清除只删本人', () => {
  const d = envOf('dual');
  const before = parityStats('usage').mismatches;
  script(d.env);
  assert.equal(parityStats('usage').mismatches - before, 0, JSON.stringify(parityStats('usage').last));
  assert.equal(importUsageToSqlite({ env: d.env }).inserted, 0, '双写过的不重复导入');
  // 老数据只有 JSON：导入后 sqlite 读出来一致
  const old = envOf('json');
  script(old.env);
  const imp = importUsageToSqlite({ env: old.env });
  assert.equal(imp.ok, true);
  assert.equal(imp.inserted, 5);
  const sqlEnv = { ...old.env, TOMORROW_STORE_USAGE: 'sqlite' };
  assert.deepEqual(usageSummary({ actor: 'u1', env: sqlEnv, now: T0 }), usageSummary({ actor: 'u1', env: old.env, now: T0 }));
  assert.equal(importUsageToSqlite({ env: old.env, resync: true }).inserted, 5, 'resync 以 JSON 为准重写');
  assert.deepEqual(purgeUsageSqlite('u1', old.env), { ok: true, removed: 4 });
  assert.equal(usageSummary({ actor: 'u1', env: sqlEnv, now: T0 }).events, 0);
  assert.equal(usageSummary({ actor: 'u2', env: sqlEnv, now: T0 }).events, 1, '别人的不动');
  assert.deepEqual(purgeUsageSqlite('u1', { TOMORROW_SQLITE_PATH: path.join(os.tmpdir(), 'nope-' + Date.now(), 'x.sqlite') }), { ok: true, removed: 0 });
  for (const x of [d, old]) closeTomorrowDb(x.env.TOMORROW_SQLITE_PATH);
});

test('模式：默认 json；读路径 missing 口径（没文件 = 没用过）', () => {
  assert.equal(usageStoreMode({}), 'json');
  assert.equal(usageStoreMode({ TOMORROW_STORE_USAGE: 'sqlite' }), 'sqlite');
  const j = envOf('json');
  const r = readUsageState(j.env);
  assert.equal(r.ok, true);
  assert.equal(r.missing, true);
});

test('账号清除（ownerPurge）会删库里的用量', async () => {
  const { purgeAdditionalDomains } = await import('./application/ownerPurge.js');
  const s = envOf('sqlite');
  recordUsage({ actor: 'own-x', kind: 'chat', inputTokens: 1, env: s.env, now: T0 });
  const r = purgeAdditionalDomains('own-x', { ...s.env, STORE_DATA_DIR: s.dir });
  assert.deepEqual(r.find((d) => d.name === 'tomorrow-sqlite-usage'), { name: 'tomorrow-sqlite-usage', removed: 1 });
  closeTomorrowDb(s.env.TOMORROW_SQLITE_PATH);
});
