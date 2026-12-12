// 日程提醒（P0 日程/日历，2026-12-12）。
// 口径：提醒 = 「提前 N 分钟」（0 = 准点）。一个日程可挂多条；重复日程的每一次发生各自计时。
// 纯函数、零 IO、零依赖，被 L4 应用（range/list 响应里的 reminders）与前端触发逻辑共用，归 shared-contract。
export const REMINDER_MAX_COUNT = 5;
export const REMINDER_MAX_MINUTES = 7 * 24 * 60;
export const REMINDER_FIRE_LIMIT = 300;

// 接受 [10, 60] 或 [{minutesBefore:10}] 或 [{minutes:10}]；去重、升序、上限 5 条。
export function normalizeReminders(value) {
  if (value === undefined || value === null) return { ok: true, reminders: [] };
  if (!Array.isArray(value)) return { ok: false, message: 'reminders 必须是数组（提前 N 分钟）' };
  if (value.length > REMINDER_MAX_COUNT) return { ok: false, message: 'reminders 最多 ' + REMINDER_MAX_COUNT + ' 条' };
  const out = new Set();
  for (const item of value) {
    let minutes = null;
    if (typeof item === 'number') minutes = item;
    else if (item && typeof item === 'object' && !Array.isArray(item)) {
      if (item.minutesBefore !== undefined) minutes = item.minutesBefore;
      else if (item.minutes !== undefined) minutes = item.minutes;
      else return { ok: false, message: '提醒只接受分钟数或 {minutesBefore}' };
    } else return { ok: false, message: '提醒只接受分钟数或 {minutesBefore}' };
    if (!Number.isInteger(minutes) || minutes < 0 || minutes > REMINDER_MAX_MINUTES) {
      return { ok: false, message: '提醒分钟数必须是 0–' + REMINDER_MAX_MINUTES + ' 的整数' };
    }
    out.add(minutes);
  }
  return { ok: true, reminders: [...out].sort((a, b) => a - b) };
}

const fireKey = (item) => item.eventId + '\u0000' + item.occurrenceStart + '\u0000' + item.minutesBefore;

// 窗口内的提醒触发时刻（含边界）。occurrences 元素需带 {eventId,title,startMs,allDay,reminders}。
// 返回按 fireAt 升序的 [{eventId,title,occurrenceStart,minutesBefore,fireAt}]，最多 max 条。
export function reminderFireTimes(occurrences, { fromMs, toMs, max = REMINDER_FIRE_LIMIT } = {}) {
  const from = Number.isFinite(fromMs) ? fromMs : 0;
  const to = Number.isFinite(toMs) ? toMs : from;
  const out = [];
  const seen = new Set();
  for (const occurrence of Array.isArray(occurrences) ? occurrences : []) {
    const reminders = Array.isArray(occurrence.reminders) ? occurrence.reminders : [];
    for (const minutesBefore of reminders) {
      if (!Number.isInteger(minutesBefore)) continue;
      const fireAt = occurrence.startMs - minutesBefore * 60e3;
      if (fireAt < from || fireAt > to) continue;
      const item = {
        eventId: occurrence.eventId,
        title: occurrence.title,
        occurrenceStart: new Date(occurrence.startMs).toISOString(),
        minutesBefore,
        fireAt: new Date(fireAt).toISOString(),
      };
      const key = fireKey(item);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(item);
    }
  }
  out.sort((a, b) => Date.parse(a.fireAt) - Date.parse(b.fireAt) || a.eventId.localeCompare(b.eventId) || a.minutesBefore - b.minutesBefore);
  return out.slice(0, max);
}

// 已经到点、但不超过 nowMs 的提醒（前端轮询/服务端补算共用）：
//   nowMs - toleranceMs < fireAt <= nowMs
// 去重键 = (eventId, 发生时刻, 提前分钟)，同一提醒只应触发一次。
export function dueReminders(occurrences, { nowMs, toleranceMs = 60e3, max = 50, fired = null } = {}) {
  if (!Number.isFinite(nowMs)) return [];
  const floor = nowMs - Math.max(0, toleranceMs);
  const seen = fired instanceof Set ? fired : null;
  const out = [];
  for (const occurrence of Array.isArray(occurrences) ? occurrences : []) {
    const reminders = Array.isArray(occurrence.reminders) ? occurrence.reminders : [];
    for (const minutesBefore of reminders) {
      if (!Number.isInteger(minutesBefore)) continue;
      const fireAtMs = occurrence.startMs - minutesBefore * 60e3;
      if (fireAtMs <= floor || fireAtMs > nowMs) continue;
      const item = {
        eventId: occurrence.eventId,
        title: occurrence.title,
        occurrenceStart: new Date(occurrence.startMs).toISOString(),
        minutesBefore,
        fireAt: new Date(fireAtMs).toISOString(),
      };
      const key = fireKey(item);
      if (seen && seen.has(key)) continue;
      if (seen) seen.add(key);
      out.push(item);
      if (out.length >= max) return out;
    }
  }
  out.sort((a, b) => Date.parse(a.fireAt) - Date.parse(b.fireAt) || a.eventId.localeCompare(b.eventId) || a.minutesBefore - b.minutesBefore);
  return out.slice(0, max);
}
