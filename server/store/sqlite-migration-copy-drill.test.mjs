// sqlite-migration-copy-drill.test.mjs —— P0 证据：058–061 历史数据库「真实副本」升级 / 完整回退 / 再升级演练
// ---------------------------------------------------------------------------
// 这是什么：
//   用真实文件、真实迁移 SQL、真实 down 脚本、真实 SQLite（node:sqlite）、真实 ensureSqlite / calendarKernel /
//   operationLedger / eventStore 写路径，在 os.tmpdir() 的独立目录里完整演练一遍：
//     ① 构造 v057 历史基线库（001–057 真实正向 SQL 手工按序执行并登记 schema_migrations；插入代表性历史行；
//        再用「只可见 001–057 迁移」的历史运行环境跑一次真实 ensureSqlite，让 seed/backfill/ensure 补列等
//        历史期启动副作用都属于 baseline 本身——它是一台跑过旧版本 App 的旧库，而不是半成品）；
//     ② 真实 fs.copyFile 生成隔离副本（checkpoint 后 WAL/SHM 已清；baseline 内容 hash 全程不变）；
//     ③ 新进程在仓库根（真实 61 个迁移）对副本跑 ensureSqlite → 自动应用 058/059/060/061（只动副本）；
//     ④ 升级态真实 createCalendarItem 写一条日程 + 真实 beginOperation/completeOperation(unknown)/
//        saveOperationVerification 写一条待核实记录（ledger/effect/verification 都有真实数据）；
//     ⑤ 用新连接（中间绝不调 ensure/migrate 自动前滚）按 061→060→059→058 原样执行 down/ 下真实脚本，
//        每步断言结构/数据/登记只按该脚本契约变化；
//     ⑥ 最终 normalized schema（表/列/普通索引/触发器；忽略 sqlite_* 内部对象与 autoindex 命名差异）与 baseline
//        逐项一致、历史表/user 数据行与 baseline 逐项一致、新写日程行保留为旧列结构、058–061 登记全无；
//     ⑦ 再以新进程 ensureSqlite 升级回 061：schema 与首次升级一致，旧行与回退保留的新写行都在，新写行时区回默认、
//        provenance 为 NULL；回滚删掉的 ledger/effect/verification 不恢复（旧 operationId 查不到、同 key 查不到）；
//        再做一次真实 createCalendarItem → event/effect/ledger 成对且触发器可用（附带一次真实带 operation 的 update
//        验证 AFTER UPDATE OF operation_id 触发器在再升级后的表上真实产生 update effect）；
//     ⑧ 可选场景：已应用 058–060 且有 ledger/effect/verification/触发器数据的真实 060 库（通过只可见 001–060
//        迁移的历史运行环境真实写入构造）→ 升级仅应用 061 → down 061 → 再升级；原有数据/触发器全部保留。
//
// 隔离与净化环境：
//   · 全部数据只落在 os.tmpdir() 下的 mkdtemp 目录（TMP）：原始基线、drill 副本、历史运行根目录；
//     仓库 data/ 与任何生产/真实用户数据库都不读写。子进程 cwd 固定（仓库根 / 历史运行根），STORE_DATA_DIR 指向对应临时目录。
//   · 不 mock 数据库、不 mock 迁移脚本、不 mock ensure；不启 HTTP、不联网、不调模型。
//   · p5 净化 env（STORE_DATA_DIR 指向 p5 临时目录、TOMORROW_AUTHN_ENABLED=0 等）下可直接 `node --test` 本文件：
//     本文件所有子进程都显式带上自己的 STORE_* / LEGACY_STORE_DIR / TOMORROW_* 覆盖；父进程从不 import sqlite.js。
//   · 只用新增测试文件与真实迁移：不改生产代码/现有测试/package/manifest/docs/layer，不提交。
//   · 每条子进程带 spawnSync 超时（CHILD_TIMEOUT_MS）与完整 stdout/stderr 诊断；raw 连接统一 checkpoint+close 并断言无残留 WAL；
//     test.after 清理整个临时目录；断言失败信息均带步骤 label 与关键快照。
//
// 说明（如实记录回退会丢什么）：
//   058 回退删除全部执行账本；060 回退删除全部原子凭证 effects 与独立核实记录 verifications，并移除 schedule 行
//   operation_id/operation_action；059 回退丢失全部 version（再升级后统一回到 1）；061 回退丢失已持久化的时区
//   （再升级后统一回到默认 'Asia/Shanghai'）。日程业务行本身保留；但最后写 provenance 的新写行在再升级后
//   operation_id/action 为 NULL（不会伪造回旧 operation），其原 ledger/effect 也不恢复。回退是数据丢失操作，
//   线上回退前必须先停写并备份 app.sqlite（见各 down 脚本注释）。
// ---------------------------------------------------------------------------
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const MIGRATIONS_DIR = path.join(ROOT, 'server', 'data', 'migrations');
const DOWN_DIR = path.join(MIGRATIONS_DIR, 'down');
const FIXTURES_DIR = path.join(ROOT, 'server', 'fixtures');
const SQLITE_URL = pathToFileURL(path.join(ROOT, 'server', 'store', 'sqlite.js')).href;
const LEDGER_URL = pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'execution', 'operationLedger.js')).href;
const KERNEL_URL = pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'execution', 'calendarKernel.js')).href;
const STORE_URL = pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'calendar', 'eventStore.js')).href;
const { DatabaseSync } = process.getBuiltinModule('node:sqlite');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'sqlite-migration-copy-drill-'));
const BASELINE_DIR = path.join(TMP, 'baseline');
const BASELINE_PATH = path.join(BASELINE_DIR, 'app.sqlite');
const DRILL_DIR = path.join(TMP, 'drill');
const DRILL_PATH = path.join(DRILL_DIR, 'app.sqlite');
const HIST_ROOT = path.join(TMP, 'historical-root');
const DRILL_B_DIR = path.join(TMP, 'drill-060');
const DRILL_B_PATH = path.join(DRILL_B_DIR, 'app.sqlite');
const B_ROOT = path.join(TMP, 'historical-root-060');

const NOW = '2026-12-17T04:00:00.000Z';
const HIST_TS = '2026-12-01T00:00:00.000Z';
const CHILD_TIMEOUT_MS = 120000;
const MARKER = '__COPY_DRILL__';

const HISTORICAL_LAST = '057_schedule_events_source.sql';
const FORWARD_058_061 = [
  '058_operation_ledger.sql',
  '059_schedule_event_version.sql',
  '060_operation_effects.sql',
  '061_schedule_event_timezone.sql',
];
const DOWN_061_TO_058 = [
  '061_schedule_event_timezone.down.sql',
  '060_operation_effects.down.sql',
  '059_schedule_event_version.down.sql',
  '058_operation_ledger.down.sql',
];
const BASELINE_TRIGGERS = [
  'event_candidate_source_deleted',
  'event_candidate_source_removed',
  'tev_evidence_append',
  'tev_evidence_initial_counts',
  'tev_evidence_tombstone',
];
const EXPECTED_UPGRADE_NEW_TABLES = [
  'tomorrow_calendar_operation_effects',
  'tomorrow_operation_ledger',
  'tomorrow_operation_verifications',
];
const EXPECTED_UPGRADE_NEW_INDEXES = [
  'idx_tomorrow_calendar_operation_effects_entity',
  'idx_tomorrow_operation_ledger_owner_status',
  'idx_tomorrow_operation_ledger_owner_updated',
];
const EXPECTED_UPGRADE_NEW_TRIGGERS = [
  'trg_tomorrow_schedule_events_effect_insert',
  'trg_tomorrow_schedule_events_effect_update',
];
// 058–061 对 tomorrow_schedule_events 追加的 4 列（顺序 = 迁移执行顺序 059 → 060 → 061；PRAGMA table_info 实测口径）。
const EXPECTED_SCHEDULE_NEW_COLUMNS = [
  { name: 'version', type: 'INTEGER', notnull: 1, default: '1', pk: 0 },
  { name: 'operation_id', type: 'TEXT', notnull: 0, default: null, pk: 0 },
  { name: 'operation_action', type: 'TEXT', notnull: 0, default: null, pk: 0 },
  { name: 'time_zone', type: 'TEXT', notnull: 1, default: "'Asia/Shanghai'", pk: 0 },
];
const EXPECTED_LEDGER_COLUMNS = [
  { name: 'id', type: 'TEXT', notnull: 0, default: null, pk: 1 },
  { name: 'owner_id', type: 'TEXT', notnull: 1, default: null, pk: 0 },
  { name: 'idempotency_key', type: 'TEXT', notnull: 1, default: null, pk: 0 },
  { name: 'kind', type: 'TEXT', notnull: 1, default: null, pk: 0 },
  { name: 'request_hash', type: 'TEXT', notnull: 1, default: null, pk: 0 },
  { name: 'status', type: 'TEXT', notnull: 1, default: "'pending'", pk: 0 },
  { name: 'result_json', type: 'TEXT', notnull: 0, default: null, pk: 0 },
  { name: 'error_code', type: 'TEXT', notnull: 0, default: null, pk: 0 },
  { name: 'error_message', type: 'TEXT', notnull: 0, default: null, pk: 0 },
  { name: 'attempts', type: 'INTEGER', notnull: 1, default: '1', pk: 0 },
  { name: 'created_at', type: 'TEXT', notnull: 1, default: null, pk: 0 },
  { name: 'updated_at', type: 'TEXT', notnull: 1, default: null, pk: 0 },
];
const EXPECTED_EFFECT_COLUMNS = [
  { name: 'operation_id', type: 'TEXT', notnull: 0, default: null, pk: 1 },
  { name: 'entity_id', type: 'TEXT', notnull: 1, default: null, pk: 0 },
  { name: 'action', type: 'TEXT', notnull: 1, default: null, pk: 0 },
  { name: 'resulting_version', type: 'INTEGER', notnull: 1, default: null, pk: 0 },
  { name: 'created_at', type: 'TEXT', notnull: 1, default: null, pk: 0 },
];
const EXPECTED_VERIFICATION_COLUMNS = [
  { name: 'operation_id', type: 'TEXT', notnull: 0, default: null, pk: 1 },
  { name: 'owner_id', type: 'TEXT', notnull: 1, default: null, pk: 0 },
  { name: 'verdict', type: 'TEXT', notnull: 1, default: null, pk: 0 },
  { name: 'entity_id', type: 'TEXT', notnull: 0, default: null, pk: 0 },
  { name: 'resulting_version', type: 'INTEGER', notnull: 0, default: null, pk: 0 },
  { name: 'current_state', type: 'TEXT', notnull: 0, default: null, pk: 0 },
  { name: 'current_version', type: 'INTEGER', notnull: 0, default: null, pk: 0 },
  { name: 'verified_at', type: 'TEXT', notnull: 1, default: null, pk: 0 },
  { name: 'evidence_json', type: 'TEXT', notnull: 1, default: null, pk: 0 },
];

const ALL_FILES = fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
const HISTORICAL_FILES = ALL_FILES.filter((f) => f < '058_operation_ledger.sql');
const FILES_001_060 = ALL_FILES.filter((f) => f <= '060_operation_effects.sql');

// 本次演练共享状态（顶层 test 顺序执行；仅测试文件内使用）。
const DRILL = {
  baseline: null,
  upgraded: null,
  upgradeDiff: null,
  writes: null,
  rollback: {},
  reupgraded: null,
  b: null,
};

// ============================ 通用小工具 ============================

function fileSha256(filePath) {
  return createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function quoteIdent(name) {
  return '"' + String(name).replaceAll('"', '""') + '"';
}

function readSqlFile(filePath) {
  return fs.readFileSync(filePath, 'utf8');
}

function projectColumns(row, columns) {
  const out = {};
  for (const column of columns) out[column] = row && Object.hasOwn(row, column) ? row[column] : null;
  return out;
}

function canonicalSql(sql) {
  return String(sql ?? '').replace(/\r\n?/g, '\n').replace(/\s+/g, ' ').trim();
}

// WAL/SHM 必须已在关闭前 checkpoint 截断：只允许 0 字节残留（清掉），任何非空残留直接失败（防止哈希/拷贝读到未落盘 WAL）。
function assertWalClean(dbPath, label) {
  for (const suffix of ['-wal', '-shm']) {
    const sidecar = dbPath + suffix;
    if (!fs.existsSync(sidecar)) continue;
    const size = fs.statSync(sidecar).size;
    assert.equal(size, 0, `${label}: ${path.basename(dbPath)}${suffix} 残留 ${size} 字节（WAL 未 checkpoint 截断，不能据此哈希/拷贝）`);
    fs.rmSync(sidecar, { force: true });
  }
}

// 同步 raw 连接：只给父进程做快照/真实 down 脚本执行。异常时也 close，但不让清理异常掩盖原始断言。
function withRawDb(dbPath, label, work) {
  const db = new DatabaseSync(dbPath);
  let failure = null;
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    return work(db);
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    try { db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch { /* ignore */ }
    try { db.close(); } catch { /* ignore */ }
    if (!failure) assertWalClean(dbPath, label);
  }
}

function tableNames(db) {
  return db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((r) => r.name);
}

function tableColumnDefs(db, table) {
  return db.prepare(`PRAGMA table_info(${quoteIdent(table)})`).all().map((r) => ({
    name: r.name,
    type: String(r.type ?? '').toUpperCase(),
    notnull: Number(r.notnull),
    default: r.dflt_value ?? null,
    pk: Number(r.pk),
  }));
}

// normalized schema：表（含列顺序/类型/NOT NULL/默认值/PK/FK）、普通索引（sqlite_master.sql 非空，天然排除 autoindex）、触发器；按名称排序。
function readNormalizedSchema(db) {
  const tables = tableNames(db).map((name) => ({
    name,
    columns: tableColumnDefs(db, name),
    foreignKeys: db.prepare(`PRAGMA foreign_key_list(${quoteIdent(name)})`).all()
      .map((r) => ({ table: r.table, from: r.from, to: r.to, onUpdate: r.on_update, onDelete: r.on_delete, match: r.match }))
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
  }));
  const indexes = db.prepare("SELECT name, tbl_name, sql FROM sqlite_master WHERE type='index' AND sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY name").all()
    .map((r) => ({ name: r.name, table: r.tbl_name, sql: canonicalSql(r.sql) }));
  const triggers = db.prepare("SELECT name, tbl_name, sql FROM sqlite_master WHERE type='trigger' ORDER BY name").all()
    .map((r) => ({ name: r.name, table: r.tbl_name, sql: canonicalSql(r.sql) }));
  return { tables, indexes, triggers };
}

// 额外加固用：sqlite_master 原始 SQL 文本快照（不回写/不格式化；同一 SQLite 版本内回退后应与 baseline 逐字节同文）。
function readRawSchema(db) {
  return {
    tables: db.prepare("SELECT name, sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all()
      .map((r) => ({ name: r.name, sql: r.sql })),
    indexes: db.prepare("SELECT name, tbl_name, sql FROM sqlite_master WHERE type='index' AND sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY name").all()
      .map((r) => ({ name: r.name, table: r.tbl_name, sql: r.sql })),
    triggers: db.prepare("SELECT name, tbl_name, sql FROM sqlite_master WHERE type='trigger' ORDER BY name").all()
      .map((r) => ({ name: r.name, table: r.tbl_name, sql: r.sql })),
  };
}

// 全表数据快照：按主键（无显式 PK 用 rowid）稳定排序；WITHOUT ROWID 表（如 tomorrow_feedback_withdrawals）用其 PK 排序。
function readAllRows(db) {
  const out = {};
  for (const table of tableNames(db)) {
    const cols = db.prepare(`PRAGMA table_info(${quoteIdent(table)})`).all();
    const pk = cols.filter((c) => Number(c.pk) > 0).sort((a, b) => Number(a.pk) - Number(b.pk)).map((c) => c.name);
    const orderBy = pk.length ? pk.map(quoteIdent).join(', ') : 'rowid';
    out[table] = db.prepare(`SELECT * FROM ${quoteIdent(table)} ORDER BY ${orderBy}`).all().map((row) => {
      const obj = {};
      for (const c of cols) {
        const value = row[c.name];
        obj[c.name] = value === undefined ? null : (typeof value === 'bigint' ? value.toString() : value);
      }
      return obj;
    });
  }
  return out;
}

function readState(dbPath, label) {
  return withRawDb(dbPath, label, (db) => {
    const rows = readAllRows(db);
    return {
      schema: readNormalizedSchema(db),
      rawSchema: readRawSchema(db),
      rows,
      tableNames: Object.keys(rows),
      integrity: db.prepare('PRAGMA integrity_check').all().map((r) => r.integrity_check),
      foreignKeys: db.prepare('PRAGMA foreign_key_check').all(),
    };
  });
}

function schemaDiff(before, after) {
  const beforeTables = new Map(before.tables.map((t) => [t.name, t]));
  const afterTables = new Map(after.tables.map((t) => [t.name, t]));
  const diff = {
    addedTables: after.tables.filter((t) => !beforeTables.has(t.name)).map((t) => t.name),
    removedTables: before.tables.filter((t) => !afterTables.has(t.name)).map((t) => t.name),
    changedTables: [],
    addedIndexes: [], removedIndexes: [], changedIndexes: [],
    addedTriggers: [], removedTriggers: [], changedTriggers: [],
  };
  for (const [name, bt] of beforeTables) {
    const at = afterTables.get(name);
    if (!at) continue;
    const bc = new Map(bt.columns.map((c) => [c.name, c]));
    const ac = new Map(at.columns.map((c) => [c.name, c]));
    const added = at.columns.filter((c) => !bc.has(c.name));
    const removed = bt.columns.filter((c) => !ac.has(c.name)).map((c) => c.name);
    const modified = at.columns.filter((c) => bc.has(c.name) && JSON.stringify(c) !== JSON.stringify(bc.get(c.name))).map((c) => c.name);
    const survivingBefore = bt.columns.filter((c) => ac.has(c.name)).map((c) => c.name);
    const survivingAfter = at.columns.filter((c) => bc.has(c.name)).map((c) => c.name);
    const orderChanged = JSON.stringify(survivingBefore) !== JSON.stringify(survivingAfter);
    const foreignKeysChanged = JSON.stringify(bt.foreignKeys) !== JSON.stringify(at.foreignKeys);
    if (added.length || removed.length || modified.length || orderChanged || foreignKeysChanged) {
      diff.changedTables.push({ name, added, removed, modified, orderChanged, foreignKeysChanged });
    }
  }
  for (const [kind, key] of [['Indexes', 'indexes'], ['Triggers', 'triggers']]) {
    const bm = new Map(before[key].map((x) => [x.name, x]));
    const am = new Map(after[key].map((x) => [x.name, x]));
    diff['added' + kind] = after[key].filter((x) => !bm.has(x.name)).map((x) => x.name);
    diff['removed' + kind] = before[key].filter((x) => !am.has(x.name)).map((x) => x.name);
    diff['changed' + kind] = after[key].filter((x) => bm.has(x.name) && JSON.stringify(x) !== JSON.stringify(bm.get(x.name))).map((x) => x.name);
  }
  return diff;
}

function expectedUpgradeDiff() {
  return {
    addedTables: [...EXPECTED_UPGRADE_NEW_TABLES].sort(),
    removedTables: [],
    changedTables: [{
      name: 'tomorrow_schedule_events',
      added: EXPECTED_SCHEDULE_NEW_COLUMNS,
      removed: [],
      modified: [],
      orderChanged: false,
      foreignKeysChanged: false,
    }],
    addedIndexes: [...EXPECTED_UPGRADE_NEW_INDEXES].sort(),
    removedIndexes: [], changedIndexes: [],
    addedTriggers: [...EXPECTED_UPGRADE_NEW_TRIGGERS].sort(),
    removedTriggers: [], changedTriggers: [],
  };
}

// ============================ 子进程（真实新进程） ============================
// 每个 child 函数会以 toString() 送进独立 Node 进程（--input-type=module）；函数内不得引用模块作用域变量，
// URL/时刻从 process.env（runChild 注入）取。子进程退出前显式 checkpoint + close，保证父进程可以做文件级断言/拷贝。

async function childHistoricalEnsure() {
  const sqlite = await import(process.env.__DRILL_SQLITE_URL);
  const db = sqlite.ensureSqlite();
  const count = (table) => db.prepare('SELECT COUNT(*) AS c FROM ' + table).get().c;
  const out = {
    versions: db.prepare('SELECT version FROM schema_migrations ORDER BY version').all().map((r) => r.version),
    tableNames: db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((r) => r.name),
    triggerNames: db.prepare("SELECT name FROM sqlite_master WHERE type='trigger' ORDER BY name").all().map((r) => r.name),
    taskColumns: db.prepare("PRAGMA table_info('tasks')").all().map((r) => r.name),
    scheduleColumns: db.prepare("PRAGMA table_info('tomorrow_schedule_events')").all().map((r) => r.name),
    counts: {
      tasks: count('tasks'), diaries: count('diaries'), memories: count('memories'), events: count('events'),
      widgets: count('widgets'), batches: count('batches'), briefs: count('briefs'),
      schedule: count('tomorrow_schedule_events'), habits: count('tomorrow_habits'), goals: count('tomorrow_goals'),
      review_reports: count('tomorrow_review_reports'), documents: count('tomorrow_documents'),
      legacy_user_notes: count('legacy_user_notes'),
    },
    integrity: db.prepare('PRAGMA integrity_check').all().map((r) => r.integrity_check),
  };
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  db.close();
  process.stdout.write('__COPY_DRILL__' + JSON.stringify(out) + '\n');
}

async function childEnsureUpgrade() {
  const sqlite = await import(process.env.__DRILL_SQLITE_URL);
  const db = sqlite.ensureSqlite();
  const count = (table) => db.prepare('SELECT COUNT(*) AS c FROM ' + table).get().c;
  const out = {
    versions: db.prepare('SELECT version FROM schema_migrations ORDER BY version').all().map((r) => r.version),
    tableNames: db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((r) => r.name),
    indexNames: db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND sql IS NOT NULL ORDER BY name").all().map((r) => r.name),
    triggerNames: db.prepare("SELECT name FROM sqlite_master WHERE type='trigger' ORDER BY name").all().map((r) => r.name),
    scheduleColumns: db.prepare("PRAGMA table_info('tomorrow_schedule_events')").all(),
    ledgerCount: count('tomorrow_operation_ledger'),
    effectCount: count('tomorrow_calendar_operation_effects'),
    verificationCount: count('tomorrow_operation_verifications'),
    scheduleCount: count('tomorrow_schedule_events'),
    integrity: db.prepare('PRAGMA integrity_check').all().map((r) => r.integrity_check),
    foreignKeys: db.prepare('PRAGMA foreign_key_check').all(),
  };
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  db.close();
  process.stdout.write('__COPY_DRILL__' + JSON.stringify(out) + '\n');
}

async function childWriteAfterUpgrade() {
  const kernel = await import(process.env.__DRILL_KERNEL_URL);
  const ledger = await import(process.env.__DRILL_LEDGER_URL);
  const sqlite = await import(process.env.__DRILL_SQLITE_URL);
  const NOW = process.env.__DRILL_NOW;
  const clock = () => Date.parse(NOW);
  // 真实 createCalendarItem：显式非默认时区（America/New_York）验证 061 时区持久化；同事务写入 provenance 并由触发器产生 effect。
  const created = kernel.createCalendarItem({
    actor: 'owner-hist-a',
    operationId: 'op-drill-create-1',
    idempotencyKey: 'key-drill-create-1',
    input: { title: '升级后新写日程', start: '2026-12-22T09:00:00', allDay: false, reminders: [15], location: '线上' },
    timeZone: 'America/New_York',
    now: NOW,
  }, { clock });
  // 真实账本：一条 unknown 操作 + 独立核实记录（用于证明 060 down 会删除 ledger/verification 且再升级不恢复）。
  const begun = ledger.beginOperation({
    actor: 'owner-hist-a', operationId: 'op-drill-unknown-1', idempotencyKey: 'key-drill-unknown-1',
    kind: 'calendar.create', requestHash: 'hash-drill-unknown-1', now: '2026-12-17T04:00:05.000Z',
  });
  const completed = ledger.completeOperation({
    actor: 'owner-hist-a', operationId: 'op-drill-unknown-1', status: 'unknown',
    error: { code: 'DRILL_SIMULATED_UNKNOWN', message: '演练：模拟写入结果未知' }, now: '2026-12-17T04:00:06.000Z',
  });
  const newId = created && created.receipt && created.receipt.entityId;
  const verified = ledger.saveOperationVerification({
    actor: 'owner-hist-a', operationId: 'op-drill-unknown-1', verdict: 'confirmed_committed',
    entityId: newId, resultingVersion: 1, currentState: 'active', currentVersion: 1,
    verifiedAt: '2026-12-17T04:00:07.000Z', evidence: { source: 'drill', note: '核实记录：回滚应按契约删除' },
  });
  const db = sqlite.ensureSqlite();
  const out = {
    created, begun, completed, verified,
    eventRow: newId ? db.prepare('SELECT * FROM tomorrow_schedule_events WHERE id = ?').get(newId) : null,
    ledgerRows: db.prepare('SELECT * FROM tomorrow_operation_ledger ORDER BY id').all(),
    effectRows: db.prepare('SELECT * FROM tomorrow_calendar_operation_effects ORDER BY operation_id').all(),
    verificationRows: db.prepare('SELECT * FROM tomorrow_operation_verifications ORDER BY operation_id').all(),
    integrity: db.prepare('PRAGMA integrity_check').all().map((r) => r.integrity_check),
    foreignKeys: db.prepare('PRAGMA foreign_key_check').all(),
  };
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  db.close();
  process.stdout.write('__COPY_DRILL__' + JSON.stringify(out) + '\n');
}

async function childReupgradeEnsure() {
  const sqlite = await import(process.env.__DRILL_SQLITE_URL);
  const ledger = await import(process.env.__DRILL_LEDGER_URL);
  const db = sqlite.ensureSqlite();
  const count = (table) => db.prepare('SELECT COUNT(*) AS c FROM ' + table).get().c;
  const out = {
    versions: db.prepare('SELECT version FROM schema_migrations ORDER BY version').all().map((r) => r.version),
    tableNames: db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((r) => r.name),
    triggerNames: db.prepare("SELECT name FROM sqlite_master WHERE type='trigger' ORDER BY name").all().map((r) => r.name),
    ledgerCount: count('tomorrow_operation_ledger'),
    effectCount: count('tomorrow_calendar_operation_effects'),
    verificationCount: count('tomorrow_operation_verifications'),
    scheduleCount: count('tomorrow_schedule_events'),
    oldCreateOp: ledger.getOperation('owner-hist-a', 'op-drill-create-1'),
    oldUnknownOp: ledger.getOperation('owner-hist-a', 'op-drill-unknown-1'),
    oldCreateKey: ledger.findOperationByIdempotency('owner-hist-a', 'key-drill-create-1'),
    oldVerification: ledger.getOperationVerification('owner-hist-a', 'op-drill-unknown-1'),
    integrity: db.prepare('PRAGMA integrity_check').all().map((r) => r.integrity_check),
    foreignKeys: db.prepare('PRAGMA foreign_key_check').all(),
  };
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  db.close();
  process.stdout.write('__COPY_DRILL__' + JSON.stringify(out) + '\n');
}

async function childWriteAfterReupgrade() {
  const kernel = await import(process.env.__DRILL_KERNEL_URL);
  const sqlite = await import(process.env.__DRILL_SQLITE_URL);
  const NOW = process.env.__DRILL_NOW;
  const clock = () => Date.parse(NOW);
  // 再升级后第二次真实 createCalendarItem：走默认时区（Asia/Shanghai），验证触发器/新表/账本/回执全链路恢复可用。
  const created = kernel.createCalendarItem({
    actor: 'owner-hist-a',
    operationId: 'op-drill-create-2',
    idempotencyKey: 'key-drill-create-2',
    input: { title: '再升级后新写日程', start: '2026-12-23T10:00:00+08:00', end: '2026-12-23T11:00:00+08:00', allDay: false, reminders: [30], location: '办公室' },
    now: NOW,
  }, { clock });
  const db = sqlite.ensureSqlite();
  const newId = created && created.receipt && created.receipt.entityId;
  const out = {
    created,
    eventRow: newId ? db.prepare('SELECT * FROM tomorrow_schedule_events WHERE id = ?').get(newId) : null,
    ledgerRows: db.prepare('SELECT * FROM tomorrow_operation_ledger ORDER BY id').all(),
    effectRows: db.prepare('SELECT * FROM tomorrow_calendar_operation_effects ORDER BY operation_id').all(),
    verificationRows: db.prepare('SELECT * FROM tomorrow_operation_verifications ORDER BY operation_id').all(),
    ledgerCount: db.prepare('SELECT COUNT(*) AS c FROM tomorrow_operation_ledger').get().c,
    effectCount: db.prepare('SELECT COUNT(*) AS c FROM tomorrow_calendar_operation_effects').get().c,
    verificationCount: db.prepare('SELECT COUNT(*) AS c FROM tomorrow_operation_verifications').get().c,
    scheduleCount: db.prepare('SELECT COUNT(*) AS c FROM tomorrow_schedule_events').get().c,
    integrity: db.prepare('PRAGMA integrity_check').all().map((r) => r.integrity_check),
    foreignKeys: db.prepare('PRAGMA foreign_key_check').all(),
  };
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  db.close();
  process.stdout.write('__COPY_DRILL__' + JSON.stringify(out) + '\n');
}

// 060 时代历史运行环境（cwd=B_ROOT，只可见 001–060 迁移）：真实 ensureSqlite 只补 058/059/060，
// 然后用真实 eventStore + operationLedger 写入 create/update/unknown/verification（不碰 061）。
async function childBuild060State() {
  const sqlite = await import(process.env.__DRILL_SQLITE_URL);
  const store = await import(process.env.__DRILL_STORE_URL);
  const ledger = await import(process.env.__DRILL_LEDGER_URL);
  sqlite.ensureSqlite();
  // 1) 真实 eventStore 写入：create（带 operation → 060 触发器/ensureOperationEffect 产出 effect）
  const createdEv = store.insertScheduleEvent('owner-b', {
    title: '060 库已有日程', start: '2026-12-24T02:00:00.000Z', end: null, allDay: false, reminders: [20], location: '上海',
  }, { now: '2026-12-16T01:00:00.000Z', operation: { id: 'op-b-existing-1', action: 'create' } });
  // 2) 真实 eventStore 写入：legacy 新建（无 operation → 无 effect；version=1）
  const legacyEv = store.insertScheduleEvent('owner-b', {
    title: '060 库待更新日程', start: '2026-12-25T02:00:00.000Z', end: null, allDay: false, reminders: [],
  }, { now: '2026-12-16T02:00:00.000Z' });
  // 3) 真实 eventStore 更新：带 operation action=update → version+1、AFTER UPDATE OF operation_id 触发器产出 update effect
  const updatedEv = store.updateScheduleEvent('owner-b', legacyEv.id, { title: '060 库更新后日程' },
    { now: '2026-12-16T02:30:00.000Z', operation: { id: 'op-b-update-1', action: 'update' } });
  // 4) 真实操作账本 + 独立核实记录：3 条 ledger（2 succeeded + 1 unknown），1 条 verification。
  const begunCreate = ledger.beginOperation({ actor: 'owner-b', operationId: 'op-b-existing-1', idempotencyKey: 'key-b-existing-1', kind: 'calendar.create', requestHash: 'hash-b-existing-1', now: '2026-12-16T01:00:00.000Z' });
  const doneCreate = ledger.completeOperation({ actor: 'owner-b', operationId: 'op-b-existing-1', status: 'succeeded', result: { receipt: { entityId: createdEv.id, version: 1 } }, now: '2026-12-16T01:00:01.000Z' });
  const begunUpdate = ledger.beginOperation({ actor: 'owner-b', operationId: 'op-b-update-1', idempotencyKey: 'key-b-update-1', kind: 'calendar.update', requestHash: 'hash-b-update-1', now: '2026-12-16T02:30:00.000Z' });
  const doneUpdate = ledger.completeOperation({ actor: 'owner-b', operationId: 'op-b-update-1', status: 'succeeded', result: { receipt: { entityId: legacyEv.id, version: 2 } }, now: '2026-12-16T02:30:01.000Z' });
  const begunUnknown = ledger.beginOperation({ actor: 'owner-b', operationId: 'op-b-unknown-1', idempotencyKey: 'key-b-unknown-1', kind: 'calendar.create', requestHash: 'hash-b-unknown-1', now: '2026-12-16T03:00:00.000Z' });
  const doneUnknown = ledger.completeOperation({ actor: 'owner-b', operationId: 'op-b-unknown-1', status: 'unknown', error: { code: 'B_SIMULATED_UNKNOWN', message: '060 库待核实' }, now: '2026-12-16T03:00:01.000Z' });
  const verified = ledger.saveOperationVerification({
    actor: 'owner-b', operationId: 'op-b-unknown-1', verdict: 'confirmed_committed', entityId: createdEv.id,
    resultingVersion: 1, currentState: 'active', currentVersion: 1, verifiedAt: '2026-12-16T03:00:02.000Z',
    evidence: { source: 'drill-060', note: '060 库原有核实记录：061 回退不应删除' },
  });
  const db = sqlite.ensureSqlite();
  const out = {
    ids: { created: createdEv.id, updated: legacyEv.id },
    createdEv, legacyEv, updatedEv,
    begunCreate, doneCreate, begunUpdate, doneUpdate, begunUnknown, doneUnknown, verified,
    eventRows: db.prepare('SELECT * FROM tomorrow_schedule_events ORDER BY id').all(),
    ledgerRows: db.prepare('SELECT * FROM tomorrow_operation_ledger ORDER BY id').all(),
    effectRows: db.prepare('SELECT * FROM tomorrow_calendar_operation_effects ORDER BY operation_id').all(),
    verificationRows: db.prepare('SELECT * FROM tomorrow_operation_verifications ORDER BY operation_id').all(),
    versions: db.prepare('SELECT version FROM schema_migrations ORDER BY version').all().map((r) => r.version),
    integrity: db.prepare('PRAGMA integrity_check').all().map((r) => r.integrity_check),
    foreignKeys: db.prepare('PRAGMA foreign_key_check').all(),
  };
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  db.close();
  process.stdout.write('__COPY_DRILL__' + JSON.stringify(out) + '\n');
}

function runChild(label, fn, { cwd = ROOT, storeDir = DRILL_DIR, extraEnv = {} } = {}) {
  const result = spawnSync(process.execPath, ['--no-warnings', '--input-type=module', '-e', '(' + fn.toString() + ')()'], {
    cwd,
    env: {
      ...process.env,
      __DRILL_SQLITE_URL: SQLITE_URL,
      __DRILL_LEDGER_URL: LEDGER_URL,
      __DRILL_KERNEL_URL: KERNEL_URL,
      __DRILL_STORE_URL: STORE_URL,
      __DRILL_NOW: NOW,
      STORE_BACKEND: 'sqlite',
      STORE_DATA_DIR: storeDir,
      LEGACY_STORE_DIR: path.join(TMP, 'legacy-store'),
      // 账号模式（owner_id = actor）与真实 calendar 测试同口径；这样历史行 owner 与新写 owner 均按 actor 分区。
      // p5 外层净化 env 默认 TOMORROW_AUTHN_ENABLED=0，本测试所有子进程显式覆盖为 1，不依赖外层取值。
      TOMORROW_AUTHN_ENABLED: '1',
      TOMORROW_CANDIDATE_PIPELINE_ENABLED: '0',
      SCHEDULER_ENABLED: '0',
      ...extraEnv,
    },
    encoding: 'utf8',
    timeout: CHILD_TIMEOUT_MS,
    maxBuffer: 32 * 1024 * 1024,
  });
  const diagnostics = `[${label}] status=${result.status} signal=${result.signal} error=${result.error ? result.error.message : 'none'}\n--- stdout ---\n${result.stdout}\n--- stderr ---\n${result.stderr}`;
  assert.equal(result.error, undefined, `${label}: 子进程启动/超时错误（timeout=${CHILD_TIMEOUT_MS}ms） | ${diagnostics}`);
  assert.equal(result.status, 0, `${label}: 子进程非零退出 | ${diagnostics}`);
  const line = String(result.stdout || '').split(/\r?\n/).reverse().find((item) => item.startsWith(MARKER));
  assert.ok(line, `${label}: 子进程输出缺 ${MARKER} 标记 | ${diagnostics}`);
  return JSON.parse(line.slice(MARKER.length));
}

// ============================ 断言辅助 ============================

function assertIntegrityOk(state, label) {
  assert.deepEqual(state.integrity, ['ok'], `${label}: PRAGMA integrity_check 必须为 ok`);
  assert.deepEqual(state.foreignKeys, [], `${label}: PRAGMA foreign_key_check 必须无违规`);
}

function assertUpgradedSchemaShape(state, label) {
  const upgraded = DRILL.upgraded ? DRILL.upgraded.schema : null;
  // 新表列定义逐项核对（表结构完整；非仅表名存在）。
  for (const [table, expectedColumns] of [
    ['tomorrow_operation_ledger', EXPECTED_LEDGER_COLUMNS],
    ['tomorrow_calendar_operation_effects', EXPECTED_EFFECT_COLUMNS],
    ['tomorrow_operation_verifications', EXPECTED_VERIFICATION_COLUMNS],
  ]) {
    const actual = state.schema.tables.find((t) => t.name === table);
    assert.ok(actual, `${label}: 缺新表 ${table}`);
    assert.deepEqual(actual.columns, expectedColumns, `${label}: ${table} 列定义与 058/060 迁移契约不一致`);
    assert.deepEqual(actual.foreignKeys, [], `${label}: ${table} 不应有外键`);
  }
  // 059/060/061 新列定义（类型/NOT NULL/默认值/顺序）。
  const scheduleTable = state.schema.tables.find((t) => t.name === 'tomorrow_schedule_events');
  assert.ok(scheduleTable, `${label}: 缺 tomorrow_schedule_events`);
  assert.deepEqual(scheduleTable.columns.slice(DRILL.baseline.scheduleColumns.length), EXPECTED_SCHEDULE_NEW_COLUMNS,
    `${label}: tomorrow_schedule_events 的 version/operation_id/operation_action/time_zone 列定义不符`);
  assert.deepEqual(scheduleTable.columns.slice(0, DRILL.baseline.scheduleColumns.length),
    DRILL.baseline.schema.tables.find((t) => t.name === 'tomorrow_schedule_events').columns,
    `${label}: 历史 20 列定义被改动`);
  // 新表/索引/触发器集合。
  assert.deepEqual(state.tableNames, [...DRILL.baseline.tableNames, ...EXPECTED_UPGRADE_NEW_TABLES].sort(),
    `${label}: 表集合必须 = baseline 64 表 + 058/060 三张新表`);
  assert.deepEqual(state.schema.indexes.map((i) => i.name), [...DRILL.baseline.indexNames, ...EXPECTED_UPGRADE_NEW_INDEXES].sort(),
    `${label}: 普通索引集合必须 = baseline + 058/060 三个新索引`);
  assert.deepEqual(state.schema.triggers.map((t) => t.name), [...BASELINE_TRIGGERS, ...EXPECTED_UPGRADE_NEW_TRIGGERS].sort(),
    `${label}: 触发器集合必须 = baseline 5 个 + 060 两个 effect 触发器`);
  if (upgraded) assert.deepEqual(state.schema, upgraded, `${label}: normalized schema 必须与首次升级后完全一致`);
}

function assertMigrationRowsForUpgradeSuffix(rows, expectedFiles, label) {
  const actual = rows.schema_migrations;
  assert.ok(Array.isArray(actual), `${label}: 缺 schema_migrations 快照`);
  assert.equal(actual.length, expectedFiles.length, `${label}: schema_migrations 行数应为 ${expectedFiles.length}，实际 ${actual.length}`);
  assert.deepEqual(actual.map((r) => r.version), expectedFiles, `${label}: schema_migrations 版本列表/顺序不符`);
  assert.equal(new Set(actual.map((r) => r.version)).size, expectedFiles.length, `${label}: schema_migrations 存在重复登记`);
  assert.deepEqual(actual.slice(0, HISTORICAL_FILES.length), DRILL.baseline.rows.schema_migrations,
    `${label}: 001–057 的登记行（含 applied_at）必须与 baseline 逐项一致`);
  const firstUpgradeRows = DRILL.upgraded.rows.schema_migrations.slice(HISTORICAL_FILES.length);
  const byVersion = new Map(firstUpgradeRows.map((r) => [r.version, r]));
  for (const row of actual.slice(HISTORICAL_FILES.length)) {
    assert.deepEqual(row, byVersion.get(row.version), `${label}: ${row.version} 登记行与首次升级后不一致（不应被回退脚本改动）`);
  }
}

function assertNonTargetTablesMatchBaseline(rows, label) {
  for (const table of DRILL.baseline.tableNames) {
    if (table === 'schema_migrations' || table === 'tomorrow_schedule_events') continue;
    assert.deepEqual(rows[table], DRILL.baseline.rows[table], `${label}: 表 ${table} 的既有数据被改动（058–061 正向/回退都不应触碰它）`);
  }
}

function expectedScheduleColumns(newColumnNames) {
  return [...DRILL.baseline.scheduleColumns, ...newColumnNames];
}

function assertScheduleColumns(state, label, newColumnNames) {
  const table = state.schema.tables.find((t) => t.name === 'tomorrow_schedule_events');
  assert.ok(table, `${label}: 缺 tomorrow_schedule_events`);
  assert.deepEqual(table.columns.map((c) => c.name), expectedScheduleColumns(newColumnNames), `${label}: tomorrow_schedule_events 列集合/顺序不符`);
  const expectedDefs = newColumnNames.map((name) => EXPECTED_SCHEDULE_NEW_COLUMNS.find((c) => c.name === name));
  assert.deepEqual(table.columns.slice(DRILL.baseline.scheduleColumns.length), expectedDefs, `${label}: 新增列定义不符`);
  assert.deepEqual(table.columns.slice(0, DRILL.baseline.scheduleColumns.length),
    DRILL.baseline.schema.tables.find((t) => t.name === 'tomorrow_schedule_events').columns,
    `${label}: 基线 20 列定义被改动`);
}

// 校验 6 条历史日程：旧 20 列与 baseline 逐项相等 + 按当前状态核对保留的新列默认/原值。
function assertHistoricalScheduleRows(state, label, expectedNewColumnValues) {
  const all = state.rows.tomorrow_schedule_events || [];
  const byId = new Map(all.map((row) => [row.id, row]));
  for (const baseRow of DRILL.baseline.rows.tomorrow_schedule_events) {
    const cur = byId.get(baseRow.id);
    assert.ok(cur, `${label}: 历史日程 ${baseRow.id} 丢失`);
    assert.deepEqual(projectColumns(cur, DRILL.baseline.scheduleColumns), baseRow,
      `${label}: 历史日程 ${baseRow.id} 的旧列数据与 baseline 不一致（数据被破坏）`);
    for (const [column, value] of Object.entries(expectedNewColumnValues)) {
      assert.deepEqual(cur[column], value, `${label}: 历史日程 ${baseRow.id} 的 ${column} 期望 ${JSON.stringify(value)}，实际 ${JSON.stringify(cur[column])}`);
    }
  }
  return byId;
}

// 校验「升级期新写」的日程（op-drill-create-1）：旧列必须与写入后捕获值一致；新列按当前状态核对。
function assertFirstNewRow(state, byId, label, expectedNewColumnValues) {
  const cur = byId.get(DRILL.writes.newId);
  assert.ok(cur, `${label}: 升级期新写日程 ${DRILL.writes.newId} 丢失（日程行本身应保留）`);
  assert.deepEqual(projectColumns(cur, DRILL.baseline.scheduleColumns), DRILL.writes.first.oldColumns,
    `${label}: 升级期新写日程的旧列数据被破坏`);
  for (const [column, value] of Object.entries(expectedNewColumnValues)) {
    assert.deepEqual(cur[column], value, `${label}: 新写日程的 ${column} 期望 ${JSON.stringify(value)}，实际 ${JSON.stringify(cur[column])}`);
  }
}

// ============================ 场景 1：历史基线（001–057 手工迁移 + 历史行 + 历史期启动） ============================

function buildHistoricalBase() {
  fs.mkdirSync(BASELINE_DIR, { recursive: true });
  const db = new DatabaseSync(BASELINE_PATH);
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    db.exec('PRAGMA journal_mode = WAL');
    db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL)');
    const mark = db.prepare('INSERT INTO schema_migrations(version, applied_at) VALUES (?, ?)');
    for (const file of HISTORICAL_FILES) {
      const sql = readSqlFile(path.join(MIGRATIONS_DIR, file));
      db.exec('BEGIN');
      try {
        db.exec(sql);
        mark.run(file, HIST_TS);
        db.exec('COMMIT');
      } catch (error) {
        try { db.exec('ROLLBACK'); } catch { /* ignore */ }
        throw new Error(`历史基线 001–057 构建失败 ${file} :: ${error.message}`);
      }
    }
    // ---- 代表性历史业务行（全部用 001–057 已有列；不触碰 058–061 任何对象）----
    // 1) tomorrow_schedule_events：active / 软删 deleted_at / all_day / reminders_json / location / repeat_rule /
    //    不同时间与 owner（含 owner=NULL 的 demo 行）/ source_* 与 task/project/event 关联列。
    const insertEvent = db.prepare(`INSERT INTO tomorrow_schedule_events
      (id, owner_id, title, start_at, end_at, all_day, location, repeat_rule, reminders_json, created_at, updated_at, deleted_at,
       source_kind, source_basis, source_conversation_id, source_message_id, source_turn_id, task_id, project_id, event_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const historicalEvents = [
      ['hist-ev-active', 'owner-hist-a', '历史日程-常规', '2026-12-20T01:00:00.000Z', '2026-12-20T02:00:00.000Z', 0, '会议室A', null, '[15,60]', '2026-12-10T01:00:00.000Z', '2026-12-10T01:00:00.000Z', null, 'chat', 'user_message', 'conv-hist-1', 'msg-hist-1', 'turn-hist-1', null, null, 'evt-hist-1'],
      ['hist-ev-deleted', 'owner-hist-a', '历史日程-已软删', '2026-12-21T03:00:00.000Z', '2026-12-21T04:00:00.000Z', 0, null, 'FREQ=WEEKLY;BYDAY=MO', '[10]', '2026-12-10T02:00:00.000Z', '2026-12-11T02:00:00.000Z', '2026-12-11T02:00:00.000Z', 'manual', 'user_edit', null, null, null, null, null, null],
      ['hist-ev-allday', 'owner-hist-b', '历史全天-纪念日', '2026-12-25', '2026-12-26', 1, '家', 'FREQ=YEARLY', '[]', '2026-12-09T05:00:00.000Z', '2026-12-09T05:00:00.000Z', null, 'routine', 'rule', null, null, null, 'task-hist-1', 'proj-hist-1', null],
      ['hist-ev-demo', null, '历史日程-demo', '2026-12-22T06:00:00.000Z', null, 0, null, null, '[5,30]', '2026-12-08T06:00:00.000Z', '2026-12-08T06:00:00.000Z', null, null, null, null, null, null, null, null, null],
      ['hist-ev-other', 'owner-hist-b', '历史日程-另一owner', '2027-01-03T10:30:00.000Z', null, 0, '线上', null, '[5]', '2026-12-07T07:00:00.000Z', '2026-12-07T07:00:00.000Z', null, 'chat', 'user_message', null, null, null, null, null, null],
      ['hist-ev-deleted-allday', 'owner-hist-b', '历史全天-已软删', '2026-12-26', '2026-12-27', 1, null, null, '[]', '2026-12-06T08:00:00.000Z', '2026-12-06T09:00:00.000Z', '2026-12-06T09:00:00.000Z', null, null, null, null, null, null, null, null],
    ];
    for (const params of historicalEvents) insertEvent.run(...params);
    // 2) tasks（历史自定义行；历史期 ensure 会补 version/updated_at/source_kind/due_precision 列）。
    const insertTask = db.prepare(`INSERT INTO tasks(id, conversation_id, name, description, status, task_type, thread_id, labels_json, output_files_json, created_at, owner_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    insertTask.run('task-hist-1', 'conv-hist-1', '历史任务-周报', '历史任务描述', 'succeeded', 'background', 'thread-hist-1', '["历史","周报"]', '[]', '2026-12-01T00:00:00.000Z', 'owner-hist-a');
    insertTask.run('task-hist-2', 'conv-hist-2', '历史任务-待办', '另一 owner 的历史任务', 'queued', 'manual', null, '[]', '[]', '2026-12-02T00:00:00.000Z', 'owner-hist-b');
    // 3) diaries / memories（非空 → 历史期 ensure 的 seedContent 不会用 fixture 覆盖）。
    db.prepare('INSERT INTO diaries(date, title, diary, generated_at) VALUES (?, ?, ?, ?)').run('2026-12-01', '历史日记标题', '历史日记正文', '2026-12-01T23:00:00.000Z');
    db.prepare('INSERT INTO diaries(date, title, diary, generated_at) VALUES (?, ?, ?, ?)').run('2026-12-02', '历史日记标题二', '历史日记正文二', '2026-12-02T23:00:00.000Z');
    db.prepare('INSERT INTO memories(kind, state, full_content, plain_content, updated_at) VALUES (?, ?, ?, ?, ?)').run('preference', 'active', '历史记忆全文', '历史记忆摘要', '2026-12-01T12:00:00.000Z');
    db.prepare('INSERT INTO memories(kind, state, full_content, plain_content, updated_at) VALUES (?, ?, ?, ?, ?)').run('fact', 'active', '另一条历史记忆', '摘要二', '2026-12-02T12:00:00.000Z');
    // 4) tomorrow_events（031/049 等；active + 软删各一）。
    const insertTommorowEvent = db.prepare(`INSERT INTO tomorrow_events(event_id, actor, identity_key, channel, occurred_at, recorded_at, text, tags_json, depth, supersedes, deleted_at, delete_reason, revision)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    insertTommorowEvent.run('evt-hist-001', 'owner-hist-a', 'identity-hist-001', 'chat', '2026-12-01T09:00:00.000Z', '2026-12-01T09:00:01.000Z', '历史源事件文本', '{"T1":{"value":"历史"}}', 'deep', null, null, null, 1);
    insertTommorowEvent.run('evt-hist-002', 'owner-hist-b', 'identity-hist-002', 'calendar', '2026-12-02T09:00:00.000Z', '2026-12-02T09:00:01.000Z', null, '{}', 'shallow', 'evt-hist-001', '2026-12-03T00:00:00.000Z', 'user_explicit', 2);
    // 5) 较晚历史迁移（054/055/056）产生的行：habits/checkins/goals/review_reports/documents/versions/migration。
    db.prepare('INSERT INTO tomorrow_habits(habit_id, owner_id, name, freq, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('habit-hist-1', 'owner-hist-a', '历史习惯-晨跑', 'daily', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z');
    db.prepare('INSERT INTO tomorrow_habit_checkins(habit_id, owner_id, day, at) VALUES (?, ?, ?, ?)').run('habit-hist-1', 'owner-hist-a', '2026-12-01', '2026-12-01T23:30:00.000Z');
    db.prepare('INSERT INTO tomorrow_goals(goal_id, owner_id, name, target, current, unit, deadline, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run('goal-hist-1', 'owner-hist-a', '历史目标-读书', 12, 3, '本', '2026-12-31', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z');
    db.prepare('INSERT INTO tomorrow_review_reports(report_id, owner_id, kind, period_start, period_end, stats_json, report_md, source, generated_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run('report-hist-1', 'owner-hist-a', 'week', '2026-11-23', '2026-11-29', '{"tasks":3}', '# 历史周报', 'rule', '2026-11-30T00:00:00.000Z', '2026-11-30T00:00:00.000Z', '2026-11-30T00:00:00.000Z');
    db.prepare('INSERT INTO tomorrow_documents(doc_id, owner_id, title, format, current_version, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run('doc-hist-1', 'owner-hist-a', '历史文档', 'docx', 1, 'active', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z');
    db.prepare('INSERT INTO tomorrow_document_versions(doc_id, version, artifact_hash, format, filename, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run('doc-hist-1', 1, 'artifact-hist-hash-1', 'docx', '历史文档.docx', '初稿', '2026-12-01T00:00:00.000Z');
    db.prepare('INSERT INTO tomorrow_document_migration(owner_key, artifact_hash, doc_id, version, migrated_at) VALUES (?, ?, ?, ?, ?)').run('owner-hist-a', 'artifact-hist-hash-1', 'doc-hist-1', 1, '2026-12-01T00:00:00.000Z');
    // 6) 非目标的自定义「历史 user 数据」表：任何 058–061 正向/回退脚本都不得触碰它。
    db.exec('CREATE TABLE legacy_user_notes (id INTEGER PRIMARY KEY AUTOINCREMENT, owner_id TEXT NOT NULL, note TEXT NOT NULL, created_at TEXT NOT NULL)');
    db.prepare('INSERT INTO legacy_user_notes(owner_id, note, created_at) VALUES (?, ?, ?)').run('owner-hist-a', '历史用户自定义笔记一', '2026-12-01T00:00:00.000Z');
    db.prepare('INSERT INTO legacy_user_notes(owner_id, note, created_at) VALUES (?, ?, ?)').run('owner-hist-b', '历史用户自定义笔记二', '2026-12-02T00:00:00.000Z');
  } finally {
    try { db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch { /* ignore */ }
    try { db.close(); } catch { /* ignore */ }
  }
  assertWalClean(BASELINE_PATH, '历史基线手工落盘');
}

// 历史运行环境：只带 001–057 迁移副本 + fixtures 副本（隔离到 TMP，不链接/不写仓库文件）。
function prepareHistoricalRoot(rootDir, migrationFiles) {
  const migDir = path.join(rootDir, 'server', 'data', 'migrations');
  fs.mkdirSync(migDir, { recursive: true });
  fs.mkdirSync(path.join(rootDir, 'server'), { recursive: true });
  for (const file of migrationFiles) fs.copyFileSync(path.join(MIGRATIONS_DIR, file), path.join(migDir, file));
  fs.cpSync(FIXTURES_DIR, path.join(rootDir, 'server', 'fixtures'), { recursive: true });
  assert.deepEqual(fs.readdirSync(migDir).filter((f) => f.endsWith('.sql')).sort(), migrationFiles, `${path.basename(rootDir)}: 历史迁移目录快照必须只含预期旧迁移`);
}

function runDownScript(fileName) {
  const sql = readSqlFile(path.join(DOWN_DIR, fileName));
  assert.ok(sql.length > 0, `down 脚本 ${fileName} 不应为空`);
  const label = `执行 down/${fileName}`;
  withRawDb(DRILL_PATH, label, (db) => {
    // 原样执行：060/061 自带 BEGIN/COMMIT；059/058 无显式事务，按现有测试做法直接 exec，不套外层事务、不调用 ensure/migrate。
    db.exec(sql);
  });
}

// ============================ 测试用例（顶层顺序执行） ============================

test('基线 ①：001–057 真实历史 SQL 手工建库 + 代表性历史行；确认无 058–061 对象；历史期 ensure 后成为真实 v057 旧库', (t) => {
  // 迁移文件盘点：当前仓库必须恰为 001–061（57 + 4）。
  assert.equal(ALL_FILES.length, 61, '当前仓库迁移文件数应为 61（001–061）');
  assert.equal(HISTORICAL_FILES.length, 57, '001–057 应为 57 个迁移文件');
  assert.equal(HISTORICAL_FILES[0], '001_init.sql');
  assert.equal(HISTORICAL_FILES[HISTORICAL_FILES.length - 1], HISTORICAL_LAST);
  assert.deepEqual(ALL_FILES.slice(HISTORICAL_FILES.length), FORWARD_058_061, '058–061 必须紧随 057 且顺序固定');
  for (const downFile of DOWN_061_TO_058) {
    assert.ok(fs.existsSync(path.join(DOWN_DIR, downFile)), `缺真实 down 脚本：${downFile}`);
  }
  assert.ok(!fs.existsSync(path.join(MIGRATIONS_DIR, '058_operation_ledger.down.sql')), 'down 不得放迁移根目录（会被 migrate 当正向 SQL 执行）');
  assert.ok(!fs.existsSync(path.join(MIGRATIONS_DIR, '060_operation_effects.down.sql')), 'down 不得放迁移根目录');
  assert.ok(!fs.existsSync(path.join(MIGRATIONS_DIR, '061_schedule_event_timezone.down.sql')), 'down 不得放迁移根目录');

  // ---- 1) 真实手工执行 001–057 正向 SQL（不含 058–061）并登记 schema_migrations ----
  buildHistoricalBase();

  // ---- 2) 历史期启动之前：确认这是一个「缺 058–061」的旧库结构 ----
  const manual = readState(BASELINE_PATH, '手工 001–057 基线（历史期启动前）');
  const manualTables = manual.tableNames;
  assert.equal(manual.rows.schema_migrations.length, 57, '手工迁移后 schema_migrations 应恰有 57 行');
  assert.deepEqual(manual.rows.schema_migrations.map((r) => r.version), HISTORICAL_FILES);
  assert.ok(manual.rows.schema_migrations.every((r) => r.applied_at === HIST_TS), '手工登记的 applied_at 必须全部等于历史固定时刻');
  const manualSchedule = manual.schema.tables.find((x) => x.name === 'tomorrow_schedule_events');
  assert.ok(manualSchedule, '053 应已建 tomorrow_schedule_events');
  assert.deepEqual(manualSchedule.columns.map((c) => c.name), [
    'id', 'owner_id', 'title', 'start_at', 'end_at', 'all_day', 'location', 'repeat_rule', 'reminders_json',
    'created_at', 'updated_at', 'deleted_at',
    'source_kind', 'source_basis', 'source_conversation_id', 'source_message_id', 'source_turn_id', 'task_id', 'project_id', 'event_id',
  ], '手工 001–057 后日程表应恰为 053 的 12 列 + 057 的 8 列（缺 version/time_zone/operation_id/operation_action）');
  for (const missing of ['version', 'time_zone', 'operation_id', 'operation_action']) {
    assert.ok(!manualSchedule.columns.some((c) => c.name === missing), `升级前旧库不得已有列 ${missing}`);
  }
  for (const table of EXPECTED_UPGRADE_NEW_TABLES) {
    assert.ok(!manualTables.includes(table), `升级前旧库不得已有表 ${table}`);
    assert.equal(manual.rows[table], undefined, `升级前旧库不得有 ${table} 的数据`);
  }
  assert.deepEqual(manual.schema.triggers.map((x) => x.name), BASELINE_TRIGGERS, '升级前旧库触发器应只有 001–057 已有的 5 个（无 060 effect 触发器）');
  assert.deepEqual(manual.schema.indexes.filter((i) => /ledger|operation_effects/.test(i.name)), [], '升级前不得有 058/060 索引');
  assert.equal(manual.rows.tomorrow_schedule_events.length, 6, '历史日程行应已插入 6 条');
  assert.deepEqual(manual.rows.legacy_user_notes.map((r) => r.note), ['历史用户自定义笔记一', '历史用户自定义笔记二']);
  assertIntegrityOk(manual, '历史期启动前手工基线');
  t.diagnostic(`[baseline/manual] tables=${manualTables.length} migrations=${manual.rows.schema_migrations.length} schedule=${manual.rows.tomorrow_schedule_events.length} triggers=${manual.schema.triggers.length}`);

  // ---- 3) 历史运行环境启动：仅可见 001–057 的真实 ensureSqlite（seed/backfill/ensure 补列均归入 baseline）----
  prepareHistoricalRoot(HIST_ROOT, HISTORICAL_FILES);
  const histChild = runChild('historical-era ensure (cwd=HIST_ROOT, migrations=001–057)', childHistoricalEnsure, { cwd: HIST_ROOT, storeDir: BASELINE_DIR });
  assertWalClean(BASELINE_PATH, '历史期 ensure 后 baseline');
  assert.deepEqual(histChild.versions, HISTORICAL_FILES, '历史期 ensure 只能登记 001–057');
  assert.deepEqual(histChild.integrity, ['ok'], '历史期 ensure 后 integrity_check 必须 ok');
  assert.ok(histChild.counts.events > 0 && histChild.counts.widgets > 0 && histChild.counts.batches > 0, '历史期 ensure 应已从 fixture 冷启注入种子数据（events/widgets/batches）');
  assert.ok(histChild.taskColumns.includes('version') && histChild.taskColumns.includes('updated_at')
    && histChild.taskColumns.includes('source_kind') && histChild.taskColumns.includes('due_precision'),
  '历史期 ensure 的幂等补列（tasks.version/updated_at/source_kind/due_precision）应已发生在 baseline 内');
  assert.ok(!histChild.triggerNames.some((n) => n.startsWith('trg_tomorrow_schedule_events_effect_')), '历史期 ensure 后仍不得有 060 触发器');

  // ---- 4) baseline 定稿：full snapshot + 内容 hash（此后只读；任何写入只允许发生在 drill 副本）----
  assert.ok(!fs.existsSync(BASELINE_PATH + '-wal'), 'baseline 定稿前必须无 -wal 残留');
  assert.ok(!fs.existsSync(BASELINE_PATH + '-shm'), 'baseline 定稿前必须无 -shm 残留');
  const baseline = readState(BASELINE_PATH, 'baseline 定稿');
  const hash = fileSha256(BASELINE_PATH);
  DRILL.baseline = {
    hash,
    size: fs.statSync(BASELINE_PATH).size,
    schema: baseline.schema,
    rawSchema: baseline.rawSchema,
    rows: baseline.rows,
    tableNames: baseline.tableNames,
    scheduleColumns: baseline.schema.tables.find((x) => x.name === 'tomorrow_schedule_events').columns.map((c) => c.name),
    indexNames: baseline.schema.indexes.map((x) => x.name),
  };
  assert.ok(hash.length === 64 && /^[0-9a-f]{64}$/.test(hash), 'baseline 内容 hash 必须是 64 位 sha256 hex');
  assert.equal(baseline.tableNames.length, 64, 'baseline 定稿应恰有 64 张业务表（不含 sqlite_* 内部表）');
  assert.equal(baseline.rows.schema_migrations.length, 57, 'baseline 定稿 migrations 仍为 57（历史期 ensure 不得前滚 058+）');
  assert.deepEqual(baseline.schema.triggers.map((x) => x.name), BASELINE_TRIGGERS, 'baseline 定稿触发器仍只有 5 个历史触发器');
  assert.deepEqual(DRILL.baseline.scheduleColumns, manualSchedule.columns.map((c) => c.name), '历史期 ensure 不得给日程表加 058–061 列');
  assert.deepEqual(baseline.rows.tomorrow_schedule_events, manual.rows.tomorrow_schedule_events, '历史期 ensure 必须原样保留 6 条历史日程');
  // 历史行内容实证（有代表性：active / 软删 / 全天 / 重复规则 / 提醒 / 位置 / 多 owner / demo owner=NULL）。
  const ev = Object.fromEntries(baseline.rows.tomorrow_schedule_events.map((r) => [r.id, r]));
  assert.deepEqual(Object.keys(ev).sort(), ['hist-ev-active', 'hist-ev-allday', 'hist-ev-deleted', 'hist-ev-deleted-allday', 'hist-ev-demo', 'hist-ev-other']);
  assert.equal(ev['hist-ev-active'].owner_id, 'owner-hist-a');
  assert.equal(ev['hist-ev-active'].location, '会议室A');
  assert.equal(ev['hist-ev-active'].repeat_rule, null);
  assert.equal(ev['hist-ev-active'].reminders_json, '[15,60]');
  assert.equal(ev['hist-ev-active'].deleted_at, null);
  assert.equal(ev['hist-ev-deleted'].deleted_at, '2026-12-11T02:00:00.000Z');
  assert.equal(ev['hist-ev-deleted'].repeat_rule, 'FREQ=WEEKLY;BYDAY=MO');
  assert.equal(ev['hist-ev-allday'].all_day, 1);
  assert.equal(ev['hist-ev-allday'].start_at, '2026-12-25');
  assert.equal(ev['hist-ev-allday'].repeat_rule, 'FREQ=YEARLY');
  assert.equal(ev['hist-ev-allday'].location, '家');
  assert.equal(ev['hist-ev-allday'].owner_id, 'owner-hist-b');
  assert.equal(ev['hist-ev-demo'].owner_id, null);
  assert.equal(ev['hist-ev-other'].start_at, '2027-01-03T10:30:00.000Z');
  assert.equal(ev['hist-ev-other'].location, '线上');
  assert.equal(ev['hist-ev-deleted-allday'].all_day, 1);
  assert.equal(ev['hist-ev-deleted-allday'].deleted_at, '2026-12-06T09:00:00.000Z');
  // 其他历史表/自定义 user 表数据都在（后续每步都会逐表与 baseline 对比）。
  assert.deepEqual(baseline.rows.tasks.map((r) => r.id), ['task-hist-1', 'task-hist-2']);
  assert.deepEqual(baseline.rows.diaries.map((r) => r.date), ['2026-12-01', '2026-12-02']);
  assert.equal(baseline.rows.memories.length, 2);
  assert.equal(baseline.rows.tomorrow_events.length, 2);
  assert.equal(baseline.rows.tomorrow_habits.length, 1);
  assert.equal(baseline.rows.tomorrow_habit_checkins.length, 1);
  assert.equal(baseline.rows.tomorrow_goals.length, 1);
  assert.equal(baseline.rows.tomorrow_review_reports.length, 1);
  assert.equal(baseline.rows.tomorrow_documents.length, 1);
  assert.equal(baseline.rows.tomorrow_document_versions.length, 1);
  assert.equal(baseline.rows.tomorrow_document_migration.length, 1);
  assert.equal(baseline.rows.legacy_user_notes.length, 2);
  assert.ok(baseline.rows.batches.length > 0 && baseline.rows.widgets.length > 0 && baseline.rows.events.length > 0, '历史期热启种子数据（batches/widgets/events）应纳入 baseline 数据快照');
  assertIntegrityOk(baseline, 'baseline 定稿');
  // baseline 文件落盘后未被后续 readState 改动（只读快照不应改内容）。
  assert.equal(fileSha256(BASELINE_PATH), hash, 'baseline 拍完快照后 hash 必须保持不变');
  t.diagnostic(`[baseline/final] file=${BASELINE_PATH} size=${DRILL.baseline.size} sha256=${hash} tables=${baseline.tableNames.length} rowsTotal=${Object.values(baseline.rows).reduce((n, r) => n + r.length, 0)}`);
});

test('副本 ②：checkpoint 后真实 fs.copyFile 到独立 drill 目录；copy hash == baseline hash；baseline hash 不变', (t) => {
  const baseline = DRILL.baseline;
  assert.ok(baseline, '基线步骤必须先成功');
  // 拷贝前 baseline 必须是干净落盘态（无 WAL/SHM 未合并帧）。
  assert.ok(!fs.existsSync(BASELINE_PATH + '-wal'), 'copy 前 baseline 不应有 -wal');
  assert.ok(!fs.existsSync(BASELINE_PATH + '-shm'), 'copy 前 baseline 不应有 -shm');
  assert.equal(fileSha256(BASELINE_PATH), baseline.hash, 'copy 前 baseline hash 应仍等于基线记录值');

  fs.mkdirSync(DRILL_DIR, { recursive: true });
  const beforeCopyHash = fileSha256(BASELINE_PATH);
  fs.copyFileSync(BASELINE_PATH, DRILL_PATH, fs.constants.COPYFILE_EXCL); // 真实文件拷贝，不是内存/ATTACH 备份
  const drillHash = fileSha256(DRILL_PATH);

  assert.notEqual(path.dirname(DRILL_PATH), path.dirname(BASELINE_PATH), 'drill 副本必须位于独立目录');
  assert.equal(drillHash, beforeCopyHash, '复制后 drill 文件 hash 必须逐字节等于 baseline（真实完整副本）');
  assert.equal(drillHash, baseline.hash, 'drill 初始 hash 必须等于 baseline 记录 hash');
  assert.equal(fs.statSync(DRILL_PATH).size, baseline.size, 'drill 文件大小必须等于 baseline');
  assert.deepEqual(fs.readdirSync(DRILL_DIR).sort(), ['app.sqlite'], 'drill 目录初始只应有副本 app.sqlite（无 -wal/-shm 附着）');
  assert.equal(fileSha256(BASELINE_PATH), baseline.hash, 'copy 之后 baseline hash 必须不变（只读基线，未动原始文件）');

  // 只读复核 baseline 仍是旧库（未提前升级/未写）；读后 hash 仍不变。
  withRawDb(BASELINE_PATH, '基线只读复核', (db) => {
    const versions = db.prepare('SELECT version FROM schema_migrations ORDER BY version').all().map((r) => r.version);
    assert.deepEqual(versions, HISTORICAL_FILES, 'baseline 必须仍是 001–057 的旧库');
    assert.equal(db.prepare("SELECT COUNT(*) AS c FROM sqlite_master WHERE type='table' AND name IN ('tomorrow_operation_ledger','tomorrow_calendar_operation_effects','tomorrow_operation_verifications')").get().c, 0, 'baseline 不得含 058/060 新表');
    assert.equal(db.prepare("SELECT COUNT(*) AS c FROM sqlite_master WHERE type='trigger' AND name LIKE 'trg_tomorrow_schedule_events_effect_%'").get().c, 0, 'baseline 不得含 060 触发器');
    const cols = db.prepare("PRAGMA table_info('tomorrow_schedule_events')").all().map((r) => r.name);
    for (const missing of ['version', 'time_zone', 'operation_id', 'operation_action']) assert.ok(!cols.includes(missing), `baseline 不得已有 ${missing} 列`);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM tomorrow_schedule_events').get().c, 6, 'baseline 历史日程应仍为 6 条');
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM legacy_user_notes').get().c, 2, 'baseline 自定义 user 表应仍为 2 行');
  });
  assert.equal(fileSha256(BASELINE_PATH), baseline.hash, '只读复核后 baseline hash 必须不变');
  assert.equal(fileSha256(DRILL_PATH), baseline.hash, '只读复核不应改动 drill 副本');
  assertIntegrityOk(readState(DRILL_PATH, 'copy 后完整性检查'), 'drill 初始副本');
  t.diagnostic(`[copy] baseline=${BASELINE_PATH} (sha256=${baseline.hash}) -> drill=${DRILL_PATH} (sha256=${drillHash}) equal=true size=${baseline.size}`);
});

test('升级 ③：新进程 ensureSqlite 只对 drill 副本自动应用 058–061；schema/登记/索引/触发器/默认值/空新表/历史数据逐项断言', (t) => {
  const baseline = DRILL.baseline;
  assert.ok(baseline, '基线步骤必须先成功');
  assert.equal(fileSha256(DRILL_PATH), baseline.hash, '升级前 drill 副本应仍与 baseline 逐字节一致');

  const child = runChild('upgrade ensure (cwd=ROOT, fresh process)', childEnsureUpgrade, { cwd: ROOT, storeDir: DRILL_DIR });
  assertWalClean(DRILL_PATH, '首次升级 ensure 后 drill');
  // 子进程独立事实。
  assert.deepEqual(child.versions, ALL_FILES, '首次升级后 schema_migrations 必须恰为 001–061 各一次（共 61）');
  assert.equal(child.versions.length, 61, '首次升级后 schema_migrations 总数必须为 61');
  assert.equal(child.ledgerCount, 0, '旧库升级不得伪造 ledger 行（应为 0）');
  assert.equal(child.effectCount, 0, '旧库升级不得伪造 effect 行（应为 0）');
  assert.equal(child.verificationCount, 0, '旧库升级不得伪造 verification 行（应为 0）');
  assert.equal(child.scheduleCount, 6, '升级不得增删历史日程行');
  assert.deepEqual(child.integrity, ['ok'], '升级后 PRAGMA integrity_check 必须为 ok');
  assert.deepEqual(child.foreignKeys, [], '升级后 PRAGMA foreign_key_check 必须无违规');
  const childNewCols = child.scheduleColumns.slice(-4).map((c) => ({ name: c.name, type: String(c.type).toUpperCase(), notnull: Number(c.notnull), default: c.dflt_value ?? null, pk: Number(c.pk) }));
  assert.deepEqual(childNewCols, EXPECTED_SCHEDULE_NEW_COLUMNS, '子进程 PRAGMA 读到的 4 个新列定义不符');

  // 父进程 raw 快照（真实文件）逐项断言。
  const up = readState(DRILL_PATH, '首次升级后'); // withRawDb 内含 WAL 清理断言
  DRILL.upgraded = { schema: up.schema, rawSchema: up.rawSchema, rows: up.rows, tableNames: up.tableNames };

  // 1) schema 差异必须精确等于 058–061 的契约增量（无其他表/列/索引/触发器被动过）。
  const diff = schemaDiff(baseline.schema, up.schema);
  DRILL.upgradeDiff = expectedUpgradeDiff();
  assert.deepEqual(diff, DRILL.upgradeDiff, 'baseline → 升级后的 normalized schema 差异必须恰为 058–061 增量');
  assertUpgradedSchemaShape(up, '首次升级后');
  assert.deepEqual(up.schema.indexes.map((i) => i.name), [...baseline.indexNames, ...EXPECTED_UPGRADE_NEW_INDEXES].sort());
  assert.deepEqual(up.schema.triggers.map((x) => x.name), [...BASELINE_TRIGGERS, ...EXPECTED_UPGRADE_NEW_TRIGGERS].sort());

  // 2) 新索引列、账本唯一约束、两个触发器真实 SQL 语义（不只查名字）。
  const detail = withRawDb(DRILL_PATH, '首次升级后结构细节', (db) => ({
    ledgerUnique: db.prepare("PRAGMA index_list('tomorrow_operation_ledger')").all()
      .filter((i) => Number(i.unique) === 1)
      .map((i) => ({ origin: i.origin, columns: db.prepare(`PRAGMA index_info(${quoteIdent(i.name)})`).all().map((c) => c.name) }))
      .filter((i) => i.columns.length > 1),
    indexColumns: Object.fromEntries(EXPECTED_UPGRADE_NEW_INDEXES.map((name) => [name, db.prepare(`PRAGMA index_info(${quoteIdent(name)})`).all().map((c) => c.name)])),
    triggers: Object.fromEntries(EXPECTED_UPGRADE_NEW_TRIGGERS.map((name) => {
      const row = db.prepare("SELECT name, tbl_name, sql FROM sqlite_master WHERE type='trigger' AND name = ?").get(name);
      return [name, row ? { name: row.name, table: row.tbl_name, sql: canonicalSql(row.sql) } : null];
    })),
    tableSql: Object.fromEntries(EXPECTED_UPGRADE_NEW_TABLES.map((name) => [name, canonicalSql(db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name = ?").get(name).sql)])),
  }));
  assert.deepEqual(detail.ledgerUnique, [{ origin: 'u', columns: ['owner_id', 'idempotency_key'] }], '058 必须存在 UNIQUE(owner_id, idempotency_key)（另有 id 主键 autoindex 已排除）');
  assert.deepEqual(detail.indexColumns, {
    idx_tomorrow_operation_ledger_owner_status: ['owner_id', 'status'],
    idx_tomorrow_operation_ledger_owner_updated: ['owner_id', 'updated_at'],
    idx_tomorrow_calendar_operation_effects_entity: ['entity_id', 'created_at'],
  }, '三个新索引的列必须与 058/060 迁移一致');
  assert.equal(detail.triggers.trg_tomorrow_schedule_events_effect_insert.table, 'tomorrow_schedule_events');
  assert.equal(detail.triggers.trg_tomorrow_schedule_events_effect_update.table, 'tomorrow_schedule_events');
  assert.match(detail.triggers.trg_tomorrow_schedule_events_effect_insert.sql, /AFTER INSERT ON tomorrow_schedule_events/);
  assert.match(detail.triggers.trg_tomorrow_schedule_events_effect_insert.sql, /INSERT OR IGNORE INTO tomorrow_calendar_operation_effects/);
  assert.match(detail.triggers.trg_tomorrow_schedule_events_effect_insert.sql, /WHEN NEW\.operation_id IS NOT NULL/);
  assert.match(detail.triggers.trg_tomorrow_schedule_events_effect_insert.sql, /NEW\.operation_action IN \('create', 'update', 'cancel'\)/);
  assert.match(detail.triggers.trg_tomorrow_schedule_events_effect_update.sql, /AFTER UPDATE OF operation_id ON tomorrow_schedule_events/);
  assert.match(detail.triggers.trg_tomorrow_schedule_events_effect_update.sql, /INSERT OR IGNORE INTO tomorrow_calendar_operation_effects/);
  assert.match(detail.triggers.trg_tomorrow_schedule_events_effect_update.sql, /COALESCE\(NEW\.version, 1\)/);
  // 060 表 CHECK 约束（动作/核实结论枚举）保留在 CREATE TABLE 原 SQL。
  assert.match(detail.tableSql.tomorrow_calendar_operation_effects, /CHECK \(action IN \('create', 'update', 'cancel'\)\)/);
  assert.match(detail.tableSql.tomorrow_operation_verifications, /CHECK \(verdict IN \('confirmed_committed', 'confirmed_not_committed'\)\)/);
  assert.match(detail.tableSql.tomorrow_operation_ledger, /CHECK \(status IN \('pending', 'succeeded', 'failed', 'unknown', 'cancelled'\)\)/);

  // 3) 迁移登记：61 行；001–057 逐项同 baseline（version + applied_at）；058–061 各一次且 applied_at 为合法 ISO。
  const migrations = up.rows.schema_migrations;
  assert.equal(migrations.length, 61, '升级后 schema_migrations 总数必须为 61');
  assert.deepEqual(migrations.map((r) => r.version), ALL_FILES, '升级后登记列表必须恰为 001–061 按序各一次');
  assert.equal(new Set(migrations.map((r) => r.version)).size, 61, '迁移登记不得重复');
  assert.deepEqual(migrations.slice(0, 57), baseline.rows.schema_migrations, '001–057 既有登记行（含 applied_at）不得被升级改动');
  for (const row of migrations.slice(57)) {
    assert.ok(FORWARD_058_061.includes(row.version), `第 58+ 行应为 058–061：${row.version}`);
    assert.equal(typeof row.applied_at, 'string', `${row.version}: applied_at 必须为字符串`);
    assert.ok(Number.isFinite(Date.parse(row.applied_at)), `${row.version}: applied_at 必须可解析为时间（实际 ${JSON.stringify(row.applied_at)}）`);
  }
  DRILL.upgraded.registeredSuffix = migrations.slice(57);

  // 4) 旧数据：6 条历史日程旧 20 列逐项不变；新增 4 列取默认值（version=1 / Asia/Shanghai / provenance NULL）。
  assert.equal(up.rows.tomorrow_schedule_events.length, 6, '升级不得增删历史日程行');
  assertScheduleColumns(up, '首次升级后', ['version', 'operation_id', 'operation_action', 'time_zone']);
  const byId = assertHistoricalScheduleRows(up, '首次升级后', { version: 1, time_zone: 'Asia/Shanghai', operation_id: null, operation_action: null });
  assert.equal(byId.size, 6);
  // 5) 历史表/种子/自定义 user 表：除 schema_migrations 与 schedule 新列外逐表逐行与 baseline 完全一致（ensure 无额外写入）。
  assertNonTargetTablesMatchBaseline(up.rows, '首次升级后');
  // 6) 新表全空（旧库不伪造 ledger/effect/verification）。
  assert.deepEqual(up.rows.tomorrow_operation_ledger, [], '升级后 ledger 必须为空');
  assert.deepEqual(up.rows.tomorrow_calendar_operation_effects, [], '升级后 effects 必须为空');
  assert.deepEqual(up.rows.tomorrow_operation_verifications, [], '升级后 verifications 必须为空');
  assertIntegrityOk(up, '首次升级后');
  // 7) 原始 baseline 文件 hash 全程不变（升级只写 drill 副本）。
  assert.equal(fileSha256(BASELINE_PATH), baseline.hash, '升级后原始 baseline hash 必须不变（只操作副本）');
  assert.notEqual(fileSha256(DRILL_PATH), baseline.hash, 'drill 副本内容应已因真实迁移而改变');
  t.diagnostic(`[upgrade] migrations=${migrations.length} tables=${up.tableNames.length} addedTables=${diff.addedTables.join(',')} scheduleRows=${up.rows.tomorrow_schedule_events.length} baselineSha256=${baseline.hash} unchanged=true drillSha256=${fileSha256(DRILL_PATH)}`);
});

test('写入 ④（升级态）：真实 createCalendarItem 成功且 event/effect/ledger 成对 + unknown/verification 真实落库', (t) => {
  const baseline = DRILL.baseline;
  assert.ok(DRILL.upgraded, '首次升级步骤必须先成功');
  const beforeHash = fileSha256(DRILL_PATH);

  const child = runChild('upgraded-state real writes (createCalendarItem + ledger unknown + verification)', childWriteAfterUpgrade, { cwd: ROOT, storeDir: DRILL_DIR });
  assertWalClean(DRILL_PATH, '升级态真实写入后 drill');

  // ---- 子进程（真实 API）返回值断言 ----
  const created = child.created;
  assert.ok(created && created.ok === true && created.status === 'succeeded', `createCalendarItem 必须成功：${JSON.stringify(created)}`);
  assert.equal(created.replay, false, '首次创建不应是重放');
  assert.ok(created.event && typeof created.event === 'object', 'createCalendarItem 必须返回 event');
  const newId = created.receipt && created.receipt.entityId;
  assert.ok(typeof newId === 'string' && newId.length > 0, 'receipt.entityId 必须非空');
  assert.equal(created.event.id, newId, 'event.id 必须等于 receipt.entityId');
  assert.equal(created.event.title, '升级后新写日程');
  assert.equal(created.event.version, 1, '新日程 version 必须为 1');
  assert.equal(created.event.timeZone, 'America/New_York', '061：显式非默认时区必须持久化并在回执/事件体现');
  assert.equal(created.receipt.timeZone, 'America/New_York');
  assert.equal(created.receipt.action, 'create');
  assert.equal(created.receipt.state, 'succeeded');
  assert.equal(created.receipt.version, 1);
  assert.equal(created.receipt.start, '2026-12-22T14:00:00.000Z', 'NY 2026-12-22 09:00（EST, UTC-5）应归一为 14:00Z');
  assert.equal(created.receipt.reminders.length, 1);
  assert.equal(created.receipt.reminders[0], 15);
  assert.equal(created.event.location, '线上');

  assert.equal(child.begun.ok, true, 'beginOperation unknown 样本必须 started');
  assert.equal(child.begun.status, 'started');
  assert.equal(child.begun.record.status, 'pending');
  assert.equal(child.completed.ok, true, 'completeOperation(unknown) 必须成功');
  assert.equal(child.completed.record.status, 'unknown');
  assert.equal(child.completed.record.errorCode, 'DRILL_SIMULATED_UNKNOWN');
  assert.equal(child.completed.record.errorMessage, '演练：模拟写入结果未知');
  assert.equal(child.verified.ok, true, 'saveOperationVerification 必须成功');
  assert.equal(child.verified.record.verdict, 'confirmed_committed');
  assert.equal(child.verified.record.operationId, 'op-drill-unknown-1');
  assert.equal(child.verified.record.entityId, newId);
  assert.deepEqual(child.verified.record.evidence, { source: 'drill', note: '核实记录：回滚应按契约删除' });

  // ---- 父进程 raw 快照（真实文件）独立复核 ----
  const after = readState(DRILL_PATH, '升级态真实写入后');
  assertIntegrityOk(after, '升级态真实写入后');
  // 写入不应改变 schema/索引/触发器/迁移登记/其他表。
  assert.deepEqual(after.schema, DRILL.upgraded.schema, '真实写入不应改变 schema');
  assert.deepEqual(after.rawSchema, DRILL.upgraded.rawSchema, '真实写入不应改变 sqlite_master 原始 SQL');
  assert.deepEqual(after.rows.schema_migrations, DRILL.upgraded.rows.schema_migrations, '真实写入不应改变迁移登记');
  assertNonTargetTablesMatchBaseline(after.rows, '升级态真实写入后');
  assert.deepEqual(Object.keys(after.rows).sort(), [...DRILL.baseline.tableNames, ...EXPECTED_UPGRADE_NEW_TABLES].sort());

  // 新日程行：7 行 = 6 历史 + 1 新写；历史 6 行不受影响；新行字段与子进程回读一致。
  assert.equal(after.rows.tomorrow_schedule_events.length, 7, '真实写入后日程应 7 行（6 历史 + 1 新写）');
  const byId = assertHistoricalScheduleRows(after, '升级态真实写入后', { version: 1, time_zone: 'Asia/Shanghai', operation_id: null, operation_action: null });
  const firstRow = byId.get(newId);
  assert.ok(firstRow, '父进程 raw 读不到新写日程行');
  assert.deepEqual(firstRow, child.eventRow, '父进程 raw 行必须与子进程写后回读完全一致');
  assert.equal(firstRow.owner_id, 'owner-hist-a');
  assert.equal(firstRow.title, '升级后新写日程');
  assert.equal(firstRow.start_at, '2026-12-22T14:00:00.000Z');
  assert.equal(firstRow.all_day, 0);
  assert.equal(firstRow.location, '线上');
  assert.equal(firstRow.reminders_json, '[15]');
  assert.equal(firstRow.deleted_at, null);
  assert.equal(firstRow.version, 1);
  assert.equal(firstRow.time_zone, 'America/New_York', '061：NY 时区必须已真实落库（回退时会丢失）');
  assert.equal(firstRow.operation_id, 'op-drill-create-1', '060：provenance operation_id 必须同 SQL 落库');
  assert.equal(firstRow.operation_action, 'create');
  assert.equal(firstRow.created_at, NOW);
  assert.equal(firstRow.updated_at, NOW);

  // ledger：2 行（create succeeded + unknown），逐字段核对。
  const ledgerRows = after.rows.tomorrow_operation_ledger;
  assert.equal(ledgerRows.length, 2, '真实写入后 ledger 应 2 行');
  const ledgerCreate = ledgerRows.find((r) => r.id === 'op-drill-create-1');
  const ledgerUnknown = ledgerRows.find((r) => r.id === 'op-drill-unknown-1');
  assert.ok(ledgerCreate && ledgerUnknown, 'ledger 缺 op-drill-create-1 或 op-drill-unknown-1');
  assert.equal(ledgerCreate.owner_id, 'owner-hist-a');
  assert.equal(ledgerCreate.idempotency_key, 'key-drill-create-1');
  assert.equal(ledgerCreate.kind, 'calendar.create');
  assert.equal(ledgerCreate.status, 'succeeded');
  assert.equal(ledgerCreate.result_json, JSON.stringify(created), 'succeeded ledger.result_json 必须等于完整成功回执 JSON');
  assert.equal(ledgerCreate.error_code, null);
  assert.equal(ledgerCreate.error_message, null);
  assert.equal(ledgerCreate.attempts, 1);
  assert.equal(ledgerCreate.created_at, NOW);
  assert.equal(ledgerCreate.updated_at, NOW);
  assert.equal(ledgerUnknown.owner_id, 'owner-hist-a');
  assert.equal(ledgerUnknown.idempotency_key, 'key-drill-unknown-1');
  assert.equal(ledgerUnknown.kind, 'calendar.create');
  assert.equal(ledgerUnknown.request_hash, 'hash-drill-unknown-1');
  assert.equal(ledgerUnknown.status, 'unknown');
  assert.equal(ledgerUnknown.result_json, null);
  assert.equal(ledgerUnknown.error_code, 'DRILL_SIMULATED_UNKNOWN');
  assert.equal(ledgerUnknown.error_message, '演练：模拟写入结果未知');
  assert.equal(ledgerUnknown.attempts, 1);
  assert.equal(ledgerUnknown.created_at, '2026-12-17T04:00:05.000Z');
  assert.equal(ledgerUnknown.updated_at, '2026-12-17T04:00:06.000Z');

  // effects：1 行（只属于 create；unknown 不产生 effect）；字段 = operation → 真实业务实体的原子凭证。
  assert.deepEqual(after.rows.tomorrow_calendar_operation_effects, [{
    operation_id: 'op-drill-create-1',
    entity_id: newId,
    action: 'create',
    resulting_version: 1,
    created_at: NOW,
  }], 'effects 必须恰有 1 行，严格成对指向新写日程');

  // verifications：1 行（独立核实记录；不改变 ledger 的 unknown 终态）。
  assert.equal(after.rows.tomorrow_operation_verifications.length, 1);
  const verification = after.rows.tomorrow_operation_verifications[0];
  assert.equal(verification.operation_id, 'op-drill-unknown-1');
  assert.equal(verification.owner_id, 'owner-hist-a');
  assert.equal(verification.verdict, 'confirmed_committed');
  assert.equal(verification.entity_id, newId);
  assert.equal(verification.resulting_version, 1);
  assert.equal(verification.current_state, 'active');
  assert.equal(verification.current_version, 1);
  assert.equal(verification.verified_at, '2026-12-17T04:00:07.000Z');
  assert.deepEqual(JSON.parse(verification.evidence_json), { source: 'drill', note: '核实记录：回滚应按契约删除' });
  assert.equal(ledgerUnknown.status, 'unknown', '保存独立核实记录不得改写 ledger 的 unknown 终态');

  DRILL.writes = {
    newId,
    first: {
      oldColumns: projectColumns(firstRow, DRILL.baseline.scheduleColumns),
      fullRow: firstRow,
      newColumnValues: { version: 1, operation_id: 'op-drill-create-1', operation_action: 'create', time_zone: 'America/New_York' },
    },
    ledgerRows,
    effectRows: after.rows.tomorrow_calendar_operation_effects,
    verificationRows: after.rows.tomorrow_operation_verifications,
  };
  assert.equal(fileSha256(BASELINE_PATH), baseline.hash, '升级态真实写入后原始 baseline hash 必须不变');
  assert.notEqual(fileSha256(DRILL_PATH), beforeHash, '真实写入应改变 drill 副本文件');
  t.diagnostic(`[write/upgrade] newEventId=${newId} startAt=${firstRow.start_at} timeZone=${firstRow.time_zone} operationId=${firstRow.operation_id} ledgerRows=${ledgerRows.length} effectRows=${DRILL.writes.effectRows.length} verificationRows=${DRILL.writes.verificationRows.length}`);
});

test('回退 ⑤：down 061 → 只删 time_zone 列与 061 登记；060 触发器/表/索引、059 version、账本/effects/核实与全部业务行保留', (t) => {
  const baseline = DRILL.baseline;
  assert.ok(DRILL.writes, '升级态写入步骤必须先成功');
  const before = DRILL.upgraded;
  runDownScript('061_schedule_event_timezone.down.sql');
  const state = readState(DRILL_PATH, 'down 061 后');
  DRILL.rollback['061'] = state;
  const label = 'down 061 后';

  // 1) 结构：仅 tomorrow_schedule_events.time_zone 消失；061 登记消失、其余登记仍在；060 的列/表/索引/触发器与 059 version 全保留。
  assert.deepEqual(schemaDiff(before.schema, state.schema), {
    addedTables: [], removedTables: [],
    changedTables: [{ name: 'tomorrow_schedule_events', added: [], removed: ['time_zone'], modified: [], orderChanged: false, foreignKeysChanged: false }],
    addedIndexes: [], removedIndexes: [], changedIndexes: [],
    addedTriggers: [], removedTriggers: [], changedTriggers: [],
  }, `${label}: 结构变化必须只是 schedule.time_zone 一列（060 触发器/表/索引/列与 059 version 均保留）`);
  assertScheduleColumns(state, label, ['version', 'operation_id', 'operation_action']);
  assert.deepEqual(state.tableNames, [...DRILL.baseline.tableNames, ...EXPECTED_UPGRADE_NEW_TABLES].sort(), `${label}: 三张新表必须仍在`);
  assert.deepEqual(state.schema.triggers.map((x) => x.name), [...BASELINE_TRIGGERS, ...EXPECTED_UPGRADE_NEW_TRIGGERS].sort(), `${label}: 060 两个 effect 触发器必须保留`);
  assert.deepEqual(state.schema.indexes.map((i) => i.name), [...baseline.indexNames, ...EXPECTED_UPGRADE_NEW_INDEXES].sort(), `${label}: 三个新索引必须保留`);

  // 2) 登记：001–060（60 行）；061 消失；001–060 行与首次升级后逐项一致（含 applied_at）。
  assert.deepEqual(state.rows.schema_migrations.map((r) => r.version), ALL_FILES.slice(0, 60), `${label}: schema_migrations 应恰为 001–060`);
  assertMigrationRowsForUpgradeSuffix(state.rows, ALL_FILES.slice(0, 60), label);
  assert.equal(state.rows.schema_migrations.some((r) => r.version === '061_schedule_event_timezone.sql'), false, `${label}: 061 登记必须清除`);

  // 3) 数据：历史 6 行旧列不变（version=1/provenance NULL 保留）；新写行保留旧列+version+provenance；仅 time_zone 丢失。
  assert.equal(state.rows.tomorrow_schedule_events.length, 7, `${label}: 日程行不得增删`);
  const byId = assertHistoricalScheduleRows(state, label, { version: 1, operation_id: null, operation_action: null });
  assertFirstNewRow(state, byId, label, { version: 1, operation_id: 'op-drill-create-1', operation_action: 'create' });
  assertNonTargetTablesMatchBaseline(state.rows, label);

  // 4) 契约内保留：061 down 不动 058 ledger / 060 effects / 060 verifications；数据逐行一致。
  assert.deepEqual(state.rows.tomorrow_operation_ledger, DRILL.writes.ledgerRows, `${label}: ledger 2 行必须原样保留`);
  assert.deepEqual(state.rows.tomorrow_calendar_operation_effects, DRILL.writes.effectRows, `${label}: effects 1 行必须原样保留`);
  assert.deepEqual(state.rows.tomorrow_operation_verifications, DRILL.writes.verificationRows, `${label}: verifications 1 行必须原样保留`);
  assert.equal(state.rows.tomorrow_operation_ledger.length, 2);
  assert.equal(state.rows.tomorrow_calendar_operation_effects.length, 1);
  assert.equal(state.rows.tomorrow_operation_verifications.length, 1);

  assertIntegrityOk(state, label);
  assert.equal(fileSha256(BASELINE_PATH), baseline.hash, `${label}: 原始 baseline hash 必须不变`);
  t.diagnostic(`[down/061] migrations=${state.rows.schema_migrations.length} scheduleCols=${state.schema.tables.find((x) => x.name === 'tomorrow_schedule_events').columns.map((c) => c.name).slice(-3).join(',')} ledger=${state.rows.tomorrow_operation_ledger.length} effects=${state.rows.tomorrow_calendar_operation_effects.length} verifications=${state.rows.tomorrow_operation_verifications.length} integrity=ok`);
});

test('回退 ⑥：down 060 → 删两个触发器/effect 索引/effects 与 verifications 表/两 provenance 列与 060 登记；ledger 与 059 version、全部日程行保留', (t) => {
  const baseline = DRILL.baseline;
  const before = DRILL.rollback['061'];
  assert.ok(before, 'down 061 步骤必须先成功');
  runDownScript('060_operation_effects.down.sql');
  const state = readState(DRILL_PATH, 'down 060 后');
  DRILL.rollback['060'] = state;
  const label = 'down 060 后';

  // 1) 结构：仅 060 对象消失（触发器 2、index 1、表 2、schedule 两列）；061 已无、059 version/058 ledger 仍在。
  assert.deepEqual(schemaDiff(before.schema, state.schema), {
    addedTables: [],
    removedTables: ['tomorrow_calendar_operation_effects', 'tomorrow_operation_verifications'],
    changedTables: [{ name: 'tomorrow_schedule_events', added: [], removed: ['operation_id', 'operation_action'], modified: [], orderChanged: false, foreignKeysChanged: false }],
    addedIndexes: [], removedIndexes: ['idx_tomorrow_calendar_operation_effects_entity'], changedIndexes: [],
    addedTriggers: [], removedTriggers: ['trg_tomorrow_schedule_events_effect_insert', 'trg_tomorrow_schedule_events_effect_update'], changedTriggers: [],
  }, `${label}: 结构变化必须恰为 060 契约对象（2 触发器 / 1 索引 / effects+verifications 表 / operation_id+operation_action）`);
  assertScheduleColumns(state, label, ['version']);
  assert.deepEqual(state.tableNames, [...DRILL.baseline.tableNames, 'tomorrow_operation_ledger'].sort(), `${label}: 只应剩 baseline + ledger 表（effects/verifications 必须已删）`);
  assert.deepEqual(state.schema.triggers.map((x) => x.name), BASELINE_TRIGGERS, `${label}: 060 两个 effect 触发器必须删除，baseline 5 个历史触发器保留`);
  assert.deepEqual(state.schema.indexes.map((i) => i.name), [...baseline.indexNames, 'idx_tomorrow_operation_ledger_owner_status', 'idx_tomorrow_operation_ledger_owner_updated'].sort(), `${label}: 只应剩 baseline 索引 + 058 ledger 两索引`);

  // 2) 登记：001–059（59 行）；060 消失。
  assert.deepEqual(state.rows.schema_migrations.map((r) => r.version), ALL_FILES.slice(0, 59), `${label}: schema_migrations 应恰为 001–059`);
  assertMigrationRowsForUpgradeSuffix(state.rows, ALL_FILES.slice(0, 59), label);
  assert.equal(state.rows.schema_migrations.some((r) => r.version === '060_operation_effects.sql'), false, `${label}: 060 登记必须清除`);

  // 3) 数据：历史 6 行 + 新写行旧列保留；新写行/provenance 丢失但 version=1 仍在；历史行 version=1。
  assert.equal(state.rows.tomorrow_schedule_events.length, 7, `${label}: 日程行不得增删`);
  const byId = assertHistoricalScheduleRows(state, label, { version: 1 });
  assertFirstNewRow(state, byId, label, { version: 1 });
  assert.equal(byId.get(DRILL.writes.newId).version, 1, `${label}: 新写行退回只剩 version=1，但业务行本身必须保留`);
  for (const row of state.rows.tomorrow_schedule_events) {
    assert.equal(Object.hasOwn(row, 'operation_id'), false, `${label}: ${row.id} 不应再有 operation_id 列`);
    assert.equal(Object.hasOwn(row, 'operation_action'), false, `${label}: ${row.id} 不应再有 operation_action 列`);
    assert.equal(Object.hasOwn(row, 'time_zone'), false, `${label}: ${row.id} 不应再有 time_zone 列`);
  }
  assertNonTargetTablesMatchBaseline(state.rows, label);

  // 4) 契约内删除与保留：effects（1 行）与 verifications（1 行含 confirmed_committed 核实）永久删除；ledger（2 行）保留。
  assert.equal(state.rows.tomorrow_calendar_operation_effects, undefined, `${label}: effects 表必须已删除`);
  assert.equal(state.rows.tomorrow_operation_verifications, undefined, `${label}: verifications 表必须已删除（核实记录随 060 down 丢失）`);
  assert.equal(state.rows.tomorrow_operation_ledger.length, 2, `${label}: 060 down 不得删除 ledger 行`);
  assert.deepEqual(state.rows.tomorrow_operation_ledger, DRILL.writes.ledgerRows, `${label}: ledger 2 行必须原样保留（含 unknown 与 succeeded）`);

  assertIntegrityOk(state, label);
  assert.equal(fileSha256(BASELINE_PATH), baseline.hash, `${label}: 原始 baseline hash 必须不变`);
  t.diagnostic(`[down/060] migrations=${state.rows.schema_migrations.length} tables=${state.tableNames.length} triggers=${state.schema.triggers.length} ledger=${state.rows.tomorrow_operation_ledger.length} effects=absent verifications=absent scheduleRows=${state.rows.tomorrow_schedule_events.length} integrity=ok`);
});

test('回退 ⑦：down 059 → 只删 version 列与 059 登记；ledger 两行/两索引仍在，历史与新写日程行保留且不再有版本列', (t) => {
  const baseline = DRILL.baseline;
  const before = DRILL.rollback['060'];
  assert.ok(before, 'down 060 步骤必须先成功');
  runDownScript('059_schedule_event_version.down.sql');
  const state = readState(DRILL_PATH, 'down 059 后');
  DRILL.rollback['059'] = state;
  const label = 'down 059 后';

  // 1) 结构：仅 schedule.version 消失。
  assert.deepEqual(schemaDiff(before.schema, state.schema), {
    addedTables: [], removedTables: [],
    changedTables: [{ name: 'tomorrow_schedule_events', added: [], removed: ['version'], modified: [], orderChanged: false, foreignKeysChanged: false }],
    addedIndexes: [], removedIndexes: [], changedIndexes: [],
    addedTriggers: [], removedTriggers: [], changedTriggers: [],
  }, `${label}: 结构变化必须只是删掉 version 列`);
  assertScheduleColumns(state, label, []);
  assert.deepEqual(state.tableNames, [...DRILL.baseline.tableNames, 'tomorrow_operation_ledger'].sort(), `${label}: 表集合应仍为 baseline + ledger`);
  assert.deepEqual(state.schema.indexes.map((i) => i.name), [...baseline.indexNames, 'idx_tomorrow_operation_ledger_owner_status', 'idx_tomorrow_operation_ledger_owner_updated'].sort(), `${label}: 058 ledger 两索引必须保留`);
  assert.deepEqual(state.schema.triggers.map((x) => x.name), BASELINE_TRIGGERS, `${label}: 触发器应仍为 baseline 5 个`);

  // 2) 登记：001–058（58 行）；059 消失。
  assert.deepEqual(state.rows.schema_migrations.map((r) => r.version), ALL_FILES.slice(0, 58), `${label}: schema_migrations 应恰为 001–058`);
  assertMigrationRowsForUpgradeSuffix(state.rows, ALL_FILES.slice(0, 58), label);
  assert.equal(state.rows.schema_migrations.some((r) => r.version === '059_schedule_event_version.sql'), false, `${label}: 059 登记必须清除`);

  // 3) 数据：全部 7 行保留；旧 20 列与 baseline（历史 6 行）/写入后旧列（新写行）逐项一致；无 version 列。
  assert.equal(state.rows.tomorrow_schedule_events.length, 7, `${label}: 日程行不得增删`);
  const byId = assertHistoricalScheduleRows(state, label, {});
  assertFirstNewRow(state, byId, label, {});
  for (const row of state.rows.tomorrow_schedule_events) {
    assert.equal(Object.hasOwn(row, 'version'), false, `${label}: ${row.id} 不应再有 version 列`);
    assert.equal(Object.hasOwn(row, 'operation_id'), false, `${label}: ${row.id} 不应再有 operation_id 列`);
    assert.equal(Object.hasOwn(row, 'time_zone'), false, `${label}: ${row.id} 不应再有 time_zone 列`);
  }
  assertNonTargetTablesMatchBaseline(state.rows, label);

  // 4) 058 的 ledger/两索引/两行数据全部保留（059 down 只碰 version 与 059 登记）。
  assert.equal(state.rows.tomorrow_operation_ledger.length, 2, `${label}: ledger 两行必须仍在`);
  assert.deepEqual(state.rows.tomorrow_operation_ledger, DRILL.writes.ledgerRows, `${label}: ledger 两行必须原样保留`);
  assert.equal(state.rows.tomorrow_calendar_operation_effects, undefined, `${label}: effects 仍不存在`);
  assert.equal(state.rows.tomorrow_operation_verifications, undefined, `${label}: verifications 仍不存在`);

  assertIntegrityOk(state, label);
  assert.equal(fileSha256(BASELINE_PATH), baseline.hash, `${label}: 原始 baseline hash 必须不变`);
  t.diagnostic(`[down/059] migrations=${state.rows.schema_migrations.length} scheduleRows=${state.rows.tomorrow_schedule_events.length} ledger=${state.rows.tomorrow_operation_ledger.length} scheduleCols=${state.schema.tables.find((x) => x.name === 'tomorrow_schedule_events').columns.length} integrity=ok`);
});

test('回退 ⑧：down 058 → 删 ledger 两索引/表与 058 登记；最终 normalized schema 与历史数据逐项回到 baseline，新写日程行保留，058–061 全无', (t) => {
  const baseline = DRILL.baseline;
  const before = DRILL.rollback['059'];
  assert.ok(before, 'down 059 步骤必须先成功');
  runDownScript('058_operation_ledger.down.sql');
  const state = readState(DRILL_PATH, 'down 058 后（完整回退完成）');
  DRILL.rollback['058'] = state;
  const label = 'down 058 后（完整回退完成）';

  // 1) 结构：仅 058 ledger 两索引 + 表消失。
  assert.deepEqual(schemaDiff(before.schema, state.schema), {
    addedTables: [], removedTables: ['tomorrow_operation_ledger'],
    changedTables: [],
    addedIndexes: [], removedIndexes: ['idx_tomorrow_operation_ledger_owner_status', 'idx_tomorrow_operation_ledger_owner_updated'], changedIndexes: [],
    addedTriggers: [], removedTriggers: [], changedTriggers: [],
  }, `${label}: 结构变化必须只是删除 ledger 两索引与 ledger 表`);
  // 2) 最终 normalized schema 与 baseline 逐项一致（表/列定义/FK/普通索引/触发器全量 deepEqual；autoindex 已排除）。
  assert.deepEqual(state.schema, baseline.schema, `${label}: normalized schema 必须与 baseline 逐项一致`);
  assert.deepEqual(state.rawSchema, baseline.rawSchema, `${label}: sqlite_master 原始 SQL 也应与 baseline 一致（额外加固）`);
  assert.deepEqual(state.tableNames, baseline.tableNames, `${label}: 表集合必须与 baseline 完全一致`);
  assert.equal(state.schema.triggers.length, 5, `${label}: 应只剩 baseline 5 个历史触发器`);
  assert.equal(state.schema.tables.find((x) => x.name === 'tomorrow_schedule_events').columns.length, 20, `${label}: 日程表应回到历史 20 列`);
  for (const table of EXPECTED_UPGRADE_NEW_TABLES) assert.equal(state.rows[table], undefined, `${label}: ${table} 必须已删除`);

  // 3) 登记：001–057 共 57 行；058–061 全无；001–057 行（含 applied_at）与 baseline 逐项一致。
  assert.equal(state.rows.schema_migrations.length, 57, `${label}: schema_migrations 应回到 57 行`);
  assert.deepEqual(state.rows.schema_migrations, baseline.rows.schema_migrations, `${label}: 001–057 登记行必须与 baseline 逐项一致`);
  for (const gone of FORWARD_058_061) {
    assert.equal(state.rows.schema_migrations.some((r) => r.version === gone), false, `${label}: ${gone} 登记必须已清除`);
  }

  // 4) 全量历史数据逐项一致：所有 baseline 表（含 schema_migrations / 种子表 / tasks / diaries / memories /
  //    tomorrow_events / habits / goals / reports / documents / legacy_user_notes）与 baseline 逐行 deepEqual；
  //    tomorrow_schedule_events = baseline 6 行 + 回退保留的新写行（旧 20 列，其余 5 张表/列全无）。
  let comparedRows = 0;
  for (const table of baseline.tableNames) {
    if (table === 'tomorrow_schedule_events') continue;
    assert.deepEqual(state.rows[table], baseline.rows[table], `${label}: 表 ${table} 必须与 baseline 逐项一致`);
    comparedRows += state.rows[table].length;
  }
  assert.equal(state.rows.tomorrow_schedule_events.length, 7, `${label}: 日程应为 baseline 6 行 + 回退保留的 1 条新写行`);
  const expectedSchedule = [...baseline.rows.tomorrow_schedule_events, DRILL.writes.first.oldColumns]
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  assert.deepEqual(state.rows.tomorrow_schedule_events, expectedSchedule, `${label}: 日程数据必须 = baseline 历史 6 行 + 新写行旧列（逐项）`);
  assert.deepEqual(projectColumns(state.rows.tomorrow_schedule_events.find((r) => r.id === DRILL.writes.newId), DRILL.baseline.scheduleColumns),
    DRILL.writes.first.oldColumns, `${label}: 新写日程行应保留全部旧列数据`);
  for (const row of state.rows.tomorrow_schedule_events) {
    for (const gone of ['version', 'time_zone', 'operation_id', 'operation_action']) {
      assert.equal(Object.hasOwn(row, gone), false, `${label}: ${row.id} 不应再有 ${gone} 列`);
    }
  }
  assertNonTargetTablesMatchBaseline(state.rows, label);
  assertIntegrityOk(state, label);
  assert.equal(fileSha256(BASELINE_PATH), baseline.hash, `${label}: 原始 baseline hash 必须不变`);
  t.diagnostic(`[down/058] schemaEqualBaseline=true rawSqlEqualBaseline=true migrations=57 tables=${state.tableNames.length} rowsCompared=${comparedRows + state.rows.tomorrow_schedule_events.length} (baseline ${baseline.tableNames.reduce((n, tb) => n + baseline.rows[tb].length, 0)} + 1 new event) baselineSha256=${baseline.hash}`);
});

test('再升级 ⑨：新进程 ensureSqlite 从回退态重建 058–061；历史行与新写行保留（新写行时区回默认/provenance NULL）；回滚丢失的 ledger/effect/verification 不恢复', (t) => {
  const baseline = DRILL.baseline;
  assert.ok(DRILL.rollback['058'], '完整回退步骤必须先成功');
  assert.equal(fileSha256(BASELINE_PATH), baseline.hash, '再升级前原始 baseline hash 必须不变');

  const child = runChild('re-upgrade ensure (cwd=ROOT, fresh process)', childReupgradeEnsure, { cwd: ROOT, storeDir: DRILL_DIR });
  assertWalClean(DRILL_PATH, '再升级 ensure 后 drill');
  // 子进程独立事实（真实 ensure + 真实 ledger 读 API）。
  assert.deepEqual(child.versions, ALL_FILES, '再升级后 schema_migrations 必须重建为 001–061 各一次');
  assert.equal(child.versions.length, 61);
  assert.deepEqual(child.integrity, ['ok'], '再升级后 integrity_check 必须 ok');
  assert.deepEqual(child.foreignKeys, [], '再升级后 foreign_key_check 必须无违规');
  assert.equal(child.ledgerCount, 0, '再升级后 ledger 必须为空（回滚删除的账本不恢复）');
  assert.equal(child.effectCount, 0, '再升级后 effects 必须为空（回滚删除的原子凭证不恢复）');
  assert.equal(child.verificationCount, 0, '再升级后 verifications 必须为空（回滚删除的核实记录不恢复）');
  assert.equal(child.scheduleCount, 7, '再升级后日程应仍为 7 行（6 历史 + 1 回退保留的新写行）');
  assert.equal(child.oldCreateOp, null, '旧 operationId op-drill-create-1 在重建后的 ledger 中必须查不到');
  assert.equal(child.oldUnknownOp, null, '旧 operationId op-drill-unknown-1 在重建后的 ledger 中必须查不到');
  assert.equal(child.oldCreateKey, null, '旧 idempotencyKey key-drill-create-1 必须查不到（幂等记录已随回滚丢失）');
  assert.equal(child.oldVerification, null, '旧核实记录 op-drill-unknown-1 必须查不到（不恢复）');
  assert.ok(DRILL.writes.ledgerRows.length === 2 && DRILL.writes.effectRows.length === 1 && DRILL.writes.verificationRows.length === 1,
    '前提：回退前确实存在 2 ledger + 1 effect + 1 verification 真实行（证明再升级后的空是「不恢复」而非本来没有）');

  // 父进程 raw 快照。
  const state = readState(DRILL_PATH, '再升级后');
  DRILL.reupgraded = state;

  // 1) schema 与首次升级后完全一致（重建 058–061 契约对象，无多余差异）；相对 baseline 仍恰为同一增量。
  assert.deepEqual(state.schema, DRILL.upgraded.schema, '再升级后 normalized schema 必须与首次升级后完全一致');
  assert.deepEqual(state.rawSchema, DRILL.upgraded.rawSchema, '再升级后 sqlite_master 原始 SQL 也应与首次升级后一致（额外加固）');
  assert.deepEqual(schemaDiff(baseline.schema, state.schema), DRILL.upgradeDiff, 'baseline → 再升级的 schema 差异必须仍是同一 058–061 增量');
  assertUpgradedSchemaShape(state, '再升级后');
  assertScheduleColumns(state, '再升级后', ['version', 'operation_id', 'operation_action', 'time_zone']);

  // 2) 登记：61 行；001–057 行（含 applied_at）与 baseline 逐项一致；058–061 各一次且为新写入的合法 ISO 时间。
  const migrations = state.rows.schema_migrations;
  assert.equal(migrations.length, 61);
  assert.deepEqual(migrations.map((r) => r.version), ALL_FILES, '再升级后登记列表必须恰为 001–061');
  assert.equal(new Set(migrations.map((r) => r.version)).size, 61, '再升级后登记不得重复');
  assert.deepEqual(migrations.slice(0, 57), baseline.rows.schema_migrations, '再升级后 001–057 登记行（含 applied_at）必须仍与 baseline 一致');
  for (const row of migrations.slice(57)) {
    assert.ok(FORWARD_058_061.includes(row.version));
    assert.equal(typeof row.applied_at, 'string');
    assert.ok(Number.isFinite(Date.parse(row.applied_at)), `${row.version}: applied_at 必须为合法时间`);
  }
  for (const gone of FORWARD_058_061) {
    assert.equal(migrations.filter((r) => r.version === gone).length, 1, `${gone} 必须恰好重新登记一次`);
  }

  // 3) 表/数据：baseline 表 + 3 新表；非目标表逐项同 baseline；新表全空。
  assert.deepEqual(state.tableNames, [...baseline.tableNames, ...EXPECTED_UPGRADE_NEW_TABLES].sort(), '再升级后表集合必须 = baseline + 3 张新表');
  assertNonTargetTablesMatchBaseline(state.rows, '再升级后');
  assert.deepEqual(state.rows.tomorrow_operation_ledger, [], '再升级后 ledger 必须为空表');
  assert.deepEqual(state.rows.tomorrow_calendar_operation_effects, [], '再升级后 effects 必须为空表');
  assert.deepEqual(state.rows.tomorrow_operation_verifications, [], '再升级后 verifications 必须为空表');
  assert.equal(state.rows.tomorrow_schedule_events.length, 7, '再升级后日程必须 7 行');

  // 4) 历史行：旧列不变 + 默认 version=1/time_zone=Asia/Shanghai/provenance NULL（回退丢弃的默认回填）。
  const byId = assertHistoricalScheduleRows(state, '再升级后', { version: 1, time_zone: 'Asia/Shanghai', operation_id: null, operation_action: null });
  // 5) 回退保留的新写行：业务旧列保留；version 回 1、time_zone 丢失 NY 回到默认 Asia/Shanghai、provenance 清为 NULL；
  //    它的旧 ledger/effect 不恢复（已在上方 count=0 / getOperation=null 证明）。
  assert.deepEqual(DRILL.writes.first.newColumnValues.time_zone, 'America/New_York', '前提：回退前新写行确实持久化了非默认时区');
  assertFirstNewRow(state, byId, '再升级后', { version: 1, time_zone: 'Asia/Shanghai', operation_id: null, operation_action: null });
  const newRow = byId.get(DRILL.writes.newId);
  assert.equal(newRow.title, '升级后新写日程', '新写日程行业务内容必须保留');
  assert.equal(newRow.start_at, '2026-12-22T14:00:00.000Z', '新写行原 start_at（NY 09:00 归一的 14:00Z）必须保留（不重新按上海解释）');
  assert.equal(newRow.location, '线上');
  assert.equal(newRow.version, 1, '059 重建后旧行/保留行 version 统一回到 1（原值丢失）');
  assert.equal(newRow.time_zone, 'Asia/Shanghai', '061 重建后时区回到默认 Asia/Shanghai（原 America/New_York 丢失）');
  assert.equal(newRow.operation_id, null, '060 重建后不回填旧 provenance');
  assert.equal(newRow.operation_action, null);

  assertIntegrityOk(state, '再升级后');
  assert.equal(fileSha256(BASELINE_PATH), baseline.hash, '再升级后原始 baseline hash 必须不变');
  assert.notEqual(fileSha256(DRILL_PATH), baseline.hash, 'drill 副本已因再升级改变（不再等于 baseline）');
  t.diagnostic(`[re-upgrade] migrations=61 schemaEqualsFirstUpgrade=true oldRows=6 preservedNewRow=${DRILL.writes.newId} newRow.timeZone=Asia/Shanghai (was America/New_York) newRow.provenance=NULL ledger/effect/verifications=0/0/0 oldOps=null`);
});

test('再升级写入 ⑩：第二次真实 createCalendarItem 成功 → event/effect/ledger 成对；旧行/保留行仍在，触发器与新表恢复可用（含 update 触发器实证）', (t) => {
  const baseline = DRILL.baseline;
  assert.ok(DRILL.reupgraded, '再升级步骤必须先成功');
  const beforeHash = fileSha256(DRILL_PATH);

  const child = runChild('post-reupgrade real write (createCalendarItem)', childWriteAfterReupgrade, { cwd: ROOT, storeDir: DRILL_DIR });
  assertWalClean(DRILL_PATH, '再升级后第二次写入 drill');

  // ---- 子进程（真实 API）返回 ----
  const created = child.created;
  assert.ok(created && created.ok === true && created.status === 'succeeded', `再升级后 createCalendarItem 必须成功：${JSON.stringify(created)}`);
  assert.equal(created.replay, false);
  const newId = created.receipt && created.receipt.entityId;
  assert.ok(typeof newId === 'string' && newId.length > 0);
  assert.notEqual(newId, DRILL.writes.newId, '第二次写入应是新实体');
  assert.equal(created.event.id, newId);
  assert.equal(created.event.title, '再升级后新写日程');
  assert.equal(created.event.version, 1);
  assert.equal(created.event.timeZone, 'Asia/Shanghai', '未显式传时区时默认 Asia/Shanghai 并落库');
  assert.equal(created.receipt.action, 'create');
  assert.equal(created.receipt.state, 'succeeded');
  assert.equal(created.receipt.version, 1);
  assert.equal(created.receipt.timeZone, 'Asia/Shanghai');
  assert.equal(created.receipt.start, '2026-12-23T02:00:00.000Z', '上海 10:00（+08:00）应归一为 02:00Z');
  assert.equal(created.receipt.end, '2026-12-23T03:00:00.000Z');
  assert.equal(created.event.location, '办公室');
  assert.equal(created.receipt.reminders[0], 30);
  assert.equal(child.ledgerCount, 1, '再升级后第二次写入后 ledger 应恰 1 行（旧账本不恢复）');
  assert.equal(child.effectCount, 1, '再升级后第二次写入后 effects 应恰 1 行');
  assert.equal(child.verificationCount, 0, '再升级后不应有 verification（旧核实不恢复）');
  assert.equal(child.scheduleCount, 8, '再升级后第二次写入后日程应 8 行');

  // ---- 父进程 raw 快照 ----
  const after = readState(DRILL_PATH, '再升级后第二次写入');
  assertIntegrityOk(after, '再升级后第二次写入');
  assert.deepEqual(after.schema, DRILL.upgraded.schema, '写入不应改变 schema（触发器/新表/列保持 058–061 契约）');
  assert.deepEqual(after.rawSchema, DRILL.upgraded.rawSchema);
  assert.deepEqual(after.rows.schema_migrations, DRILL.reupgraded.rows.schema_migrations, '写入不应改变迁移登记');
  assert.deepEqual(after.tableNames, [...baseline.tableNames, ...EXPECTED_UPGRADE_NEW_TABLES].sort());
  assertNonTargetTablesMatchBaseline(after.rows, '再升级后第二次写入');

  // 日程：8 行 = 6 历史 + 1 首轮新写（回退保留行）+ 1 再升级后新写；逐项核对。
  assert.equal(after.rows.tomorrow_schedule_events.length, 8, '日程应 8 行');
  const byId = new Map(after.rows.tomorrow_schedule_events.map((r) => [r.id, r]));
  assertHistoricalScheduleRows(after, '再升级后第二次写入', { version: 1, time_zone: 'Asia/Shanghai', operation_id: null, operation_action: null });
  // 首轮新写行仍为「回退后再升级」状态：时区默认、provenance NULL。
  const firstNew = byId.get(DRILL.writes.newId);
  assert.ok(firstNew, '首轮新写日程行丢失');
  assert.deepEqual(projectColumns(firstNew, DRILL.baseline.scheduleColumns), DRILL.writes.first.oldColumns, '首轮新写行旧列被第二次写入破坏');
  assert.equal(firstNew.version, 1);
  assert.equal(firstNew.time_zone, 'Asia/Shanghai');
  assert.equal(firstNew.operation_id, null);
  assert.equal(firstNew.operation_action, null);
  // 第二次新写行：与子进程回读一致 + 关键字段 + 与回执成对。
  const secondRow = byId.get(newId);
  assert.ok(secondRow, '父进程 raw 读不到第二次新写日程行');
  assert.deepEqual(secondRow, child.eventRow, '父进程 raw 行必须与子进程写后回读完全一致');
  assert.equal(secondRow.owner_id, 'owner-hist-a');
  assert.equal(secondRow.title, '再升级后新写日程');
  assert.equal(secondRow.start_at, '2026-12-23T02:00:00.000Z');
  assert.equal(secondRow.end_at, '2026-12-23T03:00:00.000Z');
  assert.equal(secondRow.all_day, 0);
  assert.equal(secondRow.location, '办公室');
  assert.equal(secondRow.reminders_json, '[30]');
  assert.equal(secondRow.deleted_at, null);
  assert.equal(secondRow.version, 1);
  assert.equal(secondRow.time_zone, 'Asia/Shanghai');
  assert.equal(secondRow.operation_id, 'op-drill-create-2');
  assert.equal(secondRow.operation_action, 'create');
  assert.equal(secondRow.created_at, NOW);
  assert.equal(secondRow.updated_at, NOW);

  // ledger：仅 1 行（第二次操作）；首轮两行已随回退丢失、不恢复。
  const ledgerRows = after.rows.tomorrow_operation_ledger;
  assert.equal(ledgerRows.length, 1, 'ledger 应恰 1 行（只属于第二次写入）');
  const ledgerRow = ledgerRows[0];
  assert.equal(ledgerRow.id, 'op-drill-create-2');
  assert.equal(ledgerRow.owner_id, 'owner-hist-a');
  assert.equal(ledgerRow.idempotency_key, 'key-drill-create-2');
  assert.equal(ledgerRow.kind, 'calendar.create');
  assert.equal(ledgerRow.status, 'succeeded');
  assert.equal(ledgerRow.attempts, 1);
  assert.equal(ledgerRow.created_at, NOW);
  assert.equal(ledgerRow.updated_at, NOW);
  assert.equal(ledgerRow.error_code, null);
  assert.equal(ledgerRow.error_message, null);
  assert.equal(ledgerRow.result_json, JSON.stringify(created), '第二次写入的 ledger.result_json 必须等于完整成功回执');
  assert.equal(ledgerRows.some((r) => r.id === 'op-drill-create-1' || r.id === 'op-drill-unknown-1'), false, '旧 operationId 不得重新出现');
  assert.deepEqual(ledgerRows, child.ledgerRows, '父进程 raw ledger 行必须与子进程回读一致');

  // effects：仅 1 行，与第二次 event/ledger 成对；首轮 effect 不恢复。
  assert.deepEqual(after.rows.tomorrow_calendar_operation_effects, [{
    operation_id: 'op-drill-create-2',
    entity_id: newId,
    action: 'create',
    resulting_version: 1,
    created_at: NOW,
  }], 'effects 必须恰有 1 行（op-drill-create-2 → 第二次新写日程），首轮 effect 不恢复');
  assert.deepEqual(after.rows.tomorrow_calendar_operation_effects, child.effectRows, '父进程 raw effect 行必须与子进程回读一致');
  // 成对断言：ledger.id == effect.operation_id == schedule.operation_id；effect.entity_id == schedule.id；version 一致。
  const effectRow = after.rows.tomorrow_calendar_operation_effects[0];
  assert.equal(ledgerRow.id, effectRow.operation_id);
  assert.equal(effectRow.operation_id, secondRow.operation_id);
  assert.equal(effectRow.entity_id, secondRow.id);
  assert.equal(effectRow.resulting_version, secondRow.version);
  assert.equal(JSON.parse(ledgerRow.result_json).receipt.entityId, secondRow.id);
  assert.deepEqual(after.rows.tomorrow_operation_verifications, [], '再升级后不应有 verification（旧核实不恢复）');

  // 额外直接证据：再升级后的表上做一次「带 operation 的真实 update」走 eventStore.updateScheduleEvent（update 触发器路径），
  // 验证 AFTER UPDATE OF operation_id 触发器在再升级后真实产生 update effect、version+1、与 schedule 行 provenance 成对。
  const updateCode = `
    const store = await import(process.env.__DRILL_STORE_URL);
    const sqlite = await import(process.env.__DRILL_SQLITE_URL);
    const updated = store.updateScheduleEvent('owner-hist-a', ${JSON.stringify(DRILL.writes.newId)}, { title: '升级后新写日程-再升级后修订' }, { now: '2026-12-17T04:10:00.000Z', operation: { id: 'op-drill-update-2', action: 'update' } });
    const db = sqlite.ensureSqlite();
    const row = db.prepare('SELECT * FROM tomorrow_schedule_events WHERE id = ?').get(${JSON.stringify(DRILL.writes.newId)});
    const effects = db.prepare('SELECT * FROM tomorrow_calendar_operation_effects ORDER BY operation_id').all();
    const out = { updated, row, effects };
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); db.close();
    process.stdout.write('__COPY_DRILL__' + JSON.stringify(out) + '\\n');
  `;
  const updateResult = spawnSync(process.execPath, ['--no-warnings', '--input-type=module', '-e', updateCode], {
    cwd: ROOT,
    env: {
      ...process.env,
      __DRILL_SQLITE_URL: SQLITE_URL, __DRILL_STORE_URL: STORE_URL,
      STORE_BACKEND: 'sqlite', STORE_DATA_DIR: DRILL_DIR, LEGACY_STORE_DIR: path.join(TMP, 'legacy-store'),
      TOMORROW_AUTHN_ENABLED: '1', TOMORROW_CANDIDATE_PIPELINE_ENABLED: '0', SCHEDULER_ENABLED: '0',
    },
    encoding: 'utf8', timeout: CHILD_TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024,
  });
  const updateDiag = `[update-trigger] status=${updateResult.status} signal=${updateResult.signal} error=${updateResult.error ? updateResult.error.message : 'none'}\n--- stdout ---\n${updateResult.stdout}\n--- stderr ---\n${updateResult.stderr}`;
  assert.equal(updateResult.error, undefined, `再升级后 update 触发器验证子进程错误 | ${updateDiag}`);
  assert.equal(updateResult.status, 0, `再升级后 update 触发器验证子进程非零退出 | ${updateDiag}`);
  const updateLine = String(updateResult.stdout || '').split(/\r?\n/).reverse().find((line) => line.startsWith(MARKER));
  assert.ok(updateLine, `再升级后 update 触发器验证输出缺标记 | ${updateDiag}`);
  const updateData = JSON.parse(updateLine.slice(MARKER.length));
  assert.equal(updateData.updated.ok, true, `带 operation 的真实 update 必须成功：${JSON.stringify(updateData.updated)}`);
  assert.equal(updateData.updated.changed, true);
  assert.equal(updateData.updated.version, 2, 'update 后 version 必须 +1（059 乐观锁语义恢复）');
  assert.equal(updateData.row.title, '升级后新写日程-再升级后修订');
  assert.equal(updateData.row.version, 2);
  assert.equal(updateData.row.operation_id, 'op-drill-update-2', 'update 同语句写入新 provenance，覆盖旧 NULL');
  assert.equal(updateData.row.operation_action, 'update');
  assert.equal(updateData.row.time_zone, 'Asia/Shanghai', '未传 timeZone 的 update 应保留现有 time_zone=Asia/Shanghai');
  assert.equal(updateData.row.updated_at, '2026-12-17T04:10:00.000Z');
  const updateEffect = updateData.effects.find((e) => e.operation_id === 'op-drill-update-2');
  assert.ok(updateEffect, 'AFTER UPDATE OF operation_id 触发器必须在再升级后的表上真实产生 effect');
  assert.deepEqual(updateEffect, { operation_id: 'op-drill-update-2', entity_id: DRILL.writes.newId, action: 'update', resulting_version: 2, created_at: '2026-12-17T04:10:00.000Z' });
  assert.equal(updateData.row.operation_id, updateEffect.operation_id, 'update 后 schedule 行 provenance 与 effect 成对');
  // 读取最终状态做收尾一致性核对（8 行日程；ledger 仍 1 行；effects 2 行）。
  const finalState = readState(DRILL_PATH, '再升级后第二次写入 + update 触发器验证');
  assert.equal(finalState.rows.tomorrow_schedule_events.length, 8);
  assert.equal(finalState.rows.tomorrow_operation_ledger.length, 1);
  assert.equal(finalState.rows.tomorrow_calendar_operation_effects.length, 2);
  assert.deepEqual(finalState.rows.tomorrow_calendar_operation_effects.map((e) => e.operation_id), ['op-drill-create-2', 'op-drill-update-2']);
  assert.deepEqual(finalState.rows.tomorrow_operation_verifications, []);
  assertIntegrityOk(finalState, '收尾');
  assert.equal(fileSha256(BASELINE_PATH), baseline.hash, '全部演练结束后原始 baseline hash 仍必须不变');
  assert.notEqual(fileSha256(DRILL_PATH), baseline.hash, 'drill 副本应与 baseline 不同（真实写入/迁移只落在副本）');
  t.diagnostic(`[write/re-upgrade+trigger] secondEventId=${newId} ledger=${finalState.rows.tomorrow_operation_ledger.length} row(create2) effects=${finalState.rows.tomorrow_calendar_operation_effects.length} (create+update) scheduleRows=${finalState.rows.tomorrow_schedule_events.length} baselineSha256=${baseline.hash} unchanged=true`);
});

// ============================ 场景 2（可选）：已有 058–060 数据的 060 库 → 061 升级/回退/再升级 ============================

function prepare060Scenario() {
  // 1) B 副本 = baseline 的真实 copyFile（仍只操作副本）。
  fs.mkdirSync(DRILL_B_DIR, { recursive: true });
  assert.equal(fileSha256(BASELINE_PATH), DRILL.baseline.hash, '060 场景开始前 baseline hash 必须不变');
  fs.copyFileSync(BASELINE_PATH, DRILL_B_PATH, fs.constants.COPYFILE_EXCL);
  assert.equal(fileSha256(DRILL_B_PATH), DRILL.baseline.hash, '060 场景副本初始 hash 必须等于 baseline');
  // 2) 只可见 001–060 迁移的历史运行环境（真实 060 时代 App 启动）：ensure 只补 058/059/060，再真实写入。
  prepareHistoricalRoot(B_ROOT, FILES_001_060);
  const child = runChild('060-era ensure + real writes (cwd=B_ROOT, migrations=001–060)', childBuild060State, { cwd: B_ROOT, storeDir: DRILL_B_DIR });
  assertWalClean(DRILL_B_PATH, '060 场景构造后');
  assert.deepEqual(child.versions, FILES_001_060, '060 场景构造后登记应恰为 001–060（无 061）');
  assert.deepEqual(child.integrity, ['ok'], '060 场景构造后 integrity_check 必须 ok');
  assert.deepEqual(child.foreignKeys, [], '060 场景构造后 foreign_key_check 必须无违规');
  // 真实写入断言。
  assert.equal(child.begunCreate.ok, true, '060 场景 beginOperation(create) 必须成功');
  assert.equal(child.doneCreate.ok, true, '060 场景 completeOperation(create) 必须成功');
  assert.equal(child.begunUpdate.ok, true);
  assert.equal(child.doneUpdate.ok, true);
  assert.equal(child.begunUnknown.ok, true);
  assert.equal(child.doneUnknown.ok, true);
  assert.equal(child.doneUnknown.record.status, 'unknown');
  assert.equal(child.verified.ok, true, '060 场景 saveOperationVerification 必须成功');
  assert.equal(child.verified.record.verdict, 'confirmed_committed');
  assert.equal(child.createdEv.title, '060 库已有日程');
  assert.equal(child.legacyEv.id, child.updatedEv.event && child.updatedEv.event.id, 'update 应作用于同一条 legacy 行');
  assert.equal(child.updatedEv.ok, true, '060 场景 updateScheduleEvent 必须成功');
  assert.equal(child.updatedEv.version, 2, '060 场景 update 后 version 应为 2');
  assert.equal(child.updatedEv.event.title, '060 库更新后日程');

  // 3) 父进程 raw 快照：确认这是 060 库且已有真实 ledger/effects/verifications/触发器数据。
  const b = readState(DRILL_B_PATH, '060 场景构造后');
  assert.deepEqual(b.rows.schema_migrations.map((r) => r.version), FILES_001_060, '060 库登记应恰为 001–060');
  assert.deepEqual(b.schema.tables.find((x) => x.name === 'tomorrow_schedule_events').columns.map((c) => c.name),
    [...DRILL.baseline.scheduleColumns, 'version', 'operation_id', 'operation_action'], '060 库日程列 = 20 历史列 + version + operation_id + operation_action（尚无 time_zone）');
  assert.deepEqual(b.schema.triggers.map((x) => x.name), [...BASELINE_TRIGGERS, ...EXPECTED_UPGRADE_NEW_TRIGGERS].sort(), '060 库应有 060 两个触发器');
  assert.deepEqual(b.tableNames, [...DRILL.baseline.tableNames, ...EXPECTED_UPGRADE_NEW_TABLES].sort(), '060 库应已有三张新表');
  assert.deepEqual(b.rows.tomorrow_operation_ledger.map((r) => [r.id, r.status]), [['op-b-existing-1', 'succeeded'], ['op-b-unknown-1', 'unknown'], ['op-b-update-1', 'succeeded']], '060 库应有 3 条真实 ledger 行');
  assert.deepEqual(b.rows.tomorrow_calendar_operation_effects.map((e) => [e.operation_id, e.entity_id, e.action, e.resulting_version, e.created_at]), [
    ['op-b-existing-1', child.createdEv.id, 'create', 1, '2026-12-16T01:00:00.000Z'],
    ['op-b-update-1', child.updatedEv.event.id, 'update', 2, '2026-12-16T02:30:00.000Z'],
  ], '060 库应有 create/update 两个真实 effect（INSERT 与 AFTER UPDATE OF operation_id 触发器/写路径都生效）');
  assert.equal(b.rows.tomorrow_operation_verifications.length, 1);
  assert.equal(b.rows.tomorrow_operation_verifications[0].operation_id, 'op-b-unknown-1');
  assert.equal(b.rows.tomorrow_operation_verifications[0].verdict, 'confirmed_committed');
  // 060 库日程行：6 历史 + 2 条真实写入（created 新增 + legacy 原地更新为 updated）。
  assert.equal(b.rows.tomorrow_schedule_events.length, 8, '060 库日程应 8 行（6 历史 + created 新增 + legacy 原地更新）');
  const bById = new Map(b.rows.tomorrow_schedule_events.map((r) => [r.id, r]));
  const bCreated = bById.get(child.createdEv.id);
  const bUpdated = bById.get(child.updatedEv.event.id);
  assert.ok(bCreated && bUpdated);
  assert.equal(bCreated.title, '060 库已有日程');
  assert.equal(bCreated.version, 1);
  assert.equal(bCreated.operation_id, 'op-b-existing-1');
  assert.equal(bCreated.operation_action, 'create');
  assert.equal(bCreated.time_zone, undefined, '060 库尚无 time_zone 列');
  assert.equal(bUpdated.title, '060 库更新后日程');
  assert.equal(bUpdated.version, 2);
  assert.equal(bUpdated.operation_id, 'op-b-update-1');
  assert.equal(bUpdated.operation_action, 'update');
  assert.equal(bUpdated.start_at, '2026-12-25T02:00:00.000Z');
  assert.equal(bUpdated.updated_at, '2026-12-16T02:30:00.000Z');
  // 历史 6 行在 060 库仍完整（version 默认 1，provenance NULL），其他 baseline 表逐项同 baseline。
  assertHistoricalScheduleRows(b, '060 库构造后', { version: 1, operation_id: null, operation_action: null });
  assertNonTargetTablesMatchBaseline(b.rows, '060 库构造后');
  assertIntegrityOk(b, '060 库构造后');
  DRILL.b = { ...b, ids: child.ids, createdEvId: child.createdEv.id, updatedEvId: child.updatedEv.event.id };
  return child;
}

test('可选场景 ⑪（060 库）：已有 058–060 真实数据的库（非从 057 现升的 061）→ ensure 仅补 061；原有 ledger/effects/verification/触发器/日程全部保留', (t) => {
  const baseline = DRILL.baseline;
  assert.ok(baseline, '基线步骤必须先成功');
  prepare060Scenario();
  const b = DRILL.b;
  const child = runChild('060→061 ensure (cwd=ROOT, fresh process)', childEnsureUpgrade, { cwd: ROOT, storeDir: DRILL_B_DIR });
  assertWalClean(DRILL_B_PATH, '060 库升级 061 后');
  // 子进程事实：只新增 061；原有 ledger/effects/verif 行数保留。
  assert.deepEqual(child.versions, ALL_FILES, '060 库升级后登记应恰为 001–061');
  assert.equal(child.versions.length, 61, '060 库升级后登记总数应为 61');
  assert.deepEqual(child.integrity, ['ok'], '060 库升级 061 后 integrity_check 必须 ok');
  assert.deepEqual(child.foreignKeys, [], '060 库升级 061 后 foreign_key_check 必须无违规');
  assert.equal(child.ledgerCount, 3, '061 升级后 3 条 ledger 行必须保留');
  assert.equal(child.effectCount, 2, '061 升级后 2 条 effect 行必须保留');
  assert.equal(child.verificationCount, 1, '061 升级后 1 条 verification 行必须保留');
  assert.equal(child.scheduleCount, 8, '061 升级后日程应仍 8 行');
  assert.deepEqual(child.triggerNames, [...BASELINE_TRIGGERS, ...EXPECTED_UPGRADE_NEW_TRIGGERS].sort(), '060 触发器在 061 升级后必须保留');

  const after = readState(DRILL_B_PATH, '060 库升级 061 后');
  // 1) 结构：仅新增 schedule.time_zone 一列（060 的全部对象/数据不动）。
  assert.deepEqual(schemaDiff(b.schema, after.schema), {
    addedTables: [], removedTables: [],
    changedTables: [{ name: 'tomorrow_schedule_events', added: [EXPECTED_SCHEDULE_NEW_COLUMNS[3]], removed: [], modified: [], orderChanged: false, foreignKeysChanged: false }],
    addedIndexes: [], removedIndexes: [], changedIndexes: [],
    addedTriggers: [], removedTriggers: [], changedTriggers: [],
  }, '060 → 061 的结构变化必须只是新增 time_zone 列（默认 Asia/Shanghai）');
  assertScheduleColumns(after, '060 库升级 061 后', ['version', 'operation_id', 'operation_action', 'time_zone']);
  assert.deepEqual(after.tableNames, b.tableNames, '060 库升级 061 后表集合不应增减');
  assert.deepEqual(after.schema.triggers, b.schema.triggers, '061 升级不应修改任何触发器');
  assert.deepEqual(after.schema.indexes, b.schema.indexes, '061 升级不应修改任何索引');
  // 2) 登记：仅追加 061；001–060 行（含 applied_at）与 060 库逐项一致。
  assert.equal(after.rows.schema_migrations.length, 61);
  assert.deepEqual(after.rows.schema_migrations.slice(0, 60), b.rows.schema_migrations, '060 库已有 001–060 登记行（含 applied_at）必须原样保留');
  const row061 = after.rows.schema_migrations[60];
  assert.equal(row061.version, '061_schedule_event_timezone.sql');
  assert.ok(Number.isFinite(Date.parse(row061.applied_at)), '061 applied_at 必须为合法时间');
  // 3) 数据：原有 ledger/effects/verification 行逐项保留（与 061 升级前 deepEqual）。
  assert.deepEqual(after.rows.tomorrow_operation_ledger, b.rows.tomorrow_operation_ledger, '061 升级不得改动原有 ledger 行');
  assert.deepEqual(after.rows.tomorrow_calendar_operation_effects, b.rows.tomorrow_calendar_operation_effects, '061 升级不得改动原有 effects 行');
  assert.deepEqual(after.rows.tomorrow_operation_verifications, b.rows.tomorrow_operation_verifications, '061 升级不得改动原有 verification 行');
  // 4) 日程：历史 6 行旧列不变 + 新列默认；3 条 060 写入行旧列/version/provenance 逐项保留 + time_zone 默认；新表数据保留。
  const byId = assertHistoricalScheduleRows(after, '060 库升级 061 后', { version: 1, time_zone: 'Asia/Shanghai', operation_id: null, operation_action: null });
  assert.equal(byId.size, 8);
  for (const id of [DRILL.b.createdEvId, DRILL.b.updatedEvId]) {
    const beforeRow = b.rows.tomorrow_schedule_events.find((r) => r.id === id);
    const afterRow = byId.get(id);
    assert.ok(afterRow, `060 库日程 ${id} 在 061 升级后丢失`);
    for (const column of [...DRILL.baseline.scheduleColumns, 'version', 'operation_id', 'operation_action']) {
      assert.deepEqual(afterRow[column], beforeRow[column], `060 库日程 ${id} 的 ${column} 必须原样保留`);
    }
    assert.equal(afterRow.time_zone, 'Asia/Shanghai', `060 库日程 ${id} 在 061 升级后 time_zone 应取默认 Asia/Shanghai`);
  }
  assertNonTargetTablesMatchBaseline(after.rows, '060 库升级 061 后');
  assertIntegrityOk(after, '060 库升级 061 后');
  assert.equal(fileSha256(BASELINE_PATH), baseline.hash, '060 场景升级后原始 baseline hash 必须不变');
  DRILL.b.after061 = after;
  t.diagnostic(`[060→061] migrations 60→61 only; schemaDiff=+time_zone only; preserved ledger=${after.rows.tomorrow_operation_ledger.length} effects=${after.rows.tomorrow_calendar_operation_effects.length} verifications=${after.rows.tomorrow_operation_verifications.length} schedule=${after.rows.tomorrow_schedule_events.length} triggers=${after.schema.triggers.length}`);
});

test('可选场景 ⑫（060 库）：down 061 只回退 061（原有 058/059/060 数据/触发器/账本/effects/核实原样保留）→ 再 ensure 重建 061，数据仍保留', (t) => {
  const baseline = DRILL.baseline;
  const b = DRILL.b;
  assert.ok(b && b.after061, '060 库 061 升级步骤必须先成功');
  // ---- down 061（真实 down 脚本；新连接）----
  withRawDb(DRILL_B_PATH, '060 库 down 061', (db) => {
    db.exec(readSqlFile(path.join(DOWN_DIR, '061_schedule_event_timezone.down.sql')));
  });
  const down = readState(DRILL_B_PATH, '060 库 down 061 后');
  // 1) 结构必须完全回到 061 升级前（normalized + 原始 SQL 均一致）；060 的列/表/索引/触发器原样。
  assert.deepEqual(down.schema, b.schema, '060 库 down 061 后 normalized schema 必须与 061 升级前完全一致');
  assert.deepEqual(down.rawSchema, b.rawSchema, '060 库 down 061 后 sqlite_master 原始 SQL 必须与 061 升级前一致');
  assert.deepEqual(down.tableNames, b.tableNames);
  assert.deepEqual(down.schema.triggers.map((x) => x.name), [...BASELINE_TRIGGERS, ...EXPECTED_UPGRADE_NEW_TRIGGERS].sort(), 'down 061 后 060 两个触发器必须原样保留');
  assertScheduleColumns(down, '060 库 down 061 后', ['version', 'operation_id', 'operation_action']);
  // 2) 登记：回到 001–060（60 行），001–060 行逐项与 060 原库一致。
  assert.deepEqual(down.rows.schema_migrations, b.rows.schema_migrations, '060 库 down 061 后登记必须回到 060 库原样（001–060，含 applied_at）');
  assert.equal(down.rows.schema_migrations.some((r) => r.version === '061_schedule_event_timezone.sql'), false, '061 登记必须清除');
  // 3) 数据：原有 ledger/effects/verifications 逐项保留（061 down 不触碰 058/060 数据）。
  assert.deepEqual(down.rows.tomorrow_operation_ledger, b.rows.tomorrow_operation_ledger, 'down 061 必须保留 3 条 ledger 行');
  assert.deepEqual(down.rows.tomorrow_calendar_operation_effects, b.rows.tomorrow_calendar_operation_effects, 'down 061 必须保留 2 条 effects 行');
  assert.deepEqual(down.rows.tomorrow_operation_verifications, b.rows.tomorrow_operation_verifications, 'down 061 必须保留 1 条 verification 行');
  // 4) 日程：8 行逐项回到 060 库原样（6 历史 + created 新增 + legacy 原地更新，全部旧列/version/provenance 不变）。
  assert.equal(down.rows.tomorrow_schedule_events.length, 8);
  assert.deepEqual(down.rows.tomorrow_schedule_events, b.rows.tomorrow_schedule_events, 'down 061 后日程必须逐项回到 060 库原样（含 created/updated 行与 legacy 行）');
  assertHistoricalScheduleRows(down, '060 库 down 061 后', { version: 1, operation_id: null, operation_action: null });
  assertNonTargetTablesMatchBaseline(down.rows, '060 库 down 061 后');
  assertIntegrityOk(down, '060 库 down 061 后');
  assert.equal(fileSha256(BASELINE_PATH), baseline.hash, '060 场景 down 061 后原始 baseline hash 必须不变');

  // ---- 再 ensure：只重建 061；058/059/060 原数据/触发器/账本/effects/核实仍保留 ----
  const child = runChild('060 库 re-upgrade ensure (cwd=ROOT, fresh process)', childEnsureUpgrade, { cwd: ROOT, storeDir: DRILL_B_DIR });
  assertWalClean(DRILL_B_PATH, '060 库再升级 061 后');
  assert.deepEqual(child.versions, ALL_FILES, '060 库再升级后登记应恰为 001–061');
  assert.equal(child.integrity.length, 1);
  assert.deepEqual(child.integrity, ['ok']);
  assert.deepEqual(child.foreignKeys, []);
  assert.equal(child.ledgerCount, 3, '060 库再升级后 3 条 ledger 行必须仍保留（不是从 057 全回退，不应被删）');
  assert.equal(child.effectCount, 2, '060 库再升级后 2 条 effect 行必须仍保留');
  assert.equal(child.verificationCount, 1, '060 库再升级后 1 条 verification 行必须仍保留');
  assert.equal(child.scheduleCount, 8, '060 库再升级后日程应仍 8 行');
  assert.deepEqual(child.triggerNames, [...BASELINE_TRIGGERS, ...EXPECTED_UPGRADE_NEW_TRIGGERS].sort(), '060 库再升级后触发器应仍为 baseline + 2');

  const again = readState(DRILL_B_PATH, '060 库再升级 061 后');
  // 结构：与首次 061 升级后完全一致（新增 time_zone 默认列，060 对象未重建/未改动）。
  assert.deepEqual(again.schema, b.after061.schema, '060 库再升级后 normalized schema 必须与首次 061 升级后完全一致');
  assert.deepEqual(again.tableNames, b.after061.tableNames);
  assert.deepEqual(again.schema.triggers.map((x) => x.name), [...BASELINE_TRIGGERS, ...EXPECTED_UPGRADE_NEW_TRIGGERS].sort());
  assertScheduleColumns(again, '060 库再升级 061 后', ['version', 'operation_id', 'operation_action', 'time_zone']);
  // 登记：61 行；001–060 与 060 库逐项一致；061 恰一次且时间合法。
  assert.equal(again.rows.schema_migrations.length, 61);
  assert.deepEqual(again.rows.schema_migrations.slice(0, 60), b.rows.schema_migrations, '060 库再升级后 001–060 登记行（含 applied_at）必须原样保留');
  assert.equal(again.rows.schema_migrations[60].version, '061_schedule_event_timezone.sql');
  assert.ok(Number.isFinite(Date.parse(again.rows.schema_migrations[60].applied_at)));
  // 数据：原有 ledger/effects/verification 行逐项仍在；日程 8 行逐项保留 + time_zone 默认。
  assert.deepEqual(again.rows.tomorrow_operation_ledger, b.rows.tomorrow_operation_ledger, '060 库再升级后 3 条 ledger 行必须逐项保留');
  assert.deepEqual(again.rows.tomorrow_calendar_operation_effects, b.rows.tomorrow_calendar_operation_effects, '060 库再升级后 2 条 effects 行必须逐项保留');
  assert.deepEqual(again.rows.tomorrow_operation_verifications, b.rows.tomorrow_operation_verifications, '060 库再升级后 verification 必须逐项保留');
  const byId = assertHistoricalScheduleRows(again, '060 库再升级 061 后', { version: 1, time_zone: 'Asia/Shanghai', operation_id: null, operation_action: null });
  for (const id of [DRILL.b.createdEvId, DRILL.b.updatedEvId]) {
    const beforeRow = b.rows.tomorrow_schedule_events.find((r) => r.id === id);
    const afterRow = byId.get(id);
    assert.ok(afterRow, `060 库日程 ${id} 在再升级后丢失`);
    for (const column of [...DRILL.baseline.scheduleColumns, 'version', 'operation_id', 'operation_action']) {
      assert.deepEqual(afterRow[column], beforeRow[column], `060 库再升级后日程 ${id} 的 ${column} 必须保持 060 原值`);
    }
    assert.equal(afterRow.time_zone, 'Asia/Shanghai', `060 库再升级后日程 ${id} 的 time_zone 应回默认 Asia/Shanghai`);
  }
  assertNonTargetTablesMatchBaseline(again.rows, '060 库再升级 061 后');
  assertIntegrityOk(again, '060 库再升级 061 后');
  assert.equal(fileSha256(BASELINE_PATH), baseline.hash, '060 场景全部结束后原始 baseline hash 仍必须不变');
  t.diagnostic(`[060 down/up] schemaEquals060=true preserved ledger=${again.rows.tomorrow_operation_ledger.length} effects=${again.rows.tomorrow_calendar_operation_effects.length} verifications=${again.rows.tomorrow_operation_verifications.length} schedule=${again.rows.tomorrow_schedule_events.length} rawSqlEquals060Before=${JSON.stringify(down.rawSchema) === JSON.stringify(b.rawSchema)}`);
});

// 清理：只删本次 mkdtemp 临时目录（全部副本、历史运行根目录、fixture 副本都在其内）；不触碰仓库 data/ 或真实数据。
test.after(() => {
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* 清理失败不影响已完成的断言；临时目录位于 os.tmpdir() */ }
});
