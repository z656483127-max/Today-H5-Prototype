// 工作域到点投递（L4，2026-12-14 第二轮 P0-3）：
//   - 提醒：event.reminders 每到 fireAt（= start - minutesBefore）在服务端记一条通知（去重、错过补发一次、Asia/Shanghai）；
//   - 例程：到点执行（routines tick 的 lastRun，at=该次到点时刻）→ 记一条通知（message 类附带提醒文案；task 类仍建任务）；
//   - 读取：GET /api/tomorrow/notifications 会先「惰性补收」再列出（页面刷新/重启后能看到；与 tick 重复不重复记）；
//   - 定时：loopScheduler 的 work_delivery 作业（MANAGE_BYPASS / ROUTINES_TICK / TOMORROW_WORK_DELIVERY_TICK 开启）默认每 5s 跑一遍（秒级提醒需要；可用 env 调整）。
// 只记录（不主动发系统推送）：今日页/任意页读 notifications 即可见；旧字段（events/range）不改。
// task-126：① 读/收时按真实日程/任务/例程现状软作废过期通知（改期旧 fireAt 失效、新 fireAt 正常新增）；
//   ② owner 枚举与推送订阅解耦（无订阅/退订用户仍生成站内提醒）；③ 系统推送按偏好分类：pushRemind=日程/任务/例程到点提醒，
//   pushNow=判断结果/主动提醒，pushBrief=早报（偏好门已在 deliver 生效；本批未新增早报发送器）。
import { getScheduleEvent } from '../calendar/eventStore.js';
import { expandOccurrences } from '../calendar/rrule.js';
import { reminderFireTimes } from '../calendar/reminders.js';
import { rangeFor } from './scheduleEvents.js';
import { listRoutines } from '../routines/service.js';
import { createRoutineStore, routinesFilePath } from '../routines/store.js';
import { onceRoutineCompleted } from '../routines/schedule.js';
import { duePushTargets, isSnoozedTask, readPushTickActors } from '../pushGuardian.js';
import { recordNotifications, listNotifications, markNotificationsSeen, revokeNotifications, notificationOwners } from '../workDeliveryStore.js';
import { createDefaultPushService } from '../pushService.js';
import { storeForOwner } from '../authn/ownerStore.js';
import { authnEnabled } from '../authn/config.js';
import { expectedActor } from '../actor.js';
import { isOpenTask } from '../taskOpen.js';
import { storeBackend } from '../../store/index.js';
import { ensureSqlite } from '../../store/sqlite.js';

export const DEFAULT_DELIVERY_LOOKBACK_MINUTES = 180; // 错过补发窗口（默认 3 小时）；TOMORROW_WORK_DELIVERY_LOOKBACK_MINUTES 可调
export const WORK_DELIVERY_INTERVAL_MS = 5 * 1000;

function lookbackMsOf(env) {
  const m = Number(env && env.TOMORROW_WORK_DELIVERY_LOOKBACK_MINUTES);
  return Number.isFinite(m) && m > 0 ? Math.min(m, 7 * 24 * 60) * 60000 : DEFAULT_DELIVERY_LOOKBACK_MINUTES * 60000;
}

function lookbackOf(env, lookbackMs) {
  return (lookbackMs !== null && lookbackMs !== undefined && Number.isFinite(Number(lookbackMs)))
    ? Number(lookbackMs) : lookbackMsOf(env);
}

// ── 通知生命周期收敛（task-126 P1-3）────────────────────────────────────────────
// 口径：通知是「某来源到点」的派生物，来源不存在/已改期/已关闭/已停用时不得继续作为有效未读。
// 只校验带一致来源标记的通知（R7.1 起 workDelivery 写出的记录都带 sourceKind + sourceObject/meta）；
// 老记录/手工夹具/未知 kind 的来源不可证 → 保持原样（不误删历史）。读取失败 → 保留记录并计 errors（fail-closed 不误作废）。
const SOURCE_KIND_OF_NOTIFICATION = Object.freeze({ reminder: 'event_reminder', routine: 'routine_run', task_due: 'task_due' });

function verifiableSourceOf(record) {
  if (!record || typeof record !== 'object') return null;
  const expected = SOURCE_KIND_OF_NOTIFICATION[record.kind];
  if (!expected || record.sourceKind !== expected) return null;
  const source = record.sourceObject;
  if (source && typeof source === 'object') {
    if (String(source.id || '') !== String(record.refId || '')) return null;
    if (source.type === 'scheduleEvent' && record.kind !== 'reminder') return null;
    if (source.type === 'routine' && record.kind !== 'routine') return null;
    if (source.type === 'task' && record.kind !== 'task_due') return null;
  }
  return expected;
}

function reminderSourceState(record, actor) {
  const meta = record.meta && typeof record.meta === 'object' && !Array.isArray(record.meta) ? record.meta : {};
  if (meta.eventId !== undefined && String(meta.eventId) !== String(record.refId)) return { unverifiable: true };
  let event;
  try { event = getScheduleEvent(actor, String(record.refId)); } catch { return { error: true }; }
  if (!event) return { reason: 'event_deleted' };
  const occRaw = meta.occurrenceStart || meta.start;
  const minutesBefore = meta.minutesBefore;
  // 旧记录缺 occurrenceStart/minutesBefore 时无法证明旧 fireAt 已失效 → 保留（只对已删除事件做确定性作废）。
  if (typeof occRaw !== 'string' || !Number.isFinite(Date.parse(occRaw)) || !Number.isInteger(minutesBefore) || minutesBefore < 0) return { unverifiable: true };
  const occMs = Date.parse(occRaw);
  const fireMs = Date.parse(record.fireAt);
  if (!Number.isFinite(fireMs) || fireMs !== occMs - minutesBefore * 60e3) return { reason: 'reminder_rescheduled' };
  const reminders = Array.isArray(event.reminders) ? event.reminders.map(Number) : [];
  if (!reminders.includes(minutesBefore)) return { reason: 'reminder_changed' };
  // 只核这一次发生的「起点」还在不在规则里：按点事件展开（不带时长/全天），更早的、时长很长的重叠发生不会进窗口、
  // 也就挤不掉目标（交接 20261218 §2.4：每日重复 + 每次持续 9 天，8 条更早重叠占满 limit → 目标被截断 → 误判改期撤提醒）。
  const expanded = expandOccurrences(
    { start: Date.parse(event.start), end: null, allDay: false, repeat: event.repeat || null },
    { fromMs: occMs - 1000, toMs: occMs + 1000, limit: 8 },
  );
  if (!expanded.occurrences.some((occ) => occ.startMs === occMs)) {
    // 展开被截断时证明不了目标不在 → 不撤（宁可多留一条，也不误撤真实提醒）。
    if (expanded.truncated) return { unverifiable: true };
    return { reason: 'event_rescheduled' };
  }
  return { valid: true };
}

function routineSourceState(record, actor, env) {
  let result;
  try { result = createRoutineStore({ filePath: routinesFilePath(env) }).get({ ownerId: actor, id: String(record.refId) }); } catch { return { error: true }; }
  if (!result || result.ok !== true) return { error: true };
  if (!result.routine) return { reason: 'routine_deleted' };
  if (result.routine.enabled !== true && !onceRoutineCompleted(result.routine)) return { reason: 'routine_disabled' };
  return { valid: true };
}

function taskSourceState(record, actor, nowMs) {
  let task;
  try { task = storeForOwner(actor).tasks.get(String(record.refId)); } catch { return { error: true }; }
  if (!task) return { reason: 'task_deleted' };
  if (!isOpenTask(task)) return { reason: 'task_closed' };
  const dueAt = Number(task.dueAt);
  if (!Number.isFinite(dueAt) || dueAt !== Date.parse(record.fireAt)) return { reason: 'task_rescheduled' };
  if (isSnoozedTask(task, nowMs)) return { reason: 'task_deferred' };
  return { valid: true };
}

// 核对当前 owner 的有效通知并软作废已失效记录（保留历史；幂等；来源读失败不误作废）。
// 返回 {ok, revoked, checked, errors, code?, message?}；通知存储损坏/读写失败 → ok:false（不覆盖原文件）。
export function reconcileNotifications(actor, { nowMs = Date.now(), env = process.env } = {}) {
  if (!actor) return { ok: true, revoked: 0, checked: 0, errors: 0 };
  const now = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  let listed;
  try { listed = listNotifications(actor, { limit: 200, env }); } catch (error) {
    return {
      ok: false, revoked: 0, checked: 0, errors: 1,
      ...(error && error.code ? { code: error.code } : {}),
      ...(error && error.message ? { message: String(error.message).slice(0, 200) } : {}),
    };
  }
  const active = Array.isArray(listed.items) ? listed.items : [];
  const decisions = [];
  let errors = 0;
  for (const record of active) {
    const sourceKind = verifiableSourceOf(record);
    if (!sourceKind) continue;
    let state;
    // 日程只在 SQLite 新轨；JSON 后端下无法证伪旧提醒 → 视为不可证、保留（不触发 ensureSqlite 副作用）。
    if (sourceKind === 'event_reminder') state = storeBackend === 'sqlite' ? reminderSourceState(record, actor) : { unverifiable: true };
    else if (sourceKind === 'routine_run') state = routineSourceState(record, actor, env);
    else state = taskSourceState(record, actor, now);
    if (state && state.error) { errors += 1; continue; }
    if (state && state.reason) decisions.push({ id: record.id, reason: state.reason });
  }
  if (!decisions.length) return { ok: errors === 0, revoked: 0, checked: active.length, errors };
  const revoked = revokeNotifications(actor, decisions, { nowMs: now, env });
  return {
    ok: revoked.ok !== false && errors === 0,
    revoked: revoked.revoked || 0,
    checked: active.length,
    errors,
    ...(revoked.ok === false ? { code: revoked.code, message: revoked.message } : {}),
  };
}

// 收集该 owner 在 [now-lookback, now] 内应投递但还没记过的提醒/例程（幂等：重复调用不重复记）
export function collectDueDeliveries(actor, { nowMs = Date.now(), lookbackMs = null, env = process.env } = {}) {
  if (!actor) return { ok: false, added: 0, skipped: 0, items: [], message: 'missing actor' };
  const now = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  const lb = lookbackOf(env, lookbackMs);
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
      // 已停用/删除的例程不再产生有效到点通知（停用后旧 lastRun 通知由 reconcile 软作废，不在此重新激活）。
      // 一次性例程跑完被系统自动停用的除外：那次成功执行仍要发到点通知（交接 20261218 §2.1）。
      if (!row || (row.enabled !== true && !onceRoutineCompleted(row))) continue;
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
  // 新增之后再收敛既有有效通知：改期/删除/完成/停用后的旧 fireAt 通知软作废（保留历史）；新 fireAt 的记录保留。
  if (rec.ok === false) {
    return { ok: false, added: 0, skipped: 0, items: [], revoked: 0, ...(rec.code ? { code: rec.code } : {}), ...(rec.message ? { message: rec.message } : {}) };
  }
  const reconciled = reconcileNotifications(actor, { nowMs: now, env });
  return {
    ok: rec.ok !== false && reconciled.ok !== false,
    added: rec.added, skipped: rec.skipped, items: rec.items, revoked: reconciled.revoked || 0,
    ...(rec.code ? { code: rec.code } : {}),
    ...(rec.message ? { message: rec.message } : {}),
    ...(reconciled.ok === false && reconciled.code ? { code: reconciled.code } : {}),
    ...(reconciled.ok === false && reconciled.message ? { message: reconciled.message } : {}),
    ...(reconciled.errors ? { reconcileErrors: reconciled.errors } : {}),
  };
}

// ── 投递 owner 枚举（task-126 P1-6）────────────────────────────────────────────
// 站内到点通知不能只扫 push 订阅表：无订阅/退订用户页面关闭时也要生成站内提醒。
// 这里按「这一轮确实可能有到点/待收敛数据」的 owner 枚举（不逐账号展开所有事件），
// 与系统推送（pushDueReminders 只扫订阅者）解耦；预算 + 排序游标轮转，避免单轮放大。
export const DEFAULT_DELIVERY_OWNER_BUDGET = 100;
export const MAX_DELIVERY_OWNER_BUDGET = 500;
const OWNER_BUDGET_ENV = 'TOMORROW_WORK_DELIVERY_OWNER_BUDGET';
const MAX_REMINDER_LEAD_MS = 7 * 24 * 3600e3;

function ownerBudgetOf(env, explicit) {
  let raw = explicit !== undefined && explicit !== null ? Number(explicit) : Number(env && env[OWNER_BUDGET_ENV]);
  if (!Number.isFinite(raw) || raw < 1) raw = DEFAULT_DELIVERY_OWNER_BUDGET;
  return Math.max(1, Math.min(MAX_DELIVERY_OWNER_BUDGET, Math.floor(raw)));
}

// 返回 {ok, owners, total, truncated, nextCursor, errors[]}。
// 来源：① [now-lookback, now] 有提醒到点的日程 owner（非重复先按 start_at 收窄；重复按开始时间上界收窄后小窗展开）；
//      ② 到期窗口内 open 任务 owner；③ 有例程的 owner（量小）；④ 仍有未读有效通知的 owner（用于收敛删除/停用/完成后的残留未读；
//      已读历史在任一次读取/推送前收敛，不长期占用每 5s 的 owner 预算）。
// 读失败如实进 errors（有候选 owner 时继续处理其余来源；完全枚举失败时由 runWorkDeliveryTick 报错误码）。
export function listDeliveryOwners({ nowMs = Date.now(), env = process.env, lookbackMs = null, cursor = '', budget = null } = {}) {
  const now = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  const fromMs = now - lookbackOf(env, lookbackMs);
  const errors = [];
  const owners = new Set();
  try {
    if (!authnEnabled(env)) {
      // demo 单 owner：schedule/owner_id=NULL 由同一逻辑 owner 承接（无账号表可枚举）。
      const actor = expectedActor(env);
      if (actor) owners.add(String(actor));
    } else if (storeBackend !== 'sqlite') {
      errors.push({ source: 'storage', code: 'work_delivery.storage_required', message: '投递 owner 枚举需要 SQLite 存储' });
    } else {
      try {
        const db = ensureSqlite();
        // 非重复：fireAt=start-minutes*60000 ∈ [from, now] ⇒ start ∈ [from, now+7d]；重复：start 必须 ≤ now+7d 才可能有已到点提醒。
        const rows = db.prepare(`SELECT owner_id, start_at, end_at, all_day, repeat_rule, reminders_json
          FROM tomorrow_schedule_events
          WHERE deleted_at IS NULL AND owner_id IS NOT NULL
            AND reminders_json IS NOT NULL AND reminders_json <> ''
            AND start_at <= ?
            AND (TRIM(COALESCE(repeat_rule, '')) <> '' OR start_at >= ?)`).all(new Date(now + MAX_REMINDER_LEAD_MS).toISOString(), new Date(fromMs).toISOString());
        for (const row of rows) {
          let rawReminders;
          try { rawReminders = JSON.parse(row.reminders_json || '[]'); } catch { rawReminders = []; }
          const minutes = (Array.isArray(rawReminders) ? rawReminders : []).map(Number).filter((m) => Number.isInteger(m) && m >= 0);
          if (!minutes.length) continue;
          const startMs = Date.parse(row.start_at);
          if (!Number.isFinite(startMs)) continue;
          const repeat = typeof row.repeat_rule === 'string' && row.repeat_rule.trim() ? row.repeat_rule : null;
          let hit = false;
          if (!repeat) {
            hit = minutes.some((m) => { const fire = startMs - m * 60e3; return fire >= fromMs && fire <= now; });
          } else {
            const expanded = expandOccurrences(
              { start: startMs, end: row.end_at ? Date.parse(row.end_at) : null, allDay: row.all_day === 1, repeat },
              { fromMs, toMs: now + MAX_REMINDER_LEAD_MS, limit: 500 },
            );
            hit = reminderFireTimes(expanded.occurrences.map((occ) => ({ ...occ, eventId: row.owner_id, title: '', reminders: minutes })), { fromMs, toMs: now }).length > 0;
          }
          if (hit) owners.add(String(row.owner_id));
        }
      } catch (error) { errors.push({ source: 'schedule_events', code: 'work_delivery.owners_unavailable', message: String((error && error.message) || error).slice(0, 200) }); }
      try {
        const db = ensureSqlite();
        // 任务到期提醒只落在到点窗口（[dueAt, dueAt+60min]）；这里按 lookback 取超集 owner（不漏，多算的由 collect 精确过滤）。
        const rows = db.prepare(`SELECT DISTINCT owner_id FROM tasks
          WHERE owner_id IS NOT NULL AND due_at IS NOT NULL AND due_at >= ? AND due_at <= ?
            AND completed_at IS NULL
            AND COALESCE(status, '') NOT IN ('done', 'completed', 'cancelled', 'canceled', 'archived', 'closed')
            AND COALESCE(disposition, '') NOT IN ('done', 'cancelled')`).all(fromMs, now);
        for (const row of rows) if (row.owner_id) owners.add(String(row.owner_id));
      } catch (error) { errors.push({ source: 'tasks', code: 'work_delivery.owners_unavailable', message: String((error && error.message) || error).slice(0, 200) }); }
    }
  } catch (error) {
    errors.push({ source: 'owner_lookup', code: 'work_delivery.owners_unavailable', message: String((error && error.message) || error).slice(0, 200) });
  }
  // 例程 owner：例程 tick 本就按例程 owner 跑；读失败如实记错误。
  try {
    const listed = createRoutineStore({ filePath: routinesFilePath(env) }).listOwners();
    if (!listed || listed.ok !== true) {
      errors.push({ source: 'routines', code: (listed && listed.code) || 'routines.storage_error', message: String((listed && listed.message) || '例程存储不可读').slice(0, 200) });
    } else for (const owner of listed.owners || []) if (owner) owners.add(String(owner));
  } catch (error) { errors.push({ source: 'routines', code: 'work_delivery.owners_unavailable', message: String((error && error.message) || error).slice(0, 200) }); }
  // 仍有未读有效通知的 owner：删除/停用/完成后的残留未读需要再收一次；损坏/读失败如实记错误。
  try {
    for (const owner of notificationOwners(env, { unreadOnly: true })) if (owner) owners.add(String(owner));
  } catch (error) { errors.push({ source: 'notifications', code: (error && error.code) || 'work_delivery.owners_unavailable', message: String((error && error.message) || error).slice(0, 200) }); }

  const all = [...owners].sort();
  const lim = ownerBudgetOf(env, budget);
  let page = all;
  let truncated = false;
  let nextCursor = '';
  if (all.length > lim) {
    truncated = true;
    const after = typeof cursor === 'string' ? cursor : '';
    let start = after ? all.findIndex((owner) => owner > after) : 0;
    if (start < 0) start = 0; // after 已到末位 → 回绕
    page = [];
    for (let i = 0; i < lim; i += 1) page.push(all[(start + i) % all.length]);
    nextCursor = page[page.length - 1] || '';
  }
  return { ok: errors.length === 0, owners: page, total: all.length, truncated, nextCursor, errors };
}

let deliveryOwnerCursor = '';

// 全量 tick（loopScheduler work_delivery 作业调用）：按 listDeliveryOwners 枚举需要收/可投递的 owner（不再只扫 push 订阅表）。
// 保留 actors 显式注入（测试/定向补收）；cursor/budget 可显式传入，缺省用进程内轮转游标与默认预算。
export function runWorkDeliveryTick({ now = Date.now(), env = process.env, actors = null, all = true, cursor = undefined, budget = undefined } = {}) {
  let owners = Array.isArray(actors) ? actors.slice() : null;
  let ownerLookupError = null;
  let ownerLookupCode = null;
  let firstEnumerationError = null;
  let ownersTotal = null;
  let nextCursor = null;
  let truncated = false;
  let enumerationErrors = 0;
  if (!owners) {
    if (all) {
      try {
        const listed = listDeliveryOwners({ nowMs: now, env, cursor: cursor === undefined ? deliveryOwnerCursor : cursor, budget });
        owners = listed.owners;
        ownersTotal = listed.total; truncated = listed.truncated; nextCursor = listed.nextCursor;
        if (listed.owners.length) deliveryOwnerCursor = listed.nextCursor || '';
        if (listed.errors.length) {
          enumerationErrors = listed.errors.length;
          firstEnumerationError = listed.errors[0];
          // 有候选 owner 时仍继续处理（错误计入 errors）；完全枚举失败时给明确 code/message，不能伪装 0 owner ok:true。
          if (!owners.length) { ownerLookupError = listed.errors[0].message; ownerLookupCode = listed.errors[0].code || 'work_delivery.owners_unavailable'; }
        }
      } catch (error) {
        owners = [];
        ownerLookupError = String((error && error.message) || error).slice(0, 200);
        ownerLookupCode = 'work_delivery.owners_unavailable';
      }
    } else owners = [];
  }
  let added = 0; let skipped = 0; let revoked = 0;
  let errors = (ownerLookupError ? 1 : 0) + enumerationErrors;
  for (const owner of owners) {
    try {
      const r = collectDueDeliveries(owner, { nowMs: now, env });
      added += r.added || 0; skipped += r.skipped || 0; revoked += r.revoked || 0;
      if (!r.ok) errors += 1;
    } catch { errors += 1; }
  }
  return {
    ok: errors === 0, owners: owners.length, added, skipped, revoked, errors,
    ...(ownersTotal !== null ? { ownersTotal } : {}),
    ...(nextCursor !== null ? { nextCursor, truncated } : {}),
    ...(ownerLookupError
      ? { code: ownerLookupCode || 'work_delivery.owners_unavailable', message: ownerLookupError }
      : (firstEnumerationError ? { code: firstEnumerationError.code || 'work_delivery.owners_unavailable', message: firstEnumerationError.message } : {})),
  };
}

// 读通知列表：文件不存在/从未创建 → 合法空；损坏/读失败/版本不支持 → 抛 WorkNotificationsStoreError。
// 调用方（inbox/旧 notifications/推送）不得把异常当空列表静默吞掉。
// task-126：先按来源现状收敛（软作废失效记录），再返回有效列表；reconcile:false 可跳过（仅读原始有效项）。
// task-129 fail-closed：默认行为保持宽容（存量/inbox：对账失败仍可读旧列表，但读口带 degraded 由 collect 暴露）；
//   推送必须传 strictReconciled:true —— 对账抛错或 ok!==true 时直接抛错（带 code/status=503），绝不返回可能已失效的旧 active 列表。
function strictReconcileError(reconciled) {
  const error = new Error((reconciled && reconciled.message) || '通知对账未通过，停止使用可能已过期的通知');
  error.name = 'WorkNotificationsReconcileError';
  error.code = (reconciled && reconciled.code) || 'work_delivery.reconcile_failed';
  error.status = 503;
  if (reconciled && typeof reconciled === 'object') error.reconciled = reconciled;
  return error;
}

export function notificationsForActor(actor, opts = {}) {
  const options = opts && typeof opts === 'object' ? opts : {};
  const strict = options.strictReconciled === true || options.strictReconcile === true;
  if (strict || options.reconcile !== false) {
    let reconciled = null;
    try { reconciled = reconcileNotifications(actor, { nowMs: options.nowMs, env: options.env || process.env }); } catch (error) {
      if (strict) throw error; // 严格路径：对账异常直接拒绝返回列表
      /* 宽容路径（inbox 旧行为）：收敛失败不掩盖下面的严格读取；存储损坏仍由 listNotifications 抛错 */
    }
    if (strict && (!reconciled || reconciled.ok !== true)) throw strictReconcileError(reconciled);
  }
  const { reconcile: _reconcile, strictReconciled: _strictReconciled, strictReconcile: _strictReconcile, nowMs: _nowMs, ...listOpts } = options;
  return listNotifications(actor, listOpts);
}
export function markSeenForActor(actor, ids = null, opts = {}) {
  return markNotificationsSeen(actor, ids, opts);
}

// 系统推送类型映射（task-126 P1-4/偏好）：pushRemind 统一承接日程/任务/例程的到点提醒；
// 判断结果/主动提醒走 pushNow；早报类走 pushBrief（deliver 已按 category 校验 consent[category]）。
export const PUSH_CATEGORY_BY_NOTIFICATION_KIND = Object.freeze({
  reminder: 'pushRemind', routine: 'pushRemind', task_due: 'pushRemind', brief: 'pushBrief',
});
export function pushCategoryFor(kind) {
  return PUSH_CATEGORY_BY_NOTIFICATION_KIND[kind] || 'pushNow';
}



// 2026-12-15（R8.8）：到点提醒 → 系统 Web Push。此前 work_delivery 只记站内通知（不主动发系统推送），
// 用户说「一分钟后提醒我睡觉」到点手机没动静。这里每次 work_delivery tick（30s）把已到点、尚未推过的
// event reminder 通知用现有 pushService 发出（consent/订阅/去重/端点失效清理沿用 deliver；dedupKey 每人每事件一次）。
// 二总融合 M4：主控补的一句（只有 voice.decision=SAY 才有；没有 voice 字段时为空串，推送正文逐字不变）
export const VOICE_HOLD_MS = 9000;
function voiceLine(it) {
  const v = it && it.voice;
  return v && v.decision === 'SAY' && typeof v.say === 'string' && v.say.trim() ? '\n' + v.say.trim() : '';
}
export async function pushDueReminders({ now = Date.now(), env = process.env, actors = null } = {}) {
  let owners = Array.isArray(actors) ? actors.slice() : null;
  if (!owners) {
    try {
      // 只有推送订阅者才会收到系统推送（与站内 owner 枚举解耦；退订/无订阅用户仍由 runWorkDeliveryTick 生成站内通知）。
      const subscribed = readPushTickActors(env);
      if (!subscribed || subscribed.ok !== true) {
        return {
          ok: false, attempted: 0, sent: 0, skipped: 0, errors: 1, suppressed: 0,
          code: (subscribed && subscribed.code) || 'push.storage_error', message: String((subscribed && subscribed.message) || '无法读取推送订阅，本轮停止').slice(0, 200),
        };
      }
      owners = subscribed.actors.slice(0, 500);
    } catch (error) {
      // 枚举 owner 失败是真实错误：不得当成「没有要推的」返回 ok:true。
      return {
        ok: false, attempted: 0, sent: 0, skipped: 0, errors: 1, suppressed: 0,
        code: 'work_delivery.owners_unavailable', message: String((error && error.message) || error).slice(0, 200),
      };
    }
  }
  let svc; try { svc = createDefaultPushService(); } catch { return { ok: false, attempted: 0, sent: 0, skipped: 0, errors: 1 }; }
  let vapid; try { vapid = svc.ensureConfigured(); } catch { vapid = { ok: false }; }
  if (!vapid || !vapid.ok) return { ok: false, code: (vapid && vapid.code) || 'push.unconfigured', attempted: 0, sent: 0, skipped: 0, errors: 0 };
  let attempted = 0, sent = 0, skipped = 0, errors = 0, suppressed = 0;
  for (const actor of owners) {
    // 推送前先按该 actor 的最新偏好核对：pushRemind 关闭 → 不推系统推送（站内通知保留，且不会标已推/扣去重）。
    let snapshot;
    try { snapshot = svc.deliverySnapshot(actor); } catch { snapshot = { ok: false }; }
    if (!snapshot || snapshot.ok !== true) { errors += 1; continue; }
    const consent = snapshot.consent || {};
    // task-129 fail-closed：先补收/收敛该订阅者的到点通知；collect 抛错或 ok!==true（含对账/作废/写盘失败）
    // → 该 owner 本轮不推送并计 errors，绝不拿旧 active/未撤销通知兜底发送。
    let collected;
    try { collected = collectDueDeliveries(actor, { nowMs: now, env }); } catch { collected = null; }
    if (!collected || collected.ok !== true) { errors += 1; continue; }
    if (consent.enabled !== true) { suppressed += 1; continue; }
    const remindAllowed = consent.pushRemind === true;
    // 推送前先走严格读口：二次对账失败（源读失败/revoke 写失败/读列表失败）→ 抛错 → 该 owner 不推 + errors。
    let listed;
    try { listed = notificationsForActor(actor, { limit: 80, nowMs: now, env, strictReconciled: true }); } catch { errors += 1; continue; }
    if (!listed || !Array.isArray(listed.items)) { errors += 1; continue; }
    const items = listed && Array.isArray(listed.items) ? listed.items : [];
    for (const it of items) {
      // 2026-12-15（R8.9）：到点提醒 + 例程（每天九点提醒我吃药等）都发系统推送；站内通知之外的「定时任务」也到点真正通知。
      if (!it || (it.kind !== 'reminder' && it.kind !== 'routine' && it.kind !== 'task_due')) continue;
      const isRoutine = it.kind === 'routine';
      const isTaskDue = it.kind === 'task_due';
      const fireMs = Date.parse(it.fireAt || '');
      if (!Number.isFinite(fireMs) || fireMs > now) continue;
      if (now - fireMs > 24 * 3600e3) continue; // 只补推 24h 内到点的（更早的站内通知仍在）
      // 二总融合 M4：主控补一句开着时，刚到点、还没问完主控的先等一下（最多 VOICE_HOLD_MS，超时后照模板发，绝不漏发）
      if (env.TOMORROW_REMINDER_VOICE === '1' && !it.voice && now - fireMs < VOICE_HOLD_MS) continue;
      if (!remindAllowed) { suppressed += 1; continue; }
      const category = pushCategoryFor(it.kind); // reminder / routine / task_due → pushRemind（由 deliver 再次按 consent[category] 校验）
      // task_due 用与 push_guardian 完全相同的 dedupKey（push|actor|taskId|date）：两种 tick 谁先发谁赢，另一条自动 dedup。
      let dedupKey;
      if (isTaskDue) { try { dedupKey = svc.dedupKeyOf({ actor, taskId: String(it.refId || ''), nowMs: now }); } catch { dedupKey = 'push|' + actor + '|' + String(it.refId || '') + '|' + new Date(now).toLocaleDateString('sv-SE'); } }
      else dedupKey = (isRoutine ? 'routine-run|' : 'event-reminder|') + actor + '|' + String(it.refId || '') + '|' + String(it.fireAt || '');
      try { if (svc.hasSent(dedupKey)) continue; } catch { /* 交给 deliver 去重 */ }
      attempted += 1;
      try {
        const r = await svc.deliver({
          actor,
          payload: { title: (isTaskDue ? '任务到期 · ' : (isRoutine ? '定时提醒 · ' : '日程提醒 · ')) + String(it.title || (isTaskDue ? '任务' : (isRoutine ? '定时任务' : '日程'))), body: (String(it.text || ((isTaskDue ? '到点提醒：' : (isRoutine ? '定时任务到点：' : '到点提醒：')) + (it.title || ''))) + voiceLine(it)).slice(0, 180), tag: 'tomorrow-' + (isTaskDue ? 'task-' : (isRoutine ? 'routine-' : 'reminder-')) + String(it.id || '') },
          target: isTaskDue ? ('/tomorrow.html?task=' + encodeURIComponent(String(it.refId || ''))) : ('/tomorrow.html?notif=' + encodeURIComponent(String(it.id || ''))),
          dedupKey,
          vapid: { subject: 'mailto:admin@example.com', publicKey: vapid.publicKey, privateKey: vapid.privateKey },
          category,
          nowMs: now,
        });
        if (r && r.ok && (r.sent || 0) > 0) sent += r.sent; else skipped += 1;
      } catch { errors += 1; }
    }
  }
  return { ok: errors === 0, attempted, sent, skipped, errors, suppressed };
}

export default { collectDueDeliveries, runWorkDeliveryTick, listDeliveryOwners, reconcileNotifications, pushCategoryFor, pushDueReminders, notificationsForActor, markSeenForActor, WORK_DELIVERY_INTERVAL_MS };
