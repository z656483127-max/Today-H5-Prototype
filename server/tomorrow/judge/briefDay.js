import { dueOf } from '../dueTime.js';
import { localDayKey } from '../events/identity.js';

export function dayOf(timestamp, calendar) {
  const ms = typeof timestamp === 'number' ? timestamp : Date.parse(timestamp);
  return Number.isFinite(ms) ? calendar.format(ms) : null;
}

export function plannedForDay(task, day, calendar) {
  const created = dayOf(task.createdAt, calendar);
  const times = (Array.isArray(task.result?.items) ? task.result.items : [])
    .map((item) => item?.when).filter((when) => typeof when === 'string' && when.trim());
  if (!times.length) return created === day;
  // dueOf interprets relative phrases in local wall time. Anchor it to the owner's
  // creation calendar date and compare calendar labels, independently of the server zone.
  const base = Date.parse(created + 'T12:00:00');
  return times.some((when) => {
    const absolute = /^(\d{4}-\d{2}-\d{2})(?:$|T)/.exec(when);
    if (absolute) return when.length === 10 ? absolute[1] === day : dayOf(when, calendar) === day;
    if (!Number.isFinite(base)) return false;
    const { dueAt } = dueOf(when, base);
    return dueAt !== null && localDayKey(dueAt) === day;
  });
}
