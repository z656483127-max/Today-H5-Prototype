import {emptyManagement,managementSnapshot,validateManagement,commitManagement,managementPartition,validManageId} from './managementPreferences.js';
import { normalizeBundleRow, normalizeThresholdRow, mapBundleRow, mapThresholdRow, clampLoopLimit, loopActorKey } from './loopArtifacts.js';
// EVIDENCE: A —— 表结构与实测一致；node:sqlite 已在 Next 服务端实测可用
// 说明：同步 API（DatabaseSync），挂 globalThis 单例；WAL + busy_timeout 处理并发。
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { randomUUID } from 'node:crypto';
import { backfillSources, ingestEvents } from '../pipeline/collect.js';

const DATA_DIR = process.env.STORE_DATA_DIR || path.join(process.cwd(), 'data');
const DB_PATH = path.join(DATA_DIR, 'app.sqlite');
const MIGRATIONS_DIR = path.join(process.cwd(), 'server', 'data', 'migrations');
const FIXTURES = path.join(process.cwd(), 'server', 'fixtures');

// 同步获取内置模块（Node 22.3+ process.getBuiltinModule），避免 top-level await 与打包问题
let DatabaseSync = null;
try { DatabaseSync = process.getBuiltinModule('node:sqlite').DatabaseSync; } catch { DatabaseSync = null; }

export function sqliteAvailable() { return !!DatabaseSync; }

// task-98：多进程冷启动争锁；task-103：ensure 全阶段共享单调时钟总预算。
// · busy_timeout 必须在任何会取写锁的 PRAGMA / DDL 之前设置（WAL 切换本身需要排他锁）；
// · busy handler 并非对每种锁竞争都会等待（如 WAL 模式切换、锁升级），因此对幂等的
//   PRAGMA / 事务入口再做有界重试；
// · 每次 ensure/启动只创建一个 budget（默认 15s，单调时钟 performance.now()，不依赖可回拨的 Date.now）：
//   connect/ensureWalMode → migrate → 列补齐 → seed → backfill/ingest 全部共享同一 deadline，
//   各阶段不再各自重置 15s；budget 耗尽时抛明确 budget 错误（带 busy 语义/最后 busy cause）。
//   直接把 migrate / seedIfEmpty 等导出 API 单独调用时各自默认新 budget（保持行为）。
// · 预算边界（如实说明，P2-4）：单次 attempt 的 busy_timeout=3000 可能越过 deadline（允许一次等待超时）；
//   默认 15000ms 下，外部持续持锁且只走到一个阻塞写阶段时，最坏仍约 budget + 一次 busy_timeout ≈ 16.8s，
//   并非硬性 ≤15s。共享预算解决的是：多阶段不再各自重置 15s 累加；到期后不再开启新阶段（事务在 COMMIT 前回滚）；
//   已提交成功不再被事后误报失败。
const SQLITE_BUSY_TIMEOUT_MS = 3000;
const BUSY_RETRY_MAX_ATTEMPTS = 100;
const BUSY_RETRY_BASE_DELAY_MS = 25;
const BUSY_RETRY_MAX_DELAY_MS = 250;
const STARTUP_BUDGET_MS = 15000;

function isBusyError(error) {
  if (!error) return false;
  const code = Number(error.errcode ?? error.errno ?? NaN);
  if (code === 5 || code === 6) return true; // SQLITE_BUSY / SQLITE_LOCKED
  return /SQLITE_BUSY|SQLITE_LOCKED|database is locked|database table is locked/i.test(String(error.message || error));
}

function sleepSync(ms) {
  try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch { /* ignore */ }
}

// 一次 ensure/启动共享的单调时钟预算。可选 limitMs 仅用于服务端/测试注入较短预算；
// 未传/非法一律回落默认 15000ms，不降低生产值。
function createBudget(limitMs) {
  const budgetMs = Number.isFinite(limitMs) && limitMs > 0 ? limitMs : STARTUP_BUDGET_MS;
  const deadline = performance.now() + budgetMs;
  return { budgetMs, deadline, lastBusyError: null, expired: () => performance.now() >= deadline };
}

function resolveBudget(budget) {
  return budget && typeof budget.expired === 'function' ? budget : createBudget();
}

// budget 耗尽：始终返回明确 budget 错误，并保留 busy 语义以便 operationLedger.isBusyError 归为 storage_busy：
// code=SQLITE_STARTUP_BUDGET_EXCEEDED、errcode=errno=5、message 含 database is locked（有 last/current busy 时作为 cause/文本）。
function budgetFailure(budget, error) {
  const ms = budget && Number.isFinite(budget.budgetMs) ? budget.budgetMs : STARTUP_BUDGET_MS;
  const cause = error || (budget && budget.lastBusyError) || null;
  const suffix = cause && cause.message ? '; last error: ' + cause.message : '; database is locked';
  const failure = new Error('sqlite startup budget exceeded (' + ms + 'ms)' + suffix);
  failure.code = 'SQLITE_STARTUP_BUDGET_EXCEEDED';
  failure.errcode = 5;
  failure.errno = 5;
  if (cause) failure.cause = cause;
  return failure;
}

// 有界 busy 重试：仅用于可安全重放的幂等操作（exec 单语句 / 整个 IMMEDIATE 事务 / 幂等 step）。
// budget 可选：传入则共享 deadline；未传则本次调用默认新 budget。attempt 前检查 deadline（事务另在 COMMIT 前检查）；
// 普通成功返回后不再事后抛预算失败（P1）；非 busy 错误原样抛出，绝不重试/吞掉。
function retryBusy(work, budget) {
  const b = resolveBudget(budget);
  let lastError = null;
  for (let attempt = 1; ; attempt += 1) {
    if (b.expired()) throw budgetFailure(b, lastError);
    let value;
    try { value = work(); } catch (error) {
      // 事务内 COMMIT 前检查抛出的预算错：原样传播，不当作 busy 重试/不吞 code/cause。
      if (error && error.code === 'SQLITE_STARTUP_BUDGET_EXCEEDED') throw error;
      if (!isBusyError(error)) throw error;
      lastError = error;
      b.lastBusyError = error;
      if (attempt >= BUSY_RETRY_MAX_ATTEMPTS) throw error;
      if (b.expired()) throw budgetFailure(b, error);
      sleepSync(Math.min(BUSY_RETRY_BASE_DELAY_MS * attempt, BUSY_RETRY_MAX_DELAY_MS));
      continue;
    }
    // P1：普通成功返回后不再事后抛预算失败（已提交/已完成的成功不得报错；后续阶段入口会做预算检查）。
    return value;
  }
}

function execWithBusyRetry(db, sql, budget) { return retryBusy(() => db.exec(sql), budget); }

// BEGIN IMMEDIATE 写事务：取得写锁后 work 内读到的即最新已提交状态（用于 re-check）；
// 异常回滚；busy 时回滚整个事务并有界重试（work 只做 DB 读写/纯计算，重试安全）。
function withImmediateTx(db, work, budget) {
  const b = resolveBudget(budget);
  return retryBusy(() => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const value = work();
      // P1：预算检查必须在 COMMIT 前；已过期则回滚整个事务并抛预算错（迁移/seed 不得落盘）。
      // COMMIT 一旦成功即返回成功，绝不在提交后误报失败。
      if (b.expired()) throw budgetFailure(b, null);
      db.exec('COMMIT');
      return value;
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch { /* 回滚失败不掩盖原始错误 */ }
      throw error;
    }
  }, b);
}

// WAL 切换：拿到锁后确认 journal_mode 确为 wal；busy 或未切成功时有界重试；与 connect/migrate 共享 budget。
function ensureWalMode(db, budget) {
  const b = resolveBudget(budget);
  let lastError = null;
  for (let attempt = 1; ; attempt += 1) {
    if (b.expired()) throw budgetFailure(b, lastError);
    let mode = '';
    try {
      db.exec('PRAGMA journal_mode = WAL');
      mode = String(db.prepare('PRAGMA journal_mode').get()?.journal_mode || '').toLowerCase();
    } catch (error) {
      if (error && error.code === 'SQLITE_STARTUP_BUDGET_EXCEEDED') throw error;
      if (!isBusyError(error)) throw error;
      lastError = error;
      b.lastBusyError = error;
      if (attempt >= BUSY_RETRY_MAX_ATTEMPTS) throw error;
      if (b.expired()) throw budgetFailure(b, error);
      sleepSync(Math.min(BUSY_RETRY_BASE_DELAY_MS * attempt, BUSY_RETRY_MAX_DELAY_MS));
      continue;
    }
    // P1：WAL 已切成功就返回成功（不在成功后抛预算）；预算耗尽时由下一个阶段入口 fail-closed。
    if (mode === 'wal') return;
    lastError = new Error('journal_mode not wal: ' + mode);
    if (attempt >= BUSY_RETRY_MAX_ATTEMPTS) throw lastError;
    if (b.expired()) throw lastError; // 非 busy 错误原样保留，不改写成 budget/busy
    sleepSync(Math.min(BUSY_RETRY_BASE_DELAY_MS * attempt, BUSY_RETRY_MAX_DELAY_MS));
  }
}

function connect(budget) {
  if (globalThis.__todaySqlite) return globalThis.__todaySqlite;
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const db = new DatabaseSync(DB_PATH);
  try {
    // busy_timeout 必须最先设置：并发冷启动时 WAL 切换争锁，旧顺序会直接抛 database is locked。
    db.exec('PRAGMA busy_timeout = ' + SQLITE_BUSY_TIMEOUT_MS);
    ensureWalMode(db, budget);
    db.exec('PRAGMA synchronous = NORMAL'); // K4：WAL 下 NORMAL——崩溃安全由 WAL 保证，写事务不再逐次 fsync
    db.exec('PRAGMA foreign_keys = ON');
  } catch (error) {
    try { db.close(); } catch { /* ignore */ }
    throw error;
  }
  globalThis.__todaySqlite = db;
  return db;
}

export function migrate(db, budget) {
  // 共享 budget：未传（外部直接调用导出 migrate）时默认新 budget；ensure 传入贯穿全阶段的同一个 budget。
  const b = resolveBudget(budget);
  // 建表本身取写锁：busy_timeout 已先行设置，这里再用有界重试兜底。
  execWithBusyRetry(db, 'CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL)', b);
  const files = fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
  for (const f of files) {
    const appliedNow = () => !!db.prepare('SELECT 1 AS ok FROM schema_migrations WHERE version = ?').get(f);
    // 快路径：已应用则跳过（避免已迁移库每次 ensure 都逐条去抢写锁）。
    if (retryBusy(appliedNow, b)) continue;
    const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, f), 'utf8');
    try {
      // 并发安全：BEGIN IMMEDIATE 先取写锁，再在事务内重新检查 applied；其他进程已应用同一迁移
      // 则直接跳过（不再重复执行 SQL，避免 duplicate column / UNIQUE 半状态错误）。
      withImmediateTx(db, () => {
        if (appliedNow()) return;
        db.exec(sql);
        db.prepare('INSERT INTO schema_migrations(version, applied_at) VALUES (?, ?)').run(f, new Date().toISOString());
      }, b);
    } catch (e) {
      // P1：预算错误不吞、不改包成 migration failed；保留 code/errcode/cause，交上游按 busy 识别。
      if (e && e.code === 'SQLITE_STARTUP_BUDGET_EXCEEDED') throw e;
      throw new Error('migration failed: ' + f + ' :: ' + e.message);
    }
  }
}

function readFixture(name) {
  try { return JSON.parse(fs.readFileSync(path.join(FIXTURES, name), 'utf8')); } catch { return null; }
}

// 接缝③+①：任务内容权威版本列。migrations 不在本批写域，故在 ensure 里幂等补列：
// version=内容权威版本（create 默认 1；name/description 变化、result/checkpoint 内容写入时 +1），
// updated_at=最近一次修改时间（只作元数据，不参与版本语义；读取/心跳不触碰）。
function ensureTaskVersionColumns(db, budget) {
  // 快路径只读：已补齐则直接返回，不把已初始化库的首次 ensure 变成写路径。
  const present = () => new Set(db.prepare("SELECT name FROM pragma_table_info('tasks')").all().map((r) => r.name));
  const cols = present();
  if (cols.has('version') && cols.has('updated_at')) return;
  // 检查与 ALTER 在同一 BEGIN IMMEDIATE 事务内（事务内 re-check）：并发首次 ensure 不会两边同时 ADD COLUMN（duplicate column）。
  withImmediateTx(db, () => {
    const latest = present();
    if (!latest.has('version')) db.exec('ALTER TABLE tasks ADD COLUMN version INTEGER NOT NULL DEFAULT 1');
    if (!latest.has('updated_at')) db.exec('ALTER TABLE tasks ADD COLUMN updated_at TEXT');
  }, budget);
}

// P0-2：initiator 审计列。migrations 不在本批写域，故同样在 ensure 里幂等补列：
// tasks.source_kind / receipts.source_kind = 任务发起方（routine/manual/chat/deployment）。
// tasks 在 create 时写入（routine 路径已写 'routine'；manual/chat/deployment 由各自写路径接入）；
// receipts 在 create 时优先取显式 sourceKind，缺省从所属任务行派生（保证审计链不断）。
const TASK_SOURCE_KINDS = ['routine', 'manual', 'chat', 'deployment'];

// 8 状态机封口：任务执行轴 5 态（taskDisposition.js 同口径）合法流转白名单。
// 认领 queued/running(租约过期) → running；完成 running → succeeded/failed/queued(可重试回落)/needs_reconciliation(结果未知对账)；
// failed → queued 仅限显式重试（runs.claimDraft 复用原任务）；succeeded → failed 仅限事后认定失败（frozen 口径 batch3-brake 夹具）；
// needs_reconciliation 为终态不可动（F4：未知结果不自动重试）。
// 5 态常量与流转矩阵从零副作用模块引入（避免 json.js import 本文件时触发顶层建库）。
import { TASK_EXECUTION_STATUSES, TASK_STATUS_TRANSITIONS, TASK_DISPOSITIONS, legalTaskStatusTransition, normalizeDuePrecision } from './taskStatus.js';
export { TASK_EXECUTION_STATUSES, TASK_STATUS_TRANSITIONS, legalTaskStatusTransition };

// 10 积压水位：每 owner 未终态积压（queued+running）计数上限。显式拒绝（409 + 原因），绝不静默截断。
// 开关：create 的 maxQueued 参数优先；否则读 env TASK_QUEUE_CAP（正整数）；两者皆无 → 不设闸（向后兼容）。
function backlogCapOf(maxQueued) {
  if (Number.isInteger(maxQueued) && maxQueued >= 1) return maxQueued;
  const envCap = Number(process.env.TASK_QUEUE_CAP);
  return Number.isInteger(envCap) && envCap >= 1 ? envCap : null;
}
function backlogCounts(db, ownerId) {
  const rows = db.prepare("SELECT status, COUNT(*) AS c FROM tasks WHERE owner_id IS ? AND status IN ('queued','running') GROUP BY status").all(ownerId);
  let queued = 0, running = 0;
  for (const r of rows) { if (r.status === 'queued') queued = r.c; else if (r.status === 'running') running = r.c; }
  return { queued, running, backlog: queued + running };
}
function ensureTaskSourceKindColumns(db, budget) {
  // 快路径只读：三列都已在则直接返回；缺列才进入 BEGIN IMMEDIATE 并事务内 re-check。
  const taskColNames = () => new Set(db.prepare("SELECT name FROM pragma_table_info('tasks')").all().map((r) => r.name));
  const rcptColNames = () => new Set(db.prepare("SELECT name FROM pragma_table_info('receipts')").all().map((r) => r.name));
  const existingTaskCols = taskColNames();
  if (existingTaskCols.has('source_kind') && existingTaskCols.has('due_precision') && rcptColNames().has('source_kind')) return;
  withImmediateTx(db, () => {
    const taskCols = taskColNames();
    if (!taskCols.has('source_kind')) db.exec('ALTER TABLE tasks ADD COLUMN source_kind TEXT');
    // 任务到期时间精度列（精度轴见 taskStatus.TASK_DUE_PRECISIONS）：与 due_at 同写同读；
    // 只在建任务/改期时写入（用户改期=准时到分），旧行缺失即 NULL（读端不猜精度）。
    if (!taskCols.has('due_precision')) db.exec('ALTER TABLE tasks ADD COLUMN due_precision TEXT');
    const rcptCols = rcptColNames();
    if (!rcptCols.has('source_kind')) db.exec('ALTER TABLE receipts ADD COLUMN source_kind TEXT');
  }, budget);
}

export function seedIfEmpty(db, budget) {
  // 未传 budget（外部单独调用导出 seedIfEmpty）时默认新 budget；ensure 传入全阶段共享 budget。
  const b = resolveBudget(budget);
  // 快路径只读：已 seed 的库直接返回（保持原有“非空不 BEGIN”的语义）。
  if (retryBusy(() => db.prepare('SELECT COUNT(*) AS c FROM batches').get().c > 0, b)) return;
  // 计数检查与 seed 写入在同一 BEGIN IMMEDIATE 事务内（事务内 re-check）：并发首次启动只有一个进程真正 seed，
  // 其余进程拿到写锁后看到 batches 非空直接跳过，不重复写入。
  withImmediateTx(db, () => {
    const n = db.prepare('SELECT COUNT(*) AS c FROM batches').get().c;
    if (n > 0) return;
    const batches = readFixture('batches.json');
    const insB = db.prepare('INSERT OR REPLACE INTO batches(id,kind,pushed_at,is_read,is_debug,debug_run_id,show_in_feed,title) VALUES (?,?,?,?,?,?,?,?)');
    const insW = db.prepare('INSERT OR REPLACE INTO widgets(id,batch_id,ord,source,manifest_json,bundle_hash,bundle_bytes) VALUES (?,?,?,?,?,?,?)');
    for (const b of batches?.batches || []) {
      insB.run(b.id, b.kind, b.pushedAt, b.isRead ? 1 : 0, b.isDebug ? 1 : 0, b.debugRunId || null, b.showInFeed ? 1 : 0, b.title || null);
      (b.widgets || []).forEach((w, i) => insW.run(w.id, b.id, w.order ?? i, 'history', JSON.stringify(w.manifest || {}), w.bundle?.hash || null, w.bundle?.bytes || 0));
    }
    const briefs = readFixture('briefs.json');
    const insBr = db.prepare('INSERT OR REPLACE INTO briefs(id,kind,template_id,version,enabled,disabled_reason,disabled_at,schedule_json,capabilities_json,name,header_image_json,content_preference_edit_entry_json) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)');
    for (const br of briefs?.data?.items || briefs?.data?.briefs || []) {
      insBr.run(br.id, br.kind, br.templateId, br.version, br.enabled ? 1 : 0, br.disabledReason || null, br.disabledAt || null,
        JSON.stringify(br.schedule || {}), JSON.stringify(br.capabilities || {}), br.name,
        JSON.stringify(br.headerImage || {}), JSON.stringify(br.contentPreferenceEditEntry || {}));
    }
    const prefs = readFixture('preferences.json');
    const insP = db.prepare('INSERT OR REPLACE INTO brief_preferences(brief_id,text,version_hash,is_default,description) VALUES (?,?,?,?,?)');
    for (const [bid, p] of Object.entries(prefs?.data || {})) {
      if (!p || typeof p !== 'object' || !('text' in p || 'version' in p)) continue;
      insP.run(bid, p.text || '', p.version || null, p.isDefault ? 1 : 0, p.description || '');
    }
    const flags = readFixture('feature-flags.json');
    const insF = db.prepare('INSERT OR REPLACE INTO feature_flags(key,value,value_type,source,default_value) VALUES (?,?,?,?,?)');
    for (const f of flags?.data?.items || []) {
      insF.run(f.key, JSON.stringify(f.value), f.valueType, f.source, JSON.stringify(f.defaultValue));
    }
  }, b);
}

function seedContent(db, budget) {
  const b = resolveBudget(budget);
  // 快路径只读：三张内容表都非空则直接返回，不把已初始化库的首次 ensure 变成写路径。
  const has = (t) => db.prepare('SELECT COUNT(*) AS c FROM ' + t).get().c > 0;
  if (retryBusy(() => has('tasks') && has('diaries') && has('memories'), b)) return;
  // 内容表 seed（幂等：按表计数判断；检查与写入同一 BEGIN IMMEDIATE 事务，并发首次启动不会重复 seed，
  // 也不会把 memories.updated_at 覆盖成第二个进程的时间）。
  withImmediateTx(db, () => {
    if (!has('tasks')) {
      const tasks = readFixture('tasks.json')?.data || [];
      const ins = db.prepare('INSERT OR REPLACE INTO tasks(id,conversation_id,name,description,status,task_type,thread_id,labels_json,output_files_json,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)');
      for (const t of tasks) ins.run(t.id, t.conversationId || null, t.name, t.description || '', t.status || null, t.taskType || null, t.threadId || null, JSON.stringify(t.labels || []), JSON.stringify(t.outputFiles || []), t.createdAt || null);
    }
    if (!has('diaries')) {
      const diaries = readFixture('diaries.json')?.data || [];
      const ins = db.prepare('INSERT OR REPLACE INTO diaries(date,title,diary,generated_at) VALUES (?,?,?,?)');
      for (const d of diaries) ins.run(d.date, d.title, d.diary, d.generatedAt || null);
    }
    if (!has('memories')) {
      const items = readFixture('memories-overview.json')?.data?.items || [];
      const ins = db.prepare('INSERT OR REPLACE INTO memories(kind,state,full_content,plain_content,updated_at) VALUES (?,?,?,?,?)');
      for (const m of items) ins.run(m.type, m.state || null, m.fullContent || '', m.plainContent || '', new Date().toISOString());
    }
  }, b);
}

// K4：ensure 幂等化——进程内首次调用执行全套（migrate/seedIfEmpty/seedContent/backfill/ingest），
// 之后直接返回单例句柄（读路径零写入承诺保持：全套只在首次写）。
// dev 热重载：模块重载 → initialized 重置 → 重跑全套；全套本身幂等
// （schema_migrations applied 检查；seed 按 COUNT 守卫；backfill=UPDATE；ingest=INSERT OR IGNORE 确定性 id）。
let initializedDb = null;

// options.startupBudgetMs：可选的服务端/测试注入点（仅用于缩短测试预算；默认 STARTUP_BUDGET_MS=15000，不降低生产值）。
function ensure(options) {
  if (!DatabaseSync) throw new Error('node:sqlite unavailable');
  // 一次 ensure/启动只创建一个单调时钟 budget：connect/WAL → migrate → 列补齐 → seed → backfill/ingest 全阶段共享。
  const budget = createBudget(options && typeof options === 'object' ? options.startupBudgetMs : undefined);
  const db = connect(budget);
  if (initializedDb !== db) {
    migrate(db, budget);
    ensureTaskVersionColumns(db, budget);
    ensureTaskSourceKindColumns(db, budget);
    seedIfEmpty(db, budget);
    seedContent(db, budget);
    // collect.js 的 backfill（UPDATE 同值）与 ingest（INSERT OR IGNORE 确定性 id）本身幂等，但未自行取 IMMEDIATE 锁：
    // busy 时整步有界重试；重跑安全，不产生重复数据。
    retryBusy(() => backfillSources(db), budget);
    retryBusy(() => ingestEvents(db), budget);
    stmtCache.clear();
    initializedDb = db;
  }
  return db;
}

// K4：预编译语句最小缓存——高频读路径不再每次调用重复 prepare（同 SQL 复用 StatementSync，行为不变）。
const stmtCache = new Map();
function cached(db, sql) {
  let s = stmtCache.get(sql);
  if (!s) { s = db.prepare(sql); stmtCache.set(sql, s); }
  return s;
}

function mapWidget(w) {
  return { id: w.id, order: w.ord, source: w.source || 'generated', manifest: JSON.parse(w.manifest_json), bundle: { hash: w.bundle_hash, bytes: w.bundle_bytes } };
}

function mapFrozenRun(r) {
  return r ? {id:r.id,operationId:r.operation_id,actor:r.actor,text:r.text,payloadHash:r.payload_hash,memoryRefs:JSON.parse(r.memory_refs_json||'[]'),status:r.status,taskId:r.task_id,resultRef:r.result_ref,error:r.error,createdAt:r.created_at,updatedAt:r.updated_at,draft:r.draft_json?JSON.parse(r.draft_json):null,draftVersion:r.draft_version||0,plannerMode:r.planner_mode||'rule',providerRequestId:r.provider_request_id||null,lastRevisionId:r.last_revision_id||null,lastRevisionHash:r.last_revision_hash||null} : null;
}

// 接缝③+①（sqlite 侧）：任务内容权威版本契约。
// version=内容权威版本（create 默认 1；name/description 变化、result/checkpoint 内容变化时 +1），
// updated_at=写入时间（只作元数据；读取/心跳/租约不触碰）。
// 同值写：事务内读最新行 → 规范化比较 → 只有真实变化才写；同值返回 changed:false 且版本不变。
function validTaskVersion(value) { return Number.isSafeInteger(value) && value >= 1; }

// 结构化内容稳定比较：对象键递归排序、数组顺序保留；不可序列化输入视为“不同”。
function canonicalJsonValue(value) {
  const walk = (x) => {
    if (x === null || typeof x === 'string' || typeof x === 'boolean') return x;
    if (typeof x === 'number' && Number.isFinite(x)) return x;
    if (Array.isArray(x)) return x.map(walk);
    if (x && typeof x === 'object' && (Object.getPrototypeOf(x) === Object.prototype || Object.getPrototypeOf(x) === null)) {
      const out = {};
      for (const key of Object.keys(x).sort()) { if (x[key] === undefined) continue; out[key] = walk(x[key]); }
      return out;
    }
    throw new Error('unsupported_json_value');
  };
  return JSON.stringify(walk(value));
}

function sameStructuredJson(storedJson, value) {
  if (storedJson == null) return value == null;
  try { return canonicalJsonValue(JSON.parse(storedJson)) === canonicalJsonValue(value); } catch { return false; }
}

// 承接 CAS 选参：优先第 4 参数 options，其次 patch.expectedVersion；未提供则不做 CAS（内部调用）。
function expectedVersionOfTaskPatch(patch, options) {
  if (options && Object.hasOwn(options, 'expectedVersion')) return options.expectedVersion;
  if (patch && Object.hasOwn(patch, 'expectedVersion')) return patch.expectedVersion;
  return undefined;
}

// 任务写事务：BEGIN IMMEDIATE 内读最新值、比较、写；异常回滚，不留半写。
function withWriteTx(db, work) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch {}
    throw error;
  }
}

export { ensure as ensureSqlite };

// P0 任务系统（2026-12-12）：组织字段（项目/父子/优先级/标签/依赖/看板列）读写口径。
// 坏 JSON 一律回空数组：读路径不因一行历史脏数据整页失败；写路径由应用层校验后落库。
function taskJsonArray(text) {
  if (typeof text !== 'string' || !text) return [];
  try {
    const value = JSON.parse(text);
    return Array.isArray(value) ? value.filter((item) => typeof item === 'string') : [];
  } catch { return []; }
}

function taskOrganizationColumns(t) {
  return {
    projectId: t.project_id || null,
    parentId: t.parent_id || null,
    priority: t.priority || null,
    tags: taskJsonArray(t.tags_json),
    dependsOn: taskJsonArray(t.depends_on_json),
    boardStatus: t.board_status || 'todo',
    boardOrder: t.board_order ?? 0,
  };
}

export const sqliteStore = {
  backend: 'sqlite',
  batches: {
    list: ({ limit = 20 } = {}) => {
      const db = ensure();
      const rows = cached(db, 'SELECT * FROM batches ORDER BY pushed_at DESC LIMIT ?').all(limit);
      const wstmt = cached(db, 'SELECT * FROM widgets WHERE batch_id = ? ORDER BY ord ASC');
      return {
        batches: rows.map((b) => ({
          id: b.id, kind: b.kind, pushedAt: b.pushed_at, isRead: !!b.is_read, isDebug: !!b.is_debug,
          debugRunId: b.debug_run_id, showInFeed: !!b.show_in_feed, title: b.title,
          widgets: wstmt.all(b.id).map(mapWidget),
        })),
        nextCursor: null, hasMore: false, serverTime: new Date().toISOString(), showGetLatestBriefCard: true,
      };
    },
  },
  briefs: {
    setEnabled: (briefId, enabled) => {
      const db = ensure();
      const now = new Date().toISOString();
      const r = db.prepare('UPDATE briefs SET enabled=?, disabled_reason=?, disabled_at=? WHERE id=?')
        .run(enabled ? 1 : 0, enabled ? null : 'user_disabled', enabled ? null : now, briefId);
      return Number(r.changes) > 0 ? { ok: true, briefId, enabled } : { ok: false, error: 'brief not found' };
    },
    setSchedule: (briefId, schedule) => {
      const db = ensure();
      const r = db.prepare('UPDATE briefs SET schedule_json=? WHERE id=?').run(JSON.stringify(schedule || {}), briefId);
      return Number(r.changes) > 0 ? { ok: true, briefId, schedule } : { ok: false, error: 'brief not found' };
    },
    list: () => {
      const db = ensure();
      return cached(db, 'SELECT * FROM briefs ORDER BY id').all().map((b) => ({
        id: b.id, kind: b.kind, templateId: b.template_id, version: b.version,
        enabled: !!b.enabled, disabledReason: b.disabled_reason, disabledAt: b.disabled_at,
        schedule: JSON.parse(b.schedule_json || '{}'), capabilities: JSON.parse(b.capabilities_json || '{}'),
        name: b.name, headerImage: JSON.parse(b.header_image_json || '{}'),
        contentPreferenceEditEntry: JSON.parse(b.content_preference_edit_entry_json || '{}'),
      }));
    },
  },
  preferences: {
    set: (briefId, text, opts = {}) => {
      const db = ensure();
      const v = (opts && opts.version) || 'own-' + Date.now().toString(36);
      const cur = db.prepare('SELECT brief_id FROM brief_preferences WHERE brief_id=?').get(briefId);
      if (cur) { db.prepare('UPDATE brief_preferences SET text=?, version_hash=? WHERE brief_id=?').run(text, v, briefId); return { ok: true, briefId, text, updated: true }; }
      db.prepare('INSERT INTO brief_preferences(brief_id,text,version_hash,is_default,description) VALUES (?,?,?,?,?)').run(briefId, text, v, 0, '');
      return { ok: true, briefId, text, created: true };
    },
    get: () => {
      const db = ensure();
      const out = {};
      for (const p of db.prepare('SELECT * FROM brief_preferences').all()) {
        out[p.brief_id] = { text: p.text, version: p.version_hash, isDefault: !!p.is_default, description: p.description };
      }
      return out;
    },
  },
  objectFeedbacks: {
    create: ({ id, objectType, objectId, rating = null, labels = [], note = null }) => {
      const db = ensure();
      const now = new Date().toISOString();
      const fid = id || 'of-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
      db.prepare('INSERT INTO object_feedbacks(id,object_type,object_id,rating,labels_json,note,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)').run(fid, objectType, objectId, rating, JSON.stringify(labels || []), note, now, now);
      return { ok: true, data: { id: fid, objectType, objectId, rating, labels: labels || [], note, createdAt: now, updatedAt: now, synthetic: true } };
    },
    get: (fid) => {
      const db = ensure();
      const r = db.prepare('SELECT * FROM object_feedbacks WHERE id=?').get(fid);
      if (!r) return null;
      return { id: r.id, objectType: r.object_type, objectId: r.object_id, rating: r.rating, labels: JSON.parse(r.labels_json || '[]'), note: r.note, createdAt: r.created_at, updatedAt: r.updated_at };
    },
    patch: (fid, patch) => {
      const db = ensure();
      const cur = db.prepare('SELECT * FROM object_feedbacks WHERE id=?').get(fid);
      if (!cur) return null;
      const now = new Date().toISOString();
      const rating = patch.rating !== undefined ? patch.rating : cur.rating;
      const labels = patch.labels !== undefined ? patch.labels : JSON.parse(cur.labels_json || '[]');
      const note = patch.note !== undefined ? patch.note : cur.note;
      db.prepare('UPDATE object_feedbacks SET rating=?, labels_json=?, note=?, updated_at=? WHERE id=?').run(rating, JSON.stringify(labels || []), note, now, fid);
      return { id: fid, objectType: cur.object_type, objectId: cur.object_id, rating, labels: labels || [], note, createdAt: cur.created_at, updatedAt: now };
    },
    list: ({ limit = 50 } = {}) => {
      const db = ensure();
      return cached(db, 'SELECT * FROM object_feedbacks ORDER BY rowid DESC LIMIT ?').all(limit).map((r) => ({ id: r.id, objectType: r.object_type, objectId: r.object_id, rating: r.rating, labels: JSON.parse(r.labels_json || '[]'), note: r.note, createdAt: r.created_at, updatedAt: r.updated_at }));
    },
  },
  managementPreferences: {
    read(actor) {
      if(!validManageId(actor))return {ok:false,code:'invalid_actor'};
      try{const row=ensure().prepare('SELECT management_state_json FROM owner_preferences WHERE owner_id=? AND id=?').get(managementPartition(actor),'state');const state=row?.management_state_json!=null?validateManagement(JSON.parse(row.management_state_json),actor):emptyManagement(actor);return {ok:true,state:structuredClone(state),snapshot:managementSnapshot(state)};}catch{return {ok:false,code:'storage_error',status:503};}
    },
    compareAndSet(input) {
      if(!validManageId(input?.actor))return {ok:false,code:'invalid_actor'};const db=ensure();
      try{db.exec('BEGIN IMMEDIATE');const partition=managementPartition(input.actor);const row=db.prepare('SELECT management_state_json FROM owner_preferences WHERE owner_id=? AND id=?').get(partition,'state');const state=row?.management_state_json!=null?validateManagement(JSON.parse(row.management_state_json),input.actor):emptyManagement(input.actor);const result=commitManagement(state,input);
      if(result.ok&&result.changed)db.prepare('INSERT INTO owner_preferences(owner_id,id,text,created_at,updated_at,management_state_json) VALUES (?,?,?,?,?,?) ON CONFLICT(owner_id,id) DO UPDATE SET management_state_json=excluded.management_state_json,updated_at=excluded.updated_at').run(partition,'state','',result.state.updatedAt,result.state.updatedAt,JSON.stringify(result.state));db.exec('COMMIT');return result;
      }catch{try{db.exec('ROLLBACK');}catch{}return {ok:false,code:'storage_error',status:503};}
    },
  },
  // G1 调度与心跳（2026-12-11）：分钟级打捆建议 + 天级调阈快照。
  // 只读 pending 事件（尚未被任何建议覆盖）、写建议/快照；读端给 health 与测试用。
  loopArtifacts: {
    eventActors({ limit = 500 } = {}) {
      return ensure().prepare("SELECT DISTINCT actor FROM tomorrow_events WHERE deleted_at IS NULL ORDER BY actor LIMIT ?")
        .all(clampLoopLimit(limit)).map((row) => row.actor);
    },
    pendingEvents(actor, { sinceIso = '', limit = 500 } = {}) {
      if (!loopActorKey(actor)) return [];
      const rows = ensure().prepare(`SELECT e.event_id, e.identity_key, e.channel, e.recorded_at
        FROM tomorrow_events e
        WHERE e.actor = ? AND e.deleted_at IS NULL AND e.recorded_at >= ?
          AND NOT EXISTS (SELECT 1 FROM loop_bundle_events b WHERE b.actor = e.actor AND b.event_id = e.event_id)
        ORDER BY e.recorded_at DESC LIMIT ?`).all(actor, String(sinceIso || ''), clampLoopLimit(limit));
      return rows.map((row) => ({ eventId: row.event_id, identityKey: row.identity_key, channel: row.channel, recordedAt: row.recorded_at }));
    },
    insertBundles(rows = []) {
      const db = ensure();
      let inserted = 0, skipped = 0;
      db.exec('BEGIN IMMEDIATE');
      try {
        const insBundle = db.prepare(`INSERT OR IGNORE INTO loop_bundles
          (bundle_id, actor, bundle_key, person, topic, event_count, channels_json, relation_reason, note, window_start, window_end, created_at, run_id, mode)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
        const insEvent = db.prepare('INSERT OR IGNORE INTO loop_bundle_events(bundle_id, actor, event_id) VALUES (?,?,?)');
        for (const input of Array.isArray(rows) ? rows : []) {
          const row = normalizeBundleRow(input);
          if (!row) { skipped += 1; continue; }
          const changed = Number(insBundle.run(row.bundleId, row.actor, row.key, row.person, row.topic, row.eventCount,
            JSON.stringify(row.channels), row.relationReason, row.note, row.windowStart, row.windowEnd, row.createdAt, row.runId, row.mode).changes);
          if (!changed) { skipped += 1; continue; }
          inserted += 1;
          for (const eventId of row.eventIds) insEvent.run(row.bundleId, row.actor, eventId);
        }
        db.exec('COMMIT');
        return { inserted, skipped };
      } catch (error) {
        try { db.exec('ROLLBACK'); } catch {}
        throw error;
      }
    },
    listBundles({ actor = null, limit = 20 } = {}) {
      const db = ensure();
      const lim = clampLoopLimit(limit);
      const rows = loopActorKey(actor)
        ? db.prepare(`SELECT b.*, (SELECT json_group_array(event_id) FROM loop_bundle_events e WHERE e.bundle_id=b.bundle_id) AS event_ids
            FROM loop_bundles b WHERE b.actor=? ORDER BY b.created_at DESC LIMIT ?`).all(actor, lim)
        : db.prepare(`SELECT b.*, (SELECT json_group_array(event_id) FROM loop_bundle_events e WHERE e.bundle_id=b.bundle_id) AS event_ids
            FROM loop_bundles b ORDER BY b.created_at DESC LIMIT ?`).all(lim);
      return rows.map(mapBundleRow);
    },
    thresholdSnapshots(day, { limit = 500 } = {}) {
      const rows = ensure().prepare('SELECT * FROM threshold_snapshots WHERE day=? ORDER BY actor LIMIT ?').all(String(day || ''), clampLoopLimit(limit));
      return rows.map(mapThresholdRow);
    },
    insertThresholdSnapshot(input) {
      const row = normalizeThresholdRow(input);
      if (!row) return { ok: false, code: 'invalid_input', inserted: false };
      const r = ensure().prepare(`INSERT OR IGNORE INTO threshold_snapshots
        (snapshot_id, actor, day, shadow, applied, thresholds_json, signals_json, created_at, applied_at, run_id)
        VALUES (?,?,?,?,?,?,?,?,?,?)`)
        .run(row.snapshotId, row.actor, row.day, row.shadow ? 1 : 0, row.applied ? 1 : 0,
          JSON.stringify(row.thresholds), JSON.stringify(row.signals), row.createdAt, row.appliedAt, row.runId);
      return { ok: true, inserted: Number(r.changes) > 0, snapshotId: row.snapshotId };
    },
    latestAppliedThreshold(actor, { day = '' } = {}) {
      if (!loopActorKey(actor)) return null;
      const row = ensure().prepare(`SELECT * FROM threshold_snapshots
        WHERE actor=? AND applied=1 AND (? = '' OR day<=?) ORDER BY day DESC LIMIT 1`).get(actor, String(day || ''), String(day || ''));
      return mapThresholdRow(row);
    },
    listThresholdSnapshots({ actor = null, limit = 20 } = {}) {
      const lim = clampLoopLimit(limit);
      const rows = loopActorKey(actor)
        ? ensure().prepare('SELECT * FROM threshold_snapshots WHERE actor=? ORDER BY day DESC, created_at DESC LIMIT ?').all(actor, lim)
        : ensure().prepare('SELECT * FROM threshold_snapshots ORDER BY day DESC, created_at DESC LIMIT ?').all(lim);
      return rows.map(mapThresholdRow);
    },
  },
  ownerPrefs: {
    create: ({ id, ownerId, text, createdAt = new Date().toISOString(), updatedAt = createdAt }) => {
      ensure().prepare('INSERT INTO owner_preferences(owner_id,id,text,created_at,updated_at) VALUES (?,?,?,?,?) ON CONFLICT(owner_id,id) DO UPDATE SET text=excluded.text,updated_at=excluded.updated_at')
        .run(ownerId, id, text, createdAt, updatedAt);
      return { ok: true, id };
    },
    get: (id, ownerId) => {
      const row = cached(ensure(), 'SELECT id, owner_id AS ownerId, text, created_at AS createdAt, updated_at AS updatedAt FROM owner_preferences WHERE owner_id=? AND id=?').get(ownerId, id);
      return row ? { ...row } : null;
    },
    listByOwner: (ownerId) => cached(ensure(), 'SELECT id, owner_id AS ownerId, text, created_at AS createdAt, updated_at AS updatedAt FROM owner_preferences WHERE owner_id=? ORDER BY updated_at DESC').all(ownerId).map((row) => ({ ...row })),
    updateText: ({ id, ownerId, text, updatedAt = new Date().toISOString() }) => {
      const result = ensure().prepare('UPDATE owner_preferences SET text=?,updated_at=? WHERE owner_id=? AND id=?').run(text, updatedAt, ownerId, id);
      return { ok: Number(result.changes) > 0 };
    },
    remove: ({ id, ownerId }) => {
      const result = ensure().prepare('DELETE FROM owner_preferences WHERE owner_id=? AND id=?').run(ownerId, id);
      return { ok: true, removed: Number(result.changes) > 0 };
    },
  },
  explicitPrefs: {
    create: ({ id, ownerId, text, createdAt, updatedAt }) => {
      const db = ensure();
      db.prepare('INSERT OR REPLACE INTO preferences(id,owner_id,text,created_at,updated_at) VALUES (?,?,?,?,?)').run(id, ownerId, text, createdAt || new Date().toISOString(), updatedAt || new Date().toISOString());
      return { ok: true, id };
    },
    get: (id) => {
      const db = ensure();
      const r = cached(db, 'SELECT * FROM preferences WHERE id=?').get(id);
      return r ? { id: r.id, ownerId: r.owner_id, text: r.text, createdAt: r.created_at, updatedAt: r.updated_at } : null;
    },
    listByOwner: (ownerId) => {
      const db = ensure();
      return cached(db, 'SELECT * FROM preferences WHERE owner_id=? ORDER BY updated_at DESC').all(ownerId).map((r) => ({ id: r.id, ownerId: r.owner_id, text: r.text, createdAt: r.created_at, updatedAt: r.updated_at }));
    },
    updateText: ({ id, ownerId, text, updatedAt }) => {
      const db = ensure();
      const r = db.prepare('UPDATE preferences SET text=?, updated_at=? WHERE id=? AND owner_id=?').run(text, updatedAt || new Date().toISOString(), id, ownerId);
      return { ok: Number(r.changes) > 0 };
    },
    remove: ({ id, ownerId }) => {
      const db = ensure();
      const r = db.prepare('DELETE FROM preferences WHERE id=? AND owner_id=?').run(id, ownerId);
      return { ok: true, removed: Number(r.changes) > 0 };
    },
  },
  runs: {
    create: ({id,operationId,actor,ownerId=null,text,payloadHash,status,memoryRefs=[],draft=null,draftVersion=0,plannerMode='rule',providerRequestId=null,taskId=null,resultRef=null,error=null,createdAt,updatedAt}) => {
      const r=ensure().prepare('INSERT OR IGNORE INTO runs(id,operation_id,actor,owner_id,text,payload_hash,status,memory_refs_json,draft_json,draft_version,planner_mode,provider_request_id,task_id,result_ref,error,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(id,operationId,actor,ownerId,text,payloadHash,status,JSON.stringify(memoryRefs),draft?JSON.stringify(draft):null,draftVersion,plannerMode,providerRequestId,taskId,resultRef,error,createdAt||new Date().toISOString(),updatedAt||new Date().toISOString());
      return {ok:true,id,created:Number(r.changes)>0};
    },
    get:(id, ownerId=null)=>mapFrozenRun(cached(ensure(), 'SELECT * FROM runs WHERE id=? AND owner_id IS ?').get(id,ownerId)),
    getByOperation:(operationId, ownerId=null)=>mapFrozenRun(cached(ensure(), 'SELECT * FROM runs WHERE operation_id=? AND owner_id IS ?').get(operationId,ownerId)),
    listRecent:(limit=5, ownerId=null)=>cached(ensure(), 'SELECT * FROM runs WHERE owner_id IS ? ORDER BY rowid DESC LIMIT ?').all(ownerId,limit).map(mapFrozenRun),
    setDraft:({id,expectedVersion,draft,plannerMode,providerRequestId=null,revisionId=null,revisionHash=null})=>{
      const r=ensure().prepare("UPDATE runs SET draft_json=?,draft_version=draft_version+1,planner_mode=?,provider_request_id=?,last_revision_id=?,last_revision_hash=?,status='previewing',error=NULL,updated_at=? WHERE id=? AND draft_version=? AND status IN ('accepted','previewing','awaiting_confirm')").run(JSON.stringify(draft),plannerMode,providerRequestId,revisionId,revisionHash,new Date().toISOString(),id,expectedVersion);
      return {ok:Number(r.changes)===1};
    },
    claimDraft:({id,draftVersion,taskId,queuedTask,ownerId=null})=>{
      const db=ensure();
      db.exec('BEGIN IMMEDIATE');
      try {
        const r=db.prepare("UPDATE runs SET status='executing',task_id=?,updated_at=? WHERE id=? AND owner_id IS ? AND draft_version=? AND status IN ('previewing','awaiting_confirm')").run(taskId,new Date().toISOString(),id,ownerId,draftVersion);
        const ok=Number(r.changes)===1;
        if(ok&&queuedTask){
          // 10 积压水位：claimDraft 内联物化任务（第 6 个建任务入口）同样过闸——仅当是新建行（复用既有任务不占新积压）；
          // 超限则整体回滚（runs 更新一并撤销），显式拒绝而非静默丢弃。
          const cap = backlogCapOf(null);
          if (cap !== null) {
            const exists = db.prepare('SELECT id FROM tasks WHERE id=? AND owner_id IS ?').get(taskId, ownerId);
            if (!exists) {
              const counts = backlogCounts(db, ownerId);
              if (counts.backlog >= cap) {
                db.exec('ROLLBACK');
                return { ok: false, code: 'queue_capacity_exceeded', status: 409, cap, ...counts, error: '未完成任务积压已达上限 ' + cap };
              }
            }
          }
          db.prepare("INSERT INTO tasks(id,name,description,status,task_type,labels_json,output_files_json,created_at,owner_id,updated_at) VALUES (?,?,?,'queued','plan',?,'[]',?,?,?) ON CONFLICT(id) DO NOTHING")
            .run(taskId,queuedTask.name,queuedTask.description,'["tomorrow-plan"]',new Date().toISOString(),ownerId,new Date().toISOString());
        }
        if (ok && queuedTask) {
          // Explicit Run retry reuses the failed task and preserves attempt history.
          db.prepare("UPDATE tasks SET status='queued',result_json=NULL,lease_until=NULL,lease_token=NULL,worker_id=NULL WHERE id=? AND owner_id IS ? AND status='failed'")
            .run(taskId, ownerId);
        }
        db.exec('COMMIT');
        return {ok};
      } catch(error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    // R1（2026-12-13 DSH）：取消在存储事务内核对 draftVersion 与状态——“旧页面取消新草稿”在 SQL 条件处失败，
    // 不是先读后写；succeeded/failed/cancelled 终态与「已提交执行」的 run 不允许取消。
    cancelIfDraft:({id,draftVersion})=>{
      const r=ensure().prepare("UPDATE runs SET status='cancelled',updated_at=? WHERE id=? AND draft_version=? AND status NOT IN ('succeeded','failed','cancelled') AND NOT (status='executing' AND task_id IS NOT NULL)").run(new Date().toISOString(),id,draftVersion);
      return {ok:Number(r.changes)===1};
    },
    failGeneration:({id,error})=>{const r=ensure().prepare("UPDATE runs SET status='failed',error=?,updated_at=? WHERE id=? AND status='accepted' AND draft_version=0").run(error,new Date().toISOString(),id);return {ok:Number(r.changes)===1};},
    updateStatus:({id,status,taskId,resultRef,error,updatedAt})=>{
      const db=ensure(),cur=db.prepare('SELECT * FROM runs WHERE id=?').get(id);if(!cur)return {ok:false};
      db.prepare('UPDATE runs SET status=?,task_id=?,result_ref=?,error=?,updated_at=? WHERE id=?').run(status,taskId!==undefined?taskId:cur.task_id,resultRef!==undefined?resultRef:cur.result_ref,error!==undefined?error:cur.error,updatedAt||new Date().toISOString(),id);
      return {ok:true};
    },
  },
  feedback: {
    add: (widgetId, kind, payload) => {
      const db = ensure();
      db.prepare('INSERT INTO feedbacks(widget_id,kind,payload_json,created_at) VALUES (?,?,?,?)')
        .run(widgetId, kind, JSON.stringify(payload || {}), new Date().toISOString());
      return { ok: true };
    },
    list: () => cached(ensure(), 'SELECT * FROM feedbacks ORDER BY id').all(),
  },
  tasks: {
    create: ({ id, name, description = '', status = null, taskType = null, labels = [], outputFiles = [], conversationId = null, threadId = null, createdAt, ownerId = null, dueAt, duePrecision, version, updatedAt, sourceKind = null, maxQueued }) => {
      const db = ensure();
      const now = createdAt || new Date().toISOString();
      // 接缝③+①：tasks.create 接收 dueAt（有限数字 epoch ms 或 null，与 update 同契约）；非法值不落库。
      const safeDue = dueAt === null || Number.isFinite(dueAt) ? (dueAt ?? null) : null;
      // 精度轴：非法/缺省落 NULL（读端不猜），合法四值随 due_at 一起落库。
      const safePrecision = normalizeDuePrecision(duePrecision);
      const safeVersion = Number.isInteger(version) && version >= 1 ? version : 1;
      // P0-2：sourceKind 只接受枚举的发起方；其余（缺省/非法）落 NULL，不编造。
      const safeSourceKind = typeof sourceKind === 'string' && TASK_SOURCE_KINDS.includes(sourceKind) ? sourceKind : null;
      const cap = backlogCapOf(maxQueued);
      // 10 积压水位：设闸时在写事务内先查幂等命中（同 id 重放不占新积压、不拒绝）→ 计数 → 超限显式拒绝。
      // 只拦"新入队"行：新行 status 属未终态（queued/running）才受积压约束；终态/空状态（历史记录）不受闸。
      const addsBacklog = status === 'queued' || status === 'running';
      if (cap !== null && addsBacklog) {
        return withWriteTx(db, () => {
          const existing = db.prepare('SELECT id FROM tasks WHERE id=? AND owner_id IS ?').get(id, ownerId);
          if (existing) {
            const r = db.prepare('INSERT OR IGNORE INTO tasks(id,conversation_id,name,description,status,task_type,thread_id,labels_json,output_files_json,created_at,owner_id,due_at,due_precision,version,updated_at,source_kind) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
              .run(id, conversationId, name, description, status, taskType, threadId, JSON.stringify(labels || []), JSON.stringify(outputFiles || []), now, ownerId, safeDue, safePrecision, safeVersion, updatedAt || now, safeSourceKind);
            if (Number(r.changes) === 0 && safeSourceKind !== null) {
              db.prepare('UPDATE tasks SET source_kind=? WHERE id=? AND source_kind IS NULL').run(safeSourceKind, id);
            }
            return { ok: true, id, created: false };
          }
          const counts = backlogCounts(db, ownerId);
          if (counts.backlog >= cap) {
            return { ok: false, id, created: false, code: 'queue_capacity_exceeded', status: 409, cap, ...counts, error: '未完成任务积压已达上限 ' + cap + '（queued ' + counts.queued + ' / running ' + counts.running + '），请先处理或对账' };
          }
          const r = db.prepare('INSERT OR IGNORE INTO tasks(id,conversation_id,name,description,status,task_type,thread_id,labels_json,output_files_json,created_at,owner_id,due_at,due_precision,version,updated_at,source_kind) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
            .run(id, conversationId, name, description, status, taskType, threadId, JSON.stringify(labels || []), JSON.stringify(outputFiles || []), now, ownerId, safeDue, safePrecision, safeVersion, updatedAt || now, safeSourceKind);
          return { ok: true, id, created: Number(r.changes) > 0 };
        });
      }
      const r = db.prepare('INSERT OR IGNORE INTO tasks(id,conversation_id,name,description,status,task_type,thread_id,labels_json,output_files_json,created_at,owner_id,due_at,due_precision,version,updated_at,source_kind) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
        .run(id, conversationId, name, description, status, taskType, threadId, JSON.stringify(labels || []), JSON.stringify(outputFiles || []), now, ownerId, safeDue, safePrecision, safeVersion, updatedAt || now, safeSourceKind);
      // P0-2：幂等命中（同一确定性 id 重放）时，若旧行尚无审计标记则补写（不覆盖已有值）。
      if (Number(r.changes) === 0 && safeSourceKind !== null) {
        db.prepare('UPDATE tasks SET source_kind=? WHERE id=? AND source_kind IS NULL').run(safeSourceKind, id);
      }
      return { ok: true, id, created: Number(r.changes) > 0 };
    },
    get: (id, ownerId = null) => {
      const db = ensure();
      const t = cached(db, 'SELECT * FROM tasks WHERE id=? AND owner_id IS ?').get(id, ownerId);
      if (!t) return null;
      return { object: 'task', id: t.id, conversationId: t.conversation_id, name: t.name, description: t.description, status: t.status, taskType: t.task_type, threadId: t.thread_id, labels: JSON.parse(t.labels_json || '[]'), outputFiles: JSON.parse(t.output_files_json || '[]'), createdAt: t.created_at, version: t.version ?? 1, updatedAt: t.updated_at ?? null, attempt: t.attempt || 0, leaseUntil: t.lease_until || null, leaseToken: t.lease_token || null, workerId: t.worker_id || null, disposition: t.disposition || null, sourceKind: t.source_kind || null, ...taskOrganizationColumns(t), ...(t.completed_at ? { completedAt: t.completed_at } : {}), ...(t.due_at != null ? { dueAt: t.due_at } : {}), ...(t.due_precision != null ? { duePrecision: t.due_precision } : {}), ...(t.fresh_until != null ? { freshUntil: t.fresh_until } : {}), checkpoint: t.checkpoint_json ? JSON.parse(t.checkpoint_json) : null, result: t.result_json ? JSON.parse(t.result_json) : null };
    },
    claimQueued: (opts = {}) => {
      const db = ensure();
      // 防御：now/leaseMs 必须有限正数（否则 lease_until 写 NULL → 任务无限可认领）
      const now = Number.isFinite(opts.now) ? opts.now : Date.now();
      const leaseMs = Number.isFinite(opts.leaseMs) && opts.leaseMs > 0 ? opts.leaseMs : 60000;
      const workerId = opts.workerId || 'w1';
      const taskId = opts.taskId;
      const ownerId = opts.ownerId ?? null;
      // 6 attempt 闸：maxAttempts（正整数）激活时，attempt 已达上限的行不可再认领——taskId 指定则返回 null（同"不可认领"），
      // FIFO 认领则跳过已封顶行、取下一个可认领任务。缺省/非法值不设闸（既有行为逐字节不变）。
      const maxAttempts = Number.isInteger(opts.maxAttempts) && opts.maxAttempts >= 1 ? opts.maxAttempts : null;
      const attemptGate = maxAttempts !== null ? ' AND COALESCE(attempt,0) < ?' : '';
      const token = randomUUID();
      const where = taskId
        ? "id=? AND owner_id IS ? AND (status='queued' OR status='running') AND (lease_until IS NULL OR lease_until < ?)" + attemptGate
        : "id=(SELECT id FROM tasks WHERE owner_id IS ? AND (status='queued' OR status='running') AND (lease_until IS NULL OR lease_until < ?)" + attemptGate + " ORDER BY rowid ASC LIMIT 1)";
      const params = taskId
        ? [now + leaseMs, token, workerId, taskId, ownerId, now, ...(maxAttempts !== null ? [maxAttempts] : [])]
        : [now + leaseMs, token, workerId, ownerId, now, ...(maxAttempts !== null ? [maxAttempts] : [])];
      return db.prepare("UPDATE tasks SET status='running', attempt=attempt+1, lease_until=?, lease_token=?, worker_id=? WHERE " + where + " RETURNING *").get(...params) || null;
    },
    heartbeat: ({ taskId, leaseToken, now = Date.now(), leaseMs = 60000 } = {}) => {
      const db = ensure();
      const r = db.prepare("UPDATE tasks SET lease_until=? WHERE id=? AND lease_token=? AND status='running' AND lease_until>=?").run(now + leaseMs, taskId, leaseToken, now);
      return { ok: Number(r.changes) > 0 };
    },
    checkpoint: ({ taskId, leaseToken, data, now = Date.now() } = {}) => {
      const db = ensure();
      // 接缝③+①：checkpoint 是内容写入 → 内容变化才推进权威版本；同值不写、版本不变；心跳（lease_until）不推进。
      if (data === undefined) return { ok: true, changed: false };
      return withWriteTx(db, () => {
        const t = db.prepare("SELECT * FROM tasks WHERE id=? AND lease_token=? AND status='running' AND lease_until>=?").get(taskId, leaseToken, now);
        if (!t) return { ok: false };
        const changed = !sameStructuredJson(t.checkpoint_json ?? null, data);
        if (!changed) return { ok: true, changed: false, version: t.version };
        db.prepare("UPDATE tasks SET checkpoint_json=?, version=CASE WHEN version IS NULL OR version<1 THEN 1 ELSE version+1 END, updated_at=? WHERE id=? AND lease_token=? AND status='running' AND lease_until>=?")
          .run(JSON.stringify(data), new Date().toISOString(), taskId, leaseToken, now);
        return { ok: true, changed: true, version: validTaskVersion(t.version) ? t.version + 1 : 1 };
      });
    },
    finishRun: ({ taskId, leaseToken, status, result, now = Date.now() } = {}) => {
      const db = ensure();
      // 8 状态机封口：finishRun 只允许 running → succeeded/failed/queued(可重试回落)/needs_reconciliation(对账)；
      // 白名单外的目标值（含 5 态以外的任意补丁）一律拒绝，不落库。
      if (!legalTaskStatusTransition('running', status)) {
        return { ok: false, code: 'invalid_status_transition', status: 409, from: 'running', to: status, taskId };
      }
      // 接缝③+①：result（生成内容）变化 → 权威版本 +1；空/同值 result 的状态回落不推进。
      return withWriteTx(db, () => {
        const t = db.prepare("SELECT * FROM tasks WHERE id=? AND lease_token=? AND status='running' AND lease_until>=?").get(taskId, leaseToken, now);
        if (!t) return { ok: false };
        const resultJson = result === undefined || result === null ? null : JSON.stringify(result);
        const contentChanged = resultJson !== null && !sameStructuredJson(t.result_json, result);
        const storeChanged = t.status !== status || (t.result_json ?? null) !== resultJson || t.lease_until != null || t.lease_token != null || t.worker_id != null;
        if (!storeChanged) return { ok: true, changed: false, version: t.version };
        const versionAssign = contentChanged ? ', version=CASE WHEN version IS NULL OR version<1 THEN 1 ELSE version+1 END' : '';
        db.prepare("UPDATE tasks SET status=?, result_json=?, lease_until=NULL, lease_token=NULL, worker_id=NULL" + versionAssign + ", updated_at=? WHERE id=? AND lease_token=? AND status='running' AND lease_until>=?")
          .run(status, resultJson, new Date().toISOString(), taskId, leaseToken, now);
        return { ok: true, changed: contentChanged, version: contentChanged ? (validTaskVersion(t.version) ? t.version + 1 : 1) : t.version };
      });
    },
    // H1：任务执行台账（013_task_attempts.sql）。仅新增方法，不动既有行为。
    beginAttempt: ({ taskId, attempt, workerId, leaseToken, now }) => {
      const db = ensure();
      const attemptId = 'att-' + randomUUID();
      db.prepare('INSERT INTO task_attempts(id,task_id,attempt,status,worker_id,lease_token,started_at) VALUES (?,?,?,?,?,?,?)')
        .run(attemptId, taskId, attempt, 'running', workerId || null, leaseToken || null, now || new Date().toISOString());
      return { ok: true, attemptId };
    },
    finishAttempt: ({ attemptId, status, error, now }) => {
      const db = ensure();
      const r = db.prepare('UPDATE task_attempts SET status=?, error=?, finished_at=? WHERE id=?')
        .run(status, error || null, now || new Date().toISOString(), attemptId);
      return { ok: Number(r.changes) > 0 };
    },
    appendEvent: ({ attemptId, kind, title, detail, now }) => {
      const db = ensure();
      const seq = db.prepare('SELECT COALESCE(MAX(seq),0) AS m FROM task_events WHERE attempt_id=?').get(attemptId).m + 1;
      db.prepare('INSERT INTO task_events(id,attempt_id,seq,kind,title,detail,at) VALUES (?,?,?,?,?,?,?)')
        .run('evt-' + randomUUID(), attemptId, seq, kind, title, detail || null, now || new Date().toISOString());
      return { ok: true, seq };
    },
    listAttempts: (taskId) => {
      const db = ensure();
      return db.prepare('SELECT * FROM task_attempts WHERE task_id=? ORDER BY attempt ASC, started_at ASC').all(taskId).map((r) => ({
        id: r.id, taskId: r.task_id, attempt: r.attempt, status: r.status, workerId: r.worker_id, leaseToken: r.lease_token, startedAt: r.started_at, finishedAt: r.finished_at, error: r.error,
      }));
    },
    listEvents: (attemptId) => {
      const db = ensure();
      return db.prepare('SELECT * FROM task_events WHERE attempt_id=? ORDER BY seq ASC').all(attemptId).map((r) => ({
        id: r.id, attemptId: r.attempt_id, seq: r.seq, kind: r.kind, title: r.title, detail: r.detail, at: r.at,
      }));
    },
    // 5 租约 reaper：扫描 running 且 lease_until 已过期（< now）的任务 → 原子回收为 queued（清租约/worker）。
    // 写事务内逐行带 fence 更新（status/lease_until 双条件），并给台账留痕：仍在 running 的 attempt 落 lost_lease + lease_expired 事件。
    // 惰性自愈（claimQueued 谓词）之外的主动显式化；60s tick 驱动方由部署入口调用（server-3803.js，本文件只提供纯 store 方法）。
    reapExpiredLeases: ({ now = Date.now() } = {}) => {
      const db = ensure();
      const t = Number.isFinite(now) ? now : Date.now();
      const stamp = new Date().toISOString();
      return withWriteTx(db, () => {
        const rows = db.prepare("SELECT * FROM tasks WHERE status='running' AND lease_until IS NOT NULL AND lease_until < ? ORDER BY rowid ASC").all(t);
        const taskIds = [];
        for (const row of rows) {
          const r = db.prepare("UPDATE tasks SET status='queued', lease_until=NULL, lease_token=NULL, worker_id=NULL, updated_at=? WHERE id=? AND status='running' AND lease_until IS NOT NULL AND lease_until < ?")
            .run(stamp, row.id, t);
          if (Number(r.changes) !== 1) continue;
          taskIds.push(row.id);
          const open = db.prepare("SELECT id FROM task_attempts WHERE task_id=? AND status='running' ORDER BY attempt DESC, started_at DESC LIMIT 1").get(row.id);
          if (open) {
            const seq = db.prepare('SELECT COALESCE(MAX(seq),0) AS m FROM task_events WHERE attempt_id=?').get(open.id).m + 1;
            db.prepare('INSERT INTO task_events(id,attempt_id,seq,kind,title,detail,at) VALUES (?,?,?,?,?,?,?)')
              .run('evt-' + randomUUID(), open.id, seq, 'lease_expired', '租约过期回收', 'reaper: running -> queued', stamp);
            db.prepare("UPDATE task_attempts SET status='lost_lease', error='lease_expired', finished_at=? WHERE id=?").run(stamp, open.id);
          }
        }
        return { ok: true, reaped: taskIds.length, taskIds };
      });
    },
    // 9 trace 查询：operationId → 三层台账流水链（receipts → task_attempts → task_events）。
    // 关联键：receipts.operation_id → receipts.task_id → task_attempts.task_id → task_events.attempt_id。
    // owner 分区：receipts 无 owner 列，join tasks 过滤；ownerId=null 时仅命中 owner_id IS NULL（demo 单 owner 口径）。
    traceByOperation: (operationId, ownerId = null) => {
      const db = ensure();
      if (typeof operationId !== 'string' || !operationId.trim()) return null;
      const receipts = db.prepare('SELECT r.* FROM receipts r JOIN tasks t ON t.id=r.task_id WHERE r.operation_id=? AND t.owner_id IS ? ORDER BY r.rowid ASC')
        .all(operationId, ownerId)
        .map((r) => ({ id: r.id, taskId: r.task_id, attempt: r.attempt, leaseToken: r.lease_token, operationId: r.operation_id, status: r.status, resultRef: r.result_ref, error: r.error, createdAt: r.created_at, sourceKind: r.source_kind || null }));
      if (!receipts.length) return null;
      const taskIds = [...new Set(receipts.map((x) => x.taskId))];
      const attempts = [];
      for (const tid of taskIds) {
        attempts.push(...db.prepare('SELECT * FROM task_attempts WHERE task_id=? ORDER BY attempt ASC, started_at ASC').all(tid).map((r) => ({
          id: r.id, taskId: r.task_id, attempt: r.attempt, status: r.status, workerId: r.worker_id, leaseToken: r.lease_token, startedAt: r.started_at, finishedAt: r.finished_at, error: r.error,
        })));
      }
      const events = [];
      for (const a of attempts) {
        events.push(...db.prepare('SELECT * FROM task_events WHERE attempt_id=? ORDER BY seq ASC').all(a.id).map((r) => ({
          id: r.id, attemptId: r.attempt_id, seq: r.seq, kind: r.kind, title: r.title, detail: r.detail, at: r.at,
        })));
      }
      return { object: 'trace', operationId, taskIds, receipts, attempts, events };
    },
    update: (id, patch, ownerId = null, options = {}) => {
      const db = ensure();
      const input = patch && typeof patch === 'object' ? patch : {};
      const expectedVersion = expectedVersionOfTaskPatch(input, options);
      if (expectedVersion !== undefined && (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1)) {
        return { ok: false, code: 'invalid_expected_version', status: 400, id };
      }
      // 事务内读最新值 → 规范化比较 → 只写真实变化；同值返回 changed:false 且 version 不变。
      return withWriteTx(db, () => {
        const cur = db.prepare('SELECT * FROM tasks WHERE id=? AND owner_id IS ?').get(id, ownerId);
        if (!cur) return { ok: false, error: 'not found', code: 'not_found', status: 404, id };
        const currentVersion = validTaskVersion(cur.version) ? cur.version : null;
        // CAS 先于同值判定：陈旧 expectedVersion 即使内容相同也必须 409，不能用同值绕过。
        if (expectedVersion !== undefined) {
          if (currentVersion === null) return { ok: false, code: 'task_version_unavailable', status: 409, id };
          if (expectedVersion !== currentVersion) return { ok: false, code: 'version_conflict', status: 409, id, currentVersion };
        }
        const now = new Date().toISOString();
        const assignments = [];
        const params = [];
        let contentChanged = false;
        let changed = false;
        if (input.name !== undefined) {
          if (input.name === null) return { ok: false, code: 'invalid_input', status: 400, id, error: 'name cannot be null' };
          if (cur.name !== input.name) { assignments.push('name=?'); params.push(input.name); contentChanged = true; changed = true; }
        }
        if (input.description !== undefined && cur.description !== input.description) {
          assignments.push('description=?'); params.push(input.description); contentChanged = true; changed = true;
        }
        if (input.status !== undefined && cur.status !== input.status) {
          // 8 状态机封口：5 态之间的 status 补丁必须走合法流转白名单，非法转换显式拒绝（409），
          // 堵住"任意 status 补丁"（如 queued→succeeded 假成功、succeeded→queued 重开、needs_reconciliation→queued 自动重试）。
          // 非 5 态的历史/扩展状态值（如 'stuck'）不属执行轴矩阵管辖，原样透传（向后兼容，proactiveSpeak 卡住触发依赖）。
          const fromInEnum = TASK_EXECUTION_STATUSES.includes(cur.status);
          const toInEnum = TASK_EXECUTION_STATUSES.includes(input.status);
          if (fromInEnum && toInEnum && !legalTaskStatusTransition(cur.status, input.status)) {
            return { ok: false, code: 'invalid_status_transition', status: 409, id, from: cur.status, to: input.status };
          }
          assignments.push('status=?'); params.push(input.status); changed = true;
        }
        if (input.disposition !== undefined && input.disposition !== cur.disposition) {
          assignments.push('disposition=?'); params.push(input.disposition);
          // 与旧 CASE 语义一致：非 done → 清空；已 done → 保留原时间；其余 → 本次时间。
          let completedAt = null;
          if (input.disposition === 'done') completedAt = cur.disposition === 'done' ? (cur.completed_at ?? null) : now;
          assignments.push('completed_at=?'); params.push(completedAt);
          changed = true;
        }
        // dueAt/freshUntil：任务级到期时间与时效（有限数字 epoch ms 或 null；null 按契约清空）。
        for (const [key, column] of [['dueAt', 'due_at'], ['freshUntil', 'fresh_until']]) {
          if (input[key] === undefined) continue;
          if (input[key] !== null && !Number.isFinite(input[key])) continue;
          if ((cur[column] ?? null) !== input[key]) { assignments.push(column + '=?'); params.push(input[key]); changed = true; }
        }
        // duePrecision：到期时间精度（四值枚举，null 清空）。非法值不落库；与 dueAt 同属时间元数据，不推进内容版本。
        if (input.duePrecision !== undefined) {
          const nextPrecision = input.duePrecision === null ? null : normalizeDuePrecision(input.duePrecision);
          if (input.duePrecision === null || nextPrecision !== null) {
            if ((cur.due_precision ?? null) !== nextPrecision) { assignments.push('due_precision=?'); params.push(nextPrecision); changed = true; }
          }
        }
        if (!changed) return { ok: true, id, changed: false, version: currentVersion };
        // 接缝③+①：只有内容字段（name/description）变化才推进权威版本；status/disposition/dueAt/freshUntil 不推进。
        if (contentChanged) assignments.push('version=CASE WHEN version IS NULL OR version<1 THEN 1 ELSE version+1 END');
        assignments.push('updated_at=?');
        params.push(now);
        const updated = db.prepare('UPDATE tasks SET ' + assignments.join(', ') + ' WHERE id=? AND owner_id IS ?').run(...params, id, ownerId);
        if (!updated.changes) return { ok: false, error: 'not found', code: 'not_found', status: 404, id };
        return { ok: true, id, changed: true, contentChanged, version: contentChanged ? (currentVersion === null ? 1 : currentVersion + 1) : currentVersion };
      });
    },
    // D-02 修复（2026-12-07）：处置轴原子 CAS——读-判-写在同一 BEGIN IMMEDIATE 写事务内完成。
    // 背景：applyDisposition 之前是「get → nextStatus → update」三步，读到 pending 后若 worker 写完
    // succeeded / 另一用户先标 done，cancel 的盲写会把别人刚写的结果覆盖掉（审计 D-02）。
    // 本方法把调用方刚读到的快照（disposition/status/version）当期望值，在事务内重读并逐项比对；
    // 任一不符 → 409 且不写（state_conflict/version_conflict）。处置轴写入不推进内容版本（批次A契约）。
    compareAndSetDisposition: (input = {}) => {
      const db = ensure();
      const { id, ownerId = null, disposition } = input;
      if (typeof disposition !== 'string' || !TASK_DISPOSITIONS.includes(disposition)) {
        return { ok: false, id, code: 'invalid_input', status: 400, error: 'disposition invalid' };
      }
      if (input.status !== undefined && (typeof input.status !== 'string' || !input.status.trim())) {
        return { ok: false, id, code: 'invalid_input', status: 400, error: 'status invalid' };
      }
      const expectedVersion = input.expectedVersion;
      if (expectedVersion !== undefined && (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1)) {
        return { ok: false, id, code: 'invalid_expected_version', status: 400 };
      }
      return withWriteTx(db, () => {
        const cur = db.prepare('SELECT * FROM tasks WHERE id=? AND owner_id IS ?').get(id, ownerId);
        if (!cur) return { ok: false, id, error: 'not found', code: 'not_found', status: 404 };
        const currentVersion = validTaskVersion(cur.version) ? cur.version : null;
        // CAS 先于写入：期望不满足就是并发改动，绝不覆盖。
        if (expectedVersion !== undefined) {
          if (currentVersion === null) return { ok: false, id, code: 'task_version_unavailable', status: 409 };
          if (expectedVersion !== currentVersion) return { ok: false, id, code: 'version_conflict', status: 409, currentVersion };
        }
        const currentDisposition = cur.disposition || 'pending';
        const currentStatus = cur.status ?? null;
        if (Object.hasOwn(input, 'expectedDisposition') && currentDisposition !== (input.expectedDisposition || 'pending')) {
          return { ok: false, id, code: 'state_conflict', status: 409, currentDisposition, currentStatus };
        }
        if (Object.hasOwn(input, 'expectedStatus') && currentStatus !== (input.expectedStatus ?? null)) {
          return { ok: false, id, code: 'state_conflict', status: 409, currentDisposition, currentStatus };
        }
        const now = new Date().toISOString();
        const assignments = [];
        const params = [];
        let changed = false;
        if (cur.disposition !== disposition) {
          assignments.push('disposition=?'); params.push(disposition);
          // 与 update 的 completed_at 语义一致：done 记本次时间（已在 done 则保留原时间）；非 done 清空。
          let completedAt = null;
          if (disposition === 'done') completedAt = cur.disposition === 'done' ? (cur.completed_at ?? null) : now;
          assignments.push('completed_at=?'); params.push(completedAt);
          changed = true;
        }
        if (input.status !== undefined && cur.status !== input.status) {
          assignments.push('status=?'); params.push(input.status); changed = true;
        }
        if (input.clearLease && (cur.lease_until != null || cur.lease_token != null || cur.worker_id != null)) {
          // cancel 是唯一跨轴动作：终态写完后清租约，reaper（只扫 running）不再留下悬挂行。
          assignments.push('lease_until=NULL', 'lease_token=NULL', 'worker_id=NULL');
          changed = true;
        }
        if (!changed) return { ok: true, id, changed: false, version: currentVersion };
        // 处置不是内容：不推进内容版本；仅当历史行没有合法版本时补 1 号基线（与 update 的兜底一致）。
        const nextVersion = currentVersion === null ? 1 : currentVersion;
        if (currentVersion === null) assignments.push('version=1');
        assignments.push('updated_at=?'); params.push(now);
        const r = db.prepare('UPDATE tasks SET ' + assignments.join(', ') + ' WHERE id=? AND owner_id IS ?').run(...params, id, ownerId);
        if (!Number(r.changes)) return { ok: false, id, error: 'not found', code: 'not_found', status: 404 };
        return { ok: true, id, changed: true, version: nextVersion };
      });
    },
    // D-01 修复（2026-12-07）：任务页「改时间」原子 CAS。之前 dueAt 走通用 update + expectedVersion，
    // 但 dueAt 不推进 version → 客户端的 expectedVersion 永远等于当前版本，两次并发改时间都会成功
    // （后写覆盖先写、永不 409；审计 D-01「CAS 空转」）。本方法在事务内：校验 expectedVersion →
    // 确认任务仍可改期（done/cancelled 终态拒绝）→ 写 due_at，并把这次用户改期当作一次显式修订推进
    // 内容版本（+1），后续带旧版本的改时间因此必然 409，不会再静默覆盖。
    // 说明：内部系统写 dueAt（推送延后等）仍走通用 update，不推进版本（批次A契约不变）。
    rescheduleDueAt: (input = {}) => {
      const db = ensure();
      const { id, ownerId = null, dueAt, expectedVersion, now = Date.now() } = input;
      if (dueAt !== null && !Number.isFinite(dueAt)) return { ok: false, id, code: 'invalid_input', status: 400, error: 'dueAt invalid' };
      if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1) return { ok: false, id, code: 'invalid_expected_version', status: 400 };
      return withWriteTx(db, () => {
        const cur = db.prepare('SELECT * FROM tasks WHERE id=? AND owner_id IS ?').get(id, ownerId);
        if (!cur) return { ok: false, id, error: 'not found', code: 'not_found', status: 404 };
        const currentVersion = validTaskVersion(cur.version) ? cur.version : null;
        if (currentVersion === null) return { ok: false, id, code: 'task_version_unavailable', status: 409 };
        if (expectedVersion !== currentVersion) return { ok: false, id, code: 'version_conflict', status: 409, currentVersion };
        const currentDisposition = cur.disposition || 'pending';
        if (currentDisposition === 'done' || currentDisposition === 'cancelled') {
          return { ok: false, id, code: 'illegal_transition', status: 409, currentDisposition };
        }
        const currentDue = cur.due_at ?? null;
        // 用户手选具体时间（datetime-local / 改期接口）→ 精度=minute（清空时间则清精度）。
        const nextPrecision = dueAt === null ? null : 'minute';
        if (currentDue === dueAt && (cur.due_precision ?? null) === nextPrecision) return { ok: true, id, changed: false, version: currentVersion, dueAt };
        const updated = db.prepare('UPDATE tasks SET due_at=?, due_precision=?, version=?, updated_at=? WHERE id=? AND owner_id IS ?')
          .run(dueAt, nextPrecision, currentVersion + 1, new Date(now).toISOString(), id, ownerId);
        if (!Number(updated.changes)) return { ok: false, id, error: 'not found', code: 'not_found', status: 404 };
        return { ok: true, id, changed: true, version: currentVersion + 1, dueAt };
      });
    },
    remove: (id, ownerId = null) => {
      const db = ensure();
      const r = db.prepare('DELETE FROM tasks WHERE id=? AND owner_id IS ?').run(id, ownerId);
      return { ok: true, removed: Number(r.changes) > 0 };
    },
    receipts: {
      create: ({ id, taskId, attempt, leaseToken, operationId, status, resultRef = null, error = null, createdAt, sourceKind = null }) => {
        const db = ensure();
        // P0-2：显式 sourceKind 优先；缺省从所属任务行派生（审计链不因回执写入方而断）。
        const safeSourceKind = typeof sourceKind === 'string' && TASK_SOURCE_KINDS.includes(sourceKind) ? sourceKind : null;
        db.prepare('INSERT OR REPLACE INTO receipts(id,task_id,attempt,lease_token,operation_id,status,result_ref,error,created_at,source_kind) VALUES (?,?,?,?,?,?,?,?,?,COALESCE(?,(SELECT source_kind FROM tasks WHERE id=?)))')
          .run(id, taskId, attempt, leaseToken, operationId, status, resultRef, error, createdAt || new Date().toISOString(), safeSourceKind, taskId);
        return { ok: true, id };
      },
      listByTask: (taskId) => {
        const db = ensure();
        return db.prepare('SELECT * FROM receipts WHERE task_id=? ORDER BY attempt DESC, rowid DESC').all(taskId).map((r) => ({ id: r.id, taskId: r.task_id, attempt: r.attempt, leaseToken: r.lease_token, operationId: r.operation_id, status: r.status, resultRef: r.result_ref, error: r.error, createdAt: r.created_at, sourceKind: r.source_kind || null }));
      },
    },
    list: ({ limit = 50, ownerId = null } = {}) => {
      const db = ensure();
      return cached(db, 'SELECT * FROM tasks WHERE owner_id IS ? ORDER BY rowid DESC LIMIT ?').all(ownerId, limit).map((t) => ({
        object: 'task', id: t.id, conversationId: t.conversation_id, name: t.name, description: t.description,
        status: t.status, taskType: t.task_type, threadId: t.thread_id,
        labels: JSON.parse(t.labels_json || '[]'), outputFiles: JSON.parse(t.output_files_json || '[]'),
        createdAt: t.created_at, version: t.version ?? 1, updatedAt: t.updated_at ?? null, attempt: t.attempt || 0, leaseUntil: t.lease_until || null, leaseToken: t.lease_token || null,
        workerId: t.worker_id || null, disposition: t.disposition || null, sourceKind: t.source_kind || null, ...taskOrganizationColumns(t), ...(t.completed_at ? { completedAt: t.completed_at } : {}),
        ...(t.due_at != null ? { dueAt: t.due_at } : {}), ...(t.due_precision != null ? { duePrecision: t.due_precision } : {}), ...(t.fresh_until != null ? { freshUntil: t.fresh_until } : {}),
        checkpoint: t.checkpoint_json ? JSON.parse(t.checkpoint_json) : null, result: t.result_json ? JSON.parse(t.result_json) : null,
      }));
    },
  },
  diaries: {
    list: ({ limit = 50 } = {}) => {
      const db = ensure();
      return cached(db, 'SELECT * FROM diaries ORDER BY date DESC LIMIT ?').all(limit).map((d) => ({
        date: d.date, title: d.title, diary: d.diary, generatedAt: d.generated_at,
      }));
    },
  },
  memories: {
    overview: () => {
      const db = ensure();
      return cached(db, 'SELECT * FROM memories ORDER BY id').all().map((m) => ({
        type: m.kind, state: m.state, fullContent: m.full_content, plainContent: m.plain_content,
      }));
    },
  },
  flags: {
    list: () => cached(ensure(), 'SELECT * FROM feature_flags ORDER BY key').all().map((f) => ({
      key: f.key, value: JSON.parse(f.value), valueType: f.value_type, source: f.source, defaultValue: JSON.parse(f.default_value),
    })),
  },
  batchesWrite: {
    create: (batch) => {
      const db = ensure();
      db.exec('BEGIN');
      try {
        db.prepare('DELETE FROM widgets WHERE batch_id = ?').run(batch.id);
        db.prepare('DELETE FROM batches WHERE id = ?').run(batch.id);
        db.prepare('INSERT INTO batches(id,kind,pushed_at,is_read,is_debug,debug_run_id,show_in_feed,title) VALUES (?,?,?,?,?,?,?,?)')
          .run(batch.id, batch.kind, batch.pushedAt, batch.isRead ? 1 : 0, batch.isDebug ? 1 : 0, null, batch.showInFeed ? 1 : 0, null);
        const insW = db.prepare('INSERT INTO widgets(id,batch_id,ord,source,manifest_json,bundle_hash,bundle_bytes) VALUES (?,?,?,?,?,?,?)');
        for (const w of batch.widgets) insW.run(w.id, batch.id, w.order, 'generated', JSON.stringify(w.manifest), w.bundle?.hash || null, w.bundle?.bytes || 0);
        db.exec('COMMIT');
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
      return batch;
    },
  },
  wsTicket: {
    create: () => {
      const db = ensure();
      const now = Math.floor(Date.now() / 1000);
      const fx = readFixture('ws-ticket.json') || {};
      const t = { jti: 'local_' + Math.random().toString(36).slice(2), user_id: 'local-user', lane: fx.trafficLane || 'baseline', capabilities: fx.clientCapabilities || '', issued_at: now, expires_at: now + 60 };
      db.prepare('INSERT INTO ws_tickets(jti,user_id,lane,capabilities,issued_at,expires_at) VALUES (?,?,?,?,?,?)')
        .run(t.jti, t.user_id, t.lane, t.capabilities, t.issued_at, t.expires_at);
      return t;
    },
  },
};
