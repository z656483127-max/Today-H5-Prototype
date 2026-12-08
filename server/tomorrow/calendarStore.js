// C1 日历条目存储（JSON 域，actor 级）——与 memory/relations 同模式：
//   原子写（tmp+fsync+rename，复用 feedback.persistStateAtomic）+ .lock 简单互斥（busy 不丢更新）；
//   损坏 fail-closed（storage_error，不静默清空）；路径 env PUSH 同款：
//   TOMORROW_CALENDAR_PATH || STORE_DATA_DIR/calendar.json（版本 1）。
// 条目：{id, actor, title, startAt, endAt|null, allDay:boolean, createdAt}；无评分字段。
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { persistStateAtomic } from './feedback.js';

export const CALENDAR_STORE_VERSION = 1;
export const CALENDAR_TITLE_MAX = 200;

export function calendarStorePath(env = process.env) {
  if (env.TOMORROW_CALENDAR_PATH) return env.TOMORROW_CALENDAR_PATH;
  return path.join(env.STORE_DATA_DIR || path.join(process.cwd(), 'data'), 'calendar.json');
}

function emptyState() {
  return { version: CALENDAR_STORE_VERSION, entries: [] };
}

export function validateCalendarEntry(b) {
  if (!b || typeof b !== 'object') return { ok: false, code: 'invalid_input', message: '条目必填' };
  if (typeof b.title !== 'string' || !b.title.trim() || b.title.trim().length > CALENDAR_TITLE_MAX) {
    return { ok: false, code: 'invalid_input', message: '标题必填且 ≤ ' + CALENDAR_TITLE_MAX + ' 字' };
  }
  if (typeof b.startAt !== 'string' || !Number.isFinite(Date.parse(b.startAt))) {
    return { ok: false, code: 'invalid_input', message: 'startAt 必须是合法时间' };
  }
  if (b.endAt !== undefined && b.endAt !== null) {
    if (typeof b.endAt !== 'string' || !Number.isFinite(Date.parse(b.endAt))) {
      return { ok: false, code: 'invalid_input', message: 'endAt 必须是合法时间' };
    }
    if (Date.parse(b.endAt) < Date.parse(b.startAt)) {
      return { ok: false, code: 'invalid_input', message: 'endAt 不得早于 startAt' };
    }
  }
  if (b.allDay !== undefined && b.allDay !== null && typeof b.allDay !== 'boolean') {
    return { ok: false, code: 'invalid_input', message: 'allDay 必须是布尔' };
  }
  if (b.inferred !== undefined && typeof b.inferred !== 'boolean') {
    return { ok: false, code: 'invalid_input', message: 'inferred 必须是布尔' };
  }
  if (b.inferred === true && (!Array.isArray(b.derivedFrom) || b.derivedFrom.length === 0
    || Array.from(b.derivedFrom).some((id) => typeof id !== 'string' || !id.trim()))) {
    return { ok: false, code: 'invalid_input', message: '推断日历条目必须有非空来源事件 id 数组 derivedFrom' };
  }
  return { ok: true };
}

function provenanceOf(entry) {
  return { inferred: entry.inferred === true, derivedFrom: entry.inferred === true ? [...entry.derivedFrom] : [] };
}

export function createCalendarStore({ filePath = calendarStorePath(), now = Date.now } = {}) {
  const ts = () => (typeof now === 'function' ? now() : now);
  const read = () => {
    if (!fs.existsSync(filePath)) return { ok: true, state: emptyState() };
    try {
      const s = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      if (!s || s.version !== CALENDAR_STORE_VERSION || !Array.isArray(s.entries)) throw new Error('invalid calendar store');
      s.entries = s.entries.map((entry) => {
        if (!validateCalendarEntry(entry).ok) throw new Error('invalid calendar entry');
        return { ...entry, ...provenanceOf(entry) };
      });
      return { ok: true, state: s };
    } catch (e) {
      return { ok: false, error: 'calendar store 损坏：' + String((e && e.message) || e) };
    }
  };
  const withLock = (fn) => {
    const lockPath = filePath + '.lock';
    // owner 标记：仅当 openSync('wx') 成功后 fd 才非空 = 本写者确实创建并持有锁；
    // busy（EEXIST）时 fd 保持 null，不得进入释放分支。
    let fd = null;
    try {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fd = fs.openSync(lockPath, 'wx');
      const cur = read();
      if (!cur.ok) return { ok: false, code: 'storage_error', message: cur.error };
      const r = fn(cur.state);
      if (!r.ok) return r;
      const w = persistStateAtomic(filePath, cur.state);
      return w.ok ? r : { ok: false, code: 'storage_error', message: w.message };
    } catch (e) {
      return { ok: false, code: 'storage_error', message: e && e.code === 'EEXIST' ? 'calendar store busy' : String((e && e.message) || e) };
    } finally {
      // 修复 P1-06：只有自己成功创建锁（fd 非空）才 close+unlink；
      // 原 `fd !== undefined` 对 null 恒真，busy 失败写者会删掉他人锁文件 → 后续写者进入原持有者临界区。
      if (fd !== null) { try { fs.closeSync(fd); } catch (_) {} try { fs.unlinkSync(lockPath); } catch (_) {} }
    }
  };

  return {
    filePath,
    list({ actor } = {}) {
      const cur = read();
      if (!cur.ok) return [];
      return cur.state.entries.filter((e) => actor === undefined || actor === null || e.actor === actor);
    },
    // 区分"无条目"与"存储损坏"：list() 沿用吞错返回 []（feed 排序仅把日程当提示，降级优于 500）；
    // 需要如实暴露读失败的探测面（collect/h5Sources）用 listChecked。
    listChecked({ actor } = {}) {
      const cur = read();
      if (!cur.ok) return { ok: false, error: cur.error, entries: [] };
      return { ok: true, entries: cur.state.entries.filter((e) => actor === undefined || actor === null || e.actor === actor) };
    },
    get({ actor, id }) {
      const cur = read();
      if (!cur.ok) return null;
      return cur.state.entries.find((e) => e.actor === actor && e.id === id) || null;
    },
    create({ actor, title, startAt, endAt = null, allDay = false, requestId = null, inferred = false, derivedFrom = [] }) {
      if (!actor || typeof actor !== 'string') return { ok: false, code: 'invalid_input', message: 'actor required' };
      const v = validateCalendarEntry({ title, startAt, endAt, allDay, inferred, derivedFrom });
      if (!v.ok) return v;
      // GAP-1 幂等：同 actor 同 requestId 不重复创建（返回已存在条目，created:false）；无 requestId 每次新建。
      return withLock((state) => {
        if (typeof requestId === 'string' && requestId) {
          const existing = state.entries.find((e) => e.actor === actor && e.requestId === requestId);
          if (existing) {
            // 旧字段沿用既有幂等规则；新增来源不同不能被误报为已成功创建。
            if (JSON.stringify(provenanceOf(existing)) !== JSON.stringify(provenanceOf({ inferred, derivedFrom }))) {
              return { ok: false, code: 'conflict', message: 'requestId 已用于不同的日历来源' };
            }
            return { ok: true, entry: existing, created: false };
          }
        }
        const entry = {
          id: 'cal-' + randomUUID(),
          actor,
          title: inferred === true ? title : String(title).trim(),
          startAt,
          endAt: endAt || null,
          allDay: allDay === true,
          ...provenanceOf({ inferred, derivedFrom }),
          requestId: typeof requestId === 'string' && requestId ? requestId : null,
          createdAt: new Date(ts()).toISOString(),
        };
        state.entries.push(entry);
        return { ok: true, entry, created: true };
      });
    },
    remove({ actor, id }) {
      if (!actor || typeof id !== 'string' || !id) return { ok: false, code: 'invalid_input', message: 'actor/id required' };
      return withLock((state) => {
        const before = state.entries.length;
        state.entries = state.entries.filter((e) => !(e.actor === actor && e.id === id));
        return { ok: true, removed: state.entries.length < before };
      });
    },
  };
}

export function createDefaultCalendarStore() {
  return createCalendarStore();
}
