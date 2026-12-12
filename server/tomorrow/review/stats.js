// P1 复盘 / 统计（2026-12-12，feature/p1-review-stats）：四指标 + 热力图 + 趋势【shared-contract】。
//
// 纯函数：输入是「已归一化的业务日事实」——时间戳折日、owner 过滤都在 L3 读模型（review/read.js）完成，
// 本模块只做窗口内的集合运算与展示口径，零 IO、零依赖（只依赖 period.js 的日键工具）。
//
// 口径（写死并单测）：
//   · 任务完成率 = 本期完成 / 本期涉及；
//       本期涉及 = 本期创建 ∪ 本期到期 ∪ 本期完成（按 taskId 去重）；
//       完成只认 completedDay（= completed_at 的业务日）——历史 done 但没有完成时间的行无法归期，不计入分子。
//   · 习惯打卡率 = 本期打卡 / 本期应打卡；
//       日习惯（freq=daily）应打卡 = 窗口内活跃天数（从习惯创建日与窗口起点取晚者到窗口终点）；
//       周习惯（freq=weekly）应打卡 = ceil(活跃天数 / 7)；
//       同一习惯本期实际打卡最多按应打卡数计（超额打卡不把打卡率抬到 100% 以上）。
//       习惯域未接入（facts.habits === null）→ available:false，checked/expected=0、rate=null（不臆造 0%）。
//   · 日程数 = 本期 startDay 落在窗口内的日历条目数。
//   · 记忆新增 = 本期 createdAt 落在窗口内的记忆事实数（禁忌在 L3 已排除）。
//   · 分母为 0 的比率一律 null（不是 NaN、不是 0）：空数据必须如实为空。
const MAX_RATE_DIGITS = 4;

/** 比率：0–1 小数，保留 4 位；分母非法/为 0 → null（空数据如实为空）。 */
export function rateOf(numerator, denominator) {
  const n = Number(numerator);
  const d = Number(denominator);
  if (!Number.isFinite(n) || !Number.isFinite(d) || d <= 0 || n < 0) return null;
  const factor = 10 ** MAX_RATE_DIGITS;
  return Math.round(Math.min(1, n / d) * factor) / factor;
}

function validDay(day) {
  return typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day);
}

/** 业务日是否落在窗口内（字符串比较即可：日键按字典序 = 时间序）。 */
export function dayInWindow(day, window) {
  return !!window && validDay(day) && day >= window.startDay && day <= window.endDay;
}

function windowDays(window) {
  return Array.isArray(window && window.days) ? window.days : [];
}

function listOrEmpty(value) {
  return Array.isArray(value) ? value : [];
}

/** 任务完成率：done / total（涉及 = 创建 ∪ 到期 ∪ 完成，去重）。 */
export function taskStatsOf(facts, window) {
  const tasks = listOrEmpty(facts && facts.tasks);
  const done = new Set();
  const involved = new Set();
  for (const task of tasks) {
    if (!task || typeof task.id !== 'string') continue;
    const created = dayInWindow(task.createdDay, window);
    const due = dayInWindow(task.dueDay, window);
    const completed = dayInWindow(task.completedDay, window);
    if (created || due || completed) involved.add(task.id);
    if (completed) done.add(task.id);
  }
  const doneCount = done.size;
  const total = involved.size;
  return { done: doneCount, total, rate: rateOf(doneCount, total) };
}

/**
 * 习惯打卡率。
 * @param {object} facts {habits: null|[{id, freq, createdDay}], checkins: [{habitId, day}]}
 */
export function habitStatsOf(facts, window) {
  const habits = facts && facts.habits;
  if (!Array.isArray(habits)) {
    return { available: false, habits: 0, checked: 0, expected: 0, rate: null };
  }
  const days = windowDays(window);
  const checkinDays = new Map();
  for (const row of listOrEmpty(facts && facts.checkins)) {
    if (!row || typeof row.habitId !== 'string' || !validDay(row.day)) continue;
    if (!checkinDays.has(row.habitId)) checkinDays.set(row.habitId, new Set());
    checkinDays.get(row.habitId).add(row.day);
  }
  let checked = 0;
  let expected = 0;
  for (const habit of habits) {
    if (!habit || typeof habit.id !== 'string') continue;
    // 习惯创建之前的日期不能算「应打卡」；创建日未知/非法时按窗口全段算（不因缺元数据少算应打卡数）。
    const activeDays = days.filter((day) => !validDay(habit.createdDay) || day >= habit.createdDay);
    const habitExpected = habit.freq === 'weekly' ? Math.ceil(activeDays.length / 7) : activeDays.length;
    expected += habitExpected;
    const actual = [...(checkinDays.get(habit.id) || [])].filter((day) => activeDays.includes(day)).length;
    checked += Math.min(actual, habitExpected);
  }
  return { available: true, habits: habits.length, checked, expected, rate: rateOf(checked, expected) };
}

/** 日程数：本期开始时间落在窗口内的条目数。 */
export function scheduleStatsOf(facts, window) {
  const count = listOrEmpty(facts && facts.events).filter((event) => event && dayInWindow(event.day, window)).length;
  return { count };
}

/** 记忆新增：本期 createdAt 落在窗口内的记忆事实数（禁忌已在 L3 排除）。 */
export function memoryStatsOf(facts, window) {
  const count = listOrEmpty(facts && facts.memories).filter((memory) => memory && dayInWindow(memory.day, window)).length;
  return { count };
}

/** 热力图色阶：0–4（0 = 无活动，4 = 当日 ≥5 项活动）。 */
export function heatLevelOf(activity) {
  const n = Number(activity);
  if (!Number.isFinite(n) || n <= 0) return 0;
  if (n <= 1) return 1;
  if (n <= 2) return 2;
  if (n <= 4) return 3;
  return 4;
}

/** 热力图：窗口内逐日活动与色阶，升序、恒 = 窗口天数。 */
export function heatmapOf(facts, window) {
  const days = windowDays(window);
  const tasks = listOrEmpty(facts && facts.tasks);
  const memories = listOrEmpty(facts && facts.memories);
  const events = listOrEmpty(facts && facts.events);
  const checkins = listOrEmpty(facts && facts.checkins);
  return days.map((day) => {
    const tasksDone = tasks.filter((task) => task && task.completedDay === day).length;
    const daysCheckins = checkins.filter((row) => row && row.day === day).length;
    const scheduleCount = events.filter((event) => event && event.day === day).length;
    const memoriesAdded = memories.filter((memory) => memory && memory.day === day).length;
    return {
      day,
      tasksDone,
      checkins: daysCheckins,
      scheduleCount,
      memoriesAdded,
      level: heatLevelOf(tasksDone + daysCheckins + scheduleCount + memoriesAdded),
    };
  });
}

/** 单窗口四指标（统计卡）。 */
export function scorecardOf(facts, window) {
  return {
    taskCompletion: taskStatsOf(facts, window),
    habitCheckin: habitStatsOf(facts, window),
    scheduleCount: scheduleStatsOf(facts, window),
    memoryAdded: memoryStatsOf(facts, window),
  };
}

function trendEntryOf(facts, window, current) {
  const scorecard = scorecardOf(facts, window);
  return {
    key: window.startDay,
    label: window.startDay + ' ~ ' + window.endDay,
    taskRate: scorecard.taskCompletion.rate,
    taskDone: scorecard.taskCompletion.done,
    taskTotal: scorecard.taskCompletion.total,
    habitRate: scorecard.habitCheckin.rate,
    habitChecked: scorecard.habitCheckin.checked,
    habitExpected: scorecard.habitCheckin.expected,
    scheduleCount: scorecard.scheduleCount.count,
    memoryAdded: scorecard.memoryAdded.count,
    current: current === true,
  };
}

/** 趋势：按 windows 升序逐窗口算同口径指标（最后一个 = 当前窗口，带 current:true）。 */
export function trendOf(facts, windows) {
  const list = listOrEmpty(windows);
  return list.map((window, index) => trendEntryOf(facts, window, index === list.length - 1));
}

/** 是否完全没有数据（用于报告/前端的「这周记录不多」诚实空态）。 */
export function isEmptyStats(scorecard) {
  return !!scorecard && scorecard.taskCompletion.total === 0
    && scorecard.habitCheckin.expected === 0
    && scorecard.scheduleCount.count === 0
    && scorecard.memoryAdded.count === 0;
}

/**
 * 汇总一次复盘统计。
 * @param {object} input {kind, window, windows, facts}
 */
export function computeStats({ kind, window, windows, facts } = {}) {
  if (!window || !Array.isArray(window.days) || !window.days.length) {
    throw new Error('review window is required');
  }
  const scorecard = scorecardOf(facts, window);
  return {
    kind,
    period: {
      startDay: window.startDay,
      endDay: window.endDay,
      label: window.startDay + ' ~ ' + window.endDay,
      days: window.days.length,
    },
    scorecard,
    heatmap: heatmapOf(facts, window),
    trend: trendOf(facts, Array.isArray(windows) && windows.length ? windows : [window]),
    empty: isEmptyStats(scorecard),
  };
}
