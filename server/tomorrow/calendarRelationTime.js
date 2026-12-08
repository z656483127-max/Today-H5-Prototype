// calendarRelation.js —— D7 任务时间锚（判断"离你多远"，2026-12-01）
// 语义（对齐原版）：不只是时间点，而是 relative 锚——calendarRelation（past/today/future）
//   + calendarDayOffset（与今天差几天）。判断层用它回答"这事离你还有多远"。
// 纯函数；无日期不编（relation='unknown'）。
export const RELATIONS = ['past', 'today', 'future', 'unknown'];

// Compare local calendar dates projected onto UTC, independent of 23/25-hour DST days.
function calendarDay(ms) {
  const local = new Date(ms);
  const day = new Date(0);
  return day.setUTCFullYear(local.getFullYear(), local.getMonth(), local.getDate());
}

// 输入 dueAt（毫秒时间戳/ISO 字符串），输出 {ok, relation, dayOffset, daysLabel}
// dayOffset：负=过去 N 天，0=今天，正=未来 N 天（按本地日历日算，不按 24h 整点）
export function calendarRelationOf(dueAt, now = Date.now()) {
  if (dueAt == null || dueAt === '') return { ok: false, relation: 'unknown', dayOffset: null, daysLabel: '' };
  const t = typeof dueAt === 'number' ? dueAt : Date.parse(String(dueAt));
  if (!Number.isFinite(t)) return { ok: false, relation: 'unknown', dayOffset: null, daysLabel: '' };
  const nowMs = Number.isFinite(Number(now)) ? Number(now) : Date.now();
  const offset = (calendarDay(t) - calendarDay(nowMs)) / 86400000;
  if (!Number.isFinite(offset)) return { ok: false, relation: 'unknown', dayOffset: null, daysLabel: '' };
  const relation = offset < 0 ? 'past' : (offset === 0 ? 'today' : 'future');
  const daysLabel = relation === 'today' ? '今天' : (relation === 'past' ? Math.abs(offset) + ' 天前' : offset + ' 天后');
  return { ok: true, relation, dayOffset: offset, daysLabel };
}

// 批量：给任务/卡片补时间锚（additive，不改原字段）
export function withCalendarRelation(items = [], now = Date.now()) {
  return (Array.isArray(items) ? items : []).map((it) => {
    if (!it || typeof it !== 'object') return it;
    const r = calendarRelationOf(it.dueAt != null ? it.dueAt : it.when, now);
    return { ...it, calendarRelation: r.relation, calendarDayOffset: r.dayOffset, calendarLabel: r.daysLabel };
  });
}
