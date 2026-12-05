// server/tomorrow/purge-archive.test.mjs —— purge 补 archive（task 4 · 第 2 项）验收
// 基线：master 00201de。缺口：purgeUser 的 memory 域只清 facts/histories/profiles/nightlyRuns/
// pendingProjectionDeletes，漏了 18 归档精华行（memory.json state.archive，行带 actor）——
// 账号已删但归档行残留。修复：validate 接受 archive 数组（存在则必须数组），strip 一并按 actor 过滤。
// 冻结契约：既有 purge 用例（无 archive 的 memory.json）removed 计数与行为逐字不变。
// 运行（仓库根）：node --test server/tomorrow/purge-archive.test.mjs
// 注：已登记进 p5 清单（package.json p5TestFiles + scripts/p5-manifest.json）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { provisionAccount } from './authn/index.js';
import { updateAccountRole, withAuthDatabase } from './authn/store.js';
import { purgeUser } from './application/admin.js';

const password = 'purge-archive-fixture-password';
const stamp = new Date().toISOString();

function fixture(t) {
  const name = fs.mkdtempSync(path.join(os.tmpdir(), 'tomorrow-purge-archive-'));
  t.after(() => fs.rmSync(name, { recursive: true, force: true }));
  const env = {
    TOMORROW_AUTHN_ENABLED: '1',
    TOMORROW_AUTHN_DB: path.join(name, 'authn.sqlite'),
    STORE_DATA_DIR: path.join(name, 'store'),
    TOMORROW_MEMORY_PATH: path.join(name, 'store', 'memory.json'),
  };
  return { env };
}

async function seedAccounts(t) {
  const { env } = fixture(t);
  const admin = await provisionAccount({ username: 'admin', password }, { env });
  withAuthDatabase(env, (db) => updateAccountRole(db, admin.ownerId, 'admin'));
  const user = await provisionAccount({ username: 'member', password }, { env });
  const keeper = await provisionAccount({ username: 'keeper', password }, { env });
  return { env, admin, user, keeper };
}

function writeMemory(env, user, keeper, archive) {
  fs.mkdirSync(path.dirname(env.TOMORROW_MEMORY_PATH), { recursive: true });
  const state = {
    version: 1,
    facts: [
      { factId: 'fact-a', actor: user, text: 'A 记忆', version: 1, updatedAt: stamp },
      { factId: 'fact-b', actor: keeper, text: 'B 记忆', version: 1, updatedAt: stamp },
    ],
    histories: [
      { actor: user, factId: 'fact-a', complete: true, versions: [{ version: 1, text: 'A 记忆', changedAt: stamp, op: 'create' }] },
    ],
  };
  if (archive !== undefined) state.archive = archive;
  fs.writeFileSync(env.TOMORROW_MEMORY_PATH, JSON.stringify(state, null, 2), 'utf8');
}

const archivedRow = (factId, actor) => ({
  factId, actor, text: factId + ' 归档', certainty: 'stated', confidence: 0,
  archivedAt: stamp, reason: 'confidence_decayed',
});

test('purge 补 archive：目标 owner 的归档精华行与 facts 一并清除，其他 owner 原样保留', async (t) => {
  const { env, admin, user, keeper } = await seedAccounts(t);
  writeMemory(env, user.ownerId, keeper.ownerId, [
    archivedRow('arc-a', user.ownerId),
    archivedRow('arc-b', keeper.ownerId),
  ]);

  const result = purgeUser({ actor: admin.ownerId, ownerId: user.ownerId }, { env });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.domains.memory, 3, 'facts(1) + histories(1) + archive(1) = 3');

  const memory = JSON.parse(fs.readFileSync(env.TOMORROW_MEMORY_PATH, 'utf8'));
  assert.deepEqual(memory.facts.map((row) => row.actor), [keeper.ownerId]);
  assert.deepEqual(memory.archive.map((row) => row.factId), ['arc-b'], '其他 owner 的归档行原样保留');
  assert.deepEqual(memory.histories.map((row) => row.actor), [], '目标 owner 的历史一并清空（既有口径）');
});

test('purge 补 archive：域里没有 archive 时行为与冻结口径一致（removed 不因补丁变化）', async (t) => {
  const { env, admin, user, keeper } = await seedAccounts(t);
  writeMemory(env, user.ownerId, keeper.ownerId, undefined); /* 无 archive 键 */
  const result = purgeUser({ actor: admin.ownerId, ownerId: user.ownerId }, { env });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.domains.memory, 2, 'facts(1) + histories(1)，无 archive → 与冻结口径一致');
  const memory = JSON.parse(fs.readFileSync(env.TOMORROW_MEMORY_PATH, 'utf8'));
  assert.deepEqual(memory.facts.map((row) => row.actor), [keeper.ownerId]);
  assert.equal(memory.archive, undefined);
});

test('purge 补 archive：archive 存在但非数组 → 域损坏 fail-closed（502 purge_partial，幂等可重试）', async (t) => {
  const { env, admin, user, keeper } = await seedAccounts(t);
  writeMemory(env, user.ownerId, keeper.ownerId, 'not-an-array');

  const result = purgeUser({ actor: admin.ownerId, ownerId: user.ownerId }, { env });
  assert.equal(result.ok, false);
  assert.equal(result.status, 502);
  assert.equal(result.code, 'admin.purge_partial');
  assert.deepEqual(result.domains.filter((d) => d.failed).map((d) => d.name), ['memory']);
  /* 损坏文件原样保留，不被覆盖 */
  const memory = JSON.parse(fs.readFileSync(env.TOMORROW_MEMORY_PATH, 'utf8'));
  assert.equal(memory.archive, 'not-an-array');
});
