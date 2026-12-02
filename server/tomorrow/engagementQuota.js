// B1b #43 迎合配额（规则版，OWN）——每主题计数配额状态机 + JSON 域落库。
// 口径（概念包 A1 §4.3）：第 1/2 次问同一件事 → 迎合适配形式（accommodate）；第 3 次必须说真话（truth）；
// 一直不问 → 不主动挑战。重置口径 = 主题层计数（跨天重置）；阈值默认 3，可用 ENGAGEMENT_QUOTA_N 覆盖。
// 诚实标注：这是"第几次问同一主题"的计数状态机，不是对用户情绪/信任度的推断。
import fs from 'node:fs';
import path from 'node:path';
import { topicKey } from './feedbackShadow.js';

export const DEFAULT_QUOTA_N = 3;
export const QUOTA_PHASES = ['accommodate', 'truth'];

// 纯函数：{count, quotaN} → {phase, timesAsked}（不改输入，无副作用）。
// count >= quotaN → truth（第 N 次 must_truth）；否则 accommodate。
export function quotaPhase({ count = 0, quotaN = DEFAULT_QUOTA_N } = {}) {
  const n = Number.isFinite(quotaN) && quotaN > 0 ? quotaN : DEFAULT_QUOTA_N;
  const c = Number.isFinite(count) && count > 0 ? count : 0;
  return { phase: c >= n ? 'truth' : 'accommodate', timesAsked: c };
}

// 主题层计数（同 feedbackShadow 的 topicKey 归一：去时间词/联系方式后同义归并）。
export function quotaKeyOf(text) {
  return topicKey(text);
}

// ---------- JSON 域落库（actor 级 × 主题级计数；跨天重置） ----------
const STATE_VERSION = 1;
function dayKey(ms) { return new Date(ms).toISOString().slice(0, 10); }

export function quotaStatePath(env = process.env) {
  return env.TOMORROW_QUOTA_PATH || path.join(env.STORE_DATA_DIR || path.join(process.cwd(), 'data'), 'engagement-quota.json');
}

// ---------- 并发写锁 + 原子写（与 feedback.js 同模式：O_EXCL 锁 + PID/stale 清理 + tmp/fsync/rename） ----------
function isStaleLock(lockPath) {
  try {
    const raw = fs.readFileSync(lockPath, 'utf8').trim();
    const pid = parseInt(raw, 10);
    if (!Number.isInteger(pid) || pid <= 0) return true;
    try { process.kill(pid, 0); return false; } catch (e) { return e && e.code === 'ESRCH'; }
  } catch (_) {
    return true;
  }
}

function withWriteLock(filePath, fn) {
  const lockPath = filePath + '.lock';
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  let fd = null;
  for (let attempt = 0; attempt < 200; attempt += 1) {
    try {
      fd = fs.openSync(lockPath, 'wx');
      break;
    } catch (e) {
      if (!e || e.code !== 'EEXIST') throw e;
      if (isStaleLock(lockPath)) {
        try { fs.unlinkSync(lockPath); } catch (_) {}
        continue;
      }
      const until = Date.now() + 5;
      while (Date.now() < until) { /* 短暂等待锁释放 */ }
    }
  }
  if (fd === null) throw new Error('state store busy (lock held)');
  try {
    try { fs.writeFileSync(fd, String(process.pid), 'utf8'); } catch (_) {}
    return fn();
  } finally {
    try { fs.closeSync(fd); } catch (_) {}
    try { fs.unlinkSync(lockPath); } catch (_) {}
  }
}

function atomicWrite(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = filePath + '.tmp-' + process.pid + '-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
  let fd = null;
  try {
    fd = fs.openSync(tmp, 'wx');
    fs.writeFileSync(fd, JSON.stringify(value), 'utf8');
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(tmp, filePath);
  } catch (e) {
    try { if (fd !== null) fs.closeSync(fd); } catch (_) {}
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch (_) {}
    throw e;
  }
}

export function createQuotaStore({ filePath = quotaStatePath(), now = Date.now } = {}) {
  const ts = () => (typeof now === 'function' ? now() : now);
  const read = () => {
    if (!fs.existsSync(filePath)) return { version: STATE_VERSION, actors: {} };
    const s = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (!s || s.version !== STATE_VERSION) throw new Error('invalid quota state');
    if (s.actors !== undefined) {
      if (!s.actors || typeof s.actors !== 'object' || Array.isArray(s.actors)) throw new Error('invalid quota owners');
      for (const [owner, state] of Object.entries(s.actors)) {
        if (!state?.entries || typeof state.entries !== 'object' || Array.isArray(state.entries)) throw new Error('invalid quota entries');
        if (Object.values(state.entries).some(entry => !entry || entry.actor !== owner)) throw new Error('invalid quota owner');
      }
      return s;
    }
    if (!s.entries || typeof s.entries !== 'object' || Array.isArray(s.entries)) throw new Error('invalid quota state');
    const actors = {};
    for (const [key, entry] of Object.entries(s.entries)) {
      if (!entry || typeof entry.actor !== 'string') throw new Error('invalid quota entry');
      if (!Object.hasOwn(actors, entry.actor)) Object.defineProperty(actors, entry.actor, { value: { entries: {} }, enumerable: true });
      Object.defineProperty(actors[entry.actor].entries, key, { value: entry, enumerable: true });
    }
    return { version: STATE_VERSION, actors };
  };
  const write = (s) => {
    atomicWrite(filePath, s);
  };
  // 读某主题：跨天自动重置（主题层计数，重置口径 = 当日）
  const entryOf = (s, actor, key) => {
    const today = dayKey(ts());
    const e = Object.hasOwn(s.actors, actor) ? s.actors[actor].entries[key] : null;
    if (!e || e.actor !== actor || e.day !== today) return null;
    return e;
  };
  const get = (actor, topicText, { quotaN = DEFAULT_QUOTA_N } = {}) => {
    const s = read();

    const key = quotaKeyOf(topicText);
    const e = entryOf(s, actor, key);
    const count = e ? e.count : 0;
    return { actor, key, topic: String(topicText || ''), timesAsked: count, phase: quotaPhase({ count, quotaN }).phase, quotaN: quotaN > 0 ? quotaN : DEFAULT_QUOTA_N, day: dayKey(ts()) };
  };
  // 记录一次提问 → 返回记录后的 {phase, timesAsked}（锁内 read-modify-write，防并发丢计数）
  const record = (actor, topicText, { quotaN = DEFAULT_QUOTA_N } = {}) => {
    const n = quotaN > 0 ? quotaN : DEFAULT_QUOTA_N;
    return withWriteLock(filePath, () => {
      const s = read();
      const today = dayKey(ts());
      const key = quotaKeyOf(topicText);
      const owned = Object.hasOwn(s.actors, actor) ? s.actors[actor].entries : {};
      const prev = owned[key]?.day === today ? owned[key].count : 0;
      const count = prev + 1;
      const entries = { ...owned };
      entries[key] = { actor, topic: String(topicText || ''), count, day: today, updatedAt: new Date(ts()).toISOString() };
      write({ version: STATE_VERSION, actors: { ...s.actors, [actor]: { entries } } });
      return { actor, key, topic: String(topicText || ''), timesAsked: count, phase: quotaPhase({ count, quotaN: n }).phase, quotaN: n, day: today };
    });
  };
  // 全部主题计数（供主动调度读）——仅当日且 actor 匹配
  const list = (actor) => {
    const s = read();
    const today = dayKey(ts());
    const out = [];
    for (const [key, e] of Object.entries(Object.hasOwn(s.actors, actor) ? s.actors[actor].entries : {})) {
      if (e.actor === actor && e.day === today) {
        out.push({ key, topic: e.topic, timesAsked: e.count, phase: quotaPhase({ count: e.count }).phase, day: e.day, updatedAt: e.updatedAt });
      }
    }
    return out;
  };
  return { get, record, list };
}
