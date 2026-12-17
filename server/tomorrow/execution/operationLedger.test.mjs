// operationLedger.test.mjs —— Phase 1 持久化执行账本验收（migration 058 + operationLedger.js）。
// 覆盖：迁移 058 自动应用/表结构/唯一约束/down 可回滚；旧库（001–057）升级只补 058 且不丢旧数据；
//       新请求、重放、幂等冲突、operation 冲突、不同 owner 同 key 隔离、终态不可改、UNKNOWN 保持、
//       结果 JSON 校验、入参校验、BUSY 不抛且不半写、关闭重开与跨进程重启后持久。
// 隔离：STORE_DATA_DIR 指向 mkdtemp 临时目录（不碰仓库 data/ 与生产数据）；不启 HTTP、不联网、不调模型。
// 本模块不持有跨调用状态；测试互不清理对方数据，用独立 owner/operationId/key 前缀隔离。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'operation-ledger-'));
const STORE_DIR = path.join(TMP, 'store');
const DB_PATH = path.join(STORE_DIR, 'app.sqlite');
const MIGRATIONS_DIR = path.join(ROOT, 'server', 'data', 'migrations');
const LEDGER_PATH = path.join(ROOT, 'server', 'tomorrow', 'execution', 'operationLedger.js');
const LEDGER_URL = pathToFileURL(LEDGER_PATH).href;
const DOWN_PATH = path.join(MIGRATIONS_DIR, 'down', '058_operation_ledger.down.sql');

Object.assign(process.env, {
  STORE_BACKEND: 'sqlite',
  STORE_DATA_DIR: STORE_DIR,
  LEGACY_STORE_DIR: path.join(TMP, 'legacy'),
  TOMORROW_AUTHN_ENABLED: '0',
  TOMORROW_CANDIDATE_PIPELINE_ENABLED: '0',
  SCHEDULER_ENABLED: '0',
});
// sqlite.js / collect.js 在模块加载时用 process.cwd() 定位 migrations/fixtures；从任意目录执行测试都固定到仓库根。
if (process.cwd() !== ROOT) process.chdir(ROOT);
fs.mkdirSync(STORE_DIR, { recursive: true });

const ledger = await import('./operationLedger.js');
const {
  beginOperation, completeOperation, getOperation, findOperationByIdempotency,
  OPERATION_STATUSES, TERMINAL_OPERATION_STATUSES,
} = ledger;
const { ensureSqlite } = await import('../../store/sqlite.js');
const { DatabaseSync } = process.getBuiltinModule('node:sqlite');

const NOW = '2026-12-17T01:00:00.000Z';
const at = (seconds) => new Date(Date.parse(NOW) + seconds * 1000).toISOString();
const liveDb = () => ensureSqlite();
const rowById = (id) => liveDb().prepare('SELECT * FROM tomorrow_operation_ledger WHERE id = ?').get(id);
const countOwner = (owner) => liveDb().prepare('SELECT COUNT(*) AS c FROM tomorrow_operation_ledger WHERE owner_id = ?').get(owner).c;

// 以子进程（独立 Node 进程 / 独立 sqlite 连接）执行账本操作；子进程用 __LEDGER__ 前缀输出 JSON，避免与警告/日志混在一起。
function runChild(code, storeDir = STORE_DIR) {
  const result = spawnSync(process.execPath, ['--no-warnings', '--input-type=module', '-e', code], {
    cwd: ROOT,
    env: { ...process.env, STORE_DATA_DIR: storeDir, TOMORROW_AUTHN_ENABLED: '0' },
    encoding: 'utf8',
    timeout: 60000,
  });
  assert.equal(result.status, 0, '子进程失败：' + (result.stderr || result.stdout));
  const line = String(result.stdout).split(/\r?\n/).reverse().find((l) => l.startsWith('__LEDGER__'));
  assert.ok(line, '子进程输出缺 __LEDGER__ 标记；stdout=' + result.stdout + ' stderr=' + result.stderr);
  return JSON.parse(line.slice('__LEDGER__'.length));
}

// 先触发一次 ensureSqlite()：migrate() 自动应用 058，后续测试可直接查原始表。
ensureSqlite();

test.after(() => {
  try { globalThis.__todaySqlite?.close(); } catch { /* ignore */ }
  delete globalThis.__todaySqlite;
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* ignore */ }
});

// ==================== 0. 迁移 / 表结构 / down ====================
test('迁移 058 被 migrate() 自动应用：表/列/主键/唯一约束/索引齐备；down 在 down/ 子目录且可回滚重建', () => {
  assert.deepEqual([...OPERATION_STATUSES], ['pending', 'succeeded', 'failed', 'unknown', 'cancelled']);
  assert.deepEqual([...TERMINAL_OPERATION_STATUSES], ['succeeded', 'failed', 'unknown', 'cancelled']);

  const db = liveDb();
  const files = fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
  assert.ok(files.includes('058_operation_ledger.sql'));
  const versions = db.prepare('SELECT version FROM schema_migrations ORDER BY version').all().map((r) => r.version);
  assert.ok(versions.includes('058_operation_ledger.sql'), '058 必须记入 schema_migrations');
  assert.equal(versions.length, files.length, '所有迁移文件（含 058）均已登记');

  const cols = db.prepare("SELECT name, type, \"notnull\", pk, dflt_value FROM pragma_table_info('tomorrow_operation_ledger')").all();
  assert.deepEqual(cols.map((c) => c.name), [
    'id', 'owner_id', 'idempotency_key', 'kind', 'request_hash', 'status',
    'result_json', 'error_code', 'error_message', 'attempts', 'created_at', 'updated_at',
  ]);
  const col = (name) => cols.find((c) => c.name === name);
  assert.equal(col('id').pk, 1, 'id 必须是主键');
  for (const name of ['owner_id', 'idempotency_key', 'kind', 'request_hash', 'status', 'attempts', 'created_at', 'updated_at']) {
    assert.equal(Number(col(name).notnull), 1, name + ' 必须 NOT NULL');
  }
  for (const name of ['result_json', 'error_code', 'error_message']) {
    assert.equal(Number(col(name).notnull), 0, name + ' 必须可空');
  }
  assert.equal(col('status').dflt_value, "'pending'");
  assert.equal(String(col('attempts').dflt_value), '1');

  // UNIQUE(owner_id, idempotency_key)
  const indexes = db.prepare("PRAGMA index_list('tomorrow_operation_ledger')").all();
  const uniqueColumnSets = indexes.filter((i) => Number(i.unique) === 1).map((i) => db.prepare(`PRAGMA index_info('${i.name.replace(/'/g, "''")}')`).all().map((c) => c.name));
  assert.ok(uniqueColumnSets.some((set) => set.length === 2 && set.includes('owner_id') && set.includes('idempotency_key')), '缺 UNIQUE(owner_id, idempotency_key)：' + JSON.stringify(uniqueColumnSets));
  assert.ok(indexes.some((i) => i.name === 'idx_tomorrow_operation_ledger_owner_status'));
  assert.ok(indexes.some((i) => i.name === 'idx_tomorrow_operation_ledger_owner_updated'));

  // down：必须在 down/ 子目录（根目录 *.sql 会被 migrate 当正向迁移执行），并用独立临时库验证可执行/幂等/可重放。
  assert.ok(fs.existsSync(DOWN_PATH), '缺 down 文件');
  assert.ok(!fs.existsSync(path.join(MIGRATIONS_DIR, '058_operation_ledger.down.sql')), 'down 不能放迁移根目录');
  const downSql = fs.readFileSync(DOWN_PATH, 'utf8');
  assert.match(downSql, /DROP TABLE IF EXISTS tomorrow_operation_ledger/);
  assert.match(downSql, /DELETE FROM schema_migrations WHERE version = '058_operation_ledger\.sql'/);
  const forwardSql = fs.readFileSync(path.join(MIGRATIONS_DIR, '058_operation_ledger.sql'), 'utf8');

  const scratchDb = new DatabaseSync(path.join(TMP, 'down-check.sqlite'));
  try {
    scratchDb.exec('CREATE TABLE schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL)');
    scratchDb.exec(forwardSql);
    scratchDb.prepare('INSERT INTO schema_migrations(version, applied_at) VALUES (?, ?)').run('058_operation_ledger.sql', NOW);
    scratchDb.exec(downSql);
    assert.equal(scratchDb.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='tomorrow_operation_ledger'").get() ?? null, null, 'down 后表应不存在');
    assert.equal(scratchDb.prepare("SELECT COUNT(*) AS c FROM schema_migrations WHERE version='058_operation_ledger.sql'").get().c, 0, 'down 后必须清迁移登记行');
    scratchDb.exec(downSql); // 幂等：再执行一次不报错
    scratchDb.exec(forwardSql); // 回滚后可重新前滚
    assert.ok(scratchDb.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='tomorrow_operation_ledger'").get());
  } finally {
    scratchDb.close();
  }
});

// ==================== 1. 新请求 ====================
test('新请求：落 pending 行，createdAt=updatedAt=now、attempts=1、result/error 为空；get/find 读回同记录', () => {
  const input = { actor: 'owner-new', operationId: 'op-new-1', idempotencyKey: 'key-new-1', kind: 'calendar.create', requestHash: 'hash-new-1', now: NOW };
  const res = beginOperation(input);
  assert.equal(res.ok, true);
  assert.equal(res.status, 'started');
  const rec = res.record;
  assert.equal(rec.id, 'op-new-1');
  assert.equal(rec.operationId, 'op-new-1');
  assert.equal(rec.actor, 'owner-new');
  assert.equal(rec.ownerId, 'owner-new');
  assert.equal(rec.idempotencyKey, 'key-new-1');
  assert.equal(rec.kind, 'calendar.create');
  assert.equal(rec.requestHash, 'hash-new-1');
  assert.equal(rec.status, 'pending');
  assert.equal(rec.result, null);
  assert.equal(rec.errorCode, null);
  assert.equal(rec.errorMessage, null);
  assert.equal(rec.error, null);
  assert.equal(rec.attempts, 1);
  assert.equal(rec.createdAt, NOW);
  assert.equal(rec.updatedAt, NOW);
  assert.deepEqual(Object.keys(rec).sort(), [
    'actor', 'attempts', 'createdAt', 'error', 'errorCode', 'errorMessage', 'id', 'idempotencyKey',
    'kind', 'operationId', 'ownerId', 'requestHash', 'result', 'status', 'updatedAt',
  ]);

  const raw = rowById('op-new-1');
  assert.equal(raw.owner_id, 'owner-new');
  assert.equal(raw.idempotency_key, 'key-new-1');
  assert.equal(raw.kind, 'calendar.create');
  assert.equal(raw.request_hash, 'hash-new-1');
  assert.equal(raw.status, 'pending');
  assert.equal(raw.result_json, null);
  assert.equal(raw.error_code, null);
  assert.equal(raw.error_message, null);
  assert.equal(raw.attempts, 1);
  assert.equal(raw.created_at, NOW);
  assert.equal(raw.updated_at, NOW);

  assert.deepEqual(getOperation('owner-new', 'op-new-1'), rec);
  assert.deepEqual(findOperationByIdempotency('owner-new', 'key-new-1'), rec);

  // now 省略/数字 epoch/Date 均归一为 ISO；原样保存 actor/operationId/key（不 trim）。
  const auto = beginOperation({ actor: 'owner-new', operationId: 'op-new-auto-now', idempotencyKey: 'key-new-auto-now', kind: 'task.create', requestHash: 'hash-new-auto-now' });
  assert.equal(auto.ok, true);
  assert.match(auto.record.createdAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  assert.equal(auto.record.createdAt, auto.record.updatedAt);
  const numeric = beginOperation({ actor: 'owner-new', operationId: 'op-new-num-now', idempotencyKey: 'key-new-num-now', kind: 'task.create', requestHash: 'hash-new-num-now', now: Date.parse(NOW) });
  assert.equal(numeric.ok, true);
  assert.equal(numeric.record.createdAt, NOW);
  assert.equal(numeric.record.updatedAt, NOW);
});

// ==================== 2. 重放 ====================
test('重放：同 key 同 hash 同 operationId 同 kind → replay，零写入（attempts/updatedAt/行数不变）；已终态重放回终态记录', () => {
  const input = { actor: 'owner-replay', operationId: 'op-replay-1', idempotencyKey: 'key-replay-1', kind: 'task.create', requestHash: 'hash-replay-1', now: NOW };
  const first = beginOperation(input);
  assert.equal(first.ok, true);
  assert.equal(first.status, 'started');
  const rawFirst = rowById('op-replay-1');

  const again = beginOperation({ ...input, now: at(60) });
  assert.equal(again.ok, true);
  assert.equal(again.status, 'replay');
  assert.deepEqual(again.record, first.record, '重放不得更改 updatedAt/attempts/status 等');
  assert.equal(again.record.updatedAt, NOW);
  assert.equal(again.record.attempts, 1);
  assert.deepEqual(rowById('op-replay-1'), rawFirst, '重放不得写库');
  assert.equal(countOwner('owner-replay'), 1);

  // 同 key 同 hash 但省略 now 的自动时间重放，也不得改变任何字段。
  const againNoNow = beginOperation({ actor: input.actor, operationId: input.operationId, idempotencyKey: input.idempotencyKey, kind: input.kind, requestHash: input.requestHash });
  assert.equal(againNoNow.status, 'replay');
  assert.deepEqual(againNoNow.record, first.record);

  // 完成后重放：回原终态与结果，不重置 pending、不重复执行。
  const done = completeOperation({ actor: 'owner-replay', operationId: 'op-replay-1', status: 'succeeded', result: { receipt: 'r-1', version: 2 }, now: at(120) });
  assert.equal(done.ok, true);
  const afterDone = beginOperation({ ...input, now: at(180) });
  assert.equal(afterDone.ok, true);
  assert.equal(afterDone.status, 'replay');
  assert.deepEqual(afterDone.record, done.record);
  assert.equal(afterDone.record.status, 'succeeded');
  assert.deepEqual(afterDone.record.result, { receipt: 'r-1', version: 2 });
  assert.equal(afterDone.record.updatedAt, at(120));
  assert.equal(afterDone.record.attempts, 1);
  assert.equal(rowById('op-replay-1').status, 'succeeded');
  assert.equal(countOwner('owner-replay'), 1);
});

// ==================== 3. 冲突 ====================
test('冲突：同 key 不同 hash / 不同 opId 同 key → idempotency_conflict；同 opId 不同 key/kind → operation_conflict；不改原记录', () => {
  const base = { actor: 'owner-conflict', operationId: 'op-conflict-1', idempotencyKey: 'key-conflict-1', kind: 'calendar.create', requestHash: 'hash-conflict-1', now: NOW };
  assert.equal(beginOperation(base).status, 'started');
  const before = getOperation('owner-conflict', 'op-conflict-1');

  // 1) 同 key 不同 hash（同 opId）
  const hashDiff = beginOperation({ ...base, requestHash: 'hash-conflict-2' });
  assert.equal(hashDiff.ok, false);
  assert.equal(hashDiff.code, 'idempotency_conflict');
  // 2) 同 key 不同 hash + 新 opId
  const keyDiffHash = beginOperation({ ...base, operationId: 'op-conflict-2', requestHash: 'hash-conflict-2' });
  assert.equal(keyDiffHash.ok, false);
  assert.equal(keyDiffHash.code, 'idempotency_conflict');
  // 3) 已有不同 operationId 同 key（hash 相同）
  const otherOp = beginOperation({ ...base, operationId: 'op-conflict-2' });
  assert.equal(otherOp.ok, false);
  assert.equal(otherOp.code, 'idempotency_conflict');
  // 4) 同 opId 不同 key（同 hash/kind）
  const keyDiff = beginOperation({ ...base, idempotencyKey: 'key-conflict-2' });
  assert.equal(keyDiff.ok, false);
  assert.equal(keyDiff.code, 'operation_conflict');
  // 5) 同 opId 同 key 同 hash 不同 kind
  const kindDiff = beginOperation({ ...base, kind: 'task.create' });
  assert.equal(kindDiff.ok, false);
  assert.equal(kindDiff.code, 'operation_conflict');
  // 6) 其他 owner 复用同 opId（全局主键）→ operation_conflict，且不回传原记录、不可读
  const crossOwner = beginOperation({ ...base, actor: 'owner-conflict-b' });
  assert.equal(crossOwner.ok, false);
  assert.equal(crossOwner.code, 'operation_conflict');
  assert.equal('record' in crossOwner, false, '冲突响应不得泄漏其他 owner 的记录');
  assert.equal(getOperation('owner-conflict-b', 'op-conflict-1'), null);
  assert.equal(findOperationByIdempotency('owner-conflict-b', 'key-conflict-1'), null);

  // 原记录毫发无损，未多出行
  assert.deepEqual(getOperation('owner-conflict', 'op-conflict-1'), before);
  assert.equal(countOwner('owner-conflict'), 1);
  assert.equal(countOwner('owner-conflict-b'), 0);

  // 不同 owner 用同一个 key 是允许的（隔离命名空间）；冲突响应之外的 owner-b 新 op 正常 started。
  const otherOwnerSameKey = beginOperation({ ...base, actor: 'owner-conflict-b', operationId: 'op-conflict-b1', requestHash: 'hash-conflict-b1' });
  assert.equal(otherOwnerSameKey.ok, true);
  assert.equal(otherOwnerSameKey.status, 'started');
  assert.equal(otherOwnerSameKey.record.ownerId, 'owner-conflict-b');
  assert.equal(countOwner('owner-conflict-b'), 1);
});

// ==================== 4. 不同 owner 隔离 ====================
test('不同 owner 同 key 隔离：各自 started、find 各回各家；跨 owner get/complete 不可见且不改对方', () => {
  const a = beginOperation({ actor: 'owner-iso-a', operationId: 'op-iso-a', idempotencyKey: 'shared-iso-key', kind: 'calendar.create', requestHash: 'hash-iso-a', now: NOW });
  const b = beginOperation({ actor: 'owner-iso-b', operationId: 'op-iso-b', idempotencyKey: 'shared-iso-key', kind: 'calendar.create', requestHash: 'hash-iso-b', now: NOW });
  assert.equal(a.ok, true); assert.equal(a.status, 'started');
  assert.equal(b.ok, true); assert.equal(b.status, 'started');
  assert.equal(a.record.ownerId, 'owner-iso-a');
  assert.equal(b.record.ownerId, 'owner-iso-b');

  assert.equal(findOperationByIdempotency('owner-iso-a', 'shared-iso-key').operationId, 'op-iso-a');
  assert.equal(findOperationByIdempotency('owner-iso-b', 'shared-iso-key').operationId, 'op-iso-b');
  assert.equal(findOperationByIdempotency('owner-iso-b', 'shared-iso-key').requestHash, 'hash-iso-b');

  // 跨 owner 读：null
  assert.equal(getOperation('owner-iso-b', 'op-iso-a'), null);
  assert.equal(getOperation('owner-iso-a', 'op-iso-b'), null);
  // 跨 owner 完成：not_found，且不改 A
  const crossComplete = completeOperation({ actor: 'owner-iso-b', operationId: 'op-iso-a', status: 'failed', error: { code: 'HIJACK' }, now: at(60) });
  assert.equal(crossComplete.ok, false);
  assert.equal(crossComplete.code, 'not_found');
  assert.equal(getOperation('owner-iso-a', 'op-iso-a').status, 'pending');
  assert.equal(getOperation('owner-iso-a', 'op-iso-a').error, null);

  // A 完成不影响 B（同 key 的 B 仍 pending）
  const doneA = completeOperation({ actor: 'owner-iso-a', operationId: 'op-iso-a', status: 'succeeded', result: { by: 'a' }, now: at(60) });
  assert.equal(doneA.ok, true);
  const stillB = getOperation('owner-iso-b', 'op-iso-b');
  assert.equal(stillB.status, 'pending');
  assert.equal(stillB.result, null);
  assert.equal(getOperation('owner-iso-a', 'op-iso-a').status, 'succeeded');

  // 同 key 各自重放仍回各自记录
  const replayA = beginOperation({ actor: 'owner-iso-a', operationId: 'op-iso-a', idempotencyKey: 'shared-iso-key', kind: 'calendar.create', requestHash: 'hash-iso-a' });
  const replayB = beginOperation({ actor: 'owner-iso-b', operationId: 'op-iso-b', idempotencyKey: 'shared-iso-key', kind: 'calendar.create', requestHash: 'hash-iso-b' });
  assert.equal(replayA.status, 'replay'); assert.equal(replayA.record.operationId, 'op-iso-a'); assert.equal(replayA.record.status, 'succeeded');
  assert.equal(replayB.status, 'replay'); assert.equal(replayB.record.operationId, 'op-iso-b'); assert.equal(replayB.record.status, 'pending');
});

// ==================== 5. 终态不可改 ====================
test('终态不可改（succeeded）：落 result/updatedAt；重复同终态幂等回原记录；异终态 terminal_conflict；DB 原样', () => {
  const input = { actor: 'owner-done', operationId: 'op-done-1', idempotencyKey: 'key-done-1', kind: 'calendar.create', requestHash: 'hash-done-1', now: NOW };
  assert.equal(beginOperation(input).status, 'started');
  const result = { ok: true, receipt: { id: 'ev-1', n: 2 }, tags: ['a', null, true] };
  const done = completeOperation({ actor: 'owner-done', operationId: 'op-done-1', status: 'succeeded', result, now: at(5) });
  assert.equal(done.ok, true);
  assert.equal(done.record.status, 'succeeded');
  assert.deepEqual(done.record.result, result);
  assert.equal(done.record.errorCode, null);
  assert.equal(done.record.errorMessage, null);
  assert.equal(done.record.error, null);
  assert.equal(done.record.createdAt, NOW);
  assert.equal(done.record.updatedAt, at(5));
  assert.equal(done.record.attempts, 1);

  const raw = rowById('op-done-1');
  assert.equal(raw.status, 'succeeded');
  assert.equal(raw.result_json, JSON.stringify(result));
  assert.equal(raw.error_code, null);
  assert.equal(raw.error_message, null);
  assert.equal(raw.updated_at, at(5));
  assert.equal(raw.created_at, NOW);

  // 重复同终态（即使换 result/error/now）→ ok:true 原记录，DB 一字不改
  const repeat = completeOperation({ actor: 'owner-done', operationId: 'op-done-1', status: 'succeeded', result: { replaced: true }, error: { code: 'IGNORED', message: 'ignored' }, now: at(600) });
  assert.equal(repeat.ok, true);
  assert.deepEqual(repeat.record, done.record);
  assert.deepEqual(rowById('op-done-1'), raw);

  // 异终态 → terminal_conflict，DB 不改，附原记录
  for (const status of ['failed', 'unknown', 'cancelled']) {
    const bad = completeOperation({ actor: 'owner-done', operationId: 'op-done-1', status, result: { replaced: true }, error: { code: 'X', message: 'Y' }, now: at(1200) });
    assert.equal(bad.ok, false);
    assert.equal(bad.code, 'terminal_conflict');
    assert.equal(bad.currentStatus, 'succeeded');
    assert.equal(bad.record.status, 'succeeded');
    assert.deepEqual(bad.record.result, result);
    assert.deepEqual(rowById('op-done-1'), raw);
  }
  assert.deepEqual(getOperation('owner-done', 'op-done-1'), done.record);
  assert.equal(countOwner('owner-done'), 1);
});

test('complete：pending→failed（error 归一为 code/message）与 pending→cancelled；目标状态非法、not_found、跨 owner 边界', () => {
  // failed：{code,message} 入库；result 允许同时保留部分结果；额外字段不落库。
  assert.equal(beginOperation({ actor: 'owner-fail', operationId: 'op-fail-1', idempotencyKey: 'key-fail-1', kind: 'task.create', requestHash: 'hash-fail-1', now: NOW }).status, 'started');
  const failed = completeOperation({ actor: 'owner-fail', operationId: 'op-fail-1', status: 'failed', error: { code: 'UPSTREAM_TIMEOUT', message: 'provider timed out', extra: 'ignored' }, result: { partial: true }, now: at(1) });
  assert.equal(failed.ok, true);
  assert.equal(failed.record.status, 'failed');
  assert.equal(failed.record.errorCode, 'UPSTREAM_TIMEOUT');
  assert.equal(failed.record.errorMessage, 'provider timed out');
  assert.deepEqual(failed.record.error, { code: 'UPSTREAM_TIMEOUT', message: 'provider timed out' });
  assert.deepEqual(failed.record.result, { partial: true });
  assert.equal(failed.record.updatedAt, at(1));
  const rawFailed = rowById('op-fail-1');
  assert.equal(rawFailed.status, 'failed');
  assert.equal(rawFailed.error_code, 'UPSTREAM_TIMEOUT');
  assert.equal(rawFailed.error_message, 'provider timed out');
  assert.equal(rawFailed.result_json, JSON.stringify({ partial: true }));
  assert.equal(rawFailed.updated_at, at(1));

  // 重复 failed（换 error/now）→ 幂等回原记录；改 succeeded → terminal_conflict。
  const repeatFailed = completeOperation({ actor: 'owner-fail', operationId: 'op-fail-1', status: 'failed', error: { code: 'OTHER', message: 'changed' }, now: at(9) });
  assert.equal(repeatFailed.ok, true);
  assert.deepEqual(repeatFailed.record, failed.record);
  assert.deepEqual(rowById('op-fail-1'), rawFailed);
  const flip = completeOperation({ actor: 'owner-fail', operationId: 'op-fail-1', status: 'succeeded', result: { ok: true } });
  assert.equal(flip.ok, false);
  assert.equal(flip.code, 'terminal_conflict');
  assert.equal(flip.currentStatus, 'failed');
  assert.equal(flip.record.status, 'failed');

  // cancelled：无 result/error；重复 cancelled 幂等；改 succeeded 拒绝。
  assert.equal(beginOperation({ actor: 'owner-fail', operationId: 'op-cancel-1', idempotencyKey: 'key-cancel-1', kind: 'task.create', requestHash: 'hash-cancel-1', now: NOW }).status, 'started');
  const cancelled = completeOperation({ actor: 'owner-fail', operationId: 'op-cancel-1', status: 'cancelled', now: at(2) });
  assert.equal(cancelled.ok, true);
  assert.equal(cancelled.record.status, 'cancelled');
  assert.equal(cancelled.record.result, null);
  assert.equal(cancelled.record.error, null);
  assert.equal(cancelled.record.updatedAt, at(2));
  assert.equal(rowById('op-cancel-1').status, 'cancelled');
  const repeatCancelled = completeOperation({ actor: 'owner-fail', operationId: 'op-cancel-1', status: 'cancelled', result: { ignored: true }, now: at(9) });
  assert.equal(repeatCancelled.ok, true);
  assert.deepEqual(repeatCancelled.record, cancelled.record);
  const uncancel = completeOperation({ actor: 'owner-fail', operationId: 'op-cancel-1', status: 'succeeded', result: {} });
  assert.equal(uncancel.ok, false);
  assert.equal(uncancel.code, 'terminal_conflict');

  // error 传字符串 → 仅 code；message 为 null。
  assert.equal(beginOperation({ actor: 'owner-fail', operationId: 'op-strerr-1', idempotencyKey: 'key-strerr-1', kind: 'task.create', requestHash: 'hash-strerr-1', now: NOW }).status, 'started');
  const strErr = completeOperation({ actor: 'owner-fail', operationId: 'op-strerr-1', status: 'failed', error: 'E_STRING', now: at(3) });
  assert.equal(strErr.ok, true);
  assert.equal(strErr.record.errorCode, 'E_STRING');
  assert.equal(strErr.record.errorMessage, null);
  assert.deepEqual(strErr.record.error, { code: 'E_STRING', message: null });

  // 目标状态必须是四个终态之一；pending/started/大写/空/缺失全部 invalid_status，且原 pending 行不动。
  assert.equal(beginOperation({ actor: 'owner-fail', operationId: 'op-status-1', idempotencyKey: 'key-status-1', kind: 'task.create', requestHash: 'hash-status-1', now: NOW }).status, 'started');
  const rawPending = rowById('op-status-1');
  for (const status of ['pending', 'started', 'SUCCEEDED', '', undefined, null, 'done', 1]) {
    const bad = completeOperation({ actor: 'owner-fail', operationId: 'op-status-1', status, result: { x: 1 }, now: at(5) });
    assert.equal(bad.ok, false, 'status=' + String(status));
    assert.equal(bad.code, 'invalid_status', 'status=' + String(status));
  }
  assert.deepEqual(rowById('op-status-1'), rawPending);
  assert.equal(getOperation('owner-fail', 'op-status-1').status, 'pending');

  // not_found：不存在 / 跨 owner 均 not_found；不改任何记录。
  const missing = completeOperation({ actor: 'owner-fail', operationId: 'op-missing', status: 'succeeded', result: {} });
  assert.equal(missing.ok, false);
  assert.equal(missing.code, 'not_found');
  const cross = completeOperation({ actor: 'owner-other', operationId: 'op-status-1', status: 'succeeded', result: {} });
  assert.equal(cross.ok, false);
  assert.equal(cross.code, 'not_found');
  assert.deepEqual(rowById('op-status-1'), rawPending);
});

// ==================== 6. UNKNOWN 保持 ====================
test('UNKNOWN 保持：complete unknown 固定 status/result/error；begin 重放不回退 pending；改 succeeded/failed/cancelled 全被拒', () => {
  const input = { actor: 'owner-unknown', operationId: 'op-unknown-1', idempotencyKey: 'key-unknown-1', kind: 'calendar.update', requestHash: 'hash-unknown-1', now: NOW };
  assert.equal(beginOperation(input).status, 'started');
  const t2 = at(2);
  const unknown = completeOperation({
    actor: 'owner-unknown', operationId: 'op-unknown-1', status: 'unknown',
    result: { maybeApplied: true, eventId: 'ev-9' },
    error: { code: 'WRITE_OUTCOME_UNKNOWN', message: 'write may have landed; read-back unavailable' },
    now: t2,
  });
  assert.equal(unknown.ok, true);
  assert.equal(unknown.record.status, 'unknown');
  assert.deepEqual(unknown.record.result, { maybeApplied: true, eventId: 'ev-9' });
  assert.deepEqual(unknown.record.error, { code: 'WRITE_OUTCOME_UNKNOWN', message: 'write may have landed; read-back unavailable' });
  assert.equal(unknown.record.updatedAt, t2);
  const rawUnknown = rowById('op-unknown-1');
  assert.equal(rawUnknown.status, 'unknown');
  assert.equal(rawUnknown.result_json, JSON.stringify({ maybeApplied: true, eventId: 'ev-9' }));
  assert.equal(rawUnknown.error_code, 'WRITE_OUTCOME_UNKNOWN');
  assert.equal(rawUnknown.error_message, 'write may have landed; read-back unavailable');
  assert.equal(rawUnknown.updated_at, t2);

  // begin 同 key 同 hash → replay：不回退 pending、不清 result/error/时间。
  const replay = beginOperation({ ...input, now: at(3) });
  assert.equal(replay.ok, true);
  assert.equal(replay.status, 'replay');
  assert.deepEqual(replay.record, unknown.record);
  assert.equal(rowById('op-unknown-1').status, 'unknown');
  assert.equal(rowById('op-unknown-1').updated_at, t2);

  // 试图把 unknown 改写为任何其他终态 → 全部 terminal_conflict，保持 unknown。
  for (const status of ['succeeded', 'failed', 'cancelled']) {
    const bad = completeOperation({ actor: 'owner-unknown', operationId: 'op-unknown-1', status, result: { overwritten: true }, error: { code: 'OVERWRITE', message: 'should not land' }, now: at(4) });
    assert.equal(bad.ok, false, status);
    assert.equal(bad.code, 'terminal_conflict', status);
    assert.equal(bad.currentStatus, 'unknown');
    assert.equal(bad.record.status, 'unknown');
    assert.deepEqual(rowById('op-unknown-1'), rawUnknown);
  }

  // 重复 unknown（换 result/error/now）→ 幂等回原记录，原 result/error 不被替换。
  const repeat = completeOperation({ actor: 'owner-unknown', operationId: 'op-unknown-1', status: 'unknown', result: { other: true }, error: { code: 'OTHER', message: 'changed' }, now: at(5) });
  assert.equal(repeat.ok, true);
  assert.deepEqual(repeat.record, unknown.record);
  const stored = getOperation('owner-unknown', 'op-unknown-1');
  assert.equal(stored.status, 'unknown');
  assert.deepEqual(stored.result, { maybeApplied: true, eventId: 'ev-9' });
  assert.deepEqual(stored.error, { code: 'WRITE_OUTCOME_UNKNOWN', message: 'write may have landed; read-back unavailable' });
  assert.equal(stored.updatedAt, t2);
  assert.deepEqual(rowById('op-unknown-1'), rawUnknown);
});

// ==================== 7. result JSON 校验 ====================
test('result 必须可 JSON 序列化：循环/BigInt/NaN/Infinity/函数/symbol 拒绝且不落库；纯 JSON 往返保真', () => {
  assert.equal(beginOperation({ actor: 'owner-json', operationId: 'op-json-1', idempotencyKey: 'key-json-1', kind: 'task.create', requestHash: 'hash-json-1', now: NOW }).status, 'started');
  const circular = { name: 'loop' }; circular.self = circular;
  const badResults = [
    circular, { n: 10n }, { n: NaN }, { n: Infinity }, { n: -Infinity }, { f: () => 1 }, { s: Symbol('x') },
    [1, undefined, () => 2], { nested: { bad: 1n } }, new Number(NaN),
  ];
  for (const result of badResults) {
    const bad = completeOperation({ actor: 'owner-json', operationId: 'op-json-1', status: 'succeeded', result, now: at(1) });
    assert.equal(bad.ok, false, '应拒绝：' + Object.prototype.toString.call(result));
    assert.equal(bad.code, 'invalid_result');
  }
  // 顶层函数/ Symbol 也拒绝；顶层 undefined 视为未提供（合法 → result null）。
  for (const result of [() => 1, Symbol('x'), 10n]) {
    const bad = completeOperation({ actor: 'owner-json', operationId: 'op-json-1', status: 'succeeded', result });
    assert.equal(bad.code, 'invalid_result');
  }
  // 以上全部拒绝后仍是 pending、无 result、updatedAt 未动。
  const pendingRaw = rowById('op-json-1');
  assert.equal(pendingRaw.status, 'pending');
  assert.equal(pendingRaw.result_json, null);
  assert.equal(pendingRaw.updated_at, NOW);

  // 合法纯 JSON：对象/数组/字符串/有限数字/布尔/null/Unicode/转义/嵌套空容器 → 往返保真。
  const good = { text: '中文 😀 "quoted" \\ back\nline', n: -1.5, zero: 0, t: true, f: false, nil: null, arr: [1, '2', { deep: [null, true] }], empty: {} };
  const done = completeOperation({ actor: 'owner-json', operationId: 'op-json-1', status: 'succeeded', result: good, now: at(2) });
  assert.equal(done.ok, true);
  assert.deepEqual(done.record.result, good);
  assert.deepEqual(getOperation('owner-json', 'op-json-1').result, good);
  assert.deepEqual(JSON.parse(rowById('op-json-1').result_json), good);

  // result 省略或 null → result null（合法）。
  assert.equal(beginOperation({ actor: 'owner-json', operationId: 'op-json-2', idempotencyKey: 'key-json-2', kind: 'task.create', requestHash: 'hash-json-2', now: NOW }).status, 'started');
  const nullDone = completeOperation({ actor: 'owner-json', operationId: 'op-json-2', status: 'succeeded', result: null, now: at(3) });
  assert.equal(nullDone.ok, true);
  assert.equal(nullDone.record.result, null);

  // 标准 JSON.stringify 语义：Date 经 toJSON 变成 ISO 字符串；对象里的 undefined 被省略（不报错）。
  assert.equal(beginOperation({ actor: 'owner-json', operationId: 'op-json-3', idempotencyKey: 'key-json-3', kind: 'task.create', requestHash: 'hash-json-3', now: NOW }).status, 'started');
  const stdDone = completeOperation({ actor: 'owner-json', operationId: 'op-json-3', status: 'succeeded', result: { when: new Date(NOW), keep: 1, optional: undefined }, now: at(4) });
  assert.equal(stdDone.ok, true);
  assert.deepEqual(stdDone.record.result, { when: NOW, keep: 1 });

  // error 形状非法（数字/数组/含不可转字符串的 code）→ invalid_error，行仍 pending。
  assert.equal(beginOperation({ actor: 'owner-json', operationId: 'op-json-4', idempotencyKey: 'key-json-4', kind: 'task.create', requestHash: 'hash-json-4', now: NOW }).status, 'started');
  for (const error of [42, [], { code: { nested: true } }, { message: [] }]) {
    const badError = completeOperation({ actor: 'owner-json', operationId: 'op-json-4', status: 'failed', error, now: at(5) });
    assert.equal(badError.ok, false);
    assert.equal(badError.code, 'invalid_error');
  }
  assert.equal(rowById('op-json-4').status, 'pending');
  assert.equal(rowById('op-json-4').updated_at, NOW);
});

// ==================== 8. 入参校验 ====================
test('入参校验：非法 actor/operationId/idempotencyKey/kind/requestHash/now 拒绝且不落库；读接口非法入参返回 null', () => {
  const base = { actor: 'owner-valid', operationId: 'op-valid-1', idempotencyKey: 'key-valid-1', kind: 'task.create', requestHash: 'hash-valid-1', now: NOW };
  const cases = [
    [{ ...base, actor: undefined }, 'invalid_actor'],
    [{ ...base, actor: '' }, 'invalid_actor'],
    [{ ...base, actor: '   ' }, 'invalid_actor'],
    [{ ...base, actor: 123 }, 'invalid_actor'],
    [{ ...base, operationId: '' }, 'invalid_operation_id'],
    [{ ...base, operationId: '  ' }, 'invalid_operation_id'],
    [{ ...base, operationId: 7 }, 'invalid_operation_id'],
    [{ ...base, idempotencyKey: '' }, 'invalid_idempotency_key'],
    [{ ...base, idempotencyKey: null }, 'invalid_idempotency_key'],
    [{ ...base, kind: '' }, 'invalid_kind'],
    [{ ...base, kind: undefined }, 'invalid_kind'],
    [{ ...base, requestHash: '' }, 'invalid_request_hash'],
    [{ ...base, requestHash: null }, 'invalid_request_hash'],
    [{ ...base, now: 'not-a-date' }, 'invalid_now'],
    [{ ...base, now: NaN }, 'invalid_now'],
  ];
  for (const [input, code] of cases) {
    const res = beginOperation(input);
    assert.equal(res.ok, false, JSON.stringify(input));
    assert.equal(res.code, code, JSON.stringify(input));
  }
  assert.equal(beginOperation().code, 'invalid_actor');
  assert.equal(beginOperation(null).code, 'invalid_input');
  assert.equal(beginOperation([]).code, 'invalid_input');
  assert.equal(beginOperation('x').code, 'invalid_input');
  assert.equal(countOwner('owner-valid'), 0, '被拒绝的请求不得落库');

  // complete 的入参校验
  assert.equal(completeOperation().code, 'invalid_actor');
  assert.equal(completeOperation(null).code, 'invalid_input');
  assert.equal(completeOperation({ status: 'succeeded' }).code, 'invalid_actor');
  assert.equal(completeOperation({ actor: 'owner-valid', operationId: '', status: 'succeeded' }).code, 'invalid_operation_id');
  assert.equal(completeOperation({ actor: 'owner-valid', operationId: 'op-x', status: 'succeeded', now: 'bad' }).code, 'invalid_now');
  assert.equal(countOwner('owner-valid'), 0);

  // 同组字段合法 → 可以开始（证明上面的拒绝无半写）；读接口非法入参/不存在/跨 owner → null。
  const ok = beginOperation(base);
  assert.equal(ok.ok, true);
  assert.equal(ok.status, 'started');
  assert.equal(getOperation(), null);
  assert.equal(getOperation('owner-valid'), null);
  assert.equal(getOperation('owner-valid', ''), null);
  assert.equal(getOperation(null, 'op-valid-1'), null);
  assert.equal(getOperation('owner-valid', 'op-none'), null);
  assert.equal(findOperationByIdempotency('owner-valid'), null);
  assert.equal(findOperationByIdempotency('owner-valid', ''), null);
  assert.equal(findOperationByIdempotency(null, 'key-valid-1'), null);
  assert.equal(findOperationByIdempotency('owner-valid', 'key-valid-1').operationId, 'op-valid-1');
  assert.equal(findOperationByIdempotency('someone-else', 'key-valid-1'), null);
});

// ==================== 9. 重启后持久 ====================
test('重启后持久：关闭并重置共享连接后记录仍在；同请求重放仍 replay；独立子进程可读回并在重启后写新记录', () => {
  const input = { actor: 'owner-restart', operationId: 'op-restart-1', idempotencyKey: 'key-restart-1', kind: 'calendar.update', requestHash: 'hash-restart-1', now: NOW };
  assert.equal(beginOperation(input).status, 'started');
  const done = completeOperation({ actor: 'owner-restart', operationId: 'op-restart-1', status: 'succeeded', result: { items: [1, 2, 3], text: '重启后还在' }, now: at(7) });
  assert.equal(done.ok, true);

  // 模拟进程内重启：关闭共享连接并删除 globalThis 单例；下次调用 sqlite.js 会新建连接并幂等重跑 ensure/migrate。
  assert.ok(globalThis.__todaySqlite, '前置：共享连接已建立');
  globalThis.__todaySqlite.close();
  delete globalThis.__todaySqlite;
  const reopened = getOperation('owner-restart', 'op-restart-1');
  assert.deepEqual(reopened, done.record, '关闭重开后记录（status/result/时间）必须原样');
  assert.ok(globalThis.__todaySqlite, '读路径应已重新建立共享连接');
  assert.deepEqual(findOperationByIdempotency('owner-restart', 'key-restart-1'), done.record);
  const replay = beginOperation(input);
  assert.equal(replay.ok, true);
  assert.equal(replay.status, 'replay');
  assert.deepEqual(replay.record, done.record);
  assert.equal(rowById('op-restart-1').status, 'succeeded');
  assert.equal(rowById('op-restart-1').updated_at, at(7));

  // 跨进程重启：全新 Node 进程（同一 STORE_DATA_DIR）读回旧记录，并新建/完成一条新记录；父进程再读回。
  const code = [
    'const l = await import(' + JSON.stringify(LEDGER_URL) + ');',
    "const got = l.getOperation('owner-restart', 'op-restart-1');",
    "const found = l.findOperationByIdempotency('owner-restart', 'key-restart-1');",
    "const replay = l.beginOperation({ actor: 'owner-restart', operationId: 'op-restart-1', idempotencyKey: 'key-restart-1', kind: 'calendar.update', requestHash: 'hash-restart-1', now: '2026-12-17T02:00:00.000Z' });",
    "const begun = l.beginOperation({ actor: 'owner-restart', operationId: 'op-restart-child', idempotencyKey: 'key-restart-child', kind: 'task.create', requestHash: 'hash-restart-child', now: '2026-12-17T02:00:01.000Z' });",
    "const completed = l.completeOperation({ actor: 'owner-restart', operationId: 'op-restart-child', status: 'succeeded', result: { fromChild: true }, now: '2026-12-17T02:00:02.000Z' });",
    "process.stdout.write('__LEDGER__' + JSON.stringify({ got, found, replay, begun, completed }) + '\\n');",
  ].join('\n');
  const child = runChild(code);
  assert.deepEqual(child.got, done.record);
  assert.deepEqual(child.found, done.record);
  assert.equal(child.replay.ok, true);
  assert.equal(child.replay.status, 'replay');
  assert.deepEqual(child.replay.record, done.record);
  assert.equal(child.begun.ok, true);
  assert.equal(child.begun.status, 'started');
  assert.equal(child.completed.ok, true);
  assert.equal(child.completed.record.status, 'succeeded');

  const fromChild = getOperation('owner-restart', 'op-restart-child');
  assert.equal(fromChild.status, 'succeeded');
  assert.deepEqual(fromChild.result, { fromChild: true });
  assert.equal(fromChild.updatedAt, '2026-12-17T02:00:02.000Z');
  assert.equal(countOwner('owner-restart'), 2);
});

test('旧库升级：只应用过 001–057 的旧库经 migrate() 自动只补 058；旧表数据保留；账本可用', () => {
  const legacyDir = path.join(TMP, 'legacy-store');
  fs.mkdirSync(legacyDir, { recursive: true });
  const legacyDbPath = path.join(legacyDir, 'app.sqlite');
  const files = fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
  const before058 = files.filter((f) => f < '058_operation_ledger.sql');
  assert.ok(before058.length >= 57 && before058.length < files.length);

  // 用原始连接复刻升级前的旧库：schema_migrations 只登记 001–057，并写入一条旧业务数据。
  const legacy = new DatabaseSync(legacyDbPath);
  try {
    legacy.exec('PRAGMA journal_mode = WAL');
    legacy.exec('PRAGMA busy_timeout = 3000');
    legacy.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL)');
    const mark = legacy.prepare('INSERT INTO schema_migrations(version, applied_at) VALUES (?, ?)');
    for (const file of before058) {
      const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
      legacy.exec('BEGIN');
      try {
        legacy.exec(sql);
        mark.run(file, '2026-12-01T00:00:00.000Z');
        legacy.exec('COMMIT');
      } catch (error) {
        try { legacy.exec('ROLLBACK'); } catch { /* ignore */ }
        throw new Error('旧库构建失败 ' + file + ' :: ' + error.message);
      }
    }
    legacy.prepare('INSERT INTO tomorrow_schedule_events(id, title, start_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run('legacy-ev-1', '旧库已有日程', '2026-12-20T09:00:00.000Z', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z');
    assert.equal(legacy.prepare("SELECT COUNT(*) AS c FROM sqlite_master WHERE type='table' AND name='tomorrow_operation_ledger'").get().c, 0, '升级前旧库没有 058 表');
    assert.equal(legacy.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c, before058.length);
  } finally {
    legacy.close();
  }

  // 以旧库目录启动账本（新进程）：ensureSqlite() → migrate() 应自动只补 058 并保留旧行。
  const code = [
    'const l = await import(' + JSON.stringify(LEDGER_URL) + ');',
    "const begun = l.beginOperation({ actor: 'owner-legacy', operationId: 'op-legacy-1', idempotencyKey: 'key-legacy-1', kind: 'calendar.create', requestHash: 'hash-legacy-1', now: '2026-12-17T03:00:00.000Z' });",
    "const completed = l.completeOperation({ actor: 'owner-legacy', operationId: 'op-legacy-1', status: 'succeeded', result: { upgraded: true }, now: '2026-12-17T03:00:01.000Z' });",
    "const read = l.getOperation('owner-legacy', 'op-legacy-1');",
    "process.stdout.write('__LEDGER__' + JSON.stringify({ begun, completed, read }) + '\\n');",
  ].join('\n');
  const child = runChild(code, legacyDir);
  assert.equal(child.begun.ok, true);
  assert.equal(child.begun.status, 'started');
  assert.equal(child.completed.ok, true);
  assert.deepEqual(child.read.result, { upgraded: true });

  const after = new DatabaseSync(legacyDbPath);
  try {
    const versions = after.prepare('SELECT version FROM schema_migrations ORDER BY version').all().map((r) => r.version);
    assert.deepEqual(versions, files, '升级后：旧 57 条登记保留 + 仅新增 058');
    const oldRow = after.prepare('SELECT * FROM tomorrow_schedule_events WHERE id = ?').get('legacy-ev-1');
    assert.ok(oldRow, '旧业务数据必须保留');
    assert.equal(oldRow.title, '旧库已有日程');
    assert.equal(oldRow.deleted_at, null);
    assert.equal(after.prepare('SELECT COUNT(*) AS c FROM tomorrow_schedule_events').get().c, 1);
    const ledgerRow = after.prepare('SELECT * FROM tomorrow_operation_ledger WHERE id = ?').get('op-legacy-1');
    assert.ok(ledgerRow, '旧库升级后账本表应可用');
    assert.equal(ledgerRow.owner_id, 'owner-legacy');
    assert.equal(ledgerRow.status, 'succeeded');
    assert.equal(ledgerRow.result_json, JSON.stringify({ upgraded: true }));
    assert.equal(after.prepare("SELECT COUNT(*) AS c FROM sqlite_master WHERE type='table' AND name='tomorrow_operation_ledger'").get().c, 1);
  } finally {
    after.close();
  }
});

// ==================== 10. 事务 / BUSY ====================
test('BUSY：外部连接持有写锁时返回 storage_busy（不抛、不落半写、可重试）；锁释放后同请求正常 started', () => {
  const shared = ensureSqlite();
  const previousTimeout = shared.prepare('PRAGMA busy_timeout').get().timeout;
  const locker = new DatabaseSync(DB_PATH);
  locker.exec('PRAGMA busy_timeout = 200');
  locker.exec('BEGIN IMMEDIATE');
  let elapsed = 0;
  try {
    shared.exec('PRAGMA busy_timeout = 25'); // 测试内缩短等待；生产为 sqlite.js 默认 3000ms + 本模块有界重试
    const t0 = Date.now();
    const blocked = beginOperation({ actor: 'owner-busy', operationId: 'op-busy-1', idempotencyKey: 'key-busy-1', kind: 'task.create', requestHash: 'hash-busy-1', now: NOW });
    elapsed = Date.now() - t0;
    assert.equal(blocked.ok, false, '持锁期间不得成功');
    assert.equal(blocked.code, 'storage_busy');
    assert.match(blocked.message, /busy/i);
    assert.ok(elapsed >= 20, '应等待 busy_timeout 后才放弃，实际 ' + elapsed + 'ms');
    assert.ok(elapsed < 2900, '不应长时间阻塞，实际 ' + elapsed + 'ms');
    // 无半写：账本查不到该请求（读在 WAL 下不被写锁阻塞）。
    assert.equal(getOperation('owner-busy', 'op-busy-1'), null);
    assert.equal(findOperationByIdempotency('owner-busy', 'key-busy-1'), null);
    assert.equal(rowById('op-busy-1') ?? null, null);
    assert.equal(countOwner('owner-busy'), 0);
  } finally {
    try { locker.exec('ROLLBACK'); } catch { /* ignore */ }
    try { locker.close(); } catch { /* ignore */ }
    shared.exec('PRAGMA busy_timeout = ' + Number(previousTimeout));
  }
  // 锁已释放：同一请求（同 key 同 hash）可正常开始，之前失败未占用 key。
  const retried = beginOperation({ actor: 'owner-busy', operationId: 'op-busy-1', idempotencyKey: 'key-busy-1', kind: 'task.create', requestHash: 'hash-busy-1', now: NOW });
  assert.equal(retried.ok, true);
  assert.equal(retried.status, 'started');
  assert.equal(retried.record.status, 'pending');
  assert.equal(rowById('op-busy-1').status, 'pending');
  assert.equal(countOwner('owner-busy'), 1);
});

test('多连接并发同 key：4 个独立子进程同时 begin 同一请求 → 恰好 1 个 started、其余 replay，账本仅 1 行', async () => {
  // 先让主进程完成建库/迁移，避免把“首启并发迁移”混入本用例（那属于 sqlite.js 的既有路径）。
  ensureSqlite();
  const { spawn } = await import('node:child_process');
  const childCode = [
    'const l = await import(' + JSON.stringify(LEDGER_URL) + ');',
    "const r = l.beginOperation({ actor: 'owner-race', operationId: 'op-race-1', idempotencyKey: 'key-race-1', kind: 'calendar.create', requestHash: 'hash-race-1', now: '2026-12-17T04:00:00.000Z' });",
    "process.stdout.write('__LEDGER__' + JSON.stringify(r) + '\\n');",
  ].join('\n');
  const runAsync = () => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--no-warnings', '--input-type=module', '-e', childCode], {
      cwd: ROOT, env: { ...process.env, STORE_DATA_DIR: STORE_DIR }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '', stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) return reject(new Error('race child exit ' + code + ': ' + stderr + stdout));
      const line = stdout.split(/\r?\n/).find((l) => l.startsWith('__LEDGER__'));
      if (!line) return reject(new Error('race child output 缺标记：' + stdout + stderr));
      try { resolve(JSON.parse(line.slice('__LEDGER__'.length))); } catch (error) { reject(error); }
    });
  });
  const results = await Promise.all([runAsync(), runAsync(), runAsync(), runAsync()]);
  for (const r of results) assert.equal(r.ok, true, JSON.stringify(r));
  const started = results.filter((r) => r.status === 'started');
  const replays = results.filter((r) => r.status === 'replay');
  assert.equal(started.length, 1, '并发同 key 只能有 1 个 started：' + JSON.stringify(results.map((r) => r.status)));
  assert.equal(replays.length, 3, '其余必须 replay：' + JSON.stringify(results.map((r) => r.status)));
  for (const r of results) assert.equal(r.record.operationId, 'op-race-1');
  assert.equal(countOwner('owner-race'), 1, '只能落 1 行');
  assert.equal(rowById('op-race-1').status, 'pending');
  assert.equal(getOperation('owner-race', 'op-race-1').requestHash, 'hash-race-1');
});
