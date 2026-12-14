// E0 存储层（2026-12-11）：server/tomorrow 下「热数据」迁进的 SQLite 库（tomorrow.sqlite）【infrastructure】。
// 为什么不直接用 app.sqlite：那边的连接在模块加载时就按进程 STORE_DATA_DIR 定死、迁移目录归 StorePort 管；
//   这里要能按路径开库（测试 / 多数据目录），并且只装 server/tomorrow 旧 JSON 迁过来的表。同一数据目录下所有迁过来的域共用这一个库，
//   后续批次（记忆、账本、后台任务）进来后可以跨域事务。
// 约定：WAL + busy_timeout；表结构变更只追加 SCHEMA 条目（按版本号幂等执行）。
import fs from 'node:fs';
import path from 'node:path';

let DatabaseSync = null;
try { DatabaseSync = process.getBuiltinModule('node:sqlite').DatabaseSync; } catch { DatabaseSync = null; }
export function tomorrowDbAvailable() { return !!DatabaseSync; }

export function tomorrowDbPath(env = process.env) {
  return env.TOMORROW_SQLITE_PATH || path.join(env.STORE_DATA_DIR || path.join(process.cwd(), 'data'), 'tomorrow.sqlite');
}

const SCHEMA = [
  { version: 1, sql: `
    CREATE TABLE IF NOT EXISTS tm_messages (
      actor TEXT NOT NULL,
      conversation_id TEXT NOT NULL,
      seq INTEGER NOT NULL,
      id TEXT NOT NULL,
      role TEXT NOT NULL,
      ts TEXT NOT NULL,
      body TEXT NOT NULL,
      PRIMARY KEY (actor, conversation_id, seq),
      UNIQUE (actor, conversation_id, id)
    );
    CREATE INDEX IF NOT EXISTS tm_messages_actor_role ON tm_messages(actor, role);
  ` },
  // E0 第 3 批（2026-12-11）：模型 / 搜索 / ASR / TTS / Fetch 用量账（usage.json）。只追加，每人保留最近 2000 条（同 JSON 口径）
  { version: 2, sql: `
    CREATE TABLE IF NOT EXISTS tm_usage (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      actor TEXT NOT NULL,
      at INTEGER NOT NULL,
      body TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS tm_usage_actor ON tm_usage(actor, id);
  ` },
  // E0 第 4 批（2026-12-11）：后台任务（agent-tasks.json）。一行一个任务，body 存整条；seq = 在集合里的先后（JSON 数组下标）
  { version: 3, sql: `
    CREATE TABLE IF NOT EXISTS tm_agent_tasks (
      task_id TEXT PRIMARY KEY,
      actor TEXT NOT NULL,
      seq INTEGER NOT NULL,
      body TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS tm_agent_tasks_actor ON tm_agent_tasks(actor, seq);
  ` },
  // E0 第 2 批（2026-12-11）：记忆（memory.json）。一个集合一条行，collection 区分 facts/histories/…；
  // key = factId / actor+factId / actor+profileId / 序号；seq = 在原数组里的先后（版本史链、夜间回执位置都靠它保持原顺序）。
  { version: 4, sql: `
    CREATE TABLE IF NOT EXISTS tm_memory (
      collection TEXT NOT NULL,
      key TEXT NOT NULL,
      actor TEXT NOT NULL,
      seq INTEGER NOT NULL,
      body TEXT NOT NULL,
      PRIMARY KEY (collection, key)
    );
    CREATE INDEX IF NOT EXISTS tm_memory_collection_seq ON tm_memory(collection, seq);
    CREATE INDEX IF NOT EXISTS tm_memory_actor ON tm_memory(actor, collection);
  ` },
];

const KEY = Symbol.for('tomorrow.sqliteConnections');
function pool() { return (globalThis[KEY] ||= new Map()); }

/** 按路径开库（同进程同路径复用一个连接）；不可用时抛错，调用方决定回退 */
export function openTomorrowDb(file = tomorrowDbPath()) {
  if (!DatabaseSync) throw new Error('node:sqlite unavailable');
  const abs = path.resolve(file);
  const cached = pool().get(abs);
  if (cached) return cached;
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  const db = new DatabaseSync(abs);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA synchronous = NORMAL');
  db.exec('PRAGMA busy_timeout = 3000');
  db.exec('CREATE TABLE IF NOT EXISTS tm_schema (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
  const applied = new Set(db.prepare('SELECT version FROM tm_schema').all().map((r) => r.version));
  for (const step of SCHEMA) {
    if (applied.has(step.version)) continue;
    db.exec('BEGIN');
    try { db.exec(step.sql); db.prepare('INSERT INTO tm_schema(version, applied_at) VALUES (?, ?)').run(step.version, new Date().toISOString()); db.exec('COMMIT'); }
    catch (e) { db.exec('ROLLBACK'); throw e; }
  }
  pool().set(abs, db);
  return db;
}

/** 事务：fn 抛错就回滚 */
// Offline repair only. Route the normal store clients through the already
// locked connection, without running schema migrations or opening another DB.
const repairConnections = new WeakSet();
export function withRepairTransaction(file, db, fn) {
  const key = path.resolve(file);
  if (pool().has(key)) throw Error('Database already open');
  return inTx(db, () => {
    pool().set(key, db);
    repairConnections.add(db);
    try { return fn(); }
    finally { repairConnections.delete(db); pool().delete(key); }
  });
}

export function inTx(db, fn) {
  if (repairConnections.has(db)) {
    db.exec('SAVEPOINT mirror_operation');
    try { const result = fn(); db.exec('RELEASE mirror_operation'); return result; }
    catch (error) {
      db.exec('ROLLBACK TO mirror_operation; RELEASE mirror_operation');
      throw error;
    }
  }
  db.exec('BEGIN IMMEDIATE');
  try { const out = fn(); db.exec('COMMIT'); return out; }
  catch (e) { try { db.exec('ROLLBACK'); } catch { /* already */ } throw e; }
}

/** 测试用：关掉并忘记某个路径的连接 */
export function closeTomorrowDb(file) {
  const abs = path.resolve(file);
  const db = pool().get(abs);
  if (db) { try { db.close(); } catch { /* ignore */ } pool().delete(abs); }
}
