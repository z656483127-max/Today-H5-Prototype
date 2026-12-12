// P1 习惯/目标（2026-12-12）：习惯纯计算 —— 业务日键、连续天数、近 90 天热力图、习惯入参校验。
// 【shared-contract】零依赖、零 IO、不读 env、不碰库：today 由 L4 服务用 businessDay.js#businessDayKey
// 算好后传入（本模块不猜时区，测试可纯函数验证）。
// streak 口径（产品定死，单测锁住）：以「今天」或「昨天」为终点向前数连续打卡日；
// 今天还没打卡不清零（早上打开不该看到 0），昨天也没打才是 0；断一天即止；未来日/非法日一律忽略。
export const HEATMAP_DAYS = 90;
export const CHECKIN_WINDOW_DAYS = 90;
export const MAX_HABIT_NAME = 40;
export const HABIT_FREQUENCIES = Object.freeze(['daily', 'weekly']);
export const HABIT_CREATE_KEYS = Object.freeze(['name', 'frequency']);
export const HABIT_PATCH_KEYS = HABIT_CREATE_KEYS;

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86400000;

/** 严格日键：YYYY-MM-DD 且是真实日历日（2026-02-30 不算）。 */
export function isValidDay(value) {
  if (typeof value !== 'string' || !DAY_RE.test(value)) return false;
  const ms = Date.parse(value + 'T00:00:00Z');
  if (!Number.isFinite(ms)) return false;
  return new Date(ms).toISOString().slice(0, 10) === value;
}

/** 日键加减（按 UTC 日算，避免夏令时把一天算成 23/25 小时）；非法入参返回 null。 */
export function shiftDay(day, delta) {
  if (!isValidDay(day)) return null;
  const step = Number(delta);
  if (!Number.isSafeInteger(step)) return null;
  return new Date(Date.parse(day + 'T00:00:00Z') + step * DAY_MS).toISOString().slice(0, 10);
}

/** 以 today 结尾、长度 count 的升序日键（先校验 today，非法返回 []）。 */
export function recentDays(today, count = HEATMAP_DAYS) {
  if (!isValidDay(today)) return [];
  const size = Number(count);
  if (!Number.isSafeInteger(size) || size < 1) return [];
  const days = [];
  for (let i = size - 1; i >= 0; i -= 1) days.push(shiftDay(today, -i));
  return days;
}

/** 打卡日去重 + 只留合法日 + 升序；重复打卡/脏数据不会把 streak 算多。 */
export function uniqDays(checkins) {
  if (!Array.isArray(checkins)) return [];
  return [...new Set(checkins.filter(isValidDay))].sort();
}

/** 连续天数（见文件头口径）：今天未打卡但昨天打了 → 仍计昨天那段，不清零。 */
export function streakOf(checkins, today) {
  if (!isValidDay(today)) return 0;
  const set = new Set(uniqDays(checkins));
  let cursor = set.has(today) ? today : shiftDay(today, -1);
  let streak = 0;
  while (cursor && set.has(cursor)) {
    streak += 1;
    cursor = shiftDay(cursor, -1);
  }
  return streak;
}

/** 指定日是否打卡（只认合法日）。 */
export function checkedOn(checkins, day) {
  if (!isValidDay(day)) return false;
  return new Set(uniqDays(checkins)).has(day);
}

/** 近 7 天（含今天）打卡天数：给「每周 N 次」这类习惯显示用，不参与 streak。 */
export function weekCountOf(checkins, today) {
  if (!isValidDay(today)) return 0;
  const from = shiftDay(today, -6);
  return uniqDays(checkins).filter((day) => day >= from && day <= today).length;
}

/** 近 size 天热力图：[{day, checked}]，升序，恒 size 格（today 非法 → []）。 */
export function heatmapOf(checkins, today, size = HEATMAP_DAYS) {
  const days = recentDays(today, size);
  if (!days.length) return [];
  const set = new Set(uniqDays(checkins));
  return days.map((day) => ({ day, checked: set.has(day) }));
}

/** 打卡窗口：只允许 [today-(size-1), today]，与热力图窗口一致；返回 null 表示允许。 */
export function checkinDayError(day, today, size = CHECKIN_WINDOW_DAYS) {
  if (!isValidDay(day)) return 'day 必须是 YYYY-MM-DD 的真实日期';
  if (!isValidDay(today)) return '服务端业务日不可用';
  if (day > today) return '不能给未来日期打卡';
  const earliest = shiftDay(today, -(size - 1));
  if (day < earliest) return '只能补最近 ' + size + ' 天内的卡（' + earliest + ' 起）';
  return null;
}

function fail(message) {
  return { ok: false, code: 'habit.invalid_input', message };
}

function nameOf(value) {
  if (typeof value !== 'string') return null;
  const name = value.trim();
  if (!name || name.length > MAX_HABIT_NAME) return null;
  return name;
}

function frequencyOf(value) {
  return HABIT_FREQUENCIES.includes(value) ? value : null;
}

function isObject(input) {
  return !!input && typeof input === 'object' && !Array.isArray(input);
}

/** 新建习惯：{name, frequency?} → {ok, value:{name, frequency}}。 */
export function validateHabitCreate(input) {
  if (!isObject(input)) return fail('请求体必须是 JSON 对象');
  const name = nameOf(input.name);
  if (!name) return fail('name 必须是 1–' + MAX_HABIT_NAME + ' 字的文字');
  const frequency = input.frequency === undefined ? 'daily' : input.frequency;
  if (!frequencyOf(frequency)) return fail('frequency 只能是 ' + HABIT_FREQUENCIES.join(' / '));
  return { ok: true, value: { name, frequency } };
}

/** 改习惯：至少一个可改字段；未提供的字段保持原值。 */
export function validateHabitPatch(input) {
  if (!isObject(input)) return fail('请求体必须是 JSON 对象');
  const value = {};
  if (input.name !== undefined) {
    const name = nameOf(input.name);
    if (!name) return fail('name 必须是 1–' + MAX_HABIT_NAME + ' 字的文字');
    value.name = name;
  }
  if (input.frequency !== undefined) {
    const frequency = frequencyOf(input.frequency);
    if (!frequency) return fail('frequency 只能是 ' + HABIT_FREQUENCIES.join(' / '));
    value.frequency = frequency;
  }
  if (!Object.keys(value).length) return fail('PATCH 至少需要一个可改字段：' + HABIT_PATCH_KEYS.join('/'));
  return { ok: true, value };
}
