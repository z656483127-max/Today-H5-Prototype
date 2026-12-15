// 工作域到点投递（L4，2026-12-14 第二轮 P0-3）：
//   - 提醒：event.reminders 每到 fireAt（= start - minutesBefore）在服务端记一条通知（去重、错过补发一次、Asia/Shanghai）；
//   - 例程：到点执行（routines tick 的 lastRun，at=该次到点时刻）→ 记一条通知（message 类附带提醒文案；task 类仍建任务）；
//   - 读取：GET /api/tomorrow/notifications 会先「惰性补收」再列出（页面刷新/重启后能看到；与 tick 重复不重复记）；
//   - 定时：loopScheduler 的 work_delivery 作业（MANAGE_BYPASS / ROUTINES_TICK / TOMORROW_WORK_DELIVERY_TICK 开启）每 30s 跑一遍。
// 只记录（不主动发系统推送）：今日页/任意页读 notifications 即可见；旧字段（events/range）不改。
import { rangeFor } from './scheduleEvents.js';
import { listRoutines } from '../routines/service.js';
import { listActors } from '../pushGuardian.js';
import { recordNotifications, listNotifications, markNotificationsSeen } from '../workDeliveryStore.js';

export const DEFAULT_DELIVERY_LOOKBACK_MINUTES = 180; // 错过补发窗口（默认 3 小时）；TOMORROW_WORK_DELIVERY_LOOKBACK_MINUTES 可调
export const WORK_DELIVERY_INTERVAL_MS = 30 * 1000;

function lookbackMsOf(env) {
  const m = Number(env && env.TOMORROW_WORK_DELIVERY_LOOKBACK_MINUTES);
  return Number.isFinite(m) && m > 0 ? Math.min(m, 7 * 24 * 60) * 60000 : DEFAULT_DELIVERY_LOOKBACK_MINUTES * 60000;
}

// 收集该 owner 在 [now-lookback, now] 内应投递但还没记过的提醒/例程（幂等：重复调用不重复记）
export function collectDueDeliveries(actor, { nowMs = Date.now(), lookbackMs = null, env = process.env } = {}) {
  if (!actor) return { ok: false, added: 0, skipped: 0, items: [], message: 'missing actor' };
  const now = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  const lb = (lookbackMs !== null && lookbackMs !== undefined && Number.isFinite(Number(lookbackMs)))
    ? Number(lookbackMs) : lookbackMsOf(env);
  const fromMs = now - lb;
  const entries = [];
  // ① 提醒：用既有 range（展开重复 + reminderFireTimes），只取已到点的 fireAt
  try {
    // 注意：rangeFor 只展开「发生时刻(start)」落在 [from,to] 的 occurrence；提醒 fireAt = start - minutesBefore 会早于 start。
    // 若 to=now，则「还没开始但提醒已到点」的日程不在 occurrences 里 → 漏投。故 to 取 now + 最大提前量（7 天），
    // 再由下面的 fireMs <= now 过滤只记已到点的提醒（不提前投递）。
    const r = rangeFor(actor, { from: new Date(fromMs).toISOString(), to: new Date(now + 7 * 24 * 3600e3).toISOString() });
    const reminders = r && r.status === 200 && r.body && Array.isArray(r.body.reminders) ? r.body.reminders : [];
    for (const rem of reminders) {
      const fireMs = Date.parse(rem.fireAt);
      if (!(fireMs <= now && fireMs >= fromMs)) continue;
      const lead = Number(rem.minutesBefore) > 0 ? '提前 ' + rem.minutesBefore + ' 分钟' : '到点';
      entries.push({
        owner: actor, kind: 'reminder', refId: rem.eventId, fireAt: rem.fireAt,
        // P0-1 写侧来源（R7.1，additive）：通知去重键不变；只增来源类型/对象（真实日程 + 同一 owner）。
        sourceKind: 'event_reminder', sourceBasis: 'derived_from_event_reminder',
        sourceObject: { type: 'scheduleEvent', id: String(rem.eventId) },
        title: rem.title || '日程提醒',
        text: (lead + '提醒：' + (rem.title || '日程')),
        meta: { eventId: rem.eventId, occurrenceStart: rem.occurrenceStart, minutesBefore: rem.minutesBefore },
      });
    }
  } catch { /* 单个来源失败不阻断另一个来源 */ }
  // ② 例程：lastRun（routines tick 记录，at=该次到点时刻，ok=true 才记）
  try {
    const listed = listRoutines(actor);
    const items = listed && listed.body && Array.isArray(listed.body.items) ? listed.body.items : [];
    for (const row of items) {
      const run = row && row.lastRun;
      if (!run || run.ok !== true || !run.at) continue;
      const atMs = Date.parse(run.at);
      if (!(atMs <= now && atMs >= fromMs)) continue;
      const isMessage = row.action && row.action.type === 'message';
      entries.push({
        owner: actor, kind: 'routine', refId: row.id, fireAt: run.at,
        // P0-1 写侧来源（R7.1，additive）：通知来源 = 真实例程执行记录（lastRun.ok）。
        sourceKind: 'routine_run', sourceBasis: 'derived_from_routine_lastRun',
        sourceObject: { type: 'routine', id: String(row.id) },
        title: row.title || '定时任务',
        text: isMessage ? String((row.action && row.action.text) || (row.title + '提醒')) : ('定时任务已执行：' + row.title),
        meta: { routineId: row.id, actionType: row.action && row.action.type, targetId: run.targetId || null, scheduleText: row.scheduleText || '' },
      });
    }
  } catch { /* ignore */ }
  const rec = recordNotifications(entries, { nowMs: now, env });
  return { ok: rec.ok, added: rec.added, skipped: rec.skipped, items: rec.items, ...(rec.message ? { message: rec.message } : {}) };
}

// 全量 tick（loopScheduler work_delivery 作业调用）：扫所有 owner（pushGuardian.listActors 同源）
export function runWorkDeliveryTick({ now = Date.now(), env = process.env, actors = null, all = true } = {}) {
  let owners = Array.isArray(actors) ? actors.slice() : null;
  if (!owners) {
    try {
      owners = all ? listActors(env).slice(0, 500) : [];
    } catch { owners = []; }
  }
  let added = 0; let skipped = 0; let errors = 0;
  for (const owner of owners) {
    try {
      const r = collectDueDeliveries(owner, { nowMs: now, env });
      added += r.added || 0; skipped += r.skipped || 0;
      if (!r.ok) errors += 1;
    } catch { errors += 1; }
  }
  return { ok: errors === 0, owners: owners.length, added, skipped, errors };
}

export function notificationsForActor(actor, opts = {}) {
  return listNotifications(actor, opts);
}
export function markSeenForActor(actor, ids = null, opts = {}) {
  return markNotificationsSeen(actor, ids, opts);
}

export default { collectDueDeliveries, runWorkDeliveryTick, notificationsForActor, markSeenForActor, WORK_DELIVERY_INTERVAL_MS };
