// E0 第 2 批（2026-12-11）：记忆迁 SQLite 的交叉验证（json / dual / sqlite 三模式）。
// 守：① 导出导入逐集合条数一致、对账 0 差异、--resync 以 JSON 为准可回退；
//     ② 同一串写路径（写/改/删/画像/归档/删除指纹/夜间整理+回滚）两后端结果一致；
//     ③ dual 双写对账 0 差异；④ sqlite 下一次事务提交（JSON 文件不被夜间整理碰）；
//     ⑤ 5 处直读收口（生产代码除存储后端/账号清除外不再直读 memory.json）；⑥ 账号清除保留删除指纹。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createMemoryStore } from './memory.js';
import { runNightlyReflection, rollbackNightly, nightlyDigest } from './nightlyRunner.js';
import {
  MEMORY_COLLECTIONS, memoryStoreMode, importMemoryToSqlite, memoryParityReport,
  readMemoryState, purgeMemorySqlite, countMemoryCollections,
} from './memory/backend.js';
import { parityStats } from './storage/parity.js';
import { closeTomorrowDb, openTomorrowDb } from './storage/tomorrowDb.js';

const NOW = new Date(2026, 11, 1, 23).getTime(); // 夜间时间窗内（本地 23:00）
const DAY = 86400000;
const fakeRelations = { grouped: () => ({ ok: false }), suppressForText: () => ({ ok: true }) };

function tempCase(prefix = 'memory-sqlite-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return { dir, filePath: path.join(dir, 'memory.json'), dbPath: path.join(dir, 'tomorrow.sqlite'), journal: path.join(dir, 'nightly-runs.json') };
}
function withEnv(vars, fn) {
  const saved = new Map();
  for (const [key, value] of Object.entries(vars)) { saved.set(key, process.env[key]); if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  try { return fn(); }
  finally { for (const [key, value] of saved) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } }
}
const jsonStore = (filePath, at = NOW, extra = {}) => createMemoryStore({ filePath, mode: 'json', now: () => at, fts: false, relationStore: fakeRelations, ...extra });
const sqlStore = (filePath, dbPath, at = NOW) => createMemoryStore({ filePath, mode: 'sqlite', dbPath, now: () => at, fts: false, relationStore: fakeRelations });

// 富数据种子：7 个集合全部非空（facts / histories / profiles / erasures / archive / nightlyRuns / pendingProjectionDeletes）
function seedRich({ filePath, journal, nightly = true }) {
  const seedAt = NOW - 3 * DAY;
  const store = jsonStore(filePath, seedAt);
  for (const text of ['喜欢跑步', '喜欢游泳', '喜欢骑车', '喜欢爬山', '喜欢瑜伽']) store.save('owner', { text, scope: 'theme', theme: '运动' });
  const doomed = store.save('owner', { text: '这条要被删掉', scope: 'global' }).fact;
  assert.equal(store.remove('owner', doomed.factId, doomed.version, { retire() {} }).ok, true, '删除（带投影）落删除指纹 + 待办');
  const decaying = store.save('owner', { text: '衰减到底的一条', scope: 'global', decay: 1, lastRefreshedAt: seedAt - 20 * DAY }).fact;
  const profile = { schemaVersion: 'store-profile/1', kind: 'memorySummary', actor: 'owner', profileId: 'profile-1', version: 0,
    updatedAt: new Date(seedAt).toISOString(), text: '画像摘要', expiresAt: null,
    generatedFrom: { sourceIds: ['fact-src'], fingerprints: ['a'.repeat(64)] } };
  assert.equal(store.saveProfile('owner', profile).ok, true);
  assert.deepEqual(store.archiveSweep('owner').archived, [decaying.factId]);
  // 夜间整理一次，制造 nightlyRuns（事实 + 版本史 + 回执同一次落盘）
  if (nightly) {
    const result = withEnv({ TOMORROW_MEMORY_PATH: filePath, TOMORROW_NIGHTLY_RUNS_PATH: journal, TOMORROW_SQLITE_PATH: undefined, TOMORROW_STORE_MEMORY: 'json' },
      () => runNightlyReflection({ actor: 'owner', now: NOW, window: 'night' }));
    assert.equal(result.ok, true, JSON.stringify(result));
  }
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

test('开关三态：默认 json；dual / sqlite 生效；未知值回落 json', () => {
  assert.equal(memoryStoreMode({}), 'json');
  assert.equal(memoryStoreMode({ TOMORROW_STORE_MEMORY: 'dual' }), 'dual');
  assert.equal(memoryStoreMode({ TOMORROW_STORE_MEMORY: 'sqlite' }), 'sqlite');
  assert.equal(memoryStoreMode({ TOMORROW_STORE_MEMORY: 'mysql' }), 'json');
});

test('导入：7 个集合逐集合条数一致 + 对账 0 差异；重跑幂等；--resync 以 JSON 为准覆盖坏库', () => {
  const c = tempCase();
  try {
    const seeded = seedRich(c);
    const first = importMemoryToSqlite({ filePath: c.filePath, dbPath: c.dbPath });
    assert.equal(first.ok, true, JSON.stringify(first));
    assert.equal(first.diff, null);
    assert.deepEqual(first.json, countMemoryCollections(seeded));
    assert.deepEqual(first.sqlite, first.json);
    for (const name of MEMORY_COLLECTIONS) assert.ok(first.json[name] > 0, name + ' 前提：种子集合非空');
    assert.equal(memoryParityReport({ filePath: c.filePath, dbPath: c.dbPath }).ok, true);

    const again = importMemoryToSqlite({ filePath: c.filePath, dbPath: c.dbPath });
    assert.equal(again.ok, true);
    assert.equal(again.skipped, true, '重跑不重复写');
    assert.equal(again.diff, null);

    // 人为破坏库：删一条事实行 → 对账必须报差异
    openTomorrowDb(c.dbPath).prepare("DELETE FROM tm_memory WHERE collection = 'facts' AND key = (SELECT key FROM tm_memory WHERE collection = 'facts' ORDER BY seq LIMIT 1)").run();
    const broken = memoryParityReport({ filePath: c.filePath, dbPath: c.dbPath });
    assert.equal(broken.ok, false);
    assert.match(broken.diff, /facts/);
    // --resync：以 JSON 为准整份对齐（双写期不一致的运维回退路径）
    const fixed = importMemoryToSqlite({ filePath: c.filePath, dbPath: c.dbPath, resync: true });
    assert.equal(fixed.ok, true, JSON.stringify(fixed));
    assert.equal(fixed.diff, null);
    assert.deepEqual(fixed.sqlite, fixed.json);
    assert.equal(memoryParityReport({ filePath: c.filePath, dbPath: c.dbPath }).ok, true);
  } finally { closeTomorrowDb(c.dbPath); }
});

test('同一串写路径两后端结果一致（写/改/读史/删/画像/归档/删除指纹）', () => {
  const run = (store) => {
    const alpha = store.save('u', { text: 'alpha', scope: 'global' }).fact;
    const beta = store.save('u', { text: 'beta', scope: 'global' }).fact;
    const updated = store.save('u', { ...alpha, text: 'alpha2' });
    const history = store.getMemoryHistory({ actor: 'u', factId: alpha.factId });
    const removed = store.remove('u', beta.factId, beta.version);
    const sweep = store.save('u', { text: 'decay-me', scope: 'global', decay: 1, lastRefreshedAt: NOW - 30 * DAY });
    const archived = store.archiveSweep('u');
    const profile = store.saveProfile('u', { schemaVersion: 'store-profile/1', kind: 'memorySummary', actor: 'u', profileId: 'p', version: 0,
      updatedAt: new Date(NOW).toISOString(), text: 's', generatedFrom: { sourceIds: ['x'], fingerprints: ['b'.repeat(64)] } });
    return {
      alpha: alpha.text, updated: updated.fact.text, version: updated.fact.version,
      historyOps: history.versions.map((v) => v.op), removed: removed.ok, archived: sweep.fact.factId === archived.archived[0],
      profileOk: profile.ok, profileVersion: profile.profile.version,
      list: store.list({ actor: 'u', scope: 'global' }).items.map((f) => f.text + '@' + f.version),
      erasures: store.erasures('u').length,
    };
  };
  const j = tempCase(); const s = tempCase();
  try {
    const jsonResult = run(jsonStore(j.filePath));
    const sqlResult = run(sqlStore(s.filePath, s.dbPath));
    assert.deepEqual(sqlResult, jsonResult);
  } finally { closeTomorrowDb(s.dbPath); }
});

test('dual：JSON 为准、写后对齐库，读写对账 0 差异', () => {
  const c = tempCase();
  try {
    seedRich(c);
    importMemoryToSqlite({ filePath: c.filePath, dbPath: c.dbPath });
    const before = parityStats('memory').mismatches;
    const dual = createMemoryStore({ filePath: c.filePath, mode: 'dual', dbPath: c.dbPath, now: () => NOW, fts: false, relationStore: fakeRelations });
    const one = dual.save('owner', { text: '双写新增', scope: 'global' }).fact;
    assert.equal(dual.save('owner', { ...one, text: '双写改过' }).ok, true);
    assert.equal(dual.remove('owner', one.factId, 2).ok, true);
    assert.equal(dual.list({ actor: 'owner', scope: 'global' }).ok, true);
    const report = memoryParityReport({ filePath: c.filePath, dbPath: c.dbPath });
    assert.equal(report.ok, true, report.diff);
    assert.equal(parityStats('memory').mismatches, before, 'dual 不应产生对账差异');
    assert.ok(parityStats('memory').writes > 0 && parityStats('memory').reads > 0);
  } finally { closeTomorrowDb(c.dbPath); }
});

test('sqlite：夜间整理一次事务落盘（JSON 文件不动）+ 回执可回滚', () => {
  const c = tempCase();
  try {
    const seeded = seedRich({ ...c, nightly: false });
    const jsonBefore = fs.readFileSync(c.filePath, 'utf8');
    importMemoryToSqlite({ filePath: c.filePath, dbPath: c.dbPath });
    const result = withEnv({ TOMORROW_MEMORY_PATH: c.filePath, TOMORROW_NIGHTLY_RUNS_PATH: c.journal, TOMORROW_SQLITE_PATH: c.dbPath, TOMORROW_STORE_MEMORY: 'sqlite' },
      () => {
        const run = runNightlyReflection({ actor: 'owner', now: NOW + 5, window: 'night' });
        const dup = runNightlyReflection({ actor: 'owner', now: NOW + 5, window: 'night' });
        const sql = createMemoryStore({ filePath: c.filePath, dbPath: c.dbPath, now: () => NOW + 5, fts: false, relationStore: fakeRelations });
        const digest = nightlyDigest({ actor: 'owner', now: NOW + 8 * 3600000 });
        const rollback = rollbackNightly({ actor: 'owner', rollbackToken: run.ok ? run.run.rollbackToken : 'none' });
        const reopened = createMemoryStore({ filePath: c.filePath, dbPath: c.dbPath, now: () => NOW + 5, fts: false, relationStore: fakeRelations });
        return { run, dup, digest, rollback, sql, reopened };
      });
    assert.equal(result.run.ok, true, JSON.stringify(result.run));
    assert.equal(result.dup.ok, true);
    assert.equal(result.dup.duplicate, true, '同 actor+now 幂等');
    assert.ok(result.digest.digest, '夜间摘要可读');
    // 夜间整理 + 回滚都在库里完成：JSON 真相文件逐字节不变（sqlite 模式不再自己开文件写）
    assert.equal(fs.readFileSync(c.filePath, 'utf8'), jsonBefore);
    assert.equal(result.rollback.ok, true, JSON.stringify(result.rollback));
    assert.ok(result.rollback.reverted >= 1);
    // 回滚后与整理前一致：5 条同主题事实仍在
    assert.equal(result.reopened.list({ actor: 'owner', scope: 'theme', theme: '运动' }).items.length, 5);
    assert.equal(parityStats('memory').mismatches, 0);
    assert.ok((seeded.histories || []).length > 0);
  } finally { closeTomorrowDb(c.dbPath); }
});

test('sqlite 模式下 readMemoryState 供直读点取数（事实/集合齐全）', () => {
  const c = tempCase();
  try {
    const seeded = seedRich(c);
    importMemoryToSqlite({ filePath: c.filePath, dbPath: c.dbPath });
    const state = withEnv({ TOMORROW_MEMORY_PATH: c.filePath, TOMORROW_SQLITE_PATH: c.dbPath, TOMORROW_STORE_MEMORY: 'sqlite' }, () => readMemoryState());
    assert.deepEqual(countMemoryCollections(state), countMemoryCollections(seeded));
    assert.equal(readMemoryState({ filePath: c.filePath, mode: 'json' }).facts.length, seeded.facts.length);
    // 库还没导入时 sqlite 模式回退旧 JSON（切模式瞬间不隐身）
    const empty = tempCase();
    try {
      fs.writeFileSync(empty.filePath, JSON.stringify({ version: 1, facts: [{ factId: 'fact-old', actor: 'u', text: '旧文件', scope: 'global', version: 1, createdAt: new Date(NOW).toISOString(), updatedAt: new Date(NOW).toISOString() }] }));
      const fallback = readMemoryState({ filePath: empty.filePath, env: { TOMORROW_STORE_MEMORY: 'sqlite', TOMORROW_SQLITE_PATH: empty.dbPath } });
      assert.equal(fallback.facts.length, 1);
    } finally { closeTomorrowDb(empty.dbPath); }
  } finally { closeTomorrowDb(c.dbPath); }
});

test('账号清除：删该人各集合行，删除指纹（erasures）保留，其他账号不动', () => {
  const c = tempCase();
  try {
    seedRich(c);
    importMemoryToSqlite({ filePath: c.filePath, dbPath: c.dbPath });
    sqlStore(c.filePath, c.dbPath).save('other', { text: '别人的', scope: 'global' });
    const before = openTomorrowDb(c.dbPath).prepare("SELECT COUNT(*) AS n FROM tm_memory WHERE collection = 'erasures'").get().n;
    assert.ok(before > 0);
    const purged = purgeMemorySqlite('owner', { filePath: c.filePath, dbPath: c.dbPath });
    assert.equal(purged.ok, true);
    assert.ok(purged.removed > 0);
    const rows = openTomorrowDb(c.dbPath).prepare('SELECT collection, actor FROM tm_memory').all();
    assert.equal(rows.some((row) => row.actor === 'owner' && row.collection !== 'erasures'), false, 'owner 的行清干净');
    assert.ok(rows.some((row) => row.actor === 'other'), '别人不受影响');
    assert.equal(rows.filter((row) => row.collection === 'erasures').length, before, '删除指纹按现有口径保留');
  } finally { closeTomorrowDb(c.dbPath); }
});

test('守卫：5 处直读已全部收口，生产代码不再直读 memory.json（存储后端/账号清除除外）', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
  const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8');
  const sites = [
    ['server', 'tomorrow', 'nightlyRunner.js'],
    ['server', 'tomorrow', 'proactiveSpeak.js'],
    ['server', 'tck', 'sources', 'memory.mjs'],
    ['app', 'api', 'tomorrow', 'insights', 'route.js'],
    ['server', 'tomorrow', 'application', 'adminMetrics.js'],
  ];
  for (const parts of sites) {
    const source = read(...parts);
    assert.match(source, /memory\/backend|memory\/backend\.js/, parts.join('/') + ' 必须走存储后端读记忆');
    assert.doesNotMatch(source, /readFileSync\s*\([^)]*(memory|Memory)/, parts.join('/') + ' 不得再直读记忆文件');
  }
  // 全仓（生产代码）含记忆路径且自己 readFileSync 的只允许：存储后端、两个账号清除入口。
  // 已改用 readMemoryState / createMemoryBackend 的文件不算直读（它们只是在本文件里做别的文件读取）；
  // 注释先剥掉，避免「同模式」之类说明文字误报。
  // 2026-12-14 第七轮 P0：workOverview 只读覆盖扫描（coverage/overview）需要直接读 memory.json 统计来源覆盖；
  // 它不服务业务读路径、不写 storage（overview 仍走 owner 隔离/脱敏）；显式评审登记，不是新增业务直读口。
  const allowed = new Set(['server/tomorrow/memory/backend.js', 'server/tomorrow/application/admin.js', 'server/tomorrow/application/ownerPurge.js', 'server/tomorrow/application/workOverview.js']);
  const offenders = [];
  const stripComments = (source) => source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n').map((line) => line.replace(/^\uFEFF?\s*\/\/[^\r\n]*/, '').replace(/([^:])\/\/[^\r\n]*/, '$1')).join('\n');
  const walk = (dir) => {
    for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const rel = dir + '/' + entry.name;
      if (entry.isDirectory()) { if (!['node_modules', '.next', 'data', '.git'].includes(entry.name)) walk(rel); continue; }
      if (!/\.(m?js)$/.test(entry.name) || /\.test\.mjs$/.test(entry.name)) continue;
      const source = stripComments(fs.readFileSync(path.join(root, rel), 'utf8'));
      if (!/(^|[^A-Za-z0-9_])(memory\.json|TOMORROW_MEMORY_PATH)/.test(source)) continue;
      if (!/readFileSync/.test(source)) continue;
      if (/readMemoryState|createMemoryBackend/.test(source)) continue; // 已收口到后端
      if (!allowed.has(rel)) offenders.push(rel);
    }
  };
  walk('server'); walk('app'); walk('lib');
  assert.deepEqual(offenders, [], '除存储后端/账号清除外不得直读 memory.json：' + offenders.join(', '));
});
