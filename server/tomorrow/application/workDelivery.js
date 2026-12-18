// 工作域到点投递（L4，2026-12-14 第二轮 P0-3）：
//   - 提醒：event.reminders 每到 fireAt（= start - minutesBefore）在服务端记一条通知（去重、错过补发一次、Asia/Shanghai）；
//   - 例程：到点执行（routines tick 的 lastRun，at=该次到点时刻）→ 记一条通知（message 类附带提醒文案；task 类仍建任务）；
//   - 读取：GET /api/tomorrow/notifications 会先「惰性补收」再列出（页面刷新/重启后能看到；与 tick 重复不重复记）；
//   - 定时：loopScheduler 的 work_delivery 作业（MANAGE_BYPASS / ROUTINES_TICK / TOMORROW_WORK_DELIVERY_TICK 开启）默认每 5s 跑一遍（秒级提醒需要；可用 env 调整）。
// 只记录（不主动发系统推送）：今日页/任意页读 notifications 即可见；旧字段（events/range）不改。
import { rangeFor } from './scheduleEvents.js';
import { listRoutines } from '../routines/service.js';
import { listActors, duePushTargets } from '../pushGuardian.js';
import { recordNotifications, listNotifications, markNotificationsSeen } from '../workDeliveryStore.js';
import { createDefaultPushService } from '../pushService.js';

export const DEFAULT_DELIVERY_LOOKBACK_MINUTES = 180; // 错过补发窗口（默认 3 小时）；TOMORROW_WORK_DELIVERY_LOOKBACK_MINUTES 可调
export const WORK_DELIVERY_INTERVAL_MS = 5 * 1000;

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
  // ③ 任务到期（2026-12-15 R8.10，用户问“提醒都在这铃铛里吗”）：普通任务到点也进「到点提醒」通知中心，
  // 统一由 30s work_delivery tick 推送；去重键与 push_guardian 的 task 推送同键（见 pushDueReminders），不会双推。
  try {
    const due = duePushTargets({ actor, now });
    for (const row of due) {
      const task = row.task || {};
      const dueAt = Number(row.dueAt);
      if (!Number.isFinite(dueAt)) continue;
      const taskId = String(task.id || row.taskId || '');
      if (!taskId) continue;
      const name = String(task.name || task.title || '任务').replace(/\s+/g, ' ').trim().slice(0, 60);
      entries.push({
        owner: actor, kind: 'task_due', refId: taskId, fireAt: new Date(dueAt).toISOString(),
        sourceKind: 'task_due', sourceBasis: 'derived_from_task_dueAt', sourceObject: { type: 'task', id: taskId },
        title: name || '任务到期', text: '到点提醒：' + (name || '有件事到点了'),
        meta: { taskId, dueAt },
      });
    }
  } catch { /* 单个来源失败不阻断 */ }

  // recordNotifications 在读/校验失败时 fail-closed（ok:false，不覆盖原文件）；这里原样把 code 传给调用方。
  const rec = recordNotifications(entries, { nowMs: now, env });
  return {
    ok: rec.ok, added: rec.added, skipped: rec.skipped, items: rec.items,
    ...(rec.code ? { code: rec.code } : {}),
    ...(rec.message ? { message: rec.message } : {}),
  };
}

// 全量 tick（loopScheduler work_delivery 作业调用）：扫所有 owner（pushGuardian.listActors 同源）
export function runWorkDeliveryTick({ now = Date.now(), env = process.env, actors = null, all = true } = {}) {
  let owners = Array.isArray(actors) ? actors.slice() : null;
  let ownerLookupError = null;
  if (!owners) {
    try {
      owners = all ? listActors(env).slice(0, 500) : [];
    } catch (error) {
      // 枚举 owner 失败不能伪装成「0 个 owner、ok:true」：计入 errors 并让调用方看到失败原因。
      owners = [];
      ownerLookupError = String((error && error.message) || error).slice(0, 200);
    }
  }
  let added = 0; let skipped = 0; let errors = ownerLookupError ? 1 : 0;
  for (const owner of owners) {
    try {
      const r = collectDueDeliveries(owner, { nowMs: now, env });
      added += r.added || 0; skipped += r.skipped || 0;
      if (!r.ok) errors += 1;
    } catch { errors += 1; }
  }
  return {
    ok: errors === 0, owners: owners.length, added, skipped, errors,
    ...(ownerLookupError ? { code: 'work_delivery.owners_unavailable', message: ownerLookupError } : {}),
  };
}

// 读通知列表：文件不存在/从未创建 → 合法空；损坏/读失败/版本不支持 → 抛 WorkNotificationsStoreError。
// 调用方（inbox/旧 notifications/推送）不得把异常当空列表静默吞掉。
export function notificationsForActor(actor, opts = {}) {
  return listNotifications(actor, opts);
}
export function markSeenForActor(actor, ids = null, opts = {}) {
  return markNotificationsSeen(actor, ids, opts);
}



// 2026-12-15（R8.8）：到点提醒 → 系统 Web Push。此前 work_delivery 只记站内通知（不主动发系统推送），
// 用户说「一分钟后提醒我睡觉」到点手机没动静。这里每次 work_delivery tick（30s）把已到点、尚未推过的
// event reminder 通知用现有 pushService 发出（consent/订阅/去重/端点失效清理沿用 deliver；dedupKey 每人每事件一次）。
export async function pushDueReminders({ now = Date.now(), env = process.env, actors = null } = {}) {
  let owners = Array.isArray(actors) ? actors.slice() : null;
  if (!owners) {
    try {
      owners = listActors(env).slice(0, 500);
    } catch (error) {
      // 枚举 owner 失败是真实错误：不得当成「没有要推的」返回 ok:true。
      return {
        ok: false, attempted: 0, sent: 0, skipped: 0, errors: 1,
        code: 'work_delivery.owners_unavailable', message: String((error && error.message) || error).slice(0, 200),
      };
    }
  }
  let svc; try { svc = createDefaultPushService(); } catch { return { ok: false, attempted: 0, sent: 0, skipped: 0, errors: 1 }; }
  let vapid; try { vapid = svc.ensureConfigured(); } catch { vapid = { ok: false }; }
  if (!vapid || !vapid.ok) return { ok: false, code: (vapid && vapid.code) || 'push.unconfigured', attempted: 0, sent: 0, skipped: 0, errors: 0 };
  let attempted = 0, sent = 0, skipped = 0, errors = 0;
  for (const actor of owners) {
    let listed; try { listed = notificationsForActor(actor, { limit: 80 }); } catch { errors += 1; continue; }
    const items = listed && Array.isArray(listed.items) ? listed.items : [];
    for (const it of items) {
      // 2026-12-15（R8.9）：到点提醒 + 例程（每天九点提醒我吃药等）都发系统推送；站内通知之外的「定时任务」也到点真正通知。
      if (!it || (it.kind !== 'reminder' && it.kind !== 'routine' && it.kind !== 'task_due')) continue;
      const isRoutine = it.kind === 'routine';
      const isTaskDue = it.kind === 'task_due';
      const fireMs = Date.parse(it.fireAt || '');
      if (!Number.isFinite(fireMs) || fireMs > now) continue;
      if (now - fireMs > 24 * 3600e3) continue; // 只补推 24h 内到点的（更早的站内通知仍在）
      // task_due 用与 push_guardian 完全相同的 dedupKey（push|actor|taskId|date）：两种 tick 谁先发谁赢，另一条自动 dedup。
      let dedupKey;
      if (isTaskDue) { try { dedupKey = svc.dedupKeyOf({ actor, taskId: String(it.refId || ''), nowMs: now }); } catch { dedupKey = 'push|' + actor + '|' + String(it.refId || '') + '|' + new Date(now).toLocaleDateString('sv-SE'); } }
      else dedupKey = (isRoutine ? 'routine-run|' : 'event-reminder|') + actor + '|' + String(it.refId || '') + '|' + String(it.fireAt || '');
      try { if (svc.hasSent(dedupKey)) continue; } catch { /* 交给 deliver 去重 */ }
      attempted += 1;
      try {
        const r = await svc.deliver({
          actor,
          payload: { title: (isTaskDue ? '任务到期 · ' : (isRoutine ? '定时提醒 · ' : '日程提醒 · ')) + String(it.title || (isTaskDue ? '任务' : (isRoutine ? '定时任务' : '日程'))), body: String(it.text || ((isTaskDue ? '到点提醒：' : (isRoutine ? '定时任务到点：' : '到点提醒：')) + (it.title || ''))).slice(0, 180), tag: 'tomorrow-' + (isTaskDue ? 'task-' : (isRoutine ? 'routine-' : 'reminder-')) + String(it.id || '') },
          target: isTaskDue ? ('/tomorrow.html?task=' + encodeURIComponent(String(it.refId || ''))) : ('/tomorrow.html?notif=' + encodeURIComponent(String(it.id || ''))),
          dedupKey,
          vapid: { subject: 'mailto:admin@example.com', publicKey: vapid.publicKey, privateKey: vapid.privateKey },
          category: 'pushNow',
          nowMs: now,
        });
        if (r && r.ok && (r.sent || 0) > 0) sent += r.sent; else skipped += 1;
      } catch { errors += 1; }
    }
  }
  return { ok: errors === 0, attempted, sent, skipped, errors };
}

export default { collectDueDeliveries, runWorkDeliveryTick, pushDueReminders, notificationsForActor, markSeenForActor, WORK_DELIVERY_INTERVAL_MS };
