// dayState.js —— 阶段 C 最小全局状态（Today dayInProgress 的对应物；字段语义为我们的设计）。
// 每次请求现算、不落库（GET 零写入）。只放有真实来源的字段；没来源的如实为 null，不编。
//   dayLoad    今天日程：条数、下一个、冲突数（/calendar）
//   quiet      安静时段：偏好「晚上 10 点后不推新卡」且当前 22:00–07:00 → 时机显式为「可延后」
//   bodyState / activeEvents：无来源 → null
import { relationOf, detectConflicts } from '../calendarRelation.js';

export const QUIET_PREF_RE = /晚上\s*10\s*点后不推/;

export function isQuietHour(nowMs) {
  const h = new Date(nowMs).getHours();
  return h >= 22 || h < 7;
}

export function dayLoadOf(entries = [], nowMs = Date.now()) {
  const today = entries.filter((e) => { const r = relationOf({ entry: e, now: nowMs }); return r.ok && r.bucket === 'today'; });
  const upcoming = today.filter((e) => Date.parse(e.startAt) >= nowMs).sort((a, b) => Date.parse(a.startAt) - Date.parse(b.startAt));
  let conflicts = 0;
  try { const c = detectConflicts({ entries: today, now: nowMs }); conflicts = Array.isArray(c) ? c.length : (c && Array.isArray(c.conflicts) ? c.conflicts.length : 0); } catch { conflicts = 0; }
  return { count: today.length, next: upcoming[0] ? { title: upcoming[0].title, startAt: upcoming[0].startAt } : null, conflicts };
}

export function buildDayState({ calendarEntries = [], prefs = [], nowMs = Date.now() } = {}) {
  const quietPref = (prefs || []).some((p) => QUIET_PREF_RE.test(String(p.text || '')));
  return {
    dayLoad: dayLoadOf(calendarEntries, nowMs),
    quiet: { pref: quietPref, active: quietPref && isQuietHour(nowMs) },
    bodyState: null,
    activeEvents: null,
  };
}
