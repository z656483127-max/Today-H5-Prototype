// 执行回执 → 给模型看的「权威状态」（任务卡 20261217-03，L3）。
//
// 问题：规则链路（确定性执行）建好提醒后，下一轮模型只看到上一条自然语言「已设提醒：…」，
// 看不到任何工具调用记录，于是按「没调用工具就不能说做了」把它当成编的，道歉改口说「没能真的建上」；
// 反过来也会在提醒时间已过后说「到点我会提醒你」「已经响了」。
// 修法：助手消息落库时带的 receipts（application/chat.js 收集，回执 = 已落库）是执行真相；
// 组装下一轮历史时，在这些消息的模型副本后面补一行系统执行记录。日程/提醒再按真实存储核对现状：
// 还在 / 已删除 / 查不到 / 这次没读到；提醒时间到没到、站内提醒有没有生成，手机推送送没送达这里看不到就明说看不到。
// 只进发给模型的副本，不改落库消息，也不改前端显示。
import { storeBackend } from '../../store/index.js';
import { scheduleEventState, listScheduleEvents } from '../calendar/eventStore.js';
import { listNotifications } from '../workDeliveryStore.js';
import { localTimeText } from '../businessDay.js';

export const RECEIPT_NOTE_HEAD = '〔系统执行记录（只给你看，不是他说的）：';
const LIVE_LOOKUPS_MAX = 8;

function timeText(ms) {
  const base = localTimeText(ms);
  if (!base) return '';
  const sec = new Date(ms).getUTCSeconds();
  return sec ? base + ':' + String(sec).padStart(2, '0') : base;
}

const quote = (title, fallback) => '「' + (String(title || '').replace(/\s+/g, ' ').trim().slice(0, 40) || fallback) + '」';

function defaultDeps(env) {
  return {
    readEvent: (actor, id) => (storeBackend === 'sqlite' ? scheduleEventState(actor, id) : null),
    readNotifications: (actor) => listNotifications(actor, { limit: 200, env }).items,
  };
}

/** 本条回执里按 eventId 归并的日程/提醒（保持出现顺序）。 */
function eventGroups(receipts) {
  const groups = new Map();
  for (const r of receipts) {
    if (!r || (r.kind !== 'event' && r.kind !== 'reminder') || !r.eventId) continue;
    const g = groups.get(r.eventId) || { eventId: r.eventId, title: '', reminder: false, fireAts: [] };
    if (!g.title && r.title) g.title = r.title;
    if (r.kind === 'reminder') {
      g.reminder = true;
      if (r.fireAt && Number.isFinite(Date.parse(r.fireAt))) g.fireAts.push(r.fireAt);
    }
    groups.set(r.eventId, g);
  }
  return [...groups.values()];
}

function liveFireTimes(event) {
  const startMs = Date.parse(event && event.start);
  if (!Number.isFinite(startMs) || !Array.isArray(event.reminders)) return [];
  return event.reminders.map((m) => startMs - m * 60000).sort((a, b) => a - b);
}

function eventLine(g, { actor, live, nowMs, deps, notifications }) {
  const what = g.reminder ? '提醒' : '日程';
  const name = quote(g.title, what);
  if (!live) return what + name + '当时已经建好（有系统回执）';
  let found;
  try { found = deps.readEvent(actor, g.eventId); } catch { found = null; }
  if (!found || !found.state) return what + name + '当时已经建好（有系统回执），现在的状态这次没读到';
  if (found.state === 'deleted') return what + name + '当时建好了，后来已删除（在任务页/日程里删掉或取消的），现在不再有效；之前说「建好了/还在」时是对的，不算说错，别为此道歉；以后别再说它还在，他没让你重建就别自己重建';
  if (found.state === 'missing') return what + name + '现在查不到这条记录，别说它还有效';
  const event = found.event || {};
  const title = quote(event.title || g.title, what);
  if (event.recurring) return what + title + '已经建好，是重复日程，记录还在';
  const fires = liveFireTimes(event);
  if (!g.reminder || !fires.length) {
    const at = timeText(Date.parse(event.start));
    return what + title + '已经建好，日程记录还在' + (at ? '（' + at + '）' : '');
  }
  const next = fires.find((ms) => ms > nowMs);
  if (next !== undefined) return '提醒' + title + '已经建好，记录还在，' + timeText(next) + ' 提醒，还没到点';
  const last = fires[fires.length - 1];
  const lastIso = new Date(last).toISOString();
  const notified = (notifications() || []).some((n) => n && n.kind === 'reminder' && String(n.refId) === String(g.eventId)
    && Date.parse(n.fireAt) === Date.parse(lastIso));
  return '提醒' + title + '已经建好，记录还在；提醒时间 ' + timeText(last) + ' 已过，' +
    (notified ? '站内提醒已生成' : '站内提醒还没有生成记录') + '；手机推送有没有送达这里看不到';
}

/**
 * 一条助手消息的回执 → 一行系统执行记录（没有可说的回执 → ''）。
 * live=false：只说「当时已执行（有回执）」，不读存储（旧消息用，保持模型副本稳定、少读库）。
 */
export function receiptStatusNote(actor, receipts, { live = true, nowMs = Date.now(), env = process.env, deps = null } = {}) {
  const list = Array.isArray(receipts) ? receipts : [];
  if (!list.length) return '';
  const d = deps || defaultDeps(env);
  let cached = null;
  const notifications = () => {
    if (cached === null) { try { cached = d.readNotifications(actor) || []; } catch { cached = []; } }
    return cached;
  };
  const parts = [];
  let reminderSeen = false;
  for (const g of eventGroups(list)) {
    if (g.reminder) reminderSeen = true;
    parts.push(eventLine(g, { actor, live, nowMs, deps: d, notifications }));
  }
  for (const r of list) {
    if (!r) continue;
    if (r.kind === 'routine') parts.push('定时任务' + quote(r.title, '定时任务') + '当时已经建好（有系统回执）');
    else if (r.kind === 'artifact') parts.push((r.kind2 === 'visual' ? '页面' : '文件') + quote(r.title, '文件') + '当时已经生成（有系统回执）');
    else if (r.kind === 'memory' || r.kind === 'taboo') {
      // task-116：auto（自动直写）/ agent_commitment（它答应过的做法）现在也随 assistant.receipts 落库；
      // 下一轮系统执行记录要明确告诉模型「这些记忆确实已写入」，而不是只覆盖 explicit/禁忌。
      // explicit 保持原句不变；三种来源各说一次、不复述记忆原文。
      const line = r.via === 'auto' ? '系统已写入记忆（自动直写，有系统回执）'
        : r.via === 'agent_commitment' ? '系统已写入记忆（我答应过的做法，有系统回执）'
        : '记忆当时已经写入（有系统回执）';
      if (!parts.includes(line)) parts.push(line);
    }
  }
  if (!parts.length) return '';
  return RECEIPT_NOTE_HEAD + parts.join('；') + '。他没问起就照常接话、不用主动提；提到时以这条记录为准，别和它矛盾：记录说建好了就别说没建成或不会响' +
    (reminderSeen ? '；提醒时间已过就别说「等它响」「到点会提醒」，记录里没说送达也别说已经响了或已送达' : '') + '。〕';
}

/**
 * 历史里带回执的助手消息（新→旧）：最近 LIVE_LOOKUPS_MAX 条按真实存储核对现状，更早的只说「当时已执行」。
 * 返回 Map<messageId, note>。
 */
export function receiptNotesFor(actor, items, opts = {}) {
  const notes = new Map();
  let live = 0;
  const list = Array.isArray(items) ? items : [];
  for (let i = list.length - 1; i >= 0; i--) {
    const item = list[i];
    if (!item || item.role !== 'assistant' || !Array.isArray(item.receipts) || !item.receipts.length) continue;
    const useLive = live < LIVE_LOOKUPS_MAX;
    const note = receiptStatusNote(actor, item.receipts, { ...opts, live: useLive });
    if (note) { notes.set(item.id, note); if (useLive) live += 1; }
  }
  return notes;
}

const REMINDER_LOOKBACK_MS = 12 * 3600e3;
const REMINDER_LOOKAHEAD_MS = 7 * 24 * 3600e3;
const UPCOMING_LIMIT = 12;
const PAST_LIMIT = 3;
export const REMINDER_CONTEXT_HEAD = '【他的日程提醒（系统日程表，只读；用「提醒我…」建的提醒在这里，不在任务清单里）】';

/**
 * 跨对话的权威提醒状态：未来 7 天还没到点的提醒全列（上限 12，按时间先后），外加最近 12 小时内已过点的最多 3 条。
 * 软删的不在里面。读不了（非 sqlite / 存储异常）→ null：不注入，也就不让模型凭空断言在或不在。
 */
export function reminderContextText(actor, { nowMs = Date.now(), deps = null } = {}) {
  let rows;
  try {
    rows = deps && typeof deps.listEvents === 'function' ? deps.listEvents(actor)
      : (storeBackend === 'sqlite' ? listScheduleEvents(actor) : null);
  } catch { rows = null; }
  if (!Array.isArray(rows)) return null;
  const upcoming = [];
  const past = [];
  let recurring = 0;
  for (const event of rows) {
    if (!event || !Array.isArray(event.reminders) || !event.reminders.length) continue;
    if (event.recurring) { recurring += 1; continue; }
    const name = String(event.title || '提醒').replace(/\s+/g, ' ').trim().slice(0, 40) || '提醒';
    for (const at of liveFireTimes(event)) {
      if (at > nowMs && at <= nowMs + REMINDER_LOOKAHEAD_MS) upcoming.push({ at, text: '- ' + name + '：' + timeText(at) + ' 提醒，还没到点' });
      else if (at <= nowMs && at >= nowMs - REMINDER_LOOKBACK_MS) past.push({ at, text: '- ' + name + '：' + timeText(at) + ' 提醒，时间已过（送没送达这里看不到）' });
    }
  }
  upcoming.sort((a, b) => a.at - b.at);
  past.sort((a, b) => b.at - a.at);
  const lines = [...upcoming.slice(0, UPCOMING_LIMIT), ...past.slice(0, PAST_LIMIT)].map((l) => l.text);
  const later = upcoming.length - Math.min(upcoming.length, UPCOMING_LIMIT);
  const tail = [later > 0 ? '7 天内还有 ' + later + ' 条更晚的没列出' : '', recurring ? '另有 ' + recurring + ' 个带提醒的重复日程' : ''].filter(Boolean).join('；');
  return REMINDER_CONTEXT_HEAD + '\n' + (lines.length ? lines.join('\n') + '\n' : '未来 7 天没有待响的提醒，最近 12 小时也没有到点的。\n') + (tail ? '（' + tail + '）\n' : '') +
    '未来 7 天还没到点的提醒都列在上面' + (later > 0 ? '（除了上面说的更晚的几条）' : '') + '：问到提醒还在不在、几点响就按这份答，没列出的（删了或没建）别说还在。他没问就不用主动报。';
}

// 二总融合 M2 工作集：将要响的提醒（结构化，供 chat/workingSet 的「承诺」槽）。只读；读失败返回 null（不断言在或不在）。
export function upcomingReminderItems(actor, { nowMs = Date.now(), horizonMs = 48 * 3600e3, limit = 3, deps = null } = {}) {
  let rows;
  try {
    rows = deps && typeof deps.listEvents === 'function' ? deps.listEvents(actor)
      : (storeBackend === 'sqlite' ? listScheduleEvents(actor) : null);
  } catch { rows = null; }
  if (!Array.isArray(rows)) return null;
  const out = [];
  for (const event of rows) {
    if (!event || event.recurring || !Array.isArray(event.reminders) || !event.reminders.length) continue;
    for (const at of liveFireTimes(event)) {
      if (at > nowMs && at <= nowMs + horizonMs) out.push({ id: event.id, title: String(event.title || '提醒'), at, atText: timeText(at) });
    }
  }
  return out.sort((a, b) => a.at - b.at).slice(0, limit);
}
