// RRULE 子集解析与展开（P0 日程/日历，2026-12-12）。
// 支持：FREQ=DAILY|WEEKLY|MONTHLY、INTERVAL、BYDAY（仅星期码）、COUNT、UNTIL。
// 纯函数、零 IO、零依赖：被 L3 存储（落库前校验）与 L4 应用（range 展开）共用，归 shared-contract。
// 时区：重复按东八区日历日推进（与 businessDay.js 同口径；Asia/Shanghai 1991 年后无夏令时，固定 +08:00 精确）。
// 不支持：BYSETPOS/BYMONTHDAY/WKST/序数 BYDAY（如 2MO）——解析阶段显式拒绝，不做静默降级。
export const SHANGHAI_OFFSET_MS = 8 * 3600e3;
export const RRULE_MAX_OCCURRENCES = 400;
export const RRULE_MAX_ITERATIONS = 4000;

const DAY_CODES = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
const DAY_INDEX = new Map(DAY_CODES.map((code, index) => [code, index]));
const FREQS = new Set(['DAILY', 'WEEKLY', 'MONTHLY']);
const SUPPORTED_KEYS = new Set(['FREQ', 'INTERVAL', 'BYDAY', 'COUNT', 'UNTIL']);

const DAY_MS = 864e5;

function wallOf(ms) {
  const d = new Date(ms + SHANGHAI_OFFSET_MS);
  return {
    y: d.getUTCFullYear(), m: d.getUTCMonth(), d: d.getUTCDate(),
    h: d.getUTCHours(), mi: d.getUTCMinutes(), s: d.getUTCSeconds(), ms: d.getUTCMilliseconds(),
    day: d.getUTCDay(),
  };
}

function wallToMs(p) {
  return Date.UTC(p.y, p.m, p.d, p.h || 0, p.mi || 0, p.s || 0, p.ms || 0) - SHANGHAI_OFFSET_MS;
}

export function dayKeyOf(ms) {
  const p = wallOf(ms);
  const pad = (n, w = 2) => String(n).padStart(w, '0');
  return pad(p.y, 4) + '-' + pad(p.m + 1) + '-' + pad(p.d);
}

// 日期键（东八区）→ 当天 00:00 的时间戳；非法日期返回 null。
export function dayKeyToMs(key) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(key || ''));
  if (!m) return null;
  const y = Number(m[1]), mo = Number(m[2]) - 1, d = Number(m[3]);
  const probe = new Date(Date.UTC(y, mo, d));
  if (probe.getUTCFullYear() !== y || probe.getUTCMonth() !== mo || probe.getUTCDate() !== d) return null;
  return wallToMs({ y, m: mo, d, h: 0, mi: 0, s: 0, ms: 0 });
}

// 解析 UNTIL：日期（当天 23:59:59.999 东八区）、UTC 基本格式、东八区基本格式、ISO 8601。
function parseUntil(value) {
  const raw = String(value || '').trim();
  if (!raw) return { ok: false, message: 'UNTIL 不能为空' };
  let m = /^(\d{4})(\d{2})(\d{2})$/.exec(raw);
  if (m) {
    const base = dayKeyToMs(m[1] + '-' + m[2] + '-' + m[3]);
    return base === null ? { ok: false, message: 'UNTIL 日期非法：' + raw } : { ok: true, untilMs: base + DAY_MS - 1 };
  }
  m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(raw);
  if (m) {
    const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]));
    return { ok: true, untilMs: ms };
  }
  m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})$/.exec(raw);
  if (m) {
    return { ok: true, untilMs: wallToMs({ y: Number(m[1]), m: Number(m[2]) - 1, d: Number(m[3]), h: Number(m[4]), mi: Number(m[5]), s: Number(m[6]) }) };
  }
  const parsed = Date.parse(raw);
  if (!Number.isFinite(parsed)) return { ok: false, message: 'UNTIL 时间非法：' + raw };
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    const base = dayKeyToMs(raw);
    return base === null ? { ok: false, message: 'UNTIL 日期非法：' + raw } : { ok: true, untilMs: base + DAY_MS - 1 };
  }
  return { ok: true, untilMs: parsed };
}

export function parseRRule(raw) {
  if (raw === null || raw === undefined || raw === '') return { ok: true, rule: null };
  if (typeof raw !== 'string') return { ok: false, message: 'repeat 必须是 RRULE 字符串（如 FREQ=WEEKLY;BYDAY=MO,WE;COUNT=10）' };
  const text = raw.trim().replace(/^RRULE:/i, '').trim();
  if (!text) return { ok: true, rule: null };
  const parts = {};
  for (const chunk of text.split(';')) {
    const piece = chunk.trim();
    if (!piece) continue;
    const eq = piece.indexOf('=');
    if (eq < 0) return { ok: false, message: 'RRULE 片段缺少 =：' + piece };
    const key = piece.slice(0, eq).trim().toUpperCase();
    const value = piece.slice(eq + 1).trim();
    if (!SUPPORTED_KEYS.has(key)) {
      return { ok: false, message: 'RRULE 不支持的字段 ' + key + '（仅支持 FREQ/INTERVAL/BYDAY/COUNT/UNTIL）' };
    }
    if (Object.hasOwn(parts, key)) return { ok: false, message: 'RRULE 字段重复：' + key };
    parts[key] = value;
  }
  const freq = String(parts.FREQ || '').toUpperCase();
  if (!FREQS.has(freq)) return { ok: false, message: 'RRULE 缺少或非法 FREQ（DAILY/WEEKLY/MONTHLY）' };

  let interval = 1;
  if (parts.INTERVAL !== undefined) {
    if (!/^\d+$/.test(parts.INTERVAL)) return { ok: false, message: 'INTERVAL 必须是正整数' };
    interval = Number(parts.INTERVAL);
    if (interval < 1 || interval > 99) return { ok: false, message: 'INTERVAL 只支持 1–99' };
  }

  let byDay = [];
  if (parts.BYDAY !== undefined) {
    if (freq === 'DAILY') {
      // DAILY 不是不能带 BYDAY，但本子集只把它当过滤器；为避免歧义直接拒绝（产品口径：DAILY 每天）。
      return { ok: false, message: 'DAILY 不支持 BYDAY（要按星期几请用 WEEKLY）' };
    }
    const codes = parts.BYDAY.split(',').map((code) => code.trim().toUpperCase()).filter(Boolean);
    if (!codes.length) return { ok: false, message: 'BYDAY 不能为空' };
    if (codes.length !== new Set(codes).size) return { ok: false, message: 'BYDAY 有重复星期' };
    for (const code of codes) {
      if (!DAY_INDEX.has(code)) return { ok: false, message: 'BYDAY 只支持星期码（MO,TU,WE,TH,FR,SA,SU），不支持：' + code };
    }
    byDay = codes.map((code) => DAY_INDEX.get(code)).sort((a, b) => a - b);
  }

  let count = null;
  if (parts.COUNT !== undefined) {
    if (!/^\d+$/.test(parts.COUNT)) return { ok: false, message: 'COUNT 必须是正整数' };
    count = Number(parts.COUNT);
    if (count < 1 || count > 1000) return { ok: false, message: 'COUNT 只支持 1–1000' };
  }

  let untilMs = null;
  if (parts.UNTIL !== undefined) {
    const parsed = parseUntil(parts.UNTIL);
    if (!parsed.ok) return { ok: false, message: parsed.message };
    untilMs = parsed.untilMs;
  }

  const canonical = ['FREQ=' + freq, ...(interval !== 1 ? ['INTERVAL=' + interval] : []),
    ...(byDay.length ? ['BYDAY=' + byDay.slice().sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7)).map((d) => DAY_CODES[d]).join(',')] : []),
    ...(count !== null ? ['COUNT=' + count] : []), ...(untilMs !== null ? ['UNTIL=' + new Date(untilMs).toISOString()] : [])].join(';');
  return { ok: true, rule: { freq, interval, byDay, count, untilMs, canonical } };
}

function weekdayInMonth(y, m, day) {
  return new Date(Date.UTC(y, m, day)).getUTCDay();
}

function daysInMonth(y, m) {
  return new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
}

// 生成从 startMs 当天起的日期序列（UTC 日期算术，避免夏令时/月末漂移）。
function* candidateDays(rule, startMs) {
  const start = wallOf(startMs);
  const startDayUtc = Date.UTC(start.y, start.m, start.d);
  if (rule.freq === 'DAILY') {
    for (let i = 0; i < RRULE_MAX_ITERATIONS; i += 1) {
      yield startDayUtc + i * rule.interval * DAY_MS;
    }
    return;
  }
  if (rule.freq === 'WEEKLY') {
    const mondayIndex = (start.day + 6) % 7; // 0 = 周一
    const weekStart = startDayUtc - mondayIndex * DAY_MS;
    const days = rule.byDay.length ? rule.byDay.map((d) => (d + 6) % 7).sort((a, b) => a - b) : [mondayIndex];
    for (let w = 0; w < RRULE_MAX_ITERATIONS; w += 1) {
      for (const offset of days) yield weekStart + (w * rule.interval * 7 + offset) * DAY_MS;
    }
    return;
  }
  // MONTHLY
  for (let i = 0; i < RRULE_MAX_ITERATIONS; i += 1) {
    const monthIndex = start.m + i * rule.interval;
    const y = start.y + Math.floor(monthIndex / 12);
    const m = ((monthIndex % 12) + 12) % 12;
    if (rule.byDay.length) {
      const total = daysInMonth(y, m);
      for (let day = 1; day <= total; day += 1) {
        if (rule.byDay.includes(weekdayInMonth(y, m, day))) yield Date.UTC(y, m, day);
      }
    } else if (start.d <= daysInMonth(y, m)) {
      yield Date.UTC(y, m, start.d);
    }
  }
}

// 展开一个日程在 [fromMs, toMs) 内的发生；toMs 缺省 = fromMs + 1 天。
// 返回 { occurrences:[{startMs,endMs,allDay,dayKey}], truncated }；occurrences 按开始时间升序。
export function expandOccurrences({ start, end = null, allDay = false, repeat = null }, { fromMs, toMs, limit = RRULE_MAX_OCCURRENCES } = {}) {
  if (!Number.isFinite(start)) return { occurrences: [], truncated: false };
  const from = Number.isFinite(fromMs) ? fromMs : start;
  const to = Number.isFinite(toMs) ? toMs : from + DAY_MS;
  const startWall = wallOf(start);
  const rule = typeof repeat === 'string' ? parseRRule(repeat) : { ok: true, rule: repeat || null };
  if (!rule.ok) return { occurrences: [], truncated: false, invalid: rule.message };
  const duration = Number.isFinite(end) && end >= start ? end - start : null;

  const occurrences = [];
  let truncated = false;
  const push = (startMs) => {
    if (startMs < start) return;
    const occEnd = Number.isFinite(duration) ? startMs + duration : (allDay ? startMs + DAY_MS : startMs + 1);
    if (!(startMs < to && occEnd > from)) return;
    occurrences.push({ startMs, endMs: occEnd, allDay: allDay === true, dayKey: dayKeyOf(startMs) });
  };

  if (!rule.rule) {
    push(start);
    return { occurrences, truncated: false };
  }

  let counted = 0;
  let stopped = false;
  for (const dayUtc of candidateDays(rule.rule, start)) {
    if (stopped) break;
    if (dayUtc < Date.UTC(startWall.y, startWall.m, startWall.d)) continue;
    const p = { y: new Date(dayUtc).getUTCFullYear(), m: new Date(dayUtc).getUTCMonth(), d: new Date(dayUtc).getUTCDate(), h: startWall.h, mi: startWall.mi, s: startWall.s, ms: startWall.ms };
    const occStart = wallToMs(p);
    if (occStart < start) continue;
    if (rule.rule.untilMs !== null && occStart > rule.rule.untilMs) break;
    counted += 1;
    if (rule.rule.count !== null && counted > rule.rule.count) break;
    if (rule.rule.untilMs === null && rule.rule.count === null && occStart >= to) {
      stopped = true; // 无限规则：越过窗口即可停（无 COUNT/UNTIL 时后面的都不在窗口内）
      break;
    }
    if (occurrences.length >= limit) { truncated = true; break; }
    push(occStart);
  }
  return { occurrences, truncated };
}
