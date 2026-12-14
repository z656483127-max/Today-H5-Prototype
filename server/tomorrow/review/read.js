// P1 复盘 / 统计（2026-12-12，feature/p1-review-stats）：owner 作用域复盘读模型【L3】。
//
// 只读聚合四类既有数据，把时间戳折成业务日键后交给纯计算（review/stats.js）：
//   · 任务：StorePort 任务表（owner 条件；createdAt/completedAt ISO、dueAt epoch ms）；
//   · 记忆：memory.json 事实库（按 actor；createdAt；禁忌不计入「记忆新增」）；
//   · 日程：calendar.json（按 actor；startAt）；
//   · 习惯：并行分支（P1 habits）的 tomorrow_habits / tomorrow_habit_checkins——本分支不建表、不写；
//     表不存在时 habits 返回 null（统计层 available:false，如实说「习惯还没接入」）。
//
// 口径：所有 day 都是业务日 YYYY-MM-DD（businessDay.js#businessDayKey，默认 Asia/Shanghai）；
// 时区只看服务端 env，不信客户端。读失败 fail-closed（抛出 → L4 服务回 503），不静默给空数据。
import { storeForOwner } from '../authn/ownerStore.js';
import { createMemoryStore } from '../memory.js';
import { createCalendarStore } from '../calendarStore.js';
import { ensureSqlite } from '../../store/sqlite.js';
import { businessDayKey, businessTimeZone } from '../businessDay.js';
import { expandOccurrences } from '../calendar/rrule.js';
import { authnEnabled } from '../authn/index.js';

// 任务扫描上限：复盘只读最近一段时间的任务；8 周/24 个周窗口在真实使用量内远小于该值。
export const TASK_SCAN_LIMIT = 1000;

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** 时间戳（epoch ms 或 ISO 字符串）→ 业务日键；非法/缺失返回 null（不猜日期）。 */
export function businessDayOf(value, zone = businessTimeZone()) {
  if (value === null || value === undefined || value === '') return null;
  const ms = typeof value === 'number' ? value : Date.parse(String(value));
  if (!Number.isFinite(ms)) return null;
  const day = businessDayKey(ms, zone);
  return DAY_RE.test(day) ? day : null;
}

/** sqlite 里是否存在某张表（只读探测；用于「习惯域是否已接入」的跨分支兼容）。 */
export function hasTable(db, name) {
  try {
    return !!db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(name);
  } catch {
    return false;
  }
}

function readTasks(actor, zone, deps) {
  const store = (deps.storeForOwner || storeForOwner)(actor);
  const rows = store.tasks.list({ limit: TASK_SCAN_LIMIT });
  return (Array.isArray(rows) ? rows : []).map((task) => ({
    id: task && task.id,
    createdDay: businessDayOf(task && task.createdAt, zone),
    dueDay: businessDayOf(task && task.dueAt, zone),
    completedDay: businessDayOf(task && task.completedAt, zone),
  })).filter((task) => task.id);
}

function readMemories(actor, zone, deps) {
  const store = deps.memory || createMemoryStore();
  const snapshot = store.profileSnapshot(actor);
  if (!snapshot || snapshot.ok !== true) {
    throw Object.assign(new Error('memory unavailable'), { code: 'memory.storage_error' });
  }
  const facts = (snapshot.state && Array.isArray(snapshot.state.facts)) ? snapshot.state.facts : [];
  return facts
    .filter((fact) => fact && (fact.type || 'fact') !== 'taboo') // 禁忌是用户设的边界，不算「记忆新增」
    // 新增按事实创建时间；旧事实缺 createdAt 时退回 updatedAt（不编时间，缺就 null 不计）。
    .map((fact) => ({ day: businessDayOf(fact.createdAt || fact.updatedAt || fact.at, zone) }))
    .filter((fact) => fact.day);
}

function readEvents(actor, zone, deps, now = Date.now()) {
  // 修（2026-12-13 DSH，Codex 发现的风险一）：工作台日程写 SQLite tomorrow_schedule_events，本函数此前只读
  // 旧版 calendar.json → 复盘统计漏算新日程。改为双读：
  //   ① SQLite 新版（工作台/API 写入，053 日程）；与 readHabits 同直读模式（同层，不跨级 import）。
  //   ② 旧版 calendar.json（经典版历史数据，保留兼容）。
  // 任一侧不可用不阻断另一侧（fail-open 到「少算」而不是「整段挂」）。
  //
  // B5（2026-12-13 DSH）：重复日程按 RRULE 展开——只按原始行 start_at 计 1 会把「每周一」算成只出现一次；
  //   展开窗口取 now-70d ~ now+14d（复盘窗口最多 8 周=56 天，窗口外的 occurrence 由统计层按报告窗口过滤）。
  // B6（2026-12-13 DSH）：owner 口径与 L3 eventStore.scheduleOwnerKey 一致——账号模式按 actor，demo 模式为 NULL；
  //   用 SQLite `owner_id IS ?`（NULL-safe），修掉此前 `owner_id = ?` 在 demo 模式恒不匹配、复盘日程恒为 0。
  const days = [];
  const authn = typeof deps.authnEnabled === 'function' ? deps.authnEnabled : authnEnabled;
  const ownerKey = authn() ? actor : null;
  const fromMs = now - 70 * 86400e3;
  const toMs = now + 14 * 86400e3;
  const pushOccurrences = (event) => {
    const expanded = expandOccurrences(event, { fromMs, toMs });
    for (const occ of expanded.occurrences) {
      const day = businessDayOf(occ.startMs, zone);
      if (day) days.push({ day });
    }
  };
  try {
    const db = (deps.sqlite || ensureSqlite)();
    if (hasTable(db, 'tomorrow_schedule_events')) {
      const list = db.prepare(
        'SELECT start_at, end_at, all_day, repeat_rule FROM tomorrow_schedule_events WHERE owner_id IS ? AND deleted_at IS NULL',
      ).all(ownerKey);
      for (const row of list) {
        const start = Date.parse(row && row.start_at);
        const end = row && row.end_at ? Date.parse(row.end_at) : null;
        pushOccurrences({
          start,
          end: Number.isFinite(end) && end >= start ? end : null,
          allDay: !!(row && row.all_day === 1),
          repeat: (row && row.repeat_rule) || null,
        });
      }
    }
  } catch { /* SQLite 不可用：旧版仍可读 */ }
  try {
    const store = deps.calendar || createCalendarStore();
    const listed = store.list({ actor });
    const entries = Array.isArray(listed) ? listed : (listed && Array.isArray(listed.items) ? listed.items : []);
    for (const entry of entries) {
      pushOccurrences({
        start: Date.parse(entry && entry.startAt),
        end: null,
        allDay: false,
        repeat: (entry && entry.repeat) || null,
      });
    }
  } catch { /* 旧版不可用：新版仍可读 */ }
  return days;
}


/**
 * 习惯 / 打卡（只读兼容并行分支的表结构；本分支不建表、不写）：
 *   tomorrow_habits(habit_id, owner_id, name, freq, created_at, updated_at)
 *   tomorrow_habit_checkins(habit_id, owner_id, day, at)
 * 表不存在 → {available:false, habits:null, checkins:[]}，统计层如实标「习惯还没接入」。
 */
export function readHabits(actor, zone, deps = {}) {
  let db;
  try {
    db = (deps.sqlite || ensureSqlite)();
  } catch {
    return { available: false, habits: null, checkins: [] };
  }
  if (!hasTable(db, 'tomorrow_habits') || !hasTable(db, 'tomorrow_habit_checkins')) {
    return { available: false, habits: null, checkins: [] };
  }
  try {
    const habits = db.prepare('SELECT habit_id, freq, created_at FROM tomorrow_habits WHERE owner_id = ?')
      .all(actor)
      .map((row) => ({ id: row.habit_id, freq: row.freq === 'weekly' ? 'weekly' : 'daily', createdDay: businessDayOf(row.created_at, zone) }));
    const checkins = db.prepare('SELECT habit_id, day FROM tomorrow_habit_checkins WHERE owner_id = ?')
      .all(actor)
      .map((row) => ({ habitId: row.habit_id, day: row.day }))
      .filter((row) => typeof row.habitId === 'string' && DAY_RE.test(row.day));
    return { available: true, habits, checkins };
  } catch {
    return { available: false, habits: null, checkins: [] };
  }
}

/**
 * 读一个 owner 的复盘事实（归一化业务日）。
 * @returns {{tasks, memories, events, habits: null|[{id,freq,createdDay}], checkins, habitDomainAvailable: boolean}}
 */
export function readOwnerFacts({ actor, now = Date.now(), zone = businessTimeZone(), deps = {} } = {}) {
  if (typeof actor !== 'string' || !actor.trim()) {
    throw Object.assign(new Error('actor required'), { code: 'review.invalid_input' });
  }
  const habits = readHabits(actor, zone, deps);
  return {
    tasks: readTasks(actor, zone, deps),
    memories: readMemories(actor, zone, deps),
    events: readEvents(actor, zone, deps, now),
    habits: habits.habits,
    checkins: habits.checkins,
    habitDomainAvailable: habits.available,
    readAt: Number.isFinite(Number(now)) ? Number(now) : Date.now(),
  };
}
