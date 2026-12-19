// 例程时间表（纯函数 · shared-contract）：无 import、无状态、不读写存储。
// 时间口径：一律按服务器本地时区解释（生产 custom server 设置 process.env.TZ='Asia/Shanghai'）。
// 支持四种时间表：
//   { type: 'daily',  at: 'HH:mm' }                        每天 HH:mm
//   { type: 'weekly', at: 'HH:mm', days: [0..6] }          每周 days 里的 HH:mm（0=周日）
//   { type: 'once',   at: 'HH:mm', date: 'YYYY-MM-DD' }    指定日期 HH:mm 一次性
//   { type: 'monthly', at: 'HH:mm', day: 1..31 }           每月 day 号 HH:mm（2026-12-14 工作域契约新增）
// nextRunAt 统一用 epoch ms 计算，落库时由 store 转 ISO 字符串。

export const SCHEDULE_TYPES = Object.freeze(['daily', 'weekly', 'once', 'monthly']);
const AT_PATTERN = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

const fail = (message, code = 'routine.invalid_schedule') => ({ ok: false, code, message });

function parseIntInRange(value, min, max) {
  return Number.isInteger(value) && value >= min && value <= max;
}

// 'YYYY-MM-DD' 必须是真实存在的日历日（2026-02-30 这类溢出日期会被 Date 归一，需回查）。
export function validDateString(value) {
  if (typeof value !== 'string' || !DATE_PATTERN.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(year, month - 1, day, 0, 0, 0, 0);
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day;
}

export function atParts(schedule) {
  const at = schedule && typeof schedule.at === 'string' ? schedule.at : '';
  if (!AT_PATTERN.test(at)) return null;
  const [hour, minute] = at.split(':').map(Number);
  return { hour, minute };
}

// 入参任意，返回 {ok, schedule}（归一：days 去重升序、只保留该类型允许的字段）或 {ok:false, code, message}。
export function validateSchedule(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fail('时间表必须是对象');
  const type = value.type;
  if (!SCHEDULE_TYPES.includes(type)) return fail('时间表 type 只能是 daily/weekly/once/monthly');
  if (typeof value.at !== 'string' || !AT_PATTERN.test(value.at)) return fail("时间表 at 必须是 'HH:mm'（00:00–23:59）");
  const allowed = type === 'weekly' ? ['type', 'at', 'days'] : type === 'once' ? ['type', 'at', 'date']
    : type === 'monthly' ? ['type', 'at', 'day'] : ['type', 'at'];
  const unknown = Object.keys(value).filter((key) => !allowed.includes(key));
  if (unknown.length) return fail('时间表包含不支持的字段：' + unknown.join(','));
  if (type === 'daily') return { ok: true, schedule: { type, at: value.at } };
  if (type === 'monthly') {
    if (!parseIntInRange(value.day, 1, 31)) return fail('monthly 例程需要 day：1–31 的整数');
    return { ok: true, schedule: { type, at: value.at, day: value.day } };
  }
  if (type === 'weekly') {
    const days = value.days;
    if (!Array.isArray(days) || days.length < 1 || days.length > 7 || !days.every((day) => parseIntInRange(day, 0, 6))) {
      return fail('weekly 例程需要 days：1–7 个 0–6 的整数（0=周日）');
    }
    return { ok: true, schedule: { type, at: value.at, days: [...new Set(days)].sort((a, b) => a - b) } };
  }
  if (!validDateString(value.date)) return fail("once 例程需要有效日期 date（'YYYY-MM-DD'）");
  return { ok: true, schedule: { type, at: value.at, date: value.date } };
}

// 从 fromMs 之后（严格大于）的下一次触发时刻；无下一次（once 已过/非法）→ null。
export function computeNextRunAt(schedule, fromMs) {
  const from = Number.isFinite(Number(fromMs)) ? Number(fromMs) : Date.now();
  const parts = atParts(schedule);
  if (!parts) return null;
  if (schedule.type === 'daily') {
    const base = new Date(from);
    const candidate = new Date(base.getFullYear(), base.getMonth(), base.getDate(), parts.hour, parts.minute, 0, 0);
    if (candidate.getTime() <= from) candidate.setDate(candidate.getDate() + 1);
    return candidate.getTime();
  }
  if (schedule.type === 'weekly') {
    const days = Array.isArray(schedule.days) ? schedule.days : [];
    if (!days.length) return null;
    const base = new Date(from);
    for (let offset = 0; offset <= 7; offset += 1) {
      const candidate = new Date(base.getFullYear(), base.getMonth(), base.getDate() + offset, parts.hour, parts.minute, 0, 0);
      if (candidate.getTime() <= from) continue;
      if (days.includes(candidate.getDay())) return candidate.getTime();
    }
    return null;
  }
  if (schedule.type === 'once') {
    if (!validDateString(schedule.date)) return null;
    const [year, month, day] = schedule.date.split('-').map(Number);
    const candidate = new Date(year, month - 1, day, parts.hour, parts.minute, 0, 0);
    return candidate.getTime() > from ? candidate.getTime() : null;
  }
  if (schedule.type === 'monthly') {
    const day = Number(schedule.day);
    if (!Number.isInteger(day) || day < 1 || day > 31) return null;
    const base = new Date(from);
    for (let offset = 0; offset <= 12; offset += 1) {
      const year = base.getFullYear();
      const month = base.getMonth() + offset;
      const lastDay = new Date(year, month + 1, 0).getDate();
      if (day > lastDay) continue; // 当月没有这一天 → 跳过该月（不挪到月末）
      const candidate = new Date(year, month, day, parts.hour, parts.minute, 0, 0);
      if (candidate.getTime() > from) return candidate.getTime();
    }
    return null;
  }
  return null;
}

// 本次触发后是否停用（一次性例程跑完即停；daily/weekly 继续）。
export function scheduleStopsAfterRun(schedule) {
  return !!schedule && schedule.type === 'once';
}

// 一次性例程跑完后被系统自动停用（enabled=false、nextRunAt=null、最近一次执行成功）≠ 用户手动停用：
// 这次成功执行的到点通知仍然有效，不能被当成「例程已停用」漏发或作废（交接 20261218 §2.1）。
// 一次性例程在执行前被手动停用时 lastRun 为空，不会被误认成「已跑完」。
export function onceRoutineCompleted(row) {
  return !!row && scheduleStopsAfterRun(row.schedule) && row.enabled === false && row.nextRunAt == null
    && !!row.lastRun && row.lastRun.ok === true && !!row.lastRun.at;
}

// 最近一次触发是否已到点（供 tick 与只读投影复用）。
export function isDue(nextRunAt, nowMs) {
  if (!nextRunAt) return false;
  const due = Date.parse(nextRunAt);
  return Number.isFinite(due) && due <= (Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now());
}

// 用户可读的时间表文案（只读投影/前端展示共用；纯函数）。
export function describeSchedule(schedule) {
  const parts = atParts(schedule);
  if (!parts) return '';
  if (schedule.type === 'daily') return '每天 ' + schedule.at;
  if (schedule.type === 'weekly') {
    const days = Array.isArray(schedule.days) ? schedule.days : [];
    const names = days.map((day) => '日一二三四五六'[day]).filter(Boolean).join('、');
    return '每周 ' + names + ' ' + schedule.at;
  }
  if (schedule.type === 'once') return schedule.date + ' ' + schedule.at;
  if (schedule.type === 'monthly') return '每月 ' + schedule.day + ' 号 ' + schedule.at;
  return '';
}
