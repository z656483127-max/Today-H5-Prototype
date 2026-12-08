// C1 日历时间基准（OWN，规则版纯函数）——判断任务「离你多远」：Today 两大差异化位置之一（日历+记忆）。
// relationOf：把日历条目按时间距离分桶（today/tomorrow/this_week/later/overdue）+ 距 now 小时数。
// detectConflicts：起止区间相交检测，输出冲突对（相接不算冲突；包含/跨天重叠算）。
// 口径（自解释，本地时区日界）：
//   overdue    startAt < 今天 00:00
//   today      今天 00:00 ≤ startAt < 明天 00:00
//   tomorrow   明天 00:00 ≤ startAt < 后天 00:00
//   this_week  后天 00:00 ≤ startAt < 下周一 00:00（本周剩余）
//   later      startAt ≥ 下周一 00:00
//   allDay：只看日期部分（当日 00:00 计）。
//   endAt 缺省 = 时点事件（endAt=startAt，冲突窗口按 0 时长）。
// 本模块不接 timingInfer（judge4 接线由 Claude 泳道负责）；无任何评分字段。

import { createHash } from 'node:crypto';

export const CALENDAR_BUCKETS = ['today', 'tomorrow', 'this_week', 'later', 'overdue'];
export const CALENDAR_RULE_NOTE = '日历时间基准（规则版）· 仅时间距离分类与冲突检测，不接时机判断';

const DAY_MS = 24 * 3600 * 1000;

// 只接受带来源、标题和时间锚的归一化事件；推导不读写存储，也不补造缺失信息。
export function deriveCalendarEntries(input = {}) {
  const events = input?.events;
  if (!Array.isArray(events)) {
    return { ok: false, code: 'invalid_input', message: 'events 必须是事件数组' };
  }
  const entries = [];
  for (const event of events) {
    if (!event || typeof event !== 'object' || Array.isArray(event)
      || typeof event.id !== 'string' || !event.id.trim()
      || typeof event.title !== 'string' || !event.title.trim()) continue;
    // Plan events store T3 as epoch milliseconds. Keep existing string anchors verbatim.
    let startAt = event.startAt;
    if (typeof startAt === 'number') {
      const date = new Date(startAt);
      if (!Number.isFinite(date.getTime())) continue;
      startAt = date.toISOString();
    } else if (typeof startAt !== 'string' || !Number.isFinite(Date.parse(startAt))) continue;
    entries.push({
      id: 'cal-derived-' + createHash('sha256').update(event.id, 'utf16le').digest('hex'),
      title: event.title,
      startAt,
      inferred: true,
      derivedFrom: [event.id],
    });
  }
  return { ok: true, entries };
}

function startOfLocalDay(ms) {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function nextMondayStart(ms) {
  const d = new Date(startOfLocalDay(ms));
  const dow = d.getDay(); // 0=周日 … 6=周六
  const delta = dow === 0 ? 1 : 8 - dow; // 周日起算下周一
  d.setDate(d.getDate() + delta);
  return d.getTime();
}

export function relationOf({ entry, now = Date.now } = {}) {
  if (!entry || typeof entry !== 'object' || typeof entry.startAt !== 'string') {
    return { ok: false, code: 'invalid_input', message: 'entry.startAt（ISO 字符串）必填' };
  }
  const nowMs = Number.isFinite(now) ? now : Date.now();
  const start = Date.parse(entry.startAt);
  if (!Number.isFinite(start)) return { ok: false, code: 'invalid_input', message: 'startAt 不是合法时间' };
  const base = entry.allDay ? startOfLocalDay(start) : start;
  const todayStart = startOfLocalDay(nowMs);
  const tomorrowStart = todayStart + DAY_MS;
  const weekEnd = nextMondayStart(nowMs);
  let bucket;
  if (base < todayStart) bucket = 'overdue';
  else if (base < tomorrowStart) bucket = 'today';
  else if (base < tomorrowStart + DAY_MS) bucket = 'tomorrow';
  else if (base < weekEnd) bucket = 'this_week';
  else bucket = 'later';
  const distanceHours = Math.round(((base - nowMs) / 3600000) * 100) / 100;
  return {
    ok: true,
    object: 'calendarRelation',
    bucket,
    distanceHours,
    source: 'calendar',
    rule: CALENDAR_RULE_NOTE,
  };
}

// GAP-2：allDay 冲突区间推导——allDay（无 endAt 或忽略 endAt）占满当日：当天 00:00 至 23:59:59.999。
// 文档注记：本地日界由 JS Date（setHours）归一化，DST 不存在时刻按 JS 规则自动归一（无特殊分支）。
function intervalOf(e) {
  const startRaw = Date.parse(e.startAt);
  if (!Number.isFinite(startRaw)) return null;
  if (e.allDay === true) {
    return { start: startOfLocalDay(startRaw), end: startOfLocalDay(startRaw) + DAY_MS - 1 };
  }
  const endRaw = typeof e.endAt === 'string' ? Date.parse(e.endAt) : startRaw;
  const end = Number.isFinite(endRaw) && endRaw >= startRaw ? endRaw : startRaw;
  return { start: startRaw, end };
}

export function detectConflicts({ entries = [], now = Date.now, windowHours = 24 * 7 } = {}) {
  const nowMs = Number.isFinite(now) ? now : Date.now();
  const windowMs = (Number.isFinite(windowHours) && windowHours > 0 ? windowHours : 24 * 7) * 3600 * 1000;
  const list = [];
  for (const e of Array.isArray(entries) ? entries : []) {
    if (!e || typeof e.startAt !== 'string') continue;
    const iv = intervalOf(e);
    if (!iv || iv.end <= nowMs || iv.start >= nowMs + windowMs) continue; // 只查窗口内
    list.push({ id: e.id || e.title || null, ...iv });
  }
  list.sort((x, y) => x.start - y.start || x.end - y.end);
  const conflicts = [];
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      if (list[j].start >= list[i].end) break; // 排序后无需再往后比
      const overlapMs = Math.min(list[i].end, list[j].end) - list[j].start;
      if (overlapMs > 0) {
        // GAP-3：overlapMinutes 至少 1（1ms 重叠显示 ≥1 分钟，避免「0 分钟冲突」）
        conflicts.push({ a: list[i].id, b: list[j].id, overlapMinutes: Math.max(1, Math.round(overlapMs / 60000)) });
      }
    }
  }
  return { ok: true, object: 'calendarConflicts', conflicts, window: { from: new Date(nowMs).toISOString(), hours: windowHours }, rule: CALENDAR_RULE_NOTE };
}

// FIX-C1 契约：POST 时间字段别名（C2 前端发 when；向后兼容 startAt）。
export function entryStartAtOf(body) {
  if (body && typeof body === 'object' && typeof body.when === 'string' && body.when) return body.when;
  return body && typeof body.startAt === 'string' ? body.startAt : undefined;
}

// FIX-C1 契约：GET 分桶形态（C2 期望 buckets 对象数组 + 分组 items；保留扁平 items/counts/conflicts 双字段兼容）。
// 文档注记：周日 this_week 空档——now 为周日时 tomorrow=下周一、tomorrow+1d=下周二 > 周界（下周一 00:00），
//   故周日当天「本周剩余」区间为空，this_week 桶无条目（周界定义：周一起始）。
const BUCKET_LABELS = { today: '今天', tomorrow: '明天', this_week: '本周', later: '以后', overdue: '过期' };

export function bucketGroupOf({ entries = [], now = Date.now, windowHours = 24 * 7 } = {}) {
  const nowMs = Number.isFinite(now) ? now : Date.now();
  const list = Array.isArray(entries) ? entries : [];
  const counts = { today: 0, tomorrow: 0, this_week: 0, later: 0, overdue: 0 };
  const byId = new Map(list.map((e) => [e.id, { id: e.id, title: e.title }]));
  const pairs = detectConflicts({ entries: list, now: nowMs, windowHours }).conflicts;
  const conflictMap = new Map();
  for (const c of pairs) {
    if (c.a && byId.has(c.a) && c.b && byId.has(c.b)) {
      if (!conflictMap.has(c.a)) conflictMap.set(c.a, []);
      if (!conflictMap.has(c.b)) conflictMap.set(c.b, []);
      conflictMap.get(c.a).push(byId.get(c.b));
      conflictMap.get(c.b).push(byId.get(c.a));
    }
  }
  const items = list.map((e) => {
    const rel = relationOf({ entry: e, now: nowMs });
    const bucket = rel.ok ? rel.bucket : null;
    if (bucket) counts[bucket] += 1;
    return {
      id: e.id,
      title: e.title,
      when: e.startAt, // C2 契约字段
      startAt: e.startAt, // 旧字段兼容（双字段）
      endAt: e.endAt || null,
      allDay: e.allDay === true,
      inferred: e.inferred === true,
      derivedFrom: e.inferred === true && Array.isArray(e.derivedFrom) ? [...e.derivedFrom] : [],
      requestId: e.requestId || null,
      createdAt: e.createdAt,
      bucket,
      expired: bucket === 'overdue',
      conflicts: conflictMap.get(e.id) || [],
    };
  });
  const buckets = CALENDAR_BUCKETS.map((bucket) => ({
    label: BUCKET_LABELS[bucket],
    bucket,
    items: items.filter((i) => i.bucket === bucket),
  }));
  return { buckets, items, counts, conflicts: pairs };
}
