// B1 · 经典版只读视图（L4 应用服务，只读、无写库、无模型、无推送）
// 四个新读口的「读编排 + 纯 builder」：
//   GET /api/tomorrow/views/today  → readTodayView / buildTodayView
//   GET /api/tomorrow/views/tasks  → readTaskListView / buildTaskListView
//   GET /api/tomorrow/views/memory → readMemoryView / buildMemoryView
//   GET /api/tomorrow/views/inbox  → readInboxView / buildInboxView
//
// 规则来源（逐条对齐真实仓库口径，不另造一套）：
//   · today 的合并/排序：public/tomorrow-v4.js#todaySched（R10.3）——events(当天) + 当天触发的 routines
//     + 当天到期的 tasks，按 sortMs 升序、同刻 event<routine<task；已逾期待办不进 timeline 只计 counts.overdue；
//     日程/任务来源分别是 scheduleEvents.rangeFor、routines/service.listRoutines、application/tasks.listTasks；
//     简报复用 briefLive.readTodayBriefSnapshot（与 /api/tomorrow/brief 同源）。
//   · tasks 的分组/排序：public/js/tomorrow-tasks.js#renderTasks（R10.3）——phase → 五组、组内 dueAt 升序
//     （无 dueAt 最后、稳定）、例程按 nextRunAt 升序（其次 schedule.at、title）；只排除 disp.key==='muted'
//     （不按 taskType 过滤，保留 listTasks 全部字段）。
//   · memory：memoryTopicsFor（主题/目标/反查）+ ownerMemory().list(scope=global)（与 /api/tomorrow/memory
//     同一读函数，按该路由默认可见集隐藏 meta_test/system_outcome/agent_accomplishment 并去掉 taboo）
//     + listMemoryFiles（文件）+ listVoiceNotes（语音笔记）。
//   · inbox：collectDueDeliveries + notificationsForActor（与 /api/tomorrow/notifications 同一来源/顺序）。
// 错误统一用 errorEnvelope 的 {object:'error', code, message}；返回 {status, body}，路由负责鉴权与响应头。
import { createHash } from 'node:crypto';
import { errorBody } from '../errorEnvelope.js';
import { businessDayKey } from '../businessDay.js';
import { validDateString } from '../routines/schedule.js';
import { LIVE_BRIEF_TIMEZONE, readTodayBriefSnapshot } from './briefLive.js';
import { listTasks } from './tasks.js';
import { listRoutines } from '../routines/service.js';
import { rangeFor } from './scheduleEvents.js';
import { memoryTopicsFor } from './memoryTopics.js';
import { ownerMemory } from './memory.js';
import { listMemoryFiles } from './memoryFiles.js';
import { listVoiceNotes } from './voiceNotes.js';
import { collectDueDeliveries, notificationsForActor } from './workDelivery.js';

export const UI_VIEW_SCHEMA_VERSION = 1;
export const UI_VIEW_TIMEZONE = LIVE_BRIEF_TIMEZONE; // Asia/Shanghai（与 brief/todaySched 同口径）

const DAY_MS = 86400e3;
const SHANGHAI_MIDNIGHT_OFFSET_MS = 8 * 3600e3;

function msOf(value) {
  if (value == null || value === '') return null;
  const n = typeof value === 'number' ? value : (/^-?\d+$/.test(String(value)) ? Number(value) : Date.parse(String(value)));
  return Number.isFinite(n) ? n : null;
}

function isoOf(ms) {
  const n = Number.isFinite(Number(ms)) ? Number(ms) : Date.now();
  return new Date(n).toISOString();
}

// 任务处置短标来源（与前端 taskDispOf 同口径：优先已投影 disp.key，其次 disposition）。
function dispKeyOf(task) {
  const d = task && task.disp;
  if (d && typeof d === 'object' && typeof d.key === 'string' && d.key) return d.key;
  if (typeof d === 'string' && d) return d;
  return task && typeof task.disposition === 'string' && task.disposition ? task.disposition : 'pending';
}

// 业务日（Asia/Shanghai）的起止与本地日号/星期；纯函数，固定 +08:00（该时区无夏令时）。
export function dayBoundsOf(businessDate) {
  const startMs = Date.parse(String(businessDate) + 'T00:00:00+08:00');
  return { startMs, endMs: startMs + DAY_MS };
}

function shanghaiDayParts(startMs) {
  const noonUtc = new Date(startMs + 12 * 3600e3);
  return { weekday: noonUtc.getUTCDay(), dayNum: noonUtc.getUTCDate() };
}

function clockOf(ms, timeZone = UI_VIEW_TIMEZONE) {
  const n = msOf(ms);
  if (n == null) return '--:--'; // 对齐 todaySched#schedClock 的无效时间兜底
  try {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).format(n);
  } catch {
    return '--:--';
  }
}

// 当天触发的例程（对齐 todaySched：daily 每天 / weekly 看星期 / monthly 看日号 / once 看日期；enabled=false 跳过）。
export function routineOccurrenceOn(routine, businessDate) {
  if (!routine || typeof routine !== 'object' || routine.enabled === false) return null;
  const schedule = routine.schedule && typeof routine.schedule === 'object' ? routine.schedule : null;
  if (!schedule) return null;
  const at = /^(\d{1,2}):(\d{2})$/.exec(String(schedule.at || ''));
  if (!at) return null;
  const hour = Number(at[1]);
  const minute = Number(at[2]);
  if (!(hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59)) return null;
  const bounds = dayBoundsOf(businessDate);
  const { weekday, dayNum } = shanghaiDayParts(bounds.startMs);
  let occurs = false;
  if (schedule.type === 'daily') occurs = true;
  else if (schedule.type === 'weekly') occurs = Array.isArray(schedule.days) && schedule.days.map(Number).includes(weekday);
  else if (schedule.type === 'monthly') occurs = Number(schedule.day) === dayNum;
  else if (schedule.type === 'once') occurs = String(schedule.date || '') === businessDate;
  if (!occurs) return null;
  return {
    time: at[1] + ':' + at[2],
    sortMs: bounds.startMs + hour * 3600e3 + minute * 60e3,
  };
}

const KIND_ORDER = Object.freeze({ event: 0, routine: 1, task: 2 });

// 纯函数：经典版「今天的安排」合并规则（events + 当天例程 + 当天到期任务；已逾期待办只计数）。
export function buildTodayTimeline({ businessDate, events = [], routines = [], tasks = [] } = {}) {
  const bounds = dayBoundsOf(businessDate);
  const rows = [];
  const counts = { events: 0, routines: 0, tasks: 0, overdue: 0 };

  for (const event of Array.isArray(events) ? events : []) {
    if (!event || (event.dayKey && event.dayKey !== businessDate)) continue;
    const startMs = msOf(event.start);
    rows.push({
      id: String(event.id || event.eventId || ''),
      kind: 'event',
      label: '日程',
      time: event.allDay ? '全天' : clockOf(startMs),
      title: event.title || '日程',
      location: event.location || '',
      sortMs: startMs != null ? startMs : bounds.startMs,
    });
    counts.events += 1;
  }

  for (const routine of Array.isArray(routines) ? routines : []) {
    const hit = routineOccurrenceOn(routine, businessDate);
    if (!hit) continue;
    rows.push({
      id: String(routine.id || ''),
      kind: 'routine',
      label: '例程',
      time: hit.time,
      title: routine.title || '例程',
      location: '',
      sortMs: hit.sortMs,
    });
    counts.routines += 1;
  }

  for (const task of Array.isArray(tasks) ? tasks : []) {
    if (!task || task.dueAt === null || task.dueAt === undefined) continue;
    const disp = dispKeyOf(task);
    if (disp === 'done' || disp === 'muted') continue;
    const dueMs = msOf(task.dueAt);
    if (dueMs == null) continue;
    if (dueMs >= bounds.startMs && dueMs < bounds.endMs) {
      rows.push({
        id: String(task.id || ''),
        kind: 'task',
        label: '待办',
        time: (task.duePrecision === 'day' || task.allDay === true) ? '全天' : clockOf(dueMs),
        title: task.title || task.name || '待办',
        location: '',
        sortMs: dueMs,
      });
      counts.tasks += 1;
    } else if (dueMs < bounds.startMs && task.salience && (task.salience.phase === 'overdue' || task.salience.phase === 'due')) {
      counts.overdue += 1;
    }
  }

  rows.sort((a, b) => (a.sortMs - b.sortMs) || ((KIND_ORDER[a.kind] ?? 9) - (KIND_ORDER[b.kind] ?? 9)));
  return { rows, counts };
}

const TODAY_SOURCE_KEYS = Object.freeze(['events', 'routines', 'tasks']);

// 只保留已知来源键、去重并按固定顺序输出（events → routines → tasks），避免把任意输入透传进响应。
function normalizeTodayMissing(partial) {
  const raw = Array.isArray(partial) ? partial : (partial && Array.isArray(partial.missing) ? partial.missing : []);
  const seen = new Set(raw.map((key) => String(key)));
  return TODAY_SOURCE_KEYS.filter((key) => seen.has(key));
}

// 纯函数：today-view 响应体（brief 投影 + timeline + counts + firstCard + dataVersion）。
// partial 为可选 additive 字段：某个来源读失败/形状不对时传 { missing: ['events'|'routines'|'tasks'] }；
// 全部成功时不带 partial，既有成功响应的形状与 dataVersion 口径不变。
export function buildTodayView({ businessDate, timeZone = UI_VIEW_TIMEZONE, brief = null, events = [], routines = [], tasks = [], nowMs = Date.now(), partial = null } = {}) {
  const day = validDateString(String(businessDate || '')) ? String(businessDate) : businessDayKey(nowMs, timeZone);
  const { rows, counts } = buildTodayTimeline({ businessDate: day, events, routines, tasks });
  const briefCounts = brief && brief.counts && typeof brief.counts === 'object'
    ? brief.counts
    : { cards: 0, firstCard: null, pendingTasks: 0 };
  const briefOut = {
    counts: briefCounts,
    liveText: typeof brief?.liveText === 'string' ? brief.liveText : '',
    morning: typeof brief?.morning === 'string' ? brief.morning : '',
    evening: typeof brief?.evening === 'string' ? brief.evening : '',
  };
  const firstCard = briefCounts.firstCard ?? null;
  const missing = normalizeTodayMissing(partial);
  const fingerprint = [
    UI_VIEW_SCHEMA_VERSION, day, timeZone,
    typeof brief?.dataVersion === 'string' ? brief.dataVersion : '',
    briefOut.counts, briefOut.liveText, briefOut.morning, briefOut.evening,
    rows.map((row) => [row.id, row.kind, row.label, row.time, row.title, row.location, row.sortMs]),
    counts,
    missing,
  ];
  const dataVersion = 'sha256:' + createHash('sha256').update(JSON.stringify(fingerprint)).digest('hex');
  return {
    object: 'today-view',
    schemaVersion: UI_VIEW_SCHEMA_VERSION,
    businessDate: day,
    timeZone,
    generatedAt: isoOf(nowMs),
    dataVersion,
    brief: briefOut,
    timeline: rows,
    counts,
    firstCard,
    ...(missing.length ? { partial: { missing } } : {}),
  };
}

// 读 today-view：复用 brief/events/range/routines/tasks 读逻辑；date 可选（默认当前业务日）。
export async function readTodayView(actor, { date = null, stateHeader = null, nowMs = Date.now(), timeZone = UI_VIEW_TIMEZONE } = {}) {
  const ms = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  const currentDay = businessDayKey(ms, timeZone);
  const rawDate = typeof date === 'string' ? date.trim() : '';
  let businessDate = currentDay;
  if (rawDate) {
    if (!validDateString(rawDate)) {
      return { status: 400, body: errorBody('demo.invalid_input', 'date 必须是有效日期 YYYY-MM-DD') };
    }
    businessDate = rawDate;
  }
  // 当天用真实 now（brief 保持实时同源）；其它业务日取该日中午作参考时刻，只用于该日的只读投影。
  const referenceMs = businessDate === currentDay ? ms : dayBoundsOf(businessDate).startMs + 12 * 3600e3;

  let briefResult;
  try {
    briefResult = await readTodayBriefSnapshot(actor, stateHeader, { timeZone, nowMs: referenceMs });
  } catch {
    return { status: 503, body: errorBody('demo.storage_error', '今日简报暂时无法读取，请重试') };
  }
  if (!briefResult || briefResult.status !== 200 || !briefResult.body) {
    const b = (briefResult && briefResult.body) || {};
    return {
      status: (briefResult && briefResult.status) || 503,
      body: errorBody(b.code || 'brief.unavailable', b.message || '今日简报暂时无法读取，请重试'),
    };
  }

  // P1-5：events/routines 读失败（抛错、非 200、形状不符）不得静默当空——记进 partial.missing，
  // 成功响应仍为 200，前端据此显示「部分安排暂时没取到 + 重试」而不是错误的「今天没有安排」。
  // tasks 同口径：brief 已独立读过一次 tasks；这里失败只标记缺失，让其它已读到的来源照常展示。
  const missing = [];
  let events = [];
  try {
    const r = rangeFor(actor, { from: businessDate, to: businessDate });
    if (r && r.status === 200 && r.body && Array.isArray(r.body.events)) events = r.body.events;
    else missing.push('events');
  } catch { missing.push('events'); }

  let routines = [];
  try {
    const r = listRoutines(actor);
    if (r && r.status === 200 && r.body && Array.isArray(r.body.items)) routines = r.body.items;
    else missing.push('routines');
  } catch { missing.push('routines'); }

  let tasks = [];
  try {
    const listed = listTasks(actor, -1);
    if (Array.isArray(listed)) tasks = listed;
    else missing.push('tasks');
  } catch { missing.push('tasks'); }

  return {
    status: 200,
    body: buildTodayView({
      businessDate, timeZone, brief: briefResult.body, events, routines, tasks, nowMs: ms,
      partial: missing.length ? { missing } : null,
    }),
  };
}

// ── views/tasks（经典版 R10.3 分组）──────────────────────────────────────────────
export const TASK_VIEW_SECTIONS = Object.freeze([
  Object.freeze({ id: 'overdue', title: '已逾期 · 还能补', collapsed: false }),
  Object.freeze({ id: 'today', title: '今天', collapsed: false }),
  Object.freeze({ id: 'upcoming', title: '接下来', collapsed: false }),
  Object.freeze({ id: 'ask', title: '问一句', collapsed: false }),
  Object.freeze({ id: 'expired', title: '已过期 / 较早', collapsed: true }),
]);

// 与 public/js/tomorrow-tasks.js#TASK_GROUP_OF 同映射（id 用语义名 upcoming/ask/expired）。
const SECTION_OF_PHASE = Object.freeze({
  due: 'overdue', overdue: 'overdue',
  today: 'today',
  upcoming: 'upcoming', open: 'upcoming', routine: 'upcoming', snoozed: 'upcoming',
  confirm: 'ask',
  review: 'expired', dormant: 'expired',
});

export function taskSectionOf(task) {
  const phase = task && task.salience && typeof task.salience.phase === 'string' ? task.salience.phase : '';
  return SECTION_OF_PHASE[phase] || 'expired';
}

function dueOrderOf(task) {
  const ms = msOf(task && task.dueAt);
  return ms == null ? Infinity : ms;
}

function sortRoutines(items) {
  return (Array.isArray(items) ? items : []).map((routine, index) => ({ routine, index })).sort((a, b) => {
    const am = msOf(a.routine && a.routine.nextRunAt);
    const bm = msOf(b.routine && b.routine.nextRunAt);
    const av = am == null ? Infinity : am;
    const bv = bm == null ? Infinity : bm;
    if (av !== bv) return av - bv;
    const aa = String((a.routine && a.routine.schedule && a.routine.schedule.at) || '');
    const ba = String((b.routine && b.routine.schedule && b.routine.schedule.at) || '');
    if (aa !== ba) return aa < ba ? -1 : 1;
    const at = String((a.routine && a.routine.title) || '');
    const bt = String((b.routine && b.routine.title) || '');
    const byTitle = at.localeCompare(bt, 'zh-CN');
    if (byTitle !== 0) return byTitle;
    return a.index - b.index;
  }).map((entry) => entry.routine);
}

// 纯函数：task-list-view 响应体（五组；组内 dueAt 升序、无 dueAt 最后、稳定；例程按 nextRunAt 升序）。
// 与经典版 renderTasks 同口径：只按 disp.key==='muted' 排除，不按 taskType 过滤，保留 listTasks 全部字段。
export function buildTaskListView({ tasks = [], routines = [] } = {}) {
  const visible = (Array.isArray(tasks) ? tasks : []).filter((task) => task && dispKeyOf(task) !== 'muted');
  const buckets = new Map(TASK_VIEW_SECTIONS.map((section) => [section.id, []]));
  visible.forEach((task, index) => {
    const id = taskSectionOf(task);
    const bucket = buckets.get(id) || buckets.get('expired');
    bucket.push({ task, index });
  });

  const sections = [];
  for (const def of TASK_VIEW_SECTIONS) {
    const bucket = buckets.get(def.id) || [];
    if (!bucket.length) continue;
    const items = bucket.slice().sort((a, b) => {
      const am = dueOrderOf(a.task);
      const bm = dueOrderOf(b.task);
      if (am !== bm) return am - bm;
      return a.index - b.index;
    }).map((entry) => entry.task);
    sections.push({ id: def.id, title: def.title, collapsed: def.collapsed, items });
  }

  const counts = { overdue: 0, today: 0, upcoming: 0, ask: 0, expired: 0, total: visible.length, routines: 0 };
  for (const section of sections) counts[section.id] = section.items.length;
  const orderedRoutines = sortRoutines(routines);
  counts.routines = orderedRoutines.length;

  return {
    object: 'task-list-view',
    schemaVersion: UI_VIEW_SCHEMA_VERSION,
    sections,
    routines: { items: orderedRoutines },
    counts,
  };
}

// 读 task-list-view：listTasks + listRoutines + task-states(muted)；routines 读失败降级为空、不拖垮任务列表。
export function readTaskListView(actor) {
  let tasks;
  try {
    tasks = listTasks(actor, -1);
  } catch {
    return { status: 503, body: errorBody('demo.storage_error', '任务暂时无法读取，请重试') };
  }
  if (!Array.isArray(tasks)) tasks = [];
  let routines = [];
  try {
    const r = listRoutines(actor);
    if (r && r.status === 200 && r.body && Array.isArray(r.body.items)) routines = r.body.items;
  } catch { routines = []; }
  return { status: 200, body: buildTaskListView({ tasks, routines }) };
}

// ── views/memory ───────────────────────────────────────────────────────────────
// 与 /api/tomorrow/memory 默认列表同口径：隐藏 meta_test/system_outcome 与 agent_accomplishment；记忆页事实列表不含 taboo。
export function visibleMemoryFacts(items) {
  return (Array.isArray(items) ? items : []).filter((fact) => {
    if (!fact || typeof fact !== 'object') return false;
    const kind = fact.factKind;
    if (kind === 'meta_test' || kind === 'system_outcome') return false;
    if (fact.provenance === 'agent_accomplishment') return false;
    if ((fact.type || 'fact') === 'taboo') return false;
    return true;
  });
}

function normalizeTopics(topics) {
  const t = topics && typeof topics === 'object' ? topics : {};
  return {
    groups: Array.isArray(t.groups) ? t.groups : [],
    goals: Array.isArray(t.goals) ? t.goals : [],
    byFact: t.byFact && typeof t.byFact === 'object' && !Array.isArray(t.byFact) ? t.byFact : {},
  };
}

// 纯函数：memory-view 响应体。files/voiceNotes 只在读成功时传数组（undefined = 读取失败，省略该键）。
export function buildMemoryView({ topics = null, facts = [], files = undefined, voiceNotes = undefined } = {}) {
  const normalizedTopics = normalizeTopics(topics);
  const visibleFacts = visibleMemoryFacts(facts);
  const body = {
    object: 'memory-view',
    schemaVersion: UI_VIEW_SCHEMA_VERSION,
    topics: normalizedTopics,
    facts: visibleFacts,
    ...(Array.isArray(files) ? { files } : {}),
    ...(Array.isArray(voiceNotes) ? { voiceNotes } : {}),
    counts: {
      facts: visibleFacts.length,
      topics: normalizedTopics.groups.length,
      goals: normalizedTopics.goals.length,
    },
  };
  return body;
}

// 读 memory-view：memoryTopicsFor + ownerMemory.list(scope=global) + 文件 + 语音笔记。
export function readMemoryView(actor, { env = process.env } = {}) {
  let listed;
  try {
    listed = ownerMemory(actor).list({ scope: 'global' });
  } catch {
    return { status: 503, body: errorBody('demo.storage_error', '记忆暂时无法读取，请重试') };
  }
  if (!listed || listed.ok !== true || !Array.isArray(listed.items)) {
    return { status: 503, body: errorBody('demo.storage_error', '记忆暂时无法读取，请重试') };
  }
  let topics = { groups: [], goals: [], byFact: {} };
  try { topics = memoryTopicsFor(actor); } catch { /* 主题读取失败按空处理，事实仍展示 */ }

  let files;
  try {
    const r = listMemoryFiles(actor, { env });
    if (r && r.ok === true && Array.isArray(r.items)) files = r.items;
  } catch { files = undefined; }
  let voiceNotes;
  try {
    const r = listVoiceNotes({ actor, env });
    if (r && r.ok === true && Array.isArray(r.items)) voiceNotes = r.items;
  } catch { voiceNotes = undefined; }

  return { status: 200, body: buildMemoryView({ topics, facts: listed.items, files, voiceNotes }) };
}

// ── views/inbox ────────────────────────────────────────────────────────────────
// 通知跳转目标（task-126 P1-4）：输出足够定位且安全的深链字段，不再裁掉 refId/occurrenceStart。
//   · 日程提醒：?tab=mine&date=YYYY-MM-DD&eventId=… —— 日期按 occurrenceStart（真实发生日）换算，跨午夜提前提醒不跑偏；
//     没有 occurrenceStart 的旧记录回退 fireAt；两者都不可解析时不带 date（仍去我的页）。
//   · 任务到期：?tab=tasks&taskId=…（classic openTaskLink 直接打开该任务详情）；
//   · 例程：?tab=tasks&routineId=…（classic 任务页展开并定位到该例程）。
// 安全口径：只输出本人通知自己的标识与白名单定位字段；不带 owner / sourceObject / 任意 meta 其余键。
const INBOX_META_STRING_KEYS = Object.freeze(['eventId', 'occurrenceStart', 'start', 'routineId', 'actionType', 'targetId', 'scheduleText', 'taskId']);
const INBOX_META_NUMBER_KEYS = Object.freeze(['minutesBefore', 'dueAt']);

function safeInboxMeta(item) {
  const raw = item && item.meta && typeof item.meta === 'object' && !Array.isArray(item.meta) ? item.meta : null;
  const out = {};
  if (!raw) return out;
  for (const key of INBOX_META_STRING_KEYS) {
    if (typeof raw[key] === 'string' && raw[key]) out[key] = raw[key].slice(0, key === 'scheduleText' ? 120 : 200);
  }
  for (const key of INBOX_META_NUMBER_KEYS) {
    if (typeof raw[key] === 'number' && Number.isFinite(raw[key])) out[key] = raw[key];
  }
  return out;
}

export function inboxOccurrenceStart(item) {
  const raw = item && typeof item === 'object' ? item : {};
  const meta = raw.meta && typeof raw.meta === 'object' && !Array.isArray(raw.meta) ? raw.meta : {};
  const candidates = [meta.occurrenceStart, meta.start, raw.occurrenceStart, raw.startAt];
  for (const value of candidates) {
    if (typeof value === 'string' && value && Number.isFinite(Date.parse(value))) return value;
  }
  return null;
}

export function inboxActionRoute(item) {
  const raw = item && typeof item === 'object' ? item : {};
  const kind = raw.kind;
  const refId = typeof raw.refId === 'string' ? raw.refId.trim() : '';
  if (kind === 'task_due') {
    return refId ? '/tomorrow.html?tab=tasks&taskId=' + encodeURIComponent(refId) : '/tomorrow.html?tab=tasks';
  }
  if (kind === 'routine') {
    return refId ? '/tomorrow.html?tab=tasks&routineId=' + encodeURIComponent(refId) : '/tomorrow.html?tab=tasks';
  }
  // 日程提醒（以及未知旧 kind 的兜底）：按发生时刻换算业务日（Asia/Shanghai），不是 fireAt 的 UTC 日。
  const occurrence = inboxOccurrenceStart(raw);
  const startForDay = occurrence || (typeof raw.fireAt === 'string' && Number.isFinite(Date.parse(raw.fireAt)) ? raw.fireAt : null);
  const dayKey = startForDay ? businessDayKey(Date.parse(startForDay), UI_VIEW_TIMEZONE) : '';
  const params = ['tab=mine'];
  if (dayKey) params.push('date=' + encodeURIComponent(dayKey));
  if (refId) params.push('eventId=' + encodeURIComponent(refId));
  return '/tomorrow.html?' + params.join('&');
}

export function mapInboxItem(item) {
  const raw = item && typeof item === 'object' ? item : {};
  const seenAt = raw.seenAt ?? null;
  const meta = safeInboxMeta(raw);
  const occurrenceStart = inboxOccurrenceStart(raw) || (typeof meta.occurrenceStart === 'string' ? meta.occurrenceStart : null);
  return {
    id: String(raw.id || ''),
    kind: String(raw.kind || 'reminder'),
    refId: String(raw.refId || ''),
    title: String(raw.title || ''),
    text: String(raw.text || ''),
    fireAt: raw.fireAt ?? null,
    occurrenceStart,
    meta,
    seenAt,
    unread: !seenAt,
    actionRoute: inboxActionRoute(raw),
    // 二总融合 M4：主控补的一句只在 SAY 时带出（PASS/FALLBACK/没有 voice → 不加键，旧响应键集不变）
    ...(raw.voice && raw.voice.decision === 'SAY' && typeof raw.voice.say === 'string' && raw.voice.say.trim() ? { voice: { decision: 'SAY', say: raw.voice.say.trim().slice(0, 80) } } : {}),
  };
}

// 纯函数：inbox-view 响应体（items 映射 + total/unread/serverNow）。
export function buildInboxView({ items = [], total = null, unread = null, nowMs = Date.now() } = {}) {
  const mapped = (Array.isArray(items) ? items : []).map(mapInboxItem);
  const totalCount = total === null || total === undefined ? mapped.length : Number(total);
  const unreadCount = unread === null || unread === undefined ? mapped.filter((item) => item.unread).length : Number(unread);
  return {
    object: 'inbox-view',
    schemaVersion: UI_VIEW_SCHEMA_VERSION,
    items: mapped,
    total: Number.isFinite(totalCount) ? totalCount : mapped.length,
    unread: Number.isFinite(unreadCount) ? unreadCount : mapped.filter((item) => item.unread).length,
    serverNow: isoOf(nowMs),
  };
}

// 读 inbox-view：与 /api/tomorrow/notifications 同一来源——先惰性补收，再列当前账号通知。
// 错误口径（task-117）：通知文件不存在 = 合法空（200 空列表）；文件存在但损坏/读失败/版本不支持 = 503
// demo.storage_error 错误信封，绝不伪装成 200 空（否则铃铛会把「读不了」显示成「没有到点提醒」）。
export function readInboxView(actor, { nowMs = Date.now(), limit = 50, since = null } = {}) {
  const ms = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  const limitRaw = limit === null || limit === undefined || limit === '' ? 50 : Number(limit);
  const lim = Number.isFinite(limitRaw) ? Math.max(1, Math.min(200, Math.floor(limitRaw))) : 50;
  let sinceMs = null;
  if (since !== null && since !== undefined && since !== '') {
    if (typeof since === 'number' && Number.isFinite(since)) sinceMs = since;
    else {
      const parsed = Date.parse(String(since));
      if (Number.isFinite(parsed)) sinceMs = parsed;
    }
  }
  // 惰性补收失败不阻断读取；若属存储损坏/读失败，下面的严格读取仍会抛错并统一走 503。
  // 补收失败但读取成功 → 200 里额外带 degraded:true（仅安全布尔，不带内部错误），前端须提示「同步不完整/可能不是最新」并可重试。
  let collectFailed = false;
  try {
    const collected = collectDueDeliveries(actor, { nowMs: ms });
    if (collected && collected.ok === false) collectFailed = true;
  } catch { collectFailed = true; }
  let listed;
  try {
    listed = notificationsForActor(actor, { sinceMs, limit: lim, nowMs: ms });
  } catch {
    return { status: 503, body: errorBody('demo.storage_error', '通知暂时无法读取，请重试') };
  }
  const body = buildInboxView({
    items: Array.isArray(listed?.items) ? listed.items : [],
    total: listed?.total,
    unread: listed?.unread,
    nowMs: ms,
  });
  if (collectFailed) body.degraded = true;
  return { status: 200, body };
}

export default {
  readTodayView, buildTodayView, buildTodayTimeline, routineOccurrenceOn, dayBoundsOf,
  readTaskListView, buildTaskListView, taskSectionOf, TASK_VIEW_SECTIONS,
  readMemoryView, buildMemoryView, visibleMemoryFacts,
  readInboxView, buildInboxView, mapInboxItem, inboxActionRoute,
};
