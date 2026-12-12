// P1 习惯/目标（2026-12-12）：习惯与目标的 SQLite 存储。
// 【L3 存储】表结构见 server/data/migrations/052_habits_goals.sql；连接只经 server/store/sqlite.js#ensureSqlite
//（主库唯一创建点，WAL/foreign_keys/迁移都在那里），本文件不自己 new DatabaseSync。
// 所有读写都带 owner_id 条件（越权 = 查不到，而不是读到了再过滤）；打卡用 PK(habit_id, day) + INSERT OR IGNORE
// 天然幂等；删习惯与删打卡同一事务（不留孤儿行）。
import { randomUUID } from 'node:crypto';
import { ensureSqlite } from '../../store/sqlite.js';

export const MAX_HABITS_PER_OWNER = 200;
export const MAX_GOALS_PER_OWNER = 200;

function db() {
  return ensureSqlite();
}

function iso(value) {
  const ms = Number(value);
  return new Date(Number.isFinite(ms) ? ms : Date.now()).toISOString();
}

function mapHabit(row) {
  if (!row) return null;
  return {
    id: row.habit_id,
    ownerId: row.owner_id,
    name: row.name,
    frequency: row.freq,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapGoal(row) {
  if (!row) return null;
  return {
    id: row.goal_id,
    ownerId: row.owner_id,
    name: row.name,
    target: Number(row.target),
    current: Number(row.current),
    unit: row.unit == null ? null : String(row.unit),
    deadline: row.deadline == null ? null : String(row.deadline),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

// ---------- 习惯 ----------

export function listHabitRows(ownerId) {
  return db().prepare('SELECT * FROM tomorrow_habits WHERE owner_id = ? ORDER BY created_at, habit_id').all(ownerId).map(mapHabit);
}

export function countHabits(ownerId) {
  const row = db().prepare('SELECT COUNT(*) AS n FROM tomorrow_habits WHERE owner_id = ?').get(ownerId);
  return Number(row && row.n) || 0;
}

export function getHabitRow(ownerId, habitId) {
  return mapHabit(db().prepare('SELECT * FROM tomorrow_habits WHERE owner_id = ? AND habit_id = ?').get(ownerId, habitId));
}

export function insertHabitRow({ ownerId, name, frequency, now = Date.now(), id = null }) {
  const at = iso(now);
  const habitId = id || ('habit-' + randomUUID());
  db().prepare('INSERT INTO tomorrow_habits(habit_id, owner_id, name, freq, created_at, updated_at) VALUES (?,?,?,?,?,?)')
    .run(habitId, ownerId, name, frequency, at, at);
  return getHabitRow(ownerId, habitId);
}

export function updateHabitRow({ ownerId, habitId, patch, now = Date.now() }) {
  const at = iso(now);
  const sets = [];
  const values = [];
  if (patch.name !== undefined) { sets.push('name = ?'); values.push(patch.name); }
  if (patch.frequency !== undefined) { sets.push('freq = ?'); values.push(patch.frequency); }
  if (!sets.length) return { changed: false, habit: getHabitRow(ownerId, habitId) };
  sets.push('updated_at = ?');
  values.push(at, ownerId, habitId);
  const result = db().prepare('UPDATE tomorrow_habits SET ' + sets.join(', ') + ' WHERE owner_id = ? AND habit_id = ?').run(...values);
  return { changed: Number(result.changes) > 0, habit: getHabitRow(ownerId, habitId) };
}

/** 删习惯 + 级联删打卡（同事务，返回删掉的打卡行数）。 */
export function deleteHabitRow({ ownerId, habitId }) {
  const handle = db();
  handle.exec('BEGIN IMMEDIATE');
  try {
    const row = handle.prepare('SELECT * FROM tomorrow_habits WHERE owner_id = ? AND habit_id = ?').get(ownerId, habitId);
    if (!row) {
      handle.exec('ROLLBACK');
      return { habit: null, checkinsRemoved: 0 };
    }
    const removed = handle.prepare('DELETE FROM tomorrow_habit_checkins WHERE owner_id = ? AND habit_id = ?').run(ownerId, habitId);
    handle.prepare('DELETE FROM tomorrow_habits WHERE owner_id = ? AND habit_id = ?').run(ownerId, habitId);
    handle.exec('COMMIT');
    return { habit: mapHabit(row), checkinsRemoved: Number(removed.changes) || 0 };
  } catch (error) {
    try { handle.exec('ROLLBACK'); } catch { /* 事务已结束 */ }
    throw error;
  }
}

/** 一次取出该 owner 全部打卡日（habit_id → 升序 day[]）：streak 要用全量，热力图只取近 90 天。 */
export function checkinDaysByHabit(ownerId) {
  const rows = db().prepare('SELECT habit_id, day FROM tomorrow_habit_checkins WHERE owner_id = ? ORDER BY habit_id, day').all(ownerId);
  const map = new Map();
  for (const row of rows) {
    if (!map.has(row.habit_id)) map.set(row.habit_id, []);
    map.get(row.habit_id).push(String(row.day));
  }
  return map;
}

export function countCheckins(ownerId, habitId = null) {
  const row = habitId
    ? db().prepare('SELECT COUNT(*) AS n FROM tomorrow_habit_checkins WHERE owner_id = ? AND habit_id = ?').get(ownerId, habitId)
    : db().prepare('SELECT COUNT(*) AS n FROM tomorrow_habit_checkins WHERE owner_id = ?').get(ownerId);
  return Number(row && row.n) || 0;
}

/** 打卡：同一天已存在 → inserted:false（不改 at、不新增行）；不属于该 owner 也 inserted:false。 */
export function insertCheckin({ ownerId, habitId, day, now = Date.now() }) {
  const result = db().prepare(
    'INSERT OR IGNORE INTO tomorrow_habit_checkins(habit_id, owner_id, day, at) '
    + 'SELECT ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM tomorrow_habits WHERE owner_id = ? AND habit_id = ?)',
  ).run(habitId, ownerId, day, iso(now), ownerId, habitId);
  return { inserted: Number(result.changes) > 0 };
}

/** 撤销打卡：removed=false 表示本来就没打（幂等，不报错）。 */
export function deleteCheckin({ ownerId, habitId, day }) {
  const result = db().prepare('DELETE FROM tomorrow_habit_checkins WHERE owner_id = ? AND habit_id = ? AND day = ?').run(ownerId, habitId, day);
  return { removed: Number(result.changes) > 0 };
}

// ---------- 目标 ----------

export function listGoalRows(ownerId) {
  return db().prepare('SELECT * FROM tomorrow_goals WHERE owner_id = ? ORDER BY created_at, goal_id').all(ownerId).map(mapGoal);
}

export function countGoals(ownerId) {
  const row = db().prepare('SELECT COUNT(*) AS n FROM tomorrow_goals WHERE owner_id = ?').get(ownerId);
  return Number(row && row.n) || 0;
}

export function getGoalRow(ownerId, goalId) {
  return mapGoal(db().prepare('SELECT * FROM tomorrow_goals WHERE owner_id = ? AND goal_id = ?').get(ownerId, goalId));
}

export function insertGoalRow({ ownerId, name, target, current = 0, unit = null, deadline = null, now = Date.now(), id = null }) {
  const at = iso(now);
  const goalId = id || ('goal-' + randomUUID());
  db().prepare('INSERT INTO tomorrow_goals(goal_id, owner_id, name, target, current, unit, deadline, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(goalId, ownerId, name, target, current, unit, deadline, at, at);
  return getGoalRow(ownerId, goalId);
}

export function updateGoalRow({ ownerId, goalId, patch, now = Date.now() }) {
  const at = iso(now);
  const columns = { name: 'name', target: 'target', current: 'current', unit: 'unit', deadline: 'deadline' };
  const sets = [];
  const values = [];
  for (const key of Object.keys(columns)) {
    if (patch[key] !== undefined) { sets.push(columns[key] + ' = ?'); values.push(patch[key]); }
  }
  if (!sets.length) return { changed: false, goal: getGoalRow(ownerId, goalId) };
  sets.push('updated_at = ?');
  values.push(at, ownerId, goalId);
  const result = db().prepare('UPDATE tomorrow_goals SET ' + sets.join(', ') + ' WHERE owner_id = ? AND goal_id = ?').run(...values);
  return { changed: Number(result.changes) > 0, goal: getGoalRow(ownerId, goalId) };
}

export function deleteGoalRow({ ownerId, goalId }) {
  const row = getGoalRow(ownerId, goalId);
  if (!row) return { goal: null };
  db().prepare('DELETE FROM tomorrow_goals WHERE owner_id = ? AND goal_id = ?').run(ownerId, goalId);
  return { goal: row };
}

/** 账号注销清除（与 ownerPurge 同口径）：习惯、打卡、目标一起删。 */
export function purgeHabitOwner({ ownerId }) {
  const handle = db();
  handle.exec('BEGIN IMMEDIATE');
  try {
    handle.prepare('DELETE FROM tomorrow_habit_checkins WHERE owner_id = ?').run(ownerId);
    handle.prepare('DELETE FROM tomorrow_habits WHERE owner_id = ?').run(ownerId);
    handle.prepare('DELETE FROM tomorrow_goals WHERE owner_id = ?').run(ownerId);
    handle.exec('COMMIT');
    return { ok: true };
  } catch (error) {
    try { handle.exec('ROLLBACK'); } catch { /* 事务已结束 */ }
    throw error;
  }
}
