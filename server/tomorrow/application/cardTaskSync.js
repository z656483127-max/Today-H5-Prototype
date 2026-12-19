// 卡片反馈 → 任务处置（cc 2026-12-06）【应用服务 L4】。
// 今天卡是关于某件任务的（卡片 meta.taskId）时，用户在卡上的话要传到任务本身——任务页、对话、推送同一口径：
//   「已处理」= 把那件任务标完成（延后中的先恢复再完成，处置状态机只允许 待处置→完成）；
//   找回一张「已处理」的卡 = 把任务恢复到待处置；「不想看」不动任务（交给任务显著度冷却，见 taskSalience.js）。
// 此前卡上点了「已处理」，任务页还挂着、对话里还说没办、到点照推。同步失败不影响卡片反馈本身（逐条回报 ok）。
import { changeTaskDisposition, changeTaskDueAt } from './tasks.js';
import { listEventsFor, updateEventFor, deleteEventFor } from './scheduleEvents.js';
import { storeForOwner } from '../authn/ownerStore.js';
import { listRoutines } from '../routines/service.js';
import { isOpenTask } from '../taskOpen.js';
import { doneStatement } from '../intentRouter.js';
import { businessTimeZone } from '../businessDay.js';

export async function syncCardTask(actor, feedback, change = changeTaskDisposition) {
  const out = [];
  const ids = Array.isArray(feedback?.taskIds) ? feedback.taskIds : [];
  const step = feedback?.action === 'done' ? 'complete' : feedback?.action === 'restore' && feedback?.before === 'done' ? 'restore' : null;
  if (!step) return out;
  for (const taskId of ids) {
    try {
      let res = await change(actor, taskId, step);
      if (step === 'complete' && res?.status === 409) { await change(actor, taskId, 'restore'); res = await change(actor, taskId, 'complete'); }
      out.push({ taskId, ok: res?.status === 200, disposition: res?.body?.task?.disposition ?? null });
    } catch { out.push({ taskId, ok: false, disposition: null }); }
  }
  return out;
}

// 聊天里说「房租交了」→ 把那件任务标完成（cc 2026-12-06 全链审计·更新刀）：此前聊天没有这项能力，
// 只能叫人去任务页点；第二天早上的卡还写着「交房租 已过期 2 天」，像没听见。
// 只在未完成任务里按名字对：完全相同 > 一方包含另一方；对上唯一一件才动，对不上/多件都像 → 不动、把候选回给模型去问。
const norm = (x) => String(x || '').replace(/[\s，,。.！!？?、「」“”"'（）()]/gu, '').toLowerCase();
function matchOpenTask(actor, name, list) {
  const q = norm(name);
  if (!q) return { ok: false, code: 'task.name_required', message: '没说是哪件事' };
  let tasks;
  try { tasks = (list ? list(actor) : storeForOwner(actor).tasks.list({ limit: 200 })) || []; } catch { return { ok: false, code: 'task.store_error', message: '任务存储读不到' }; }
  const open = tasks.filter((t) => t && typeof t.id === 'string' && isOpenTask(t))
    .map((t) => ({ t, n: norm(t.name || t.title) })).filter((x) => x.n);
  let hits = open.filter((x) => x.n === q);
  if (!hits.length) hits = open.filter((x) => x.n.includes(q) || q.includes(x.n));
  // 口语指代（「牛奶那个提醒」→ 模型传「牛奶提醒」）：去掉指代/提醒类虚词再比一次（真机交叉验证 2026-12-07）
  if (!hits.length) {
    const core = q.replace(/那个|这个|那件|这件|提醒|任务|事情?|的/gu, '');
    if (core.length >= 2) hits = open.filter((x) => x.n.includes(core));
  }
  if (hits.length !== 1) {
    return { ok: false, code: hits.length ? 'task.ambiguous' : 'task.not_found',
      message: hits.length ? '有好几件都像：' + hits.slice(0, 5).map((x) => '「' + (x.t.name || x.t.title) + '」').join('、') + '，问他是哪件' : '任务清单里没找到还没办的「' + name + '」（可能还只是没确认的草案，或者已经不在清单里了）',
      // 给模型的指示与给人看的事实分开放：e2e 实测模型会把 message 原样转给用户（「…别动，也别说已改」被说出口）
      hint: hits.length ? undefined : '如实告诉他没找到、问他指的是哪件；这一轮什么都没改，不能说已取消/已改/已标',
      candidates: hits.slice(0, 5).map((x) => x.t.name || x.t.title) };
  }
  return { ok: true, task: hits[0].t };
}

export async function completeTaskByName(actor, name, { list, change = changeTaskDisposition } = {}) {
  const m = matchOpenTask(actor, name, list);
  if (!m.ok) return m;
  const task = m.task;
  try {
    let res = await change(actor, task.id, 'complete');
    if (res?.status === 409) { await change(actor, task.id, 'restore'); res = await change(actor, task.id, 'complete'); }
    if (res?.status !== 200) return { ok: false, code: 'task.complete_failed', message: '没标成：' + (res?.body?.message || '状态不允许') };
    return { ok: true, taskId: task.id, name: task.name || task.title };
  } catch (e) {
    return { ok: false, code: 'task.complete_failed', message: '没标成：' + String((e && e.message) || e).slice(0, 120) };
  }
}

// Q2（cc 2026-12-07，按 Today：对话里就能取消 / 改时间）：和标完成同一套"按名字唯一对上才动"。改时间任务页能再改；取消是终态（taskDisposition：cancel 不可 restore），回执如实说。
export async function cancelTaskByName(actor, name, { list, change = changeTaskDisposition } = {}) {
  const m = matchOpenTask(actor, name, list);
  if (!m.ok) return m;
  const task = m.task;
  try {
    let res = await change(actor, task.id, 'cancel');
    if (res?.status === 409) { await change(actor, task.id, 'restore'); res = await change(actor, task.id, 'cancel'); }
    if (res?.status !== 200) return { ok: false, code: 'task.cancel_failed', message: '没取消成：' + (res?.body?.message || '状态不允许') };
    return { ok: true, taskId: task.id, name: task.name || task.title };
  } catch (e) {
    return { ok: false, code: 'task.cancel_failed', message: '没取消成：' + String((e && e.message) || e).slice(0, 120) };
  }
}

// 回执里给人看的时间：「12月10日 周四 10:00」（业务时区）——此前回执直接贴 ISO 串「2026-12-10T10:00:00+08:00」（e2e 交叉验证）
const WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
export function dueLabel(ms, zone = businessTimeZone()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: zone, month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', weekday: 'short' })
    .formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  const wd = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }[p.weekday];
  return p.month + '月' + p.day + '日 ' + WEEK[wd] + ' ' + p.hour + ':' + p.minute;
}

export async function rescheduleTaskByName(actor, name, dueAt, { list, reschedule = changeTaskDueAt, now = Date.now() } = {}) {
  const ms = typeof dueAt === 'number' ? dueAt : Date.parse(String(dueAt || ''));
  if (!Number.isFinite(ms)) return { ok: false, code: 'task.due_required', message: '没说改到什么时候，问他具体时间' };
  if (ms < now - 60000) return { ok: false, code: 'task.due_past', message: '这个时间已经过去了，跟他确认一下' };
  const m = matchOpenTask(actor, name, list);
  if (!m.ok) return m;
  const task = m.task;
  try {
    const res = reschedule(actor, task.id, { dueAt: ms, expectedVersion: Number(task.version) || 1 });
    if (res?.status !== 200) return { ok: false, code: 'task.reschedule_failed', message: '没改成：' + (res?.body?.message || '状态不允许') };
    return { ok: true, taskId: task.id, name: task.name || task.title, dueAt: ms, when: dueLabel(ms) };
  } catch (e) {
    return { ok: false, code: 'task.reschedule_failed', message: '没改成：' + String((e && e.message) || e).slice(0, 120) };
  }
}

// 说了「药吃了 / 报告我已经交了」→ 不等模型想起来调工具，服务端先对一遍（真机：模型三次里有一次只嘴上说「标好了」）。
// 对法：任务名去掉通用动词/虚词剩下的「核心字」（交报告→报告，吃药→药），这句话里全都出现、且只有一件对得上 → 标完成；
// 否则交给模型的 task_complete（它能结合上下文问是哪件）。可撤回：任务页「恢复」。
const GENERIC = /[交去做吃买还付缴寄取开考面见打发看订约报签填改收洗修办弄搞写回接送带跟和与给把的了个一下趟次再先要]/gu;
export function spokenDoneMatch(text, tasks) {
  const said = String(text || '');
  const hits = (Array.isArray(tasks) ? tasks : []).filter((t) => t && typeof t.id === 'string' && isOpenTask(t)).filter((t) => {
    const core = String(t.name || t.title || '').replace(/[^\u4e00-\u9fffA-Za-z0-9]/gu, '').replace(GENERIC, '');
    return core.length > 0 && [...core].every((ch) => said.includes(ch));
  });
  return hits.length === 1 ? hits[0] : null;
}
export async function autoCompleteSpoken(actor, text, { list, change = changeTaskDisposition } = {}) {
  if (!doneStatement(text)) return null;
  let tasks;
  try { tasks = (list ? list(actor) : storeForOwner(actor).tasks.list({ limit: 200 })) || []; } catch { return null; }
  const task = spokenDoneMatch(text, tasks);
  if (!task) return null;
  const r = await completeTaskByName(actor, task.name || task.title, { list: () => [task], change });
  return r.ok ? { taskId: r.taskId, name: r.name } : null;
}

// ── 2026-12-19 收敛 T2（F05-06）：对话里取消 / 改时间「日程提醒」 ─────────────────────────────────────
// 此前 task_cancel / task_reschedule 只认任务清单；用「提醒我…」建的日程提醒对不上 → 回复只能说「我这边删不了，去日程里删」，
// 「改成11点」只能再建一条、旧的还会响（意图对齐 B03/C02/E06/B01/C05 全部失分）。
// 口径与任务同：按名字在**未来的、非重复**日程里对，唯一对上才动，对不上/多条 → 不动、把候选回给模型去问。
// 写入走现有日程写入口（deleteEventFor / updateEventFor + expectedVersion 乐观锁）；删除/改期后旧到点通知由 workDelivery reconcile 照常作废。
const EVENT_LOOKBACK_MS = 10 * 60 * 1000; // 刚到点十分钟内的也算「刚才那个」
function matchUpcomingEvent(actor, name, { list, nowMs = Date.now() } = {}) {
  const q = norm(name);
  if (!q) return { ok: false, code: 'event.name_required', message: '没说是哪条提醒' };
  let events;
  try {
    const r = list ? { status: 200, body: { items: list(actor) } } : listEventsFor(actor, { limit: 200 });
    if (!r || r.status !== 200) return { ok: false, code: 'event.store_error', message: '日程读不到' };
    events = Array.isArray(r.body && r.body.items) ? r.body.items : [];
  } catch { return { ok: false, code: 'event.store_error', message: '日程读不到' }; }
  const live = events.filter((e) => e && typeof e.id === 'string' && !e.deletedAt)
    .filter((e) => { const t = Date.parse(e.start); return Number.isFinite(t) && (e.repeat || t >= nowMs - EVENT_LOOKBACK_MS); })
    .map((e) => ({ e, n: norm(e.title) })).filter((x) => x.n);
  let hits = live.filter((x) => x.n === q);
  if (!hits.length) hits = live.filter((x) => x.n.includes(q) || q.includes(x.n));
  if (!hits.length) {
    const core = q.replace(/那个|这个|那条|这条|那件|这件|提醒|日程|任务|事情?|的/gu, '');
    if (core.length >= 2) hits = live.filter((x) => x.n.includes(core) || core.includes(x.n));
  }
  if (hits.length !== 1) {
    return { ok: false, code: hits.length ? 'event.ambiguous' : 'event.not_found',
      message: hits.length ? '日程里有好几条都像：' + hits.slice(0, 5).map((x) => '「' + x.e.title + '」' + dueLabel(Date.parse(x.e.start))).join('、') + '，问他是哪条' : '日程里也没找到还没到点的「' + name + '」',
      hint: hits.length ? undefined : '如实告诉他没找到、问他指的是哪条；这一轮什么都没改，不能说已取消/已改',
      candidates: hits.slice(0, 5).map((x) => x.e.title) };
  }
  const event = hits[0].e;
  if (event.repeat) return { ok: false, code: 'event.repeating', message: '「' + event.title + '」是重复日程，整串取消/改时间要他确认是改全部还是只改某一次', hint: '先问他是改全部还是某一次；这一轮什么都没改' };
  return { ok: true, event };
}

export function cancelEventByName(actor, name, { list, remove = deleteEventFor, nowMs = Date.now() } = {}) {
  const m = matchUpcomingEvent(actor, name, { list, nowMs });
  if (!m.ok) return m;
  const ev = m.event;
  try {
    const res = remove(actor, ev.id, { expectedVersion: Number(ev.version) || 1 });
    if (!res || res.status !== 200) return { ok: false, code: 'event.cancel_failed', message: '没删成：' + ((res && res.body && res.body.message) || '状态不允许') };
    return { ok: true, kind: 'event', eventId: ev.id, name: ev.title, when: dueLabel(Date.parse(ev.start)) };
  } catch (e) {
    return { ok: false, code: 'event.cancel_failed', message: '没删成：' + String((e && e.message) || e).slice(0, 120) };
  }
}

export function rescheduleEventByName(actor, name, dueAt, { list, update = updateEventFor, nowMs = Date.now() } = {}) {
  const ms = typeof dueAt === 'number' ? dueAt : Date.parse(String(dueAt || ''));
  if (!Number.isFinite(ms)) return { ok: false, code: 'event.start_required', message: '没说改到什么时候，问他具体时间' };
  if (ms < nowMs - 60000) return { ok: false, code: 'event.start_past', message: '这个时间已经过去了，跟他确认一下' };
  const m = matchUpcomingEvent(actor, name, { list, nowMs });
  if (!m.ok) return m;
  const ev = m.event;
  const startMs = Date.parse(ev.start);
  const endMs = ev.end ? Date.parse(ev.end) : null;
  const patch = { start: new Date(ms).toISOString(), expectedVersion: Number(ev.version) || 1 };
  // 全天日程补了钟点（「明天提醒我交电费」→「8点吧」）：改成该时刻的定时日程（提醒设置不变），不另建一条。
  if (ev.allDay) { patch.allDay = false; if (ev.end) patch.end = null; }
  else if (Number.isFinite(endMs) && Number.isFinite(startMs) && endMs > startMs) patch.end = new Date(ms + (endMs - startMs)).toISOString();
  try {
    const res = update(actor, ev.id, patch);
    if (!res || res.status !== 200) return { ok: false, code: 'event.reschedule_failed', message: '没改成：' + ((res && res.body && res.body.message) || '状态不允许') };
    return { ok: true, kind: 'event', eventId: ev.id, name: ev.title, dueAt: ms, when: dueLabel(ms) };
  } catch (e) {
    return { ok: false, code: 'event.reschedule_failed', message: '没改成：' + String((e && e.message) || e).slice(0, 120) };
  }
}

// 聊天工具 task_cancel / task_reschedule 的统一入口：先按任务清单对；任务里一件都没有（not_found）再到日程提醒里对。
// 任务里有好几件像（ambiguous）时不去日程找——先让他说清楚是哪件。两边都没找到 → 一条合并的「没找到」。
function mergeNotFound(taskRes, eventRes, name) {
  if (eventRes.code !== 'event.not_found') return eventRes;
  return { ok: false, code: 'task.not_found', message: '任务清单和日程提醒里都没找到还没办的「' + name + '」',
    hint: '如实告诉他没找到、问他指的是哪件；这一轮什么都没改，不能说已取消/已改', candidates: [] };
}
export async function cancelByName(actor, name, opts = {}) {
  const t = await cancelTaskByName(actor, name, opts.task || {});
  if (t.ok || t.code !== 'task.not_found') return t;
  return mergeNotFound(t, cancelEventByName(actor, name, opts.event || {}), name);
}
export async function rescheduleByName(actor, name, dueAt, opts = {}) {
  const t = await rescheduleTaskByName(actor, name, dueAt, opts.task || {});
  if (t.ok || t.code !== 'task.not_found') return t;
  return mergeNotFound(t, rescheduleEventByName(actor, name, dueAt, opts.event || {}), name);
}

// ── 2026-12-19 收敛 T5：说「到点会提醒你」之前，系统里到底有没有会到点的东西 ─────────────────────
// 只读计数：未删除的未来日程（或重复日程）、启用中的例程、未完成且到期在未来的任务。读失败返回 null（不下结论）。
export function pendingReminderSources(actor, { nowMs = Date.now() } = {}) {
  try {
    const ev = listEventsFor(actor, { limit: 200 });
    if (!ev || ev.status !== 200) return null;
    const events = (ev.body.items || []).filter((e) => e && !e.deletedAt && (e.repeat || Date.parse(e.start) >= nowMs - EVENT_LOOKBACK_MS)).length;
    const rt = listRoutines(actor);
    if (!rt || rt.status !== 200) return null;
    const routines = (rt.body.items || []).filter((r) => r && r.enabled === true).length;
    let dueTasks = 0;
    try {
      dueTasks = (storeForOwner(actor).tasks.list({ limit: 200 }) || [])
        .filter((t) => t && isOpenTask(t) && Number.isFinite(Number(t.dueAt)) && Number(t.dueAt) >= nowMs).length;
    } catch { return null; }
    return { events, routines, dueTasks, total: events + routines + dueTasks };
  } catch { return null; }
}
