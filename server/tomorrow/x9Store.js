// X9 动态/点子/资源库后端存储（2026-11-30）。
// 存储：JSON（TOMORROW_X9_PATH || STORE_DATA_DIR/x9.json），按 actor 分区，version:1。
// 分区形状：{ [actor]: { activities: [], ideas: [], library: [] } }；条目 {id,text,createdAt,updatedAt}。
// 原子写：tmp + fsync + rename（persistStateAtomic，feedback.js 冻结实现）。
// 写锁：O_EXCL 锁文件、锁内「读最新→变更→原子写」（同 memory.js transaction 语义）；
//       拿不到锁=storage_error('busy')，不丢更新、不静默覆盖。
// 读损坏/版本不符/形状非法：fail-closed（storage_error），不静默清空、不重建文件。
// 边界：单进程演示可用；跨进程并发与单一写入权威未证（与 feedback.js 同边界，UNKNOWN）。
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { persistStateAtomic } from './feedback.js';

export const X9_KINDS = ['activity', 'idea', 'library'];
export const X9_VERSION = 1;
export const X9_TEXT_MAX = 500;

// kind（外部白名单，单数）→ 分区键（复数）。分区形状：{ activities, ideas, library }。
const X9_KEYS = ['activities', 'ideas', 'library'];
const KEY_OF_KIND = { activity: 'activities', idea: 'ideas', library: 'library' };

const validActor = (actor) => typeof actor === 'string' && !!actor.trim();
const err = (code, message) => ({ object: 'error', code, message });
const storageErr = (message) => ({ ok: false, object: 'error', code: 'storage_error', message });

export function resolveX9Path(env = process.env) {
  if (env.TOMORROW_X9_PATH) return env.TOMORROW_X9_PATH;
  const dataDir = env.STORE_DATA_DIR || path.join(process.cwd(), 'data');
  return path.join(dataDir, 'x9.json');
}

// validX9Item：新增条目入参 {kind,text} 的纯校验（kind 白名单 / text 非空 / ≤500 字）。无 IO。
export function validX9Item(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return false;
  if (!X9_KINDS.includes(input.kind)) return false;
  if (typeof input.text !== 'string' || !input.text.trim()) return false;
  if (input.text.length > X9_TEXT_MAX) return false;
  return true;
}

// 存量条目形状校验（读损坏 fail-closed 用）：id/text/createdAt/updatedAt 均为字符串。
function validItemShape(item) {
  return !!item && typeof item === 'object' && !Array.isArray(item)
    && typeof item.id === 'string' && typeof item.text === 'string'
    && typeof item.createdAt === 'string' && typeof item.updatedAt === 'string';
}

function emptyState() {
  return { version: X9_VERSION, actors: {} };
}

// 读取：缺文件=正常空态；损坏 JSON/版本不符/分区形状非法=明确失败（不静默返回空）。
export function loadX9State(filePath) {
  if (!fs.existsSync(filePath)) return { ok: true, state: emptyState(), missing: true };
  let raw;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch (e) {
    return { ok: false, code: 'io', message: 'read failed: ' + String((e && e.message) || e) };
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    return { ok: false, code: 'corrupt', message: 'invalid JSON' };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || parsed.version !== X9_VERSION) {
    return { ok: false, code: 'version', message: 'version mismatch' };
  }
  if (!parsed.actors || typeof parsed.actors !== 'object' || Array.isArray(parsed.actors)) {
    return { ok: false, code: 'corrupt', message: 'actors partition invalid' };
  }
  for (const actor of Object.keys(parsed.actors)) {
    const p = parsed.actors[actor];
    if (!p || typeof p !== 'object' || Array.isArray(p)) {
      return { ok: false, code: 'corrupt', message: 'actor partition invalid: ' + actor };
    }
    for (const key of X9_KEYS) {
      const list = p[key];
      if (!Array.isArray(list)) {
        return { ok: false, code: 'corrupt', message: 'partition list invalid: ' + actor + '.' + key };
      }
      for (const item of list) {
        if (!validItemShape(item)) {
          return { ok: false, code: 'corrupt', message: 'item invalid: ' + actor + '.' + key };
        }
      }
    }
  }
  return { ok: true, state: { version: X9_VERSION, actors: parsed.actors } };
}

// 写事务：O_EXCL 锁内「读最新→transform→原子写」；transform(next) 返回 {error} 中止（不写）或 {result} 附加返回值。
// 审核修正（F）：锁文件写 PID + stale 检测（对齐 feedback.js），崩溃残留 .lock 自动清理重试一次，不永久 busy。
function isStaleLock(lockPath) {
  try {
    const raw = fs.readFileSync(lockPath, 'utf8').trim();
    const pid = parseInt(raw, 10);
    if (!Number.isInteger(pid) || pid <= 0) return true;
    try { process.kill(pid, 0); return false; } catch (e) { return e && e.code === 'ESRCH'; }
  } catch (_) { return true; }
}

function transaction(filePath, fn) {
  const lockPath = filePath + '.lock';
  let fd = null;
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    try {
      fd = fs.openSync(lockPath, 'wx');
    } catch (e) {
      if (e && e.code === 'EEXIST' && isStaleLock(lockPath)) {
        try { fs.unlinkSync(lockPath); } catch (_) {}
        fd = fs.openSync(lockPath, 'wx'); // stale 清理后重试一次
      } else {
        throw e;
      }
    }
    try { fs.writeSync(fd, String(process.pid)); } catch (_) {}
    const r = loadX9State(filePath);
    if (!r.ok) return storageErr('x9 ' + r.code + ': ' + r.message);
    const outcome = fn(r.state);
    if (outcome && outcome.error) return outcome.error;
    const w = persistStateAtomic(filePath, r.state);
    if (!w.ok) return storageErr(w.message);
    return { ok: true, result: outcome && outcome.result ? outcome.result : null };
  } catch (e) {
    return storageErr(e && e.code === 'EEXIST' ? 'x9 busy' : String((e && e.message) || e));
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch (_) {}
      try { fs.unlinkSync(lockPath); } catch (_) {}
    }
  }
}

function partitionOf(state, actor) {
  const p = state.actors[actor];
  if (!p || typeof p !== 'object' || Array.isArray(p)) return { activities: [], ideas: [], library: [] };
  const list = (k) => (Array.isArray(p[k]) ? p[k] : []);
  return { activities: list('activities'), ideas: list('ideas'), library: list('library') };
}

function ensurePartition(state, actor) {
  let p = state.actors[actor];
  if (!p || typeof p !== 'object' || Array.isArray(p)) {
    p = { activities: [], ideas: [], library: [] };
    state.actors[actor] = p;
  }
  for (const key of X9_KEYS) if (!Array.isArray(p[key])) p[key] = [];
  return p;
}

export function createX9Store({ filePath = resolveX9Path(), now = Date.now } = {}) {
  const ts = (x) => (typeof x === 'function' ? x() : x);

  return {
    filePath,

    // 读：每次直接读磁盘（无缓存），actor 分区；损坏 → {ok:false, code:'storage_error'}（fail-closed）。
    getX9(actor) {
      if (!validActor(actor)) return { ok: false, ...err('invalid_input', 'actor required') };
      const r = loadX9State(filePath);
      if (!r.ok) return storageErr('x9 ' + r.code + ': ' + r.message);
      const p = partitionOf(r.state, actor);
      return { ok: true, activities: p.activities, ideas: p.ideas, library: p.library };
    },

    // 整区覆盖：写入该 actor 的 activities/ideas/library（条目形状全量校验，任一非法不落盘；缺省数组置空）。
    setX9(actor, partition) {
      if (!validActor(actor)) return { ok: false, ...err('invalid_input', 'actor required') };
      const input = (partition && typeof partition === 'object' && !Array.isArray(partition)) ? partition : {};
      const next = { activities: [], ideas: [], library: [] };
      for (const key of X9_KEYS) {
        if (input[key] === undefined || input[key] === null) continue;
        if (!Array.isArray(input[key])) return { ok: false, ...err('invalid_input', key + ' 必须为数组') };
        for (const item of input[key]) {
          if (!validItemShape(item)) return { ok: false, ...err('invalid_input', key + ' 存在非法条目') };
        }
        next[key] = input[key];
      }
      const w = transaction(filePath, (state) => {
        state.actors[actor] = next;
        return { result: { activities: next.activities, ideas: next.ideas, library: next.library } };
      });
      if (!w.ok) return w;
      return { ok: true, ...w.result };
    },

    // 追加：validX9Item 校验（kind 白名单/text 非空 ≤500 字）；id=x9-<uuid>；createdAt=updatedAt=now。
    addX9Item(actor, input) {
      if (!validActor(actor)) return { ok: false, ...err('invalid_input', 'actor required') };
      if (!validX9Item(input)) {
        return { ok: false, ...err('invalid_input', 'kind ∈ activity|idea|library，text 非空且 ≤' + X9_TEXT_MAX + ' 字') };
      }
      const nowMs = ts(now);
      const item = {
        id: 'x9-' + randomUUID(),
        text: input.text.trim(),
        createdAt: new Date(nowMs).toISOString(),
        updatedAt: new Date(nowMs).toISOString(),
      };
      const w = transaction(filePath, (state) => {
        const p = ensurePartition(state, actor);
        p[KEY_OF_KIND[input.kind]].push(item);
        return { result: { item } };
      });
      if (!w.ok) return w;
      return { ok: true, item: w.result.item };
    },

    // 删除：显式入口（kind+id 必填）；只删本 actor 分区内条目，未命中=not_found。
    removeX9Item(actor, kind, id) {
      if (!validActor(actor)) return { ok: false, ...err('invalid_input', 'actor required') };
      if (!X9_KINDS.includes(kind)) return { ok: false, ...err('invalid_input', 'kind 非法') };
      if (typeof id !== 'string' || !id.trim()) return { ok: false, ...err('invalid_input', 'id required') };
      const key = KEY_OF_KIND[kind];
      const w = transaction(filePath, (state) => {
        const p = state.actors[actor];
        const list = p && Array.isArray(p[key]) ? p[key] : null;
        if (!list) return { error: { ok: false, ...err('not_found', 'item not found') } };
        const i = list.findIndex((x) => x.id === id);
        if (i < 0) return { error: { ok: false, ...err('not_found', 'item not found') } };
        list.splice(i, 1);
        return { result: { removed: id } };
      });
      if (!w.ok) return w;
      return { ok: true, removed: w.result.removed };
    },
  };
}

let defaultStore = null;
export function defaultX9Store() {
  if (!defaultStore) defaultStore = createX9Store();
  return defaultStore;
}
