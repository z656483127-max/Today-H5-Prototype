// 工作域时间解析（2026-12-14 工作闭环，shared-contract，纯函数、零 IO、无第三方依赖）。
// 口径：一律 Asia/Shanghai（固定 +08:00，无夏令时）；相对日/周X/下周X/每天/每周X/每月N号 + 时刻。
// 返回：{ ok, kind:'event'|'routine', title, start?, allDay?, reminders?, hasReminderWord, repeat? }
// 失败：{ ok:false, reason:'no_time'|'bad_time'|'bad_date' } —— 调用方据此追问，不猜。
const OFFSET_MS = 8 * 3600e3; // Asia/Shanghai
const pad2 = (n) => String(n).padStart(2, '0');
const WEEKDAYS = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 0, 天: 0 };

function shanghaiOf(ms) {
  const d = new Date(ms + OFFSET_MS);
  return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(), wd: d.getUTCDay(), hh: d.getUTCHours(), mm: d.getUTCMinutes() };
}
function isoOf(y, m, d, hh, mm) {
  return y + '-' + pad2(m) + '-' + pad2(d) + 'T' + pad2(hh) + ':' + pad2(mm) + ':00+08:00';
}
function daysInMonth(y, m) { return new Date(Date.UTC(y, m, 0)).getUTCDate(); }
// 把日期(上海本地)与时刻拼回 epoch ms（用于与 now 比较）
function epochOf(y, m, d, hh, mm) { return Date.UTC(y, m - 1, d, hh, mm) - OFFSET_MS; }
function addDays(nowP, n) {
  const t = Date.UTC(nowP.y, nowP.m - 1, nowP.d + n);
  const d = new Date(t);
  return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(), wd: d.getUTCDay() };
}

const CN_NUM = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };
export function cnToNum(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  if (/^[0-9０-９]+$/.test(s)) return Number(s.replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)));
  if (s === '十') return 10;
  if (s.length === 1) return Object.prototype.hasOwnProperty.call(CN_NUM, s) ? CN_NUM[s] : null;
  // 十一~九十九
  const m = /^([一二三四五六七八九])?十([一二三四五六七八九])?$/.exec(s);
  if (m) return (m[1] ? CN_NUM[m[1]] : 1) * 10 + (m[2] ? CN_NUM[m[2]] : 0);
  return null;
}

const REL_DAY_RE = /(大后天|后天|明天|明早|明晚|今晚|今天|今早|昨天|前天|大前天)/;
const REL_DAY_OFFSET = { 今天: 0, 今早: 0, 今晚: 0, 明天: 1, 明早: 1, 明晚: 1, 后天: 2, 大后天: 3, 昨天: -1, 前天: -2, 大前天: -3 };
const PERIOD_RE = /(凌晨|早上|早晨|上午|中午|下午|傍晚|晚上|夜里|夜间)/;
const REMIND_WORD_RE = /(提醒我|叫醒我|叫我(?:一下|一声|起床|起来)?|喊我(?:一下|一声)?|别忘了)/;
const NEG_REMIND_RE = /(别|不要|不用|甭|不必|无需|没必要)(?:再|老|总|每天)?(?:提醒|叫|喊|催)(?:醒)?(?:我|一下)?/gu;

function clockOf(s) {
  // 1) HH:MM
  let m = /(?:^|[^\d])([0-9０-９]{1,2})[:：]([0-9０-９]{2})(?!\d)/.exec(s);
  if (m) {
    const hh = cnToNum(m[1]); const mm = cnToNum(m[2]);
    if (hh === null || hh < 0 || hh > 23 || mm === null || mm < 0 || mm > 59) return { ok: false };
    return { ok: true, hh, mm, index: m.index, length: m[0].length };
  }
  // 2) N点(半|一刻|三刻|N分)?
  m = /(?:^|[^\d])([0-9０-９]{1,2}|[零〇一二两三四五六七八九十]{1,3})\s*[点时](?:\s*(半|一刻|三刻|([0-9０-９]{1,2}|[零〇一二两三四五六七八九十]{1,3})\s*分?))?/.exec(s);
  if (!m) return null;
  let hh = cnToNum(m[1]);
  let mm = 0;
  if (m[2] === '半') mm = 30;
  else if (m[2] === '一刻') mm = 15;
  else if (m[2] === '三刻') mm = 45;
  else if (m[3] !== undefined) { mm = cnToNum(m[3]); if (mm === null) return { ok: false }; }
  if (hh === null || hh < 0 || hh > 23 || mm > 59) return { ok: false };
  return { ok: true, hh, mm, index: m.index + (m[0].startsWith(m[1]) ? 0 : 1), length: m[0].length };
}

function applyPeriod(period, hh) {
  if (!period) return hh;
  if (period === '下午' || period === '傍晚' || period === '晚上' || period === '夜里' || period === '夜间') {
    return hh < 12 ? hh + 12 : hh;
  }
  if (period === '中午') return hh < 11 ? hh + 12 : hh;
  if (period === '凌晨') return hh === 12 ? 0 : hh;
  return hh; // 早上/早晨/上午
}

// 单次日期：显式 YYYY-MM-DD / M月D日 / 明天等 / 周X / 下周X / 本周X
function dateOf(s, nowP, nowMs, clock) {
  let m = /(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(s);
  if (m) {
    const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
    if (mo < 1 || mo > 12 || d < 1 || d > daysInMonth(y, mo)) return { ok: false, reason: 'bad_date' };
    return { ok: true, y, m: mo, d };
  }
  m = /(\d{1,2}|[一二三四五六七八九十]{1,3})\s*月\s*(\d{1,2}|[一二三四五六七八九十]{1,3})\s*[日号]/.exec(s);
  if (m) {
    const mo = cnToNum(m[1]), d = cnToNum(m[2]);
    if (mo === null || d === null || mo < 1 || mo > 12 || d < 1 || d > 31) return { ok: false, reason: 'bad_date' };
    let y = nowP.y;
    const cand = epochOf(y, mo, d, clock ? clock.hh : 0, clock ? clock.mm : 0);
    if (cand < nowMs - 86400000) y += 1;
    if (d > daysInMonth(y, mo)) return { ok: false, reason: 'bad_date' };
    return { ok: true, y, m: mo, d };
  }
  const rel = REL_DAY_RE.exec(s);
  if (rel && Object.prototype.hasOwnProperty.call(REL_DAY_OFFSET, rel[1])) {
    return { ok: true, ...addDays(nowP, REL_DAY_OFFSET[rel[1]]) };
  }
  // 周X / 星期X / 礼拜X（可带 下/本/这）
  m = /(下|本|这)?(?:周|星期|礼拜)([一二三四五六日天])/.exec(s);
  if (m) {
    const target = WEEKDAYS[m[2]];
    const mod = m[1] || '';
    // 周一=0..周日=6
    const idxOf = (wd) => (wd + 6) % 7;
    const nowIdx = idxOf(nowP.wd);
    const targetIdx = idxOf(target);
    let delta;
    if (mod === '下') delta = (7 - nowIdx) + targetIdx;
    else if (mod === '本' || mod === '这') {
      delta = targetIdx - nowIdx;
      if (delta < 0) delta += 7;
      if (delta === 0 && clock && epochOf(nowP.y, nowP.m, nowP.d, clock.hh, clock.mm) < nowMs) delta = 7;
    } else {
      delta = targetIdx - nowIdx;
      if (delta < 0) delta += 7;
      if (delta === 0 && clock && epochOf(nowP.y, nowP.m, nowP.d, clock.hh, clock.mm) < nowMs) delta = 7;
    }
    return { ok: true, ...addDays(nowP, delta) };
  }
  return { ok: false, reason: 'no_date' };
}

function stripTitle(s, { clock, period }) {
  let t = String(s || '');
  t = t.replace(NEG_REMIND_RE, ' ');
  t = t.replace(/(?:以后|往后|从(?:今天|明天|下周|现在)?起?|从现在开始|从今往后)/g, ' ');
  // 重复词（先于日期/时刻，避免「每周一」残留「一」）
  t = t.replace(/(?:每天早上|每天|每日|每周[一二三四五六日天]?|每星期[一二三四五六日天]?|每月\s*[0-9０-９一二三四五六七八九十]{1,3}\s*[号日]|每个工作日|工作日)/g, ' ');
  // 提前量
  t = t.replace(/提前\s*(?:\d+|[一二两三四五六七八九十]+)\s*(?:分钟|小时|天|个小时)/g, ' ');
  // 提醒词（先于泛化「我」，否则「提醒我」只剩「提醒」）
  t = t.replace(/(?:提醒我|叫醒我|叫我(?:一下|一声|起床|起来)?|喊我(?:一下|一声)?|别忘了|提醒|叫我|喊我)/g, ' ');
  // 时间/日期词（无论 clock 是否解析，日期词与时段词都要去掉）
  // 周X 必须带星期字（或 下/本/这 前缀）；裸「周」不删，避免「开周会/写周报」被误删成「开会/写报」
  t = t.replace(/(?:大后天|后天|明天|明早|明晚|今晚|今天|今早|昨天|前天|大前天|(?:(?:下|本|这)(?:周|星期|礼拜)[一二三四五六日天]?|(?:周|星期|礼拜)[一二三四五六日天])|(?:\d{1,2}|[一二三四五六七八九十]{1,3})\s*月\s*(?:\d{1,2}|[一二三四五六七八九十]{1,3})\s*[日号]|\d{4}[-/.]\d{1,2}[-/.]\d{1,2})/g, ' ');
  if (period) t = t.replace(period, ' ');
  t = t.replace(/(?:[0-9０-９]{1,2}|[零〇一二两三四五六七八九十]{1,3})\s*[点时](?:\s*(?:半|一刻|三刻|(?:[0-9０-９]{1,2}|[零〇一二两三四五六七八九十]{1,3})\s*分?))?/g, ' ');
  t = t.replace(/[0-9０-９]{1,2}[:：][0-9０-９]{2}/g, ' ');
  t = t.replace(/(?:一下|一声|这个点|的时候|开始)/g, ' ');
  t = t.replace(/[，,。.!！？?～~；;：:\s]+/g, '');
  // 发语/主语前缀（可多个）
  t = t.replace(/^(?:(?:请|麻烦|你|帮我|给我|我|要|得|想|准备|记一下|记下|记住|以后|往后|的|把|给|去|在|到)+)+/g, '');
  t = t.replace(/(?:吧|啊|哦|呀|了|哈|呢|嘛)+$/g, '');
  t = t.trim();
  if (!t || /^(?:提醒|日程|安排|事情|事)$/.test(t)) return '';
  return t.slice(0, 60);
}

// 只有时段没有具体几点：给一个常规钟点（中午→12:00 等），不凭空编日期
const PERIOD_DEFAULT_HOUR = { 凌晨: 0, 早上: 8, 早晨: 8, 上午: 9, 中午: 12, 下午: 14, 傍晚: 18, 晚上: 19, 夜里: 21, 夜间: 21 };

export function parseWorkTime(text, { nowMs = Date.now() } = {}) {
  const s = String(text || '').trim();
  if (!s) return { ok: false, reason: 'no_time' };
  const now = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  const nowP = shanghaiOf(now);

  // ---- 重复（Routine）----
  let repeat = null;
  let repeatWord = '';
  let m;
  if (/(?:每天|每日)/.test(s)) {
    repeat = { type: 'daily' }; repeatWord = (/(?:每天|每日)/.exec(s) || [''])[0];
  } else if (/(?:每周|每星期)/.test(s)) {
    m = /(?:每周|每星期)\s*([一二三四五六日天])?/.exec(s);
    repeatWord = m ? m[0] : '每周';
    const wd = m && m[1] ? WEEKDAYS[m[1]] : null;
    repeat = { type: 'weekly', days: wd === null ? [0, 1, 2, 3, 4, 5, 6] : [wd] };
  } else if (/每月/.test(s)) {
    m = /每月\s*([0-9０-９]{1,2}|[一二三四五六七八九十]{1,3})\s*[号日]/.exec(s);
    repeatWord = m ? m[0] : '每月';
    const day = m ? cnToNum(m[1]) : null;
    if (day !== null && day >= 1 && day <= 31) repeat = { type: 'monthly', day };
  } else if (/(?:每个工作日|工作日)/.test(s)) {
    repeat = { type: 'weekly', days: [1, 2, 3, 4, 5] }; repeatWord = (/(?:每个工作日|工作日)/.exec(s) || [''])[0];
  }

  const clockRaw = clockOf(s);
  if (clockRaw && clockRaw.ok === false) return { ok: false, reason: 'bad_time' };
  const period = (PERIOD_RE.exec(s) || [])[1] || null;
  let clock = clockRaw && clockRaw.ok ? clockRaw : null;
  if (!clock && period && Object.prototype.hasOwnProperty.call(PERIOD_DEFAULT_HOUR, period)) {
    clock = { ok: true, hh: PERIOD_DEFAULT_HOUR[period], mm: 0 };
  }
  const hasReminderWord = REMIND_WORD_RE.test(s.replace(NEG_REMIND_RE, ' '));
  const explicitLead = /提前\s*([0-9０-９]{1,3}|[一二两三四五六七八九十]{1,3})\s*(分钟|小时|天|个小时)/.exec(s);
  const reminders = [];
  if (explicitLead) {
    const n = cnToNum(explicitLead[1]);
    if (n !== null && n > 0) {
      const unit = explicitLead[2];
      const mins = unit === '分钟' ? n : unit === '天' ? n * 24 * 60 : n * 60;
      if (mins > 0 && mins <= 7 * 24 * 60) reminders.push({ minutesBefore: mins });
    }
  } else if (hasReminderWord) {
    reminders.push({ minutesBefore: 0 });
  }

  if (repeat) {
    if (!clock) return { ok: false, reason: 'no_time' };
    const hh = applyPeriod(period, clock.hh);
    const at = pad2(hh) + ':' + pad2(clock.mm);
    const schedule = repeat.type === 'daily' ? { type: 'daily', at }
      : repeat.type === 'weekly' ? { type: 'weekly', at, days: repeat.days.slice().sort((a, b) => a - b) }
      : { type: 'monthly', at, day: repeat.day };
    const title = stripTitle(s, { clock, period }) || '提醒';
    return { ok: true, kind: 'routine', title, repeat: schedule, hasReminderWord, reminders, allDay: false };
  }

  // ---- 一次性事件（Event）----
  const date = dateOf(s, nowP, now, clock);
  if (!date.ok) {
    // 只有周X无时钟且无日期词 → 给全天事件需要日期；没有日期也没有时钟 → no_time
    if (date.reason === 'no_date') return { ok: false, reason: clock ? 'no_date' : 'no_time' };
    return { ok: false, reason: 'bad_date' };
  }
  const hhRaw = clock ? clock.hh : 0;
  const hh = clock ? applyPeriod(period, hhRaw) : 0;
  const mm = clock ? clock.mm : 0;
  if (clock && hh > 23) return { ok: false, reason: 'bad_time' };
  const start = isoOf(date.y, date.m, date.d, hh, mm);
  const allDay = !clock;
  const title = stripTitle(s, { clock, period }) || (hasReminderWord ? '提醒' : '日程');
  return { ok: true, kind: 'event', title, start, allDay, hasReminderWord, reminders };
}

// 给回执用的人话时间：2026-12-15 09:00 → 「12月15日（周二）9:00」（全天 → 「12月15日（周二）全天」）
export function humanWhen(iso, { allDay = false } = {}) {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  const p = shanghaiOf(ms);
  const wd = '日一二三四五六'[p.wd];
  const head = p.m + '月' + p.d + '日（周' + wd + '）';
  if (allDay) return head + '全天';
  return head + ' ' + p.hh + ':' + pad2(p.mm);
}

export default { parseWorkTime, humanWhen, cnToNum };
