// E0 第 2 批（2026-12-11）：记忆存储后端——memory.json（默认）/ dual（JSON 为准 + SQLite 对齐）/ sqlite（tomorrow.sqlite）【infrastructure】。
// 口径与前三批一致：默认 json 逐字不变；dual 期间 JSON 一直是完整真相，读时比一次、写后把库对齐；
// sqlite 模式只读写库（一个事务提交整份 state：事实 + 版本史 + 夜间回执一次落盘）。
// 表 tm_memory(collection, key, actor, seq, body)：一个集合一条行，seq 保持原数组顺序（版本史链按 seq 读回）。
import fs from 'node:fs';
import path from 'node:path';
import { persistStateAtomic } from '../../../lib/atomicJson.js';
import { withFileLock } from '../fileLock.js';
import { openTomorrowDb, inTx, tomorrowDbAvailable } from '../storage/tomorrowDb.js';
import { createSqliteCollectionSet } from '../storage/collection.js';
import { noteRead, noteWrite, noteMismatch, parityStats } from '../storage/parity.js';

// memory.json 里除 version 外的 7 个集合（prepared 是 nightly-runs.json 日志，不在记忆正文里）
export const MEMORY_COLLECTIONS = Object.freeze([
  'facts', 'histories', 'profiles', 'erasures', 'archive', 'nightlyRuns', 'pendingProjectionDeletes',
]);

const CELL = '\u0000'; // 复合键分隔符（actor + 天内键），不会出现在 actor / factId / profileId 里
const MEMORY_SPECS = Object.freeze({
  facts: { keyOf: (f) => f.factId, actorOf: (f) => f.actor },
  histories: { keyOf: (h) => String(h.actor) + CELL + String(h.factId), actorOf: (h) => h.actor },
  profiles: { keyOf: (p) => String(p.actor) + CELL + String(p.profileId), actorOf: (p) => p.actor },
  // 删除指纹没有自己的 id：按数组下标做键（追加/裁剪时整段重写；最多 500 行，代价可接受）
  erasures: { keyOf: (row, index) => String(index), actorOf: (row) => row.actor },
  archive: { keyOf: (row) => row.factId, actorOf: (row) => row.actor },
  nightlyRuns: { keyOf: (row) => String(row.actor) + CELL + String(row.key), actorOf: (row) => row.actor },
  pendingProjectionDeletes: { keyOf: (row) => String(row.actor) + CELL + String(row.factId), actorOf: (row) => row.actor },
});

export function memoryStoreMode(env = process.env) {
  const value = String(env.TOMORROW_STORE_MEMORY || '').trim();
  return value === 'dual' || value === 'sqlite' ? value : 'json';
}

// 路径口径与改造前 memory.js / nightlyRunner / proactiveSpeak 完全一致
export function memoryPath(env = process.env) {
  return env.TOMORROW_MEMORY_PATH || path.join(env.STORE_DATA_DIR || path.join(process.cwd(), 'data'), 'memory.json');
}

export function memoryDbPath(filePath, env = process.env) {
  return env.TOMORROW_SQLITE_PATH || path.join(path.dirname(filePath), 'tomorrow.sqlite');
}

const emptyState = () => ({ version: 1, facts: [] });
const fail = (code, message) => ({ ok: false, code, message });

function readJsonRaw(filePath) {
  let text;
  try { text = fs.readFileSync(filePath, 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return emptyState(); throw error; }
  return JSON.parse(text);
}

// 读出来的 state 补齐 7 个集合（缺失 = 空数组）；JSON 里本来没有的键不凭空造（保持旧读法原样）。
export function memoryStateOf(rows) {
  return { version: 1, ...rows };
}

export function canonicalMemoryState(state) {
  const out = { version: state && state.version !== undefined ? state.version : 1 };
  for (const name of MEMORY_COLLECTIONS) out[name] = Array.isArray(state && state[name]) ? state[name] : [];
  return out;
}

export function countMemoryCollections(state) {
  const out = {};
  for (const name of MEMORY_COLLECTIONS) out[name] = Array.isArray(state && state[name]) ? state[name].length : 0;
  out.total = Object.values(out).reduce((n, value) => n + value, 0);
  return out;
}

// 逐集合比（JSON 是权威）：返回第一处差异的人话说明，0 差异返回 null。
export function memoryStateDiff(left, right) {
  const a = canonicalMemoryState(left), b = canonicalMemoryState(right);
  for (const name of MEMORY_COLLECTIONS) {
    if (JSON.stringify(a[name]) !== JSON.stringify(b[name])) {
      return name + '（JSON ' + a[name].length + ' 条 / SQLite ' + b[name].length + ' 条）';
    }
  }
  return null;
}

function sqliteCollection(dbPath) {
  const db = openTomorrowDb(dbPath);
  return createSqliteCollectionSet({ db, table: 'tm_memory', specs: MEMORY_SPECS });
}

function sqliteRead(dbPath) {
  if (!tomorrowDbAvailable()) throw new Error('node:sqlite unavailable');
  if (!fs.existsSync(dbPath)) throw Object.assign(new Error('tomorrow.sqlite 不存在'), { code: 'ENOENT' });
  return memoryStateOf(sqliteCollection(dbPath).read());
}

function jsonBackend(filePath) {
  return {
    mode: 'json',
    filePath,
    read: () => readJsonRaw(filePath),
    lock: (fn) => withFileLock(filePath, fn),
    write: (state) => {
      const written = persistStateAtomic(filePath, state);
      return written.ok ? { ok: true } : { ok: false, message: written.message };
    },
  };
}

function sqliteBackend(dbPath) {
  const set = sqliteCollection(dbPath);
  let locked = null;
  return {
    mode: 'sqlite',
    filePath: dbPath,
    read() { return locked ? locked.state : memoryStateOf(set.read()); },
    lock(fn) {
      return inTx(openTomorrowDb(dbPath), () => {
        const loaded = set.read();
        // before 必须深拷贝：state 与它共享数组引用，原地 push / 改字段会污染 diff 基线（新增行会漏写）
        const before = JSON.parse(JSON.stringify(loaded));
        const state = memoryStateOf(loaded);
        locked = { before, state };
        try { return fn(); } finally { locked = null; }
      });
    },
    write(state) {
      if (!locked) return { ok: false, message: 'memory sqlite write outside transaction' };
      set.save(locked.before, state);
      return { ok: true };
    },
    replaceAll(state) { set.replaceAll(canonicalMemoryState(state)); },
  };
}

function dualBackend(json, sql) {
  return {
    mode: 'dual',
    filePath: json.filePath,
    read() {
      const state = json.read();
      try {
        noteRead('memory');
        const diff = memoryStateDiff(state, sql.read());
        if (diff) noteMismatch('memory', 'read', diff); // 读 JSON（真相），差异只记账不改变结果
      } catch (error) { noteMismatch('memory', 'read', 'sqlite 抛错：' + (error && error.message)); }
      return state;
    },
    lock: (fn) => json.lock(fn),
    write(state) {
      const written = json.write(state);
      if (!written.ok) return written;
      try { sql.replaceAll(state); noteWrite('memory'); }
      catch (error) { noteMismatch('memory', 'write', 'sqlite 抛错：' + (error && error.message)); }
      return written;
    },
  };
}

/** 按模式取后端；sqlite 打不开/不可用时回退 JSON（与消息存储同口径：不丢写） */
export function createMemoryBackend({ filePath = memoryPath(), mode = memoryStoreMode(), dbPath = null } = {}) {
  if (mode === 'json') return jsonBackend(filePath);
  const file = dbPath || memoryDbPath(filePath);
  let sql = null;
  try { sql = sqliteBackend(file); } catch { sql = null; }
  if (!sql) return jsonBackend(filePath);
  return mode === 'sqlite' ? sql : dualBackend(jsonBackend(filePath), sql);
}

// 5 处直读统一入口：按当前模式读整份 state（json/dual 读 JSON；sqlite 读库，库还不存在时回退 JSON 以免数据隐形）。
export function readMemoryState({ filePath = memoryPath(), env = process.env, mode = memoryStoreMode(env), dbPath = null } = {}) {
  // dual 的真相仍是 JSON；只有 sqlite 模式读库（库还没有时回退旧文件，避免切模式瞬间读不到数据）
  if (mode !== 'sqlite') return readJsonRaw(filePath);
  try { return sqliteRead(dbPath || memoryDbPath(filePath, env)); }
  catch { return readJsonRaw(filePath); }
}

function validImportState(state) {
  return !!state && state.version === 1 && Array.isArray(state.facts)
    && !(state.histories !== undefined && !Array.isArray(state.histories))
    && !(state.profiles !== undefined && !Array.isArray(state.profiles))
    && !(state.erasures !== undefined && !Array.isArray(state.erasures))
    && !(state.archive !== undefined && !Array.isArray(state.archive))
    && !(state.nightlyRuns !== undefined && !Array.isArray(state.nightlyRuns))
    && !(state.pendingProjectionDeletes !== undefined && !Array.isArray(state.pendingProjectionDeletes));
}

/**
 * 一次性导入 memory.json → SQLite（幂等；--resync 以 JSON 为准整份覆盖）。返回逐集合条数核对。
 * 默认：库里已有 facts 就跳过（重跑不重复写）；resync：清空 tm_memory 后按 JSON 整份重写（对齐用）。
 */
export function importMemoryToSqlite({ filePath = memoryPath(), dbPath = null, resync = false } = {}) {
  if (!fs.existsSync(filePath)) return fail('memory.import_missing', '找不到 ' + filePath + '（检查 STORE_DATA_DIR / TOMORROW_MEMORY_PATH）');
  let state;
  try { state = readJsonRaw(filePath); }
  catch (error) { return fail('memory.import_unreadable', '读不了 ' + filePath + '：' + (error && error.message)); }
  if (!validImportState(state)) return fail('memory.import_invalid', 'memory.json 结构不受支持');
  const file = dbPath || memoryDbPath(filePath);
  try {
    const set = sqliteCollection(file);
    const existing = set.read();
    const sqliteCounts = countMemoryCollections(existing);
    if (!resync && sqliteCounts.facts > 0) {
      const jsonCounts = countMemoryCollections(state);
      return { ok: true, skipped: true, json: jsonCounts, sqlite: sqliteCounts, diff: memoryStateDiff(state, existing), file };
    }
    set.replaceAll(canonicalMemoryState(state));
    const after = set.read();
    const json = countMemoryCollections(state);
    const sqlite = countMemoryCollections(after);
    const diff = memoryStateDiff(state, after);
    return { ok: !diff, resync: !!resync, json, sqlite, diff, file };
  } catch (error) { return fail('memory.import_failed', '导入失败：' + (error && error.message)); }
}

/** 对账（验收/巡检用）：逐集合比 JSON 与 SQLite；0 差异 = ok:true */
export function memoryParityReport({ filePath = memoryPath(), dbPath = null } = {}) {
  try {
    const json = canonicalMemoryState(readJsonRaw(filePath));
    const sqlite = canonicalMemoryState(sqliteCollection(dbPath || memoryDbPath(filePath)).read());
    const diff = memoryStateDiff(json, sqlite);
    const collections = {};
    for (const name of MEMORY_COLLECTIONS) {
      collections[name] = { json: json[name].length, sqlite: sqlite[name].length, same: JSON.stringify(json[name]) === JSON.stringify(sqlite[name]) };
    }
    return { ok: diff === null, diff, json: countMemoryCollections(json), sqlite: countMemoryCollections(sqlite), collections };
  } catch (error) { return fail('memory.parity_failed', String(error && error.message)); }
}

/** 账号清除：删库里该人的各集合行；删除指纹（erasures）按现有 JSON 口径保留。 */
export function purgeMemorySqlite(actor, { filePath = memoryPath(), dbPath = null } = {}) {
  const file = dbPath || memoryDbPath(filePath);
  if (!fs.existsSync(file)) return { ok: true, removed: 0 };
  try {
    const db = openTomorrowDb(file);
    const result = db.prepare("DELETE FROM tm_memory WHERE actor = ? AND collection <> 'erasures'").run(actor);
    return { ok: true, removed: Number(result.changes) || 0 };
  } catch (error) { return fail('memory.storage_error', String(error && error.message)); }
}

export function memoryStoreParity() { return parityStats('memory'); }
