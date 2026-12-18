// operationLedger.test.mjs —— Phase 1 持久化执行账本 + Phase 1.5A 原子凭证/核实记录验收
// （migration 058/060 + operationLedger.js）。
// Phase 1 覆盖：迁移 058 自动应用/表结构/唯一约束/down 可回滚；旧库（001–057）升级不丢旧数据；
//       新请求、重放、幂等冲突、operation 冲突、不同 owner 同 key 隔离、终态不可改、UNKNOWN 保持、
//       结果 JSON 校验、入参校验、BUSY 不抛且不半写、关闭重开与跨进程重启后持久。
// Phase 1.5A 追加：迁移 060 自动应用/旧库（001–059）升级/down 回滚重前滚；schedule_events 的
//       operation_id/operation_action 列；effect 表/触发器：create/update/cancel 同语句/同事务生成、
//       事务回滚则 effect 回滚、legacy 无 operation 写入不生成、重复 operation 不覆盖、多 operation→同实体；
//       verification：save/get、owner 隔离、不存在/跨 owner 拒绝、重复保存更新为最新、JSON 校验、
//       pending→unknown 后独立核实不改 ledger、fail-closed（损坏/存储故障）。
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
const SQLITE_URL = pathToFileURL(path.join(ROOT, 'server', 'store', 'sqlite.js')).href;
const DOWN_PATH = path.join(MIGRATIONS_DIR, 'down', '058_operation_ledger.down.sql');
const DOWN_PATH_060 = path.join(MIGRATIONS_DIR, 'down', '060_operation_effects.down.sql');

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
  getOperationVerification, saveOperationVerification,
  OPERATION_STATUSES, TERMINAL_OPERATION_STATUSES,
  OPERATION_EFFECTS_TABLE, OPERATION_VERIFICATIONS_TABLE, OPERATION_VERIFICATION_VERDICTS,
} = ledger;
const { ensureSqlite, migrate } = await import('../../store/sqlite.js');
const { DatabaseSync } = process.getBuiltinModule('node:sqlite');

const NOW = '2026-12-17T01:00:00.000Z';
const at = (seconds) => new Date(Date.parse(NOW) + seconds * 1000).toISOString();
const liveDb = () => ensureSqlite();
const rowById = (id) => liveDb().prepare('SELECT * FROM tomorrow_operation_ledger WHERE id = ?').get(id);
const countOwner = (owner) => liveDb().prepare('SELECT COUNT(*) AS c FROM tomorrow_operation_ledger WHERE owner_id = ?').get(owner).c;
const effectByOperation = (operationId) => liveDb().prepare('SELECT * FROM tomorrow_calendar_operation_effects WHERE operation_id = ?').get(operationId);
const verificationRow = (operationId) => liveDb().prepare('SELECT * FROM tomorrow_operation_verifications WHERE operation_id = ?').get(operationId);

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

// 先触发一次 ensureSqlite()：migrate() 自动应用 058/059/060，后续测试可直接查原始表。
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

test('旧库升级（001–057）：经 migrate() 自动补 058/059/060；旧表数据保留；账本可用', () => {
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

  // 以旧库目录启动账本（新进程）：ensureSqlite() → migrate() 应自动补 058/059/060 并保留旧行。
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
    assert.deepEqual(versions, files, '升级后：旧 57 条登记保留 + 新增 058/059/060');
    const oldRow = after.prepare('SELECT * FROM tomorrow_schedule_events WHERE id = ?').get('legacy-ev-1');
    assert.ok(oldRow, '旧业务数据必须保留');
    assert.equal(oldRow.title, '旧库已有日程');
    assert.equal(oldRow.deleted_at, null);
    assert.equal(oldRow.version, 1, '059：旧行 version 默认 1');
    assert.equal(oldRow.operation_id, null, '060：旧行 provenance 保持 NULL');
    assert.equal(oldRow.operation_action, null);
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

// ==================== 11. Phase 1.5A：迁移 060 / 原子操作凭证 / 核实记录 ====================

test('迁移 060 自动应用：schedule_events 增 operation_id/operation_action；effects 表(列/PK/CHECK/索引/触发器) 与 verifications 表(列/PK/CHECK) 齐备；down 在 down/', () => {
  assert.equal(OPERATION_EFFECTS_TABLE, 'tomorrow_calendar_operation_effects');
  assert.equal(OPERATION_VERIFICATIONS_TABLE, 'tomorrow_operation_verifications');
  assert.deepEqual([...OPERATION_VERIFICATION_VERDICTS], ['confirmed_committed', 'confirmed_not_committed']);

  const db = liveDb();
  const files = fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
  assert.ok(files.includes('060_operation_effects.sql'));
  const versions = db.prepare('SELECT version FROM schema_migrations ORDER BY version').all().map((r) => r.version);
  assert.ok(versions.includes('060_operation_effects.sql'), '060 必须记入 schema_migrations');
  assert.equal(versions.length, files.length, '所有迁移文件（含 060）均已登记');

  // tomorrow_schedule_events：只新增两个可空 TEXT provenance 列。
  const evCols = db.prepare("SELECT name, type, \"notnull\" FROM pragma_table_info('tomorrow_schedule_events')").all();
  const evCol = (name) => evCols.find((c) => c.name === name);
  for (const name of ['operation_id', 'operation_action']) {
    assert.ok(evCol(name), 'tomorrow_schedule_events 缺列 ' + name);
    assert.equal(String(evCol(name).type).toUpperCase(), 'TEXT');
    assert.equal(Number(evCol(name).notnull), 0, name + ' 必须可空（旧行 NULL）');
  }
  assert.ok(evCol('version'), '059 的 version 列仍在');

  // tomorrow_calendar_operation_effects：operation_id PK + 列顺序/可空 + CHECK(action)。
  const effCols = db.prepare("SELECT name, type, \"notnull\", pk FROM pragma_table_info('tomorrow_calendar_operation_effects')").all();
  assert.deepEqual(effCols.map((c) => c.name), ['operation_id', 'entity_id', 'action', 'resulting_version', 'created_at']);
  const effCol = (name) => effCols.find((c) => c.name === name);
  assert.equal(effCol('operation_id').pk, 1, 'effects.operation_id 必须为主键');
  for (const name of ['entity_id', 'action', 'resulting_version', 'created_at']) assert.equal(Number(effCol(name).notnull), 1, name + ' NOT NULL');
  assert.equal(String(effCol('action').type).toUpperCase(), 'TEXT');
  assert.equal(String(effCol('resulting_version').type).toUpperCase(), 'INTEGER');
  const indexes = db.prepare("PRAGMA index_list('tomorrow_calendar_operation_effects')").all();
  assert.ok(indexes.some((i) => i.name === 'idx_tomorrow_calendar_operation_effects_entity'), '缺 effect 实体索引');

  // 触发器：AFTER INSERT + AFTER UPDATE OF operation_id；INSERT OR IGNORE；resulting_version=COALESCE(NEW.version,1)。
  const triggers = db.prepare("SELECT name, sql FROM sqlite_master WHERE type='trigger' AND tbl_name='tomorrow_schedule_events' ORDER BY name").all();
  assert.deepEqual(triggers.map((t) => t.name), ['trg_tomorrow_schedule_events_effect_insert', 'trg_tomorrow_schedule_events_effect_update']);
  const insertTrigger = triggers.find((t) => t.name === 'trg_tomorrow_schedule_events_effect_insert');
  const updateTrigger = triggers.find((t) => t.name === 'trg_tomorrow_schedule_events_effect_update');
  assert.match(insertTrigger.sql, /AFTER INSERT ON tomorrow_schedule_events/i);
  assert.match(updateTrigger.sql, /AFTER UPDATE OF operation_id ON tomorrow_schedule_events/i);
  for (const trigger of triggers) {
    assert.match(trigger.sql, /INSERT OR IGNORE INTO tomorrow_calendar_operation_effects/i);
    assert.match(trigger.sql, /COALESCE\(NEW\.version, 1\)/);
    assert.match(trigger.sql, /NEW\.operation_action IN \('create', 'update', 'cancel'\)/);
    assert.match(trigger.sql, /NEW\.operation_id IS NOT NULL/);
  }

  // tomorrow_operation_verifications：operation_id PK + 列顺序/可空 + CHECK(verdict)。
  const verCols = db.prepare("SELECT name, type, \"notnull\", pk FROM pragma_table_info('tomorrow_operation_verifications')").all();
  assert.deepEqual(verCols.map((c) => c.name), [
    'operation_id', 'owner_id', 'verdict', 'entity_id', 'resulting_version',
    'current_state', 'current_version', 'verified_at', 'evidence_json',
  ]);
  const verCol = (name) => verCols.find((c) => c.name === name);
  assert.equal(verCol('operation_id').pk, 1, 'verifications.operation_id 必须为主键');
  for (const name of ['owner_id', 'verdict', 'verified_at', 'evidence_json']) assert.equal(Number(verCol(name).notnull), 1, name + ' NOT NULL');
  for (const name of ['entity_id', 'resulting_version', 'current_state', 'current_version']) assert.equal(Number(verCol(name).notnull), 0, name + ' 必须可空');

  // CHECK 约束由 DB 强制：非法 action / verdict 直接拒绝（临时 savepoint 回滚，不留脏行）。
  db.exec('SAVEPOINT sp_060_checks');
  try {
    assert.throws(() => db.prepare("INSERT INTO tomorrow_calendar_operation_effects(operation_id, entity_id, action, resulting_version, created_at) VALUES ('bad-action-1', 'ev-x', 'delete', 1, ?)").run(NOW), /CHECK constraint failed/);
    assert.throws(() => db.prepare("INSERT INTO tomorrow_operation_verifications(operation_id, owner_id, verdict, verified_at, evidence_json) VALUES ('bad-verdict-1', 'owner-x', 'maybe', ?, 'null')").run(NOW), /CHECK constraint failed/);
  } finally {
    db.exec('ROLLBACK TO sp_060_checks');
    db.exec('RELEASE sp_060_checks');
  }
  assert.equal(effectByOperation('bad-action-1') ?? null, null);
  assert.equal(verificationRow('bad-verdict-1') ?? null, null);

  // down 必须在 down/ 子目录（根目录 *.sql 会被 migrate 当正向迁移执行），且覆盖全部回滚步骤。
  assert.ok(fs.existsSync(DOWN_PATH_060), '缺 060 down 文件');
  assert.ok(!fs.existsSync(path.join(MIGRATIONS_DIR, '060_operation_effects.down.sql')), 'down 不能放迁移根目录');
  const downSql = fs.readFileSync(DOWN_PATH_060, 'utf8');
  for (const pattern of [
    /DROP TRIGGER IF EXISTS trg_tomorrow_schedule_events_effect_insert/,
    /DROP TRIGGER IF EXISTS trg_tomorrow_schedule_events_effect_update/,
    /DROP INDEX IF EXISTS idx_tomorrow_calendar_operation_effects_entity/,
    /DROP TABLE IF EXISTS tomorrow_calendar_operation_effects/,
    /DROP TABLE IF EXISTS tomorrow_operation_verifications/,
    /ALTER TABLE tomorrow_schedule_events DROP COLUMN operation_action/,
    /ALTER TABLE tomorrow_schedule_events DROP COLUMN operation_id/,
    /DELETE FROM schema_migrations WHERE version = '060_operation_effects\.sql'/,
  ]) assert.match(downSql, pattern);
});

test('060 触发器（create/legacy）：业务 INSERT 同语句生成 effect、同事务可见、回滚一并回滚；legacy/空 op/非法 action 不生成', () => {
  const db = liveDb();
  const owner = 'owner-fx-create';
  const insertSql = `INSERT INTO tomorrow_schedule_events
    (id, owner_id, title, start_at, reminders_json, created_at, updated_at, version, operation_id, operation_action)
    VALUES (?, ?, ?, ?, '[]', ?, ?, ?, ?, ?)`;

  // 1) 业务写与 effect 同一事务：未提交时同事务已可见；ROLLBACK 后业务行与 effect 一并消失（原子）。
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare(insertSql).run('fx-rollback-1', owner, '回滚的日程', '2026-12-20T09:00:00.000Z', NOW, NOW, 1, 'op-fx-rollback-1', 'create');
    const inside = effectByOperation('op-fx-rollback-1');
    assert.ok(inside, '同一事务内触发器已写入 effect（与业务写同一 SQL 语句/同一事务）');
    assert.equal(inside.entity_id, 'fx-rollback-1');
    assert.equal(inside.action, 'create');
    assert.equal(inside.resulting_version, 1);
    assert.equal(inside.created_at, NOW);
    db.exec('ROLLBACK');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* ignore */ }
    throw error;
  }
  assert.equal(db.prepare("SELECT id FROM tomorrow_schedule_events WHERE id = 'fx-rollback-1'").get() ?? null, null, '回滚后业务行不存在');
  assert.equal(effectByOperation('op-fx-rollback-1') ?? null, null, '回滚后 effect 必须一并回滚');

  // 2) 自动提交单语句 INSERT(create) → effect 立即存在；version 缺省 = 1。
  db.prepare(insertSql).run('fx-create-1', owner, '新建日程', '2026-12-20T10:00:00.000Z', NOW, NOW, 1, 'op-fx-create-1', 'create');
  const created = effectByOperation('op-fx-create-1');
  assert.ok(created, 'create 必须生成 effect');
  assert.equal(created.entity_id, 'fx-create-1');
  assert.equal(created.action, 'create');
  assert.equal(created.resulting_version, 1);
  assert.equal(created.created_at, NOW);
  const evRow = db.prepare("SELECT * FROM tomorrow_schedule_events WHERE id = 'fx-create-1'").get();
  assert.equal(evRow.operation_id, 'op-fx-create-1');
  assert.equal(evRow.operation_action, 'create');
  assert.equal(evRow.version, 1);

  // 3) 非法 action / 空或空白 operation_id / 缺失 action：业务行可写，但不生成 effect。
  db.prepare(insertSql).run('fx-bad-action-1', owner, '非法 action', '2026-12-20T10:10:00.000Z', NOW, NOW, 1, 'op-fx-bad-action-1', 'delete');
  db.prepare(insertSql).run('fx-empty-op-1', owner, '空 operationId', '2026-12-20T10:20:00.000Z', NOW, NOW, 1, '', 'create');
  db.prepare(insertSql).run('fx-space-op-1', owner, '空白 operationId', '2026-12-20T10:30:00.000Z', NOW, NOW, 1, '   ', 'create');
  db.prepare(insertSql).run('fx-null-action-1', owner, '缺 action', '2026-12-20T10:40:00.000Z', NOW, NOW, 1, 'op-fx-null-action-1', null);
  db.prepare(insertSql).run('fx-null-op-1', owner, '缺 operationId', '2026-12-20T10:50:00.000Z', NOW, NOW, 1, null, 'create');
  assert.equal(effectByOperation('op-fx-bad-action-1') ?? null, null, '非法 action 不生成 effect');
  assert.equal(effectByOperation('op-fx-null-action-1') ?? null, null, '缺 action 不生成 effect');
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM tomorrow_calendar_operation_effects WHERE entity_id IN ('fx-bad-action-1','fx-empty-op-1','fx-space-op-1','fx-null-action-1','fx-null-op-1')").get().c, 0);

  // 4) legacy 写（完全不写 operation_id/action，含 INSERT / UPDATE / 软删 UPDATE）→ 不生成 effect。
  const before = db.prepare('SELECT COUNT(*) AS c FROM tomorrow_calendar_operation_effects').get().c;
  db.prepare(`INSERT INTO tomorrow_schedule_events(id, owner_id, title, start_at, reminders_json, created_at, updated_at) VALUES (?, ?, ?, ?, '[]', ?, ?)`)
    .run('fx-legacy-1', owner, 'legacy 日程', '2026-12-20T11:00:00.000Z', NOW, NOW);
  db.prepare('UPDATE tomorrow_schedule_events SET title = ?, updated_at = ?, version = version + 1 WHERE id = ?').run('legacy 日程改', at(1), 'fx-legacy-1');
  db.prepare('UPDATE tomorrow_schedule_events SET deleted_at = ?, updated_at = ?, version = version + 1 WHERE id = ?').run(at(2), at(2), 'fx-legacy-1');
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM tomorrow_calendar_operation_effects').get().c, before, 'legacy 写（无 operation_id）不得生成 effect');
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM tomorrow_calendar_operation_effects WHERE entity_id = 'fx-legacy-1'").get().c, 0);
  assert.equal(db.prepare("SELECT * FROM tomorrow_schedule_events WHERE id = 'fx-legacy-1'").get().version, 3, 'legacy 业务更新仍旧生效');
});

test('060 触发器（update/cancel）：业务 UPDATE 同语句 SET operation_id/action 才生成 effect；resulting_version=新 version；未命中/旧式 UPDATE 不触发', () => {
  const db = liveDb();
  const owner = 'owner-fx-update';
  db.prepare(`INSERT INTO tomorrow_schedule_events(id, owner_id, title, start_at, reminders_json, created_at, updated_at) VALUES (?, ?, ?, ?, '[]', ?, ?)`)
    .run('fx-upd-1', owner, '原日程', '2026-12-20T09:00:00.000Z', NOW, NOW);
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM tomorrow_calendar_operation_effects WHERE entity_id = 'fx-upd-1'").get().c, 0);

  // 旧式 UPDATE（SET 列表不含 operation_id）：即使行上以后会有旧 provenance，也不触发。
  db.prepare('UPDATE tomorrow_schedule_events SET title = ?, version = version + 1, updated_at = ? WHERE id = ?').run('旧式更新', at(1), 'fx-upd-1');
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM tomorrow_calendar_operation_effects WHERE entity_id = 'fx-upd-1'").get().c, 0, 'UPDATE 未包含 operation_id 不得生成 effect');

  // 带 provenance 的业务 update：同一语句 SET title/version/updated_at/operation_id/operation_action。
  db.prepare(`UPDATE tomorrow_schedule_events SET title = ?, version = ?, updated_at = ?, operation_id = ?, operation_action = ? WHERE id = ? AND version = ?`)
    .run('新标题', 3, at(2), 'op-fx-update-1', 'update', 'fx-upd-1', 2);
  const updEffect = effectByOperation('op-fx-update-1');
  assert.ok(updEffect, 'update 必须生成 effect');
  assert.equal(updEffect.entity_id, 'fx-upd-1');
  assert.equal(updEffect.action, 'update');
  assert.equal(updEffect.resulting_version, 3, 'resulting_version 为写入后的新 version');
  assert.equal(updEffect.created_at, at(2));
  const afterUpd = db.prepare("SELECT * FROM tomorrow_schedule_events WHERE id = 'fx-upd-1'").get();
  assert.equal(afterUpd.operation_id, 'op-fx-update-1');
  assert.equal(afterUpd.operation_action, 'update');
  assert.equal(afterUpd.version, 3);

  // WHERE 未命中（版本冲突）→ 业务行与 effect 都不写。
  db.prepare(`UPDATE tomorrow_schedule_events SET title = ?, version = ?, updated_at = ?, operation_id = ?, operation_action = ? WHERE id = ? AND version = ?`)
    .run('冲突写', 4, at(3), 'op-fx-update-conflict', 'update', 'fx-upd-1', 2);
  assert.equal(effectByOperation('op-fx-update-conflict') ?? null, null, '未命中行的 UPDATE 不生成 effect');
  assert.equal(db.prepare("SELECT title FROM tomorrow_schedule_events WHERE id = 'fx-upd-1'").get().title, '新标题');

  // SET 含 operation_id 但 action 非法 → 业务行照写、不生成 effect。
  db.prepare(`UPDATE tomorrow_schedule_events SET title = ?, updated_at = ?, operation_id = ?, operation_action = ? WHERE id = ?`)
    .run('非法动作', at(4), 'op-fx-update-badaction', 'delete', 'fx-upd-1');
  assert.equal(effectByOperation('op-fx-update-badaction') ?? null, null);

  // 新 operation 的 update（合法）→ effect(v4)。
  db.prepare(`UPDATE tomorrow_schedule_events SET version = ?, updated_at = ?, operation_id = ?, operation_action = ? WHERE id = ?`)
    .run(4, at(5), 'op-fx-update-2', 'update', 'fx-upd-1');
  const upd2 = effectByOperation('op-fx-update-2');
  assert.ok(upd2);
  assert.equal(upd2.action, 'update');
  assert.equal(upd2.resulting_version, 4);
  assert.equal(upd2.created_at, at(5));

  // cancel：软删 UPDATE 同一语句 SET deleted_at/version/updated_at/operation_id/operation_action='cancel'。
  db.prepare(`UPDATE tomorrow_schedule_events SET deleted_at = ?, version = ?, updated_at = ?, operation_id = ?, operation_action = ? WHERE id = ? AND deleted_at IS NULL AND version = ?`)
    .run(at(6), 5, at(6), 'op-fx-cancel-1', 'cancel', 'fx-upd-1', 4);
  const cancelEffect = effectByOperation('op-fx-cancel-1');
  assert.ok(cancelEffect, 'cancel 必须生成 effect');
  assert.equal(cancelEffect.entity_id, 'fx-upd-1');
  assert.equal(cancelEffect.action, 'cancel');
  assert.equal(cancelEffect.resulting_version, 5, 'cancel 的 resulting_version 为软删后新 version');
  assert.equal(cancelEffect.created_at, at(6));
  const afterCancel = db.prepare("SELECT * FROM tomorrow_schedule_events WHERE id = 'fx-upd-1'").get();
  assert.equal(afterCancel.deleted_at, at(6));
  assert.equal(afterCancel.version, 5);
  assert.equal(afterCancel.operation_id, 'op-fx-cancel-1');
  assert.equal(afterCancel.operation_action, 'cancel');

  // 同一实体先后被多个 operation 写：各自一条 effect（多对一），旧 effect 不被覆盖。
  assert.equal(effectByOperation('op-fx-update-1').action, 'update');
  assert.equal(effectByOperation('op-fx-update-2').action, 'update');
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM tomorrow_calendar_operation_effects WHERE entity_id = 'fx-upd-1'").get().c, 3);

  // 重复取消（WHERE deleted_at IS NULL 未命中）→ 不产生新 effect。
  db.prepare(`UPDATE tomorrow_schedule_events SET deleted_at = ?, version = ?, updated_at = ?, operation_id = ?, operation_action = ? WHERE id = ? AND deleted_at IS NULL`)
    .run(at(7), 6, at(7), 'op-fx-cancel-again', 'cancel', 'fx-upd-1');
  assert.equal(effectByOperation('op-fx-cancel-again') ?? null, null);

  // 取消后管理类 UPDATE（不触碰 operation_id）→ 不触发 effect（即使行上已有旧 operation_id）。
  const beforeCount = db.prepare("SELECT COUNT(*) AS c FROM tomorrow_calendar_operation_effects WHERE entity_id = 'fx-upd-1'").get().c;
  db.prepare('UPDATE tomorrow_schedule_events SET title = ?, version = version + 1, updated_at = ? WHERE id = ?').run('取消后管理改标题', at(8), 'fx-upd-1');
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM tomorrow_calendar_operation_effects WHERE entity_id = 'fx-upd-1'").get().c, beforeCount, '不触碰 operation_id 的 UPDATE 不触发 effect');
});

test('060 重复操作不覆盖：同一 operationId 再次 update/写入其他实体 → effect 保留首次凭证；event 行 provenance 为 last-write', () => {
  const db = liveDb();
  const owner = 'owner-fx-dup';
  db.prepare(`INSERT INTO tomorrow_schedule_events(id, owner_id, title, start_at, reminders_json, created_at, updated_at, operation_id, operation_action) VALUES (?, ?, ?, ?, '[]', ?, ?, ?, ?)`)
    .run('fx-dup-1', owner, '首写', '2026-12-20T09:00:00.000Z', NOW, NOW, 'op-fx-dup-1', 'create');
  const first = effectByOperation('op-fx-dup-1');
  assert.deepEqual({ ...first }, { operation_id: 'op-fx-dup-1', entity_id: 'fx-dup-1', action: 'create', resulting_version: 1, created_at: NOW });

  // 同一 operationId 再次 update 同一实体（模拟重复写/重放 bug）：INSERT OR IGNORE → effect 不覆盖。
  db.prepare(`UPDATE tomorrow_schedule_events SET title = ?, version = ?, updated_at = ?, operation_id = ?, operation_action = ? WHERE id = ?`)
    .run('重复 update', 2, at(1), 'op-fx-dup-1', 'update', 'fx-dup-1');
  assert.deepEqual({ ...effectByOperation('op-fx-dup-1') }, { ...first }, '重复 operationId 不得覆盖首条 effect');
  // event 行是 last-write provenance：同一 op、action=update、version=2、updated_at=at(1)。
  const ev = db.prepare("SELECT * FROM tomorrow_schedule_events WHERE id = 'fx-dup-1'").get();
  assert.equal(ev.operation_id, 'op-fx-dup-1');
  assert.equal(ev.operation_action, 'update');
  assert.equal(ev.version, 2);
  assert.equal(ev.updated_at, at(1));

  // 同一 operationId 又写到另一个实体（违规复用）→ 仍 IGNORE：operationId 仍映射首个实体，只此一行。
  db.prepare(`INSERT INTO tomorrow_schedule_events(id, owner_id, title, start_at, reminders_json, created_at, updated_at, operation_id, operation_action) VALUES (?, ?, ?, ?, '[]', ?, ?, ?, ?)`)
    .run('fx-dup-2', owner, '另一个实体', '2026-12-20T10:00:00.000Z', at(2), at(2), 'op-fx-dup-1', 'create');
  assert.equal(effectByOperation('op-fx-dup-1').entity_id, 'fx-dup-1', '同一 operationId 只能映射首个已提交实体');
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM tomorrow_calendar_operation_effects WHERE operation_id = 'op-fx-dup-1'").get().c, 1);

  // 新 operationId 写同一实体 → 正常追加（多对一）；旧 effect 不变。
  db.prepare(`UPDATE tomorrow_schedule_events SET version = ?, updated_at = ?, operation_id = ?, operation_action = ? WHERE id = ?`)
    .run(3, at(3), 'op-fx-dup-2', 'update', 'fx-dup-1');
  const second = effectByOperation('op-fx-dup-2');
  assert.ok(second);
  assert.equal(second.entity_id, 'fx-dup-1');
  assert.equal(second.action, 'update');
  assert.equal(second.resulting_version, 3);
  assert.equal(second.created_at, at(3));
  assert.equal(effectByOperation('op-fx-dup-1').action, 'create', '旧 operation effect 不被后续写改动');
  assert.equal(effectByOperation('op-fx-dup-1').resulting_version, 1);
});

test('060 旧库升级（001–059 → 060）：经 migrate() 自动补 060；旧日程保留（version 保留、provenance 为 NULL）；新写生成 effect 且核实 API 可用', () => {
  const legacyDir = path.join(TMP, 'legacy-store-059');
  fs.mkdirSync(legacyDir, { recursive: true });
  const legacyDbPath = path.join(legacyDir, 'app.sqlite');
  const files = fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
  const before060 = files.filter((f) => f < '060_operation_effects.sql');
  assert.ok(files.includes('060_operation_effects.sql'));
  assert.ok(before060.length >= 59 && before060.length < files.length);

  // 原始连接复刻只应用过 001–059 的旧库（含 059 version 列，无 060 列/表/触发器），并写一条旧日程（version=3）。
  const legacy = new DatabaseSync(legacyDbPath);
  try {
    legacy.exec('PRAGMA journal_mode = WAL');
    legacy.exec('PRAGMA busy_timeout = 3000');
    legacy.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL)');
    const mark = legacy.prepare('INSERT INTO schema_migrations(version, applied_at) VALUES (?, ?)');
    for (const file of before060) {
      const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
      legacy.exec('BEGIN');
      try {
        legacy.exec(sql);
        mark.run(file, '2026-12-01T00:00:00.000Z');
        legacy.exec('COMMIT');
      } catch (error) {
        try { legacy.exec('ROLLBACK'); } catch { /* ignore */ }
        throw new Error('旧库(059)构建失败 ' + file + ' :: ' + error.message);
      }
    }
    legacy.prepare('INSERT INTO tomorrow_schedule_events(id, title, start_at, version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run('legacy-059-ev-1', '旧库 059 日程', '2026-12-20T09:00:00.000Z', 3, '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z');
    const beforeCols = legacy.prepare("SELECT name FROM pragma_table_info('tomorrow_schedule_events')").all().map((c) => c.name);
    assert.ok(beforeCols.includes('version'));
    assert.ok(!beforeCols.includes('operation_id'), '升级前旧库无 operation_id 列');
    assert.ok(!beforeCols.includes('operation_action'), '升级前旧库无 operation_action 列');
    assert.equal(legacy.prepare("SELECT COUNT(*) AS c FROM sqlite_master WHERE type = 'table' AND name IN ('tomorrow_calendar_operation_effects', 'tomorrow_operation_verifications')").get().c, 0);
    assert.equal(legacy.prepare("SELECT COUNT(*) AS c FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'tomorrow_schedule_events'").get().c, 0);
    assert.equal(legacy.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c, before060.length);
  } finally {
    legacy.close();
  }

  // 新进程以旧库目录启动账本：ensureSqlite() → migrate() 自动只补 060；随后新写日程带 provenance → effect；核实 API 可用。
  const eventInsertSql = `INSERT INTO tomorrow_schedule_events
    (id, owner_id, title, start_at, reminders_json, created_at, updated_at, version, operation_id, operation_action)
    VALUES (?, ?, ?, ?, '[]', ?, ?, ?, ?, ?)`;
  const code = [
    'const l = await import(' + JSON.stringify(LEDGER_URL) + ');',
    'const { ensureSqlite } = await import(' + JSON.stringify(SQLITE_URL) + ');',
    'const db = ensureSqlite();',
    "const begun = l.beginOperation({ actor: 'owner-upgrade-060', operationId: 'op-upgrade-060', idempotencyKey: 'key-upgrade-060', kind: 'calendar.create', requestHash: 'hash-upgrade-060', now: '2026-12-17T05:00:00.000Z' });",
    'db.prepare(' + JSON.stringify(eventInsertSql) + ").run('upg-060-ev-1', 'owner-upgrade-060', '升级后新建', '2026-12-20T09:00:00.000Z', '2026-12-17T05:00:01.000Z', '2026-12-17T05:00:01.000Z', 1, 'op-upgrade-060', 'create');",
    "const effect1 = db.prepare('SELECT * FROM tomorrow_calendar_operation_effects WHERE operation_id = ?').get('op-upgrade-060');",
    "const completed = l.completeOperation({ actor: 'owner-upgrade-060', operationId: 'op-upgrade-060', status: 'unknown', error: { code: 'WRITE_OUTCOME_UNKNOWN', message: 'simulated' }, now: '2026-12-17T05:00:02.000Z' });",
    "const saved = l.saveOperationVerification({ actor: 'owner-upgrade-060', operationId: 'op-upgrade-060', verdict: 'confirmed_committed', entityId: 'upg-060-ev-1', resultingVersion: 1, currentState: 'active', currentVersion: 1, verifiedAt: '2026-12-17T05:00:03.000Z', evidence: { source: 'effect', effect: effect1 } });",
    "const got = l.getOperationVerification('owner-upgrade-060', 'op-upgrade-060');",
    "process.stdout.write('__LEDGER__' + JSON.stringify({ begun, effect1, completed, saved, got }) + '\\n');",
  ].join('\n');
  const child = runChild(code, legacyDir);
  assert.equal(child.begun.ok, true);
  assert.equal(child.begun.status, 'started');
  assert.ok(child.effect1, '升级后 insert 应生成 effect');
  assert.equal(child.effect1.entity_id, 'upg-060-ev-1');
  assert.equal(child.effect1.action, 'create');
  assert.equal(child.effect1.resulting_version, 1);
  assert.equal(child.completed.ok, true);
  assert.equal(child.completed.record.status, 'unknown');
  assert.equal(child.saved.ok, true, JSON.stringify(child.saved));
  assert.deepEqual(child.got, child.saved.record);

  const after = new DatabaseSync(legacyDbPath);
  try {
    const versions = after.prepare('SELECT version FROM schema_migrations ORDER BY version').all().map((r) => r.version);
    assert.deepEqual(versions, files, '升级后：旧 59 条登记保留 + 仅新增 060');
    // 旧数据保留：title/version 原样，provenance 两列为 NULL（不回溯归属旧写）。
    const oldRow = after.prepare("SELECT * FROM tomorrow_schedule_events WHERE id = 'legacy-059-ev-1'").get();
    assert.ok(oldRow, '旧日程必须保留');
    assert.equal(oldRow.title, '旧库 059 日程');
    assert.equal(oldRow.version, 3, '059 version 值不得被 060 改动');
    assert.equal(oldRow.operation_id, null);
    assert.equal(oldRow.operation_action, null);
    assert.equal(after.prepare("SELECT COUNT(*) AS c FROM tomorrow_calendar_operation_effects WHERE entity_id = 'legacy-059-ev-1'").get().c, 0, '旧行升级不产生凭据');
    // 升级后新写：provenance + effect 正常。
    const newRow = after.prepare("SELECT * FROM tomorrow_schedule_events WHERE id = 'upg-060-ev-1'").get();
    assert.ok(newRow);
    assert.equal(newRow.operation_id, 'op-upgrade-060');
    assert.equal(newRow.operation_action, 'create');
    assert.equal(newRow.version, 1);
    const effects = after.prepare("SELECT * FROM tomorrow_calendar_operation_effects ORDER BY operation_id").all();
    assert.equal(effects.length, 1);
    assert.deepEqual({ ...effects[0] }, { operation_id: 'op-upgrade-060', entity_id: 'upg-060-ev-1', action: 'create', resulting_version: 1, created_at: '2026-12-17T05:00:01.000Z' });
    // 核实记录落库 + ledger unknown 保持不变。
    const ver = after.prepare("SELECT * FROM tomorrow_operation_verifications WHERE operation_id = 'op-upgrade-060'").get();
    assert.ok(ver);
    assert.equal(ver.owner_id, 'owner-upgrade-060');
    assert.equal(ver.verdict, 'confirmed_committed');
    assert.equal(ver.entity_id, 'upg-060-ev-1');
    assert.equal(ver.resulting_version, 1);
    assert.equal(ver.current_state, 'active');
    assert.equal(ver.current_version, 1);
    assert.equal(ver.verified_at, '2026-12-17T05:00:03.000Z');
    assert.deepEqual(JSON.parse(ver.evidence_json), { source: 'effect', effect: { ...child.effect1 } });
    const ledgerRow = after.prepare("SELECT * FROM tomorrow_operation_ledger WHERE id = 'op-upgrade-060'").get();
    assert.equal(ledgerRow.status, 'unknown', '独立核实不得改写 ledger 的 unknown 终态');
    assert.equal(after.prepare("SELECT COUNT(*) AS c FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'tomorrow_schedule_events'").get().c, 2);
  } finally {
    after.close();
  }
});

test('060 down 回滚：先删触发器再删列/表/索引/登记行，日程行保留；清登记后 migrate() 可重新前滚 060 并恢复触发器', () => {
  const scratchPath = path.join(TMP, 'scratch-060-down.sqlite');
  const scratch = new DatabaseSync(scratchPath);
  const files = fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
  try {
    migrate(scratch); // 真实迁移器：001–060 全部应用
    assert.equal(scratch.prepare("SELECT COUNT(*) AS c FROM schema_migrations WHERE version = '060_operation_effects.sql'").get().c, 1);
    // 造数据：带 provenance 的日程（→ effect）+ 一条核实记录。
    scratch.prepare(`INSERT INTO tomorrow_schedule_events(id, owner_id, title, start_at, reminders_json, created_at, updated_at, version, operation_id, operation_action) VALUES (?, ?, ?, ?, '[]', ?, ?, ?, ?, ?)`)
      .run('down-ev-1', 'owner-down', '回滚测试日程', '2026-12-20T09:00:00.000Z', NOW, NOW, 1, 'op-down-060', 'create');
    assert.ok(scratch.prepare("SELECT * FROM tomorrow_calendar_operation_effects WHERE operation_id = 'op-down-060'").get(), 'down 前 effect 已生成');
    scratch.prepare(`INSERT INTO tomorrow_operation_verifications(operation_id, owner_id, verdict, entity_id, resulting_version, current_state, current_version, verified_at, evidence_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run('op-down-060', 'owner-down', 'confirmed_committed', 'down-ev-1', 1, 'active', 1, NOW, '{"via":"down-test"}');
    assert.ok(scratch.prepare("SELECT * FROM tomorrow_operation_verifications WHERE operation_id = 'op-down-060'").get());

    // 手工执行 down（与 059 down 同口径：非幂等，只执行一次）。
    scratch.exec(fs.readFileSync(DOWN_PATH_060, 'utf8'));
    if ('isTransaction' in scratch) assert.equal(scratch.isTransaction, false, 'down 整段事务应已 COMMIT 结束（连接不得残留打开事务）');
    assert.equal(scratch.prepare("SELECT COUNT(*) AS c FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'tomorrow_schedule_events'").get().c, 0, 'down 必须删除两个触发器');
    assert.equal(scratch.prepare("SELECT COUNT(*) AS c FROM sqlite_master WHERE type = 'table' AND name IN ('tomorrow_calendar_operation_effects', 'tomorrow_operation_verifications')").get().c, 0, 'down 必须删除 effects/verifications 表');
    assert.equal(scratch.prepare("SELECT COUNT(*) AS c FROM sqlite_master WHERE type = 'index' AND name = 'idx_tomorrow_calendar_operation_effects_entity'").get().c, 0, 'down 必须删除 effect 索引');
    const cols = scratch.prepare("SELECT name FROM pragma_table_info('tomorrow_schedule_events')").all().map((c) => c.name);
    assert.ok(!cols.includes('operation_id'), 'down 后 operation_id 列应移除');
    assert.ok(!cols.includes('operation_action'), 'down 后 operation_action 列应移除');
    assert.ok(cols.includes('version'), '060 down 不应回滚 059 的 version 列');
    assert.equal(scratch.prepare("SELECT COUNT(*) AS c FROM schema_migrations WHERE version = '060_operation_effects.sql'").get().c, 0, 'down 必须清 060 迁移登记');
    assert.equal(scratch.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c, files.length - 1, '只清 060，其余迁移登记保留');
    const kept = scratch.prepare("SELECT * FROM tomorrow_schedule_events WHERE id = 'down-ev-1'").get();
    assert.ok(kept, 'down 不得丢日程行');
    assert.equal(kept.title, '回滚测试日程');
    assert.equal(kept.version, 1);
    assert.equal(Object.hasOwn(kept, 'operation_id'), false);
    assert.equal(Object.hasOwn(kept, 'operation_action'), false);

    // 回滚后重新前滚：migrate() 发现 060 未登记 → 只重跑 060，列/表/触发器恢复；旧行 provenance 为 NULL。
    migrate(scratch);
    const versionsAfter = scratch.prepare('SELECT version FROM schema_migrations ORDER BY version').all().map((r) => r.version);
    assert.deepEqual(versionsAfter, files, '重新前滚后迁移登记恢复完整');
    const colsAfter = scratch.prepare("SELECT name FROM pragma_table_info('tomorrow_schedule_events')").all().map((c) => c.name);
    assert.ok(colsAfter.includes('operation_id') && colsAfter.includes('operation_action'));
    assert.equal(scratch.prepare("SELECT COUNT(*) AS c FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'tomorrow_schedule_events'").get().c, 2, '重新前滚后触发器恢复');
    const restored = scratch.prepare("SELECT * FROM tomorrow_schedule_events WHERE id = 'down-ev-1'").get();
    assert.equal(restored.title, '回滚测试日程');
    assert.equal(restored.operation_id, null, '重加列后旧行 provenance 为 NULL');
    assert.equal(restored.operation_action, null);
    // 重新前滚后触发器可用：新写带 provenance 再次生成 effect。
    scratch.prepare(`INSERT INTO tomorrow_schedule_events(id, owner_id, title, start_at, reminders_json, created_at, updated_at, version, operation_id, operation_action) VALUES (?, ?, ?, ?, '[]', ?, ?, ?, ?, ?)`)
      .run('down-ev-2', 'owner-down', '重新前滚后新建', '2026-12-20T10:00:00.000Z', at(1), at(1), 1, 'op-down-reapply', 'create');
    const reapplied = scratch.prepare("SELECT * FROM tomorrow_calendar_operation_effects WHERE operation_id = 'op-down-reapply'").get();
    assert.ok(reapplied, '重新前滚后触发器必须重新生效');
    assert.equal(reapplied.entity_id, 'down-ev-2');
    assert.equal(reapplied.action, 'create');
    assert.equal(reapplied.resulting_version, 1);
    assert.equal(reapplied.created_at, at(1));
    assert.equal(scratch.prepare('SELECT COUNT(*) AS c FROM tomorrow_operation_verifications').get().c, 0, '核实表随 down 清空且重建为空表');
  } finally {
    scratch.close();
  }
});

test('060 down 原子性（复审 B5）：整段 BEGIN;…COMMIT; 且 8 步顺序固定；注入中途失败后事务未提交、ROLLBACK 全部对象/数据/登记原样恢复，修复后重跑成功', () => {
  const downSql = fs.readFileSync(DOWN_PATH_060, 'utf8');

  // ---------- 静态结构：去注释按 ; 拆分，确认 BEGIN/COMMIT 恰好包住固定 8 步且无事务外语句 ----------
  const sqlOnly = downSql.split(/\r?\n/).map((line) => line.replace(/--.*$/, '')).join('\n');
  const statements = sqlOnly.split(';').map((part) => part.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const expectedSteps = [
    /^DROP TRIGGER IF EXISTS trg_tomorrow_schedule_events_effect_insert$/i,
    /^DROP TRIGGER IF EXISTS trg_tomorrow_schedule_events_effect_update$/i,
    /^DROP INDEX IF EXISTS idx_tomorrow_calendar_operation_effects_entity$/i,
    /^DROP TABLE IF EXISTS tomorrow_calendar_operation_effects$/i,
    /^DROP TABLE IF EXISTS tomorrow_operation_verifications$/i,
    /^ALTER TABLE tomorrow_schedule_events DROP COLUMN operation_action$/i,
    /^ALTER TABLE tomorrow_schedule_events DROP COLUMN operation_id$/i,
    /^DELETE FROM schema_migrations WHERE version = '060_operation_effects\.sql'$/i,
  ];
  assert.equal(statements[0].toUpperCase(), 'BEGIN', '第一条语句必须是 BEGIN');
  assert.equal(statements[statements.length - 1].toUpperCase(), 'COMMIT', '最后一条语句必须是 COMMIT');
  assert.equal(statements.length, expectedSteps.length + 2, 'down 只能含 BEGIN + 固定 8 步回滚 + COMMIT，不得有事务外语句');
  assert.equal(statements.filter((s) => /^BEGIN$/i.test(s)).length, 1, '只允许一个 BEGIN');
  assert.equal(statements.filter((s) => /^(COMMIT|END)$/i.test(s)).length, 1, '只允许一个 COMMIT/END');
  assert.ok(!statements.slice(1, -1).some((s) => /^(BEGIN|COMMIT|ROLLBACK|END|PRAGMA|SAVEPOINT|RELEASE)\b/i.test(s)), '事务内不得嵌套事务控制/PRAGMA/SAVEPOINT');
  expectedSteps.forEach((pattern, index) => assert.match(statements[index + 1], pattern, 'down 第 ' + (index + 1) + ' 步/顺序不符：' + statements[index + 1]));

  // ---------- 动态：注入一个 060 down 不负责清理的依赖索引，使倒数第 2 步 DROP COLUMN operation_id 必然失败 ----------
  const scratch = new DatabaseSync(path.join(TMP, 'scratch-060-atomic.sqlite'));
  try {
    migrate(scratch); // 真实迁移器：001–060 全部应用
    scratch.prepare(`INSERT INTO tomorrow_schedule_events(id, owner_id, title, start_at, reminders_json, created_at, updated_at, version, operation_id, operation_action) VALUES (?, ?, ?, ?, '[]', ?, ?, ?, ?, ?)`)
      .run('atomic-ev-1', 'owner-atomic', '原子回滚测试日程', '2026-12-20T09:00:00.000Z', at(1), at(1), 1, 'op-atomic-060', 'create');
    scratch.prepare(`INSERT INTO tomorrow_calendar_operation_effects(operation_id, entity_id, action, resulting_version, created_at) VALUES (?, ?, ?, ?, ?)`)
      .run('op-atomic-manual', 'atomic-ev-1', 'update', 2, at(2));
    scratch.prepare(`INSERT INTO tomorrow_operation_verifications(operation_id, owner_id, verdict, entity_id, resulting_version, current_state, current_version, verified_at, evidence_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run('op-atomic-060', 'owner-atomic', 'confirmed_committed', 'atomic-ev-1', 1, 'active', 1, at(3), '{"via":"atomic-test"}');

    const snapshot = () => ({
      schema: scratch.prepare("SELECT type, name, tbl_name FROM sqlite_master WHERE name IN ('tomorrow_calendar_operation_effects','tomorrow_operation_verifications','idx_tomorrow_calendar_operation_effects_entity','trg_tomorrow_schedule_events_effect_insert','trg_tomorrow_schedule_events_effect_update') ORDER BY type, name").all().map((r) => ({ ...r })),
      columns: scratch.prepare("SELECT name, type, \"notnull\", dflt_value FROM pragma_table_info('tomorrow_schedule_events') ORDER BY cid").all().map((r) => ({ ...r })),
      events: scratch.prepare('SELECT * FROM tomorrow_schedule_events ORDER BY id').all().map((r) => ({ ...r })),
      effects: scratch.prepare('SELECT * FROM tomorrow_calendar_operation_effects ORDER BY operation_id').all().map((r) => ({ ...r })),
      verifications: scratch.prepare('SELECT * FROM tomorrow_operation_verifications ORDER BY operation_id').all().map((r) => ({ ...r })),
      migrations: scratch.prepare('SELECT version, applied_at FROM schema_migrations ORDER BY version').all().map((r) => ({ ...r })),
    });
    const before = snapshot();
    assert.ok(before.schema.some((row) => row.type === 'trigger' && row.name === 'trg_tomorrow_schedule_events_effect_insert'), '前置：触发器存在');
    assert.ok(before.schema.some((row) => row.type === 'trigger' && row.name === 'trg_tomorrow_schedule_events_effect_update'), '前置：触发器存在');
    assert.ok(before.schema.some((row) => row.type === 'table' && row.name === 'tomorrow_calendar_operation_effects'));
    assert.ok(before.schema.some((row) => row.type === 'table' && row.name === 'tomorrow_operation_verifications'));
    assert.equal(before.effects.length, 2);
    assert.equal(before.verifications.length, 1);
    assert.ok(before.columns.some((c) => c.name === 'operation_id') && before.columns.some((c) => c.name === 'operation_action'));
    assert.ok(before.migrations.some((m) => m.version === '060_operation_effects.sql'));

    // 注入失败点：新增索引引用 operation_id，且该索引不在 060 down 清理清单内 →
    // down 会先成功执行 DROP TRIGGER×2 / DROP INDEX / DROP TABLE×2 / DROP COLUMN operation_action，
    // 然后在 ALTER TABLE ... DROP COLUMN operation_id 处报错（验证前面的步骤确实都在同一事务里、尚未提交）。
    scratch.exec('CREATE INDEX idx_injected_060_dependency ON tomorrow_schedule_events(operation_id)');
    assert.throws(() => scratch.exec(downSql), /idx_injected_060_dependency|no such column: operation_id/i, '注入的依赖索引必须让 down 在中途失败');
    // 失败后事务必须仍未提交（若被隐式提交或隐式回滚，这里会失败）；这是「半回滚不可能」的关键证据。
    if ('isTransaction' in scratch) assert.equal(scratch.isTransaction, true, 'down 中途失败后事务应保持打开、未提交');
    scratch.exec('ROLLBACK'); // 调用方回滚（或关闭连接时 SQLite 自动回滚）
    if ('isTransaction' in scratch) assert.equal(scratch.isTransaction, false, 'ROLLBACK 后事务应关闭');
    assert.deepEqual(snapshot(), before, '中途失败并 ROLLBACK 后：表/索引/触发器/列/数据/迁移登记必须与 down 前逐项一致（不得半回滚）');

    // 去掉注入依赖后重跑整段 down：一次成功、事务已 COMMIT 关闭，全部步骤生效。
    scratch.exec('DROP INDEX idx_injected_060_dependency');
    scratch.exec(downSql);
    if ('isTransaction' in scratch) assert.equal(scratch.isTransaction, false, 'down 成功后事务应已 COMMIT 关闭');
    assert.equal(scratch.prepare("SELECT COUNT(*) AS c FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'tomorrow_schedule_events'").get().c, 0, '重跑后触发器删除');
    assert.equal(scratch.prepare("SELECT COUNT(*) AS c FROM sqlite_master WHERE type = 'table' AND name IN ('tomorrow_calendar_operation_effects', 'tomorrow_operation_verifications')").get().c, 0, '重跑后 effects/verifications 表删除');
    assert.equal(scratch.prepare("SELECT COUNT(*) AS c FROM sqlite_master WHERE type = 'index' AND name = 'idx_tomorrow_calendar_operation_effects_entity'").get().c, 0, '重跑后 effect 索引删除');
    const colsAfter = scratch.prepare("SELECT name FROM pragma_table_info('tomorrow_schedule_events')").all().map((c) => c.name);
    assert.ok(!colsAfter.includes('operation_id') && !colsAfter.includes('operation_action'), '重跑后 provenance 列删除');
    assert.ok(colsAfter.includes('version'), '060 down 不应回滚 059 version 列');
    assert.equal(scratch.prepare("SELECT COUNT(*) AS c FROM schema_migrations WHERE version = '060_operation_effects.sql'").get().c, 0, '重跑后 060 登记行删除');
    const kept = scratch.prepare("SELECT * FROM tomorrow_schedule_events WHERE id = 'atomic-ev-1'").get();
    assert.ok(kept, 'down 后日程行必须保留');
    assert.equal(kept.title, '原子回滚测试日程');
    assert.equal(Object.hasOwn(kept, 'operation_id'), false);

    // 再次 migrate()：只补 060，触发器/表恢复且核实表为空；证明失败回滚/成功 down 之后迁移器状态一致。
    migrate(scratch);
    assert.equal(scratch.prepare("SELECT COUNT(*) AS c FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'tomorrow_schedule_events'").get().c, 2, '重新前滚后触发器恢复');
    assert.equal(scratch.prepare('SELECT COUNT(*) AS c FROM tomorrow_operation_verifications').get().c, 0, '重新前滚后核实表为空');
  } finally {
    scratch.close();
  }
});

test('核实记录：save/get 基本形状、真实证据 JSON 往返；unknown 后独立核实不改 ledger；owner 隔离与 nonexistent/跨 owner 拒绝', () => {
  const actorA = 'owner-verify-a';
  const actorB = 'owner-verify-b';
  assert.equal(beginOperation({ actor: actorA, operationId: 'op-verify-a1', idempotencyKey: 'key-verify-a1', kind: 'calendar.create', requestHash: 'hash-verify-a1', now: NOW }).status, 'started');
  assert.equal(beginOperation({ actor: actorB, operationId: 'op-verify-b1', idempotencyKey: 'key-verify-b1', kind: 'calendar.create', requestHash: 'hash-verify-b1', now: NOW }).status, 'started');
  // 未核实 → null
  assert.equal(getOperationVerification(actorA, 'op-verify-a1'), null);

  // A 的账本标 unknown（写后结果未知）→ 独立核实 confirmed_committed（核实不改 ledger）。
  const unknown = completeOperation({ actor: actorA, operationId: 'op-verify-a1', status: 'unknown', error: { code: 'OPERATION_UNKNOWN', message: 'outcome unknown' }, now: at(1) });
  assert.equal(unknown.ok, true);
  const evidence = {
    effect: { operationId: 'op-verify-a1', entityId: 'ev-verify-a1', action: 'create', resultingVersion: 1 },
    readBack: { state: 'active', version: 1 },
    note: '独立核实：effect 已证实提交',
    at: at(2),
  };
  const saved = saveOperationVerification({
    actor: actorA, operationId: 'op-verify-a1', verdict: 'confirmed_committed',
    entityId: 'ev-verify-a1', resultingVersion: 1, currentState: 'active', currentVersion: 1,
    verifiedAt: at(2), evidence,
  });
  assert.equal(saved.ok, true, JSON.stringify(saved));
  const rec = saved.record;
  assert.deepEqual(Object.keys(rec).sort(), [
    'actor', 'currentState', 'currentVersion', 'entityId', 'evidence', 'id', 'operationId',
    'ownerId', 'resultingVersion', 'verdict', 'verifiedAt',
  ]);
  assert.equal(rec.id, 'op-verify-a1');
  assert.equal(rec.operationId, 'op-verify-a1');
  assert.equal(rec.actor, actorA);
  assert.equal(rec.ownerId, actorA);
  assert.equal(rec.verdict, 'confirmed_committed');
  assert.equal(rec.entityId, 'ev-verify-a1');
  assert.equal(rec.resultingVersion, 1);
  assert.equal(rec.currentState, 'active');
  assert.equal(rec.currentVersion, 1);
  assert.equal(rec.verifiedAt, at(2));
  assert.deepEqual(rec.evidence, evidence);

  // 原始列核对
  const raw = verificationRow('op-verify-a1');
  assert.equal(raw.owner_id, actorA);
  assert.equal(raw.verdict, 'confirmed_committed');
  assert.equal(raw.entity_id, 'ev-verify-a1');
  assert.equal(raw.resulting_version, 1);
  assert.equal(raw.current_state, 'active');
  assert.equal(raw.current_version, 1);
  assert.equal(raw.verified_at, at(2));
  assert.equal(raw.evidence_json, JSON.stringify(evidence));
  assert.deepEqual(getOperationVerification(actorA, 'op-verify-a1'), rec);

  // 独立核实不修改 ledger：unknown 保持、result/error/updatedAt 不变。
  const ledgerAfter = getOperation(actorA, 'op-verify-a1');
  assert.equal(ledgerAfter.status, 'unknown');
  assert.equal(ledgerAfter.updatedAt, at(1));
  assert.equal(ledgerAfter.result, null);
  assert.deepEqual(ledgerAfter.error, { code: 'OPERATION_UNKNOWN', message: 'outcome unknown' });

  // owner 隔离：B 读 A 的核实 → null；B 写 A 的 op → not_found（不泄漏/不覆盖）。
  assert.equal(getOperationVerification(actorB, 'op-verify-a1'), null, 'B 不得读 A 的核实记录');
  const hijack = saveOperationVerification({ actor: actorB, operationId: 'op-verify-a1', verdict: 'confirmed_not_committed', entityId: null, verifiedAt: at(3), evidence: { attempt: 'hijack' } });
  assert.equal(hijack.ok, false);
  assert.equal(hijack.code, 'not_found');
  assert.deepEqual(getOperationVerification(actorA, 'op-verify-a1'), rec, '跨 owner 保存不得改动 A 的核实');
  assert.equal(verificationRow('op-verify-a1').owner_id, actorA);

  // B 给自己的 pending op 保存 confirmed_not_committed（核实不要求 ledger 已 unknown；存在即可），可空字段 null。
  const savedB = saveOperationVerification({ actor: actorB, operationId: 'op-verify-b1', verdict: 'confirmed_not_committed', verifiedAt: Date.parse(at(3)), evidence: null });
  assert.equal(savedB.ok, true, JSON.stringify(savedB));
  assert.equal(savedB.record.verdict, 'confirmed_not_committed');
  assert.equal(savedB.record.entityId, null);
  assert.equal(savedB.record.resultingVersion, null);
  assert.equal(savedB.record.currentState, null);
  assert.equal(savedB.record.currentVersion, null);
  assert.equal(savedB.record.verifiedAt, at(3), 'epoch ms verifiedAt 归一为 ISO');
  assert.equal(savedB.record.evidence, null);
  assert.equal(verificationRow('op-verify-b1').evidence_json, 'null');
  assert.deepEqual(getOperationVerification(actorB, 'op-verify-b1'), savedB.record);
  assert.equal(getOperationVerification(actorA, 'op-verify-b1'), null, 'A 读 B 的核实 → null');
  assert.equal(getOperation(actorB, 'op-verify-b1').status, 'pending', '保存核实不改变 ledger 状态');

  // nonexistent：本 owner 无此账本记录 → not_found，不创建核实行。
  const missing = saveOperationVerification({ actor: actorA, operationId: 'op-verify-missing', verdict: 'confirmed_committed', verifiedAt: at(4), evidence: { x: 1 } });
  assert.equal(missing.ok, false);
  assert.equal(missing.code, 'not_found');
  assert.equal(verificationRow('op-verify-missing') ?? null, null);
  // 账本记录存在但属于别人（A 尝试核实 B 的 op）→ not_found，不泄漏/不改 B。
  const otherOwnerOp = saveOperationVerification({ actor: actorA, operationId: 'op-verify-b1', verdict: 'confirmed_committed', verifiedAt: at(4), evidence: {} });
  assert.equal(otherOwnerOp.ok, false);
  assert.equal(otherOwnerOp.code, 'not_found');
  assert.deepEqual(getOperationVerification(actorB, 'op-verify-b1'), savedB.record);

  // 读接口非法入参/不存在 → null。
  assert.equal(getOperationVerification(), null);
  assert.equal(getOperationVerification(actorA, ''), null);
  assert.equal(getOperationVerification(actorA, '   '), null);
  assert.equal(getOperationVerification(null, 'op-verify-a1'), null);
  assert.equal(getOperationVerification('   ', 'op-verify-a1'), null);
  assert.equal(getOperationVerification(actorA, 'op-verify-none'), null);
});

test('核实记录重复保存：同一 operation 覆盖为最新（仍 1 行）；verifiedAt 接受 ISO/ms/Date 并归一；evidence JSON 校验与非法字段拒绝不改库', () => {
  const actor = 'owner-verify-upd';
  assert.equal(beginOperation({ actor, operationId: 'op-verify-upd-1', idempotencyKey: 'key-verify-upd-1', kind: 'calendar.cancel', requestHash: 'hash-verify-upd-1', now: NOW }).status, 'started');

  const first = saveOperationVerification({ actor, operationId: 'op-verify-upd-1', verdict: 'confirmed_not_committed', entityId: 'ev-u1', resultingVersion: 2, currentState: 'deleted', currentVersion: 2, verifiedAt: NOW, evidence: { round: 1, effect: null } });
  assert.equal(first.ok, true);
  assert.equal(first.record.verifiedAt, NOW);
  const secondAt = '2026-12-17T06:30:00.000Z';
  const second = saveOperationVerification({ actor, operationId: 'op-verify-upd-1', verdict: 'confirmed_committed', entityId: 'ev-u2', resultingVersion: 3, currentState: 'active', currentVersion: 4, verifiedAt: Date.parse(secondAt), evidence: { round: 2, effect: { entityId: 'ev-u2' }, tags: ['a', 1, null] } });
  assert.equal(second.ok, true, JSON.stringify(second));
  assert.equal(second.record.verdict, 'confirmed_committed');
  assert.equal(second.record.entityId, 'ev-u2');
  assert.equal(second.record.resultingVersion, 3);
  assert.equal(second.record.currentState, 'active');
  assert.equal(second.record.currentVersion, 4);
  assert.equal(second.record.verifiedAt, secondAt);
  assert.deepEqual(second.record.evidence, { round: 2, effect: { entityId: 'ev-u2' }, tags: ['a', 1, null] });
  assert.equal(liveDb().prepare("SELECT COUNT(*) AS c FROM tomorrow_operation_verifications WHERE operation_id = 'op-verify-upd-1'").get().c, 1, '同一 operation 只保留最新一行');
  assert.deepEqual(getOperationVerification(actor, 'op-verify-upd-1'), second.record);
  assert.equal(verificationRow('op-verify-upd-1').evidence_json, JSON.stringify({ round: 2, effect: { entityId: 'ev-u2' }, tags: ['a', 1, null] }));

  // verifiedAt：带偏移 ISO → 归一 UTC；Date 实例 → ISO。
  const tzSaved = saveOperationVerification({ actor, operationId: 'op-verify-upd-1', verdict: 'confirmed_committed', verifiedAt: '2026-12-17T14:30:00+08:00', evidence: { tz: '+08:00' } });
  assert.equal(tzSaved.ok, true);
  assert.equal(tzSaved.record.verifiedAt, '2026-12-17T06:30:00.000Z');
  const dateSaved = saveOperationVerification({ actor, operationId: 'op-verify-upd-1', verdict: 'confirmed_committed', verifiedAt: new Date('2026-12-17T07:00:00.000Z'), evidence: { via: 'Date' } });
  assert.equal(dateSaved.ok, true);
  assert.equal(dateSaved.record.verifiedAt, '2026-12-17T07:00:00.000Z');
  assert.equal(dateSaved.record.entityId, null, '未提供的可空字段保存为 null');
  assert.equal(dateSaved.record.resultingVersion, null);
  assert.equal(dateSaved.record.currentState, null);
  assert.equal(dateSaved.record.currentVersion, null);
  assert.equal(liveDb().prepare("SELECT COUNT(*) AS c FROM tomorrow_operation_verifications WHERE operation_id = 'op-verify-upd-1'").get().c, 1);

  // evidence 不可 JSON 序列化 → invalid_evidence；之前保存的核实不得改动。
  const before = verificationRow('op-verify-upd-1');
  const circular = { label: '循环' };
  circular.self = circular;
  for (const evidence of [circular, { n: 10n }, { n: NaN }, { n: Infinity }, { f: () => 1 }, { s: Symbol('x') }, 10n, () => 1, Symbol('x'), new Number(NaN)]) {
    const bad = saveOperationVerification({ actor, operationId: 'op-verify-upd-1', verdict: 'confirmed_not_committed', verifiedAt: at(9), evidence });
    assert.equal(bad.ok, false, 'evidence 应被拒绝：' + Object.prototype.toString.call(evidence));
    assert.equal(bad.code, 'invalid_evidence');
  }
  assert.deepEqual(verificationRow('op-verify-upd-1'), before, 'invalid_evidence 不得改动已有核实');

  // evidence 省略/null → evidence null（evidence_json='null'）；合法 JSON 对象/数组/字符串原样往返。
  const noEvidence = saveOperationVerification({ actor, operationId: 'op-verify-upd-1', verdict: 'confirmed_committed', verifiedAt: at(9) });
  assert.equal(noEvidence.ok, true);
  assert.equal(noEvidence.record.evidence, null);
  assert.equal(verificationRow('op-verify-upd-1').evidence_json, 'null');
  const arrayEvidence = saveOperationVerification({ actor, operationId: 'op-verify-upd-1', verdict: 'confirmed_committed', verifiedAt: at(9), evidence: [{ effect: 'create', version: 1 }, 'ok', null, true, 3.5] });
  assert.equal(arrayEvidence.ok, true);
  assert.deepEqual(arrayEvidence.record.evidence, [{ effect: 'create', version: 1 }, 'ok', null, true, 3.5]);
  assert.equal(verificationRow('op-verify-upd-1').evidence_json, JSON.stringify([{ effect: 'create', version: 1 }, 'ok', null, true, 3.5]));

  // 各种非法入参：逐项拒绝且不改动已有核实 / 不新增行。
  const valid = {
    actor, operationId: 'op-verify-upd-1', verdict: 'confirmed_committed', entityId: 'ev-final',
    resultingVersion: 1, currentState: 'active', currentVersion: 1, verifiedAt: at(10), evidence: { valid: true },
  };
  const baseBefore = verificationRow('op-verify-upd-1');
  const cases = [
    [{ ...valid, actor: undefined }, 'invalid_actor'], [{ ...valid, actor: '' }, 'invalid_actor'], [{ ...valid, actor: '   ' }, 'invalid_actor'], [{ ...valid, actor: 12 }, 'invalid_actor'],
    [{ ...valid, operationId: '' }, 'invalid_operation_id'], [{ ...valid, operationId: '  ' }, 'invalid_operation_id'], [{ ...valid, operationId: 5 }, 'invalid_operation_id'],
    [{ ...valid, verdict: 'confirmed' }, 'invalid_verdict'], [{ ...valid, verdict: 'CONFIRMED_COMMITTED' }, 'invalid_verdict'], [{ ...valid, verdict: undefined }, 'invalid_verdict'], [{ ...valid, verdict: null }, 'invalid_verdict'], [{ ...valid, verdict: 1 }, 'invalid_verdict'],
    [{ ...valid, verifiedAt: undefined }, 'invalid_verified_at'], [{ ...valid, verifiedAt: null }, 'invalid_verified_at'], [{ ...valid, verifiedAt: '' }, 'invalid_verified_at'], [{ ...valid, verifiedAt: 'not-a-date' }, 'invalid_verified_at'], [{ ...valid, verifiedAt: NaN }, 'invalid_verified_at'], [{ ...valid, verifiedAt: Infinity }, 'invalid_verified_at'], [{ ...valid, verifiedAt: {} }, 'invalid_verified_at'],
    [{ ...valid, entityId: '' }, 'invalid_entity_id'], [{ ...valid, entityId: '   ' }, 'invalid_entity_id'], [{ ...valid, entityId: 42 }, 'invalid_entity_id'],
    [{ ...valid, resultingVersion: -1 }, 'invalid_resulting_version'], [{ ...valid, resultingVersion: 1.5 }, 'invalid_resulting_version'], [{ ...valid, resultingVersion: '2' }, 'invalid_resulting_version'], [{ ...valid, resultingVersion: Infinity }, 'invalid_resulting_version'],
    [{ ...valid, currentState: '' }, 'invalid_current_state'], [{ ...valid, currentState: '  ' }, 'invalid_current_state'], [{ ...valid, currentState: 7 }, 'invalid_current_state'],
    [{ ...valid, currentVersion: -1 }, 'invalid_current_version'], [{ ...valid, currentVersion: 1.2 }, 'invalid_current_version'], [{ ...valid, currentVersion: '1' }, 'invalid_current_version'],
  ];
  for (const [input, code] of cases) {
    const bad = saveOperationVerification(input);
    assert.equal(bad.ok, false, JSON.stringify({ ...input, evidence: 'x' }));
    assert.equal(bad.code, code, JSON.stringify({ actor: input.actor, operationId: input.operationId, verdict: input.verdict, verifiedAt: String(input.verifiedAt), entityId: input.entityId, resultingVersion: input.resultingVersion, currentState: input.currentState, currentVersion: input.currentVersion }));
  }
  assert.equal(saveOperationVerification().code, 'invalid_actor');
  assert.equal(saveOperationVerification(null).code, 'invalid_input');
  assert.equal(saveOperationVerification([]).code, 'invalid_input');
  assert.deepEqual(verificationRow('op-verify-upd-1'), baseBefore, '非法入参不得改动已有核实');
  assert.equal(liveDb().prepare("SELECT COUNT(*) AS c FROM tomorrow_operation_verifications WHERE operation_id = 'op-verify-upd-1'").get().c, 1);
});

test('核实记录 fail-closed：evidence_json 损坏时 get 抛错、save 可覆盖修复；核实表不可用时 get 抛错、save 返回 storage_error 且不半写', () => {
  const actor = 'owner-verify-fc';
  assert.equal(beginOperation({ actor, operationId: 'op-verify-fc-1', idempotencyKey: 'key-verify-fc-1', kind: 'calendar.create', requestHash: 'hash-verify-fc-1', now: NOW }).status, 'started');
  const saved = saveOperationVerification({ actor, operationId: 'op-verify-fc-1', verdict: 'confirmed_committed', entityId: 'ev-fc-1', resultingVersion: 1, currentState: 'active', currentVersion: 1, verifiedAt: at(1), evidence: { ok: true } });
  assert.equal(saved.ok, true);
  const db = liveDb();

  // 1) evidence_json 损坏 → get 抛错（fail-closed，不是 null）；再次 save 覆盖修复为最新核实。
  db.prepare("UPDATE tomorrow_operation_verifications SET evidence_json = '{broken' WHERE operation_id = 'op-verify-fc-1'").run();
  assert.throws(() => getOperationVerification(actor, 'op-verify-fc-1'), /operation_verification_corrupt_evidence/);
  const repaired = saveOperationVerification({ actor, operationId: 'op-verify-fc-1', verdict: 'confirmed_committed', entityId: 'ev-fc-1', resultingVersion: 1, currentState: 'active', currentVersion: 1, verifiedAt: at(2), evidence: { repaired: true } });
  assert.equal(repaired.ok, true);
  assert.deepEqual(repaired.record.evidence, { repaired: true });
  assert.deepEqual(getOperationVerification(actor, 'op-verify-fc-1'), repaired.record);

  // 2) 存储故障：临时把核实表改名模拟不可用 → get 抛错；save 返回 storage_error（不抛、不写半条）。
  db.exec('ALTER TABLE tomorrow_operation_verifications RENAME TO tomorrow_operation_verifications_bak');
  try {
    assert.throws(() => getOperationVerification(actor, 'op-verify-fc-1'), '核实表不可用时 get 必须 fail-closed 抛出');
    const failed = saveOperationVerification({ actor, operationId: 'op-verify-fc-1', verdict: 'confirmed_not_committed', entityId: null, verifiedAt: at(3), evidence: { shouldNotLand: true } });
    assert.equal(failed.ok, false);
    assert.equal(failed.code, 'storage_error');
    assert.equal(typeof failed.message, 'string');
    // 故障期间 ledger 不受影响（核实写失败已回滚）。
    assert.equal(getOperation(actor, 'op-verify-fc-1').status, 'pending');
  } finally {
    db.exec('ALTER TABLE tomorrow_operation_verifications_bak RENAME TO tomorrow_operation_verifications');
  }
  // 恢复后：原核实仍在，故障期间提交的 confirmed_not_committed 未落库。
  const afterRestore = getOperationVerification(actor, 'op-verify-fc-1');
  assert.deepEqual(afterRestore, repaired.record);
  assert.equal(verificationRow('op-verify-fc-1').verdict, 'confirmed_committed');
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM tomorrow_operation_verifications WHERE operation_id = 'op-verify-fc-1'").get().c, 1);
});
