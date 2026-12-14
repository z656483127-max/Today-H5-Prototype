// P1 习惯/目标（2026-12-12）：习惯与目标的应用服务（L4 入口编排）。
// HTTP 入口（L5）只依赖本服务：开关判定 → 入参校验 → 存储（L3）→ 投影（streak/热力图/进度）。
// 口径：
//   · today 一律服务端业务日（businessDay.js#businessDayKey，默认 Asia/Shanghai），不信客户端时区；
//   · 「今天」没有打卡不清零 streak（纯计算在 calc.js，单测锁住）；
//   · 返回一律 {status, body}，错误用统一信封 {object:'error', code, message}（与 routines 同风格）；
//   · 开关 TOMORROW_HABITS !== '1' → 两组端点 404（不读库、不写库），前端据此隐藏整卡。
import { businessDayKey } from '../businessDay.js';
import { errorBody } from '../errorEnvelope.js';
import {
  CHECKIN_WINDOW_DAYS, HABIT_CREATE_KEYS, HABIT_PATCH_KEYS, HEATMAP_DAYS,
  checkinDayError, checkedOn, heatmapOf, isValidDay, shiftDay, streakOf, uniqDays,
  validateHabitCreate, validateHabitPatch, weekCountOf,
} from './calc.js';
import { GOAL_CREATE_KEYS, GOAL_PATCH_KEYS, daysLeftOf, progressOf, validateGoalCreate, validateGoalPatch } from './progress.js';
import * as store from './store.js';

export const HABITS_FLAG = 'TOMORROW_HABITS';

const FAILURES = {
  'habit.invalid_input': [400, 'demo.invalid_input'],
  'habit.not_found': [404, 'demo.not_found'],
  'habit.limit': [409, 'habit.limit'],
  'goal.invalid_input': [400, 'demo.invalid_input'],
  'goal.not_found': [404, 'demo.not_found'],
  'goal.limit': [409, 'goal.limit'],
};

export function habitsEnabled(env = process.env) {
  return env[HABITS_FLAG] === '1';
}

function disabled(kind) {
  return {
    status: 404,
    body: errorBody(kind + '.disabled', (kind === 'habit' ? '习惯' : '目标') + '功能未开启（' + HABITS_FLAG + '=1 才开）'),
  };
}

function failure(result) {
  const [status, code] = FAILURES[result.code] || [500, 'demo.storage_error'];
  return { status, body: errorBody(code, result.message || '习惯/目标操作失败') };
}

function storageFailure(error) {
  return {
    status: 503,
    body: errorBody('demo.storage_error', '习惯/目标存储暂不可用，请重试'),
    detail: String((error && error.message) || error),
  };
}

function unknownKeys(input, allowed) {
  return Object.keys(input).filter((key) => !allowed.includes(key));
}

function asObject(input) {
  return !!input && typeof input === 'object' && !Array.isArray(input);
}

function todayKeyOf(options = {}) {
  if (isValidDay(options.today)) return options.today;
  return businessDayKey(options.now === undefined ? Date.now() : options.now);
}

function isoNow(options = {}) {
  const ms = Number(options.now);
  return Number.isFinite(ms) ? ms : Date.now();
}

function windowCheckins(days, today) {
  const earliest = shiftDay(today, -(HEATMAP_DAYS - 1));
  return uniqDays(days).filter((day) => day >= earliest && day <= today);
}

/** 对外投影：不暴露 ownerId；streak 用全量打卡算，checkins/heatmap 只给近 90 天。 */
export function projectHabit(habit, days, today) {
  const all = uniqDays(days);
  return {
    id: habit.id,
    name: habit.name,
    frequency: habit.frequency,
    createdAt: habit.createdAt,
    updatedAt: habit.updatedAt,
    today,
    streak: streakOf(all, today),
    checkedToday: checkedOn(all, today),
    weekCount: weekCountOf(all, today),
    totalCheckins: all.length,
    checkins: windowCheckins(all, today),
    heatmap: heatmapOf(all, today),
  };
}

export function projectGoal(goal, today) {
  return {
    id: goal.id,
    name: goal.name,
    target: goal.target,
    current: goal.current,
    unit: goal.unit,
    deadline: goal.deadline,
    createdAt: goal.createdAt,
    updatedAt: goal.updatedAt,
    progress: progressOf(goal),
    daysLeft: daysLeftOf(goal.deadline, today),
    today,
  };
}

function habitView(actor, habit, today) {
  const days = store.checkinDaysByHabit(actor).get(habit.id) || [];
  return projectHabit(habit, days, today);
}

// ---------- 习惯 ----------

export function listHabits(actor, options = {}) {
  if (!habitsEnabled(options.env)) return disabled('habit');
  try {
    const today = todayKeyOf(options);
    const daysMap = store.checkinDaysByHabit(actor);
    const items = store.listHabitRows(actor).map((habit) => projectHabit(habit, daysMap.get(habit.id) || [], today));
    return { status: 200, body: { object: 'list', today, count: items.length, items } };
  } catch (error) {
    return storageFailure(error);
  }
}

export function createHabit(actor, input, options = {}) {
  if (!habitsEnabled(options.env)) return disabled('habit');
  const parsed = validateHabitCreate(input);
  if (!parsed.ok) return failure(parsed);
  const unknown = unknownKeys(input, HABIT_CREATE_KEYS);
  if (unknown.length) return { status: 400, body: errorBody('demo.invalid_input', '包含不支持的字段：' + unknown.join(',')) };
  try {
    if (store.countHabits(actor) >= store.MAX_HABITS_PER_OWNER) {
      return failure({ code: 'habit.limit', message: '习惯数量已达上限（' + store.MAX_HABITS_PER_OWNER + '）' });
    }
    // 幂等：双击/超时重试按 actor+name 去重，返回已存在项（不重复建行）。
    const existing = store.listHabitRows(actor).find((h) => h && h.name === parsed.value.name);
    if (existing) {
      return { status: 200, body: { object: 'habit', habit: habitView(actor, existing, todayKeyOf(options)), already: true } };
    }
    const habit = store.insertHabitRow({ ownerId: actor, name: parsed.value.name, frequency: parsed.value.frequency });
    const today = todayKeyOf(options);
    return { status: 201, body: { object: 'habit', habit: projectHabit(habit, [], today) } };
  } catch (error) {
    return storageFailure(error);
  }
}

export function updateHabit(actor, habitId, input, options = {}) {
  if (!habitsEnabled(options.env)) return disabled('habit');
  const parsed = validateHabitPatch(input);
  if (!parsed.ok) return failure(parsed);
  const unknown = unknownKeys(input, HABIT_PATCH_KEYS);
  if (unknown.length) return { status: 400, body: errorBody('demo.invalid_input', '包含不支持的字段：' + unknown.join(',')) };
  try {
    if (!store.getHabitRow(actor, habitId)) return failure({ code: 'habit.not_found', message: '习惯不存在' });
    const { habit } = store.updateHabitRow({ ownerId: actor, habitId, patch: parsed.value, now: isoNow(options) });
    if (!habit) return failure({ code: 'habit.not_found', message: '习惯不存在' });
    return { status: 200, body: { object: 'habit', habit: habitView(actor, habit, todayKeyOf(options)) } };
  } catch (error) {
    return storageFailure(error);
  }
}

export function deleteHabit(actor, habitId, options = {}) {
  if (!habitsEnabled(options.env)) return disabled('habit');
  try {
    const removed = store.deleteHabitRow({ ownerId: actor, habitId });
    if (!removed.habit) return failure({ code: 'habit.not_found', message: '习惯不存在' });
    return { status: 200, body: { object: 'habit', id: removed.habit.id, name: removed.habit.name, removed: true, checkinsRemoved: removed.checkinsRemoved } };
  } catch (error) {
    return storageFailure(error);
  }
}

/** 打卡：body 可空 / {day?}；缺省今天。同日重复 → already:true（幂等，不新增行）。 */
export function checkinHabit(actor, habitId, input = {}, options = {}) {
  if (!habitsEnabled(options.env)) return disabled('habit');
  if (input != null && !asObject(input)) return failure({ code: 'habit.invalid_input', message: '请求体必须是 JSON 对象' });
  const unknown = unknownKeys(input || {}, ['day']);
  if (unknown.length) return { status: 400, body: errorBody('demo.invalid_input', '包含不支持的字段：' + unknown.join(',')) };
  try {
    const habit = store.getHabitRow(actor, habitId);
    if (!habit) return failure({ code: 'habit.not_found', message: '习惯不存在' });
    const today = todayKeyOf(options);
    const day = input && input.day !== undefined ? input.day : today;
    if (typeof day !== 'string') return failure({ code: 'habit.invalid_input', message: 'day 必须是 YYYY-MM-DD 字符串' });
    const dayError = checkinDayError(day, today, CHECKIN_WINDOW_DAYS);
    if (dayError) return failure({ code: 'habit.invalid_input', message: dayError });
    const { inserted } = store.insertCheckin({ ownerId: actor, habitId, day, now: isoNow(options) });
    return {
      status: 200,
      body: {
        object: 'habit-checkin',
        habitId,
        day,
        today,
        checked: true,
        already: !inserted,
        habit: habitView(actor, habit, today),
      },
    };
  } catch (error) {
    return storageFailure(error);
  }
}

/** 撤销打卡（幂等）：本来没打 → removed:false，仍 200。 */
export function uncheckinHabit(actor, habitId, day, options = {}) {
  if (!habitsEnabled(options.env)) return disabled('habit');
  try {
    const habit = store.getHabitRow(actor, habitId);
    if (!habit) return failure({ code: 'habit.not_found', message: '习惯不存在' });
    const today = todayKeyOf(options);
    const target = day === undefined || day === null || day === '' ? today : day;
    if (typeof target !== 'string') return failure({ code: 'habit.invalid_input', message: 'day 必须是 YYYY-MM-DD 字符串' });
    const dayError = checkinDayError(target, today, CHECKIN_WINDOW_DAYS);
    if (dayError) return failure({ code: 'habit.invalid_input', message: dayError });
    const { removed } = store.deleteCheckin({ ownerId: actor, habitId, day: target });
    return {
      status: 200,
      body: {
        object: 'habit-checkin',
        habitId,
        day: target,
        today,
        checked: false,
        removed,
        habit: habitView(actor, habit, today),
      },
    };
  } catch (error) {
    return storageFailure(error);
  }
}

// ---------- 目标 ----------

export function listGoals(actor, options = {}) {
  if (!habitsEnabled(options.env)) return disabled('goal');
  try {
    const today = todayKeyOf(options);
    const items = store.listGoalRows(actor).map((goal) => projectGoal(goal, today));
    return { status: 200, body: { object: 'list', today, count: items.length, items } };
  } catch (error) {
    return storageFailure(error);
  }
}

export function createGoal(actor, input, options = {}) {
  if (!habitsEnabled(options.env)) return disabled('goal');
  const parsed = validateGoalCreate(input);
  if (!parsed.ok) return failure(parsed);
  const unknown = unknownKeys(input, GOAL_CREATE_KEYS);
  if (unknown.length) return { status: 400, body: errorBody('demo.invalid_input', '包含不支持的字段：' + unknown.join(',')) };
  try {
    if (store.countGoals(actor) >= store.MAX_GOALS_PER_OWNER) {
      return failure({ code: 'goal.limit', message: '目标数量已达上限（' + store.MAX_GOALS_PER_OWNER + '）' });
    }
    // 幂等：双击/超时重试按 actor+name 去重，返回已存在项（不重复建行）。
    const existing = store.listGoalRows(actor).find((g) => g && g.name === parsed.value.name);
    if (existing) {
      return { status: 200, body: { object: 'goal', goal: projectGoal(existing, todayKeyOf(options)), already: true } };
    }
    const goal = store.insertGoalRow({
      ownerId: actor,
      name: parsed.value.name,
      target: parsed.value.target,
      current: parsed.value.current,
      unit: parsed.value.unit,
      deadline: parsed.value.deadline,
    });
    return { status: 201, body: { object: 'goal', goal: projectGoal(goal, todayKeyOf(options)) } };
  } catch (error) {
    return storageFailure(error);
  }
}

export function updateGoal(actor, goalId, input, options = {}) {
  if (!habitsEnabled(options.env)) return disabled('goal');
  const parsed = validateGoalPatch(input);
  if (!parsed.ok) return failure(parsed);
  const unknown = unknownKeys(input, GOAL_PATCH_KEYS);
  if (unknown.length) return { status: 400, body: errorBody('demo.invalid_input', '包含不支持的字段：' + unknown.join(',')) };
  try {
    if (!store.getGoalRow(actor, goalId)) return failure({ code: 'goal.not_found', message: '目标不存在' });
    const { goal } = store.updateGoalRow({ ownerId: actor, goalId, patch: parsed.value, now: isoNow(options) });
    if (!goal) return failure({ code: 'goal.not_found', message: '目标不存在' });
    return { status: 200, body: { object: 'goal', goal: projectGoal(goal, todayKeyOf(options)) } };
  } catch (error) {
    return storageFailure(error);
  }
}

export function deleteGoal(actor, goalId, options = {}) {
  if (!habitsEnabled(options.env)) return disabled('goal');
  try {
    const removed = store.deleteGoalRow({ ownerId: actor, goalId });
    if (!removed.goal) return failure({ code: 'goal.not_found', message: '目标不存在' });
    return { status: 200, body: { object: 'goal', id: removed.goal.id, name: removed.goal.name, removed: true } };
  } catch (error) {
    return storageFailure(error);
  }
}
