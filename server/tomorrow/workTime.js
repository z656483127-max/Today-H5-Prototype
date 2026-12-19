// 工作域时间解析（2026-12-14 工作闭环 + 第二轮查漏，shared-contract，纯函数、零 IO、无第三方依赖）。
// 口径：一律 Asia/Shanghai（固定 +08:00，无夏令时）。
// 第二轮新增：下个月/下下个月 X 号、明年/后年 X 月 X 日、下下周X、周末/这周末/下周末、时间区间（9点到10点→end）、
//   过去时识别（昨天/前天/大前天/上周X/上个月/去年 → reason:'past'，不建日程/任务）、不支持的周期（每两周/每N天/每小时 → unsupported_recurrence）、
//   追问回复解析（parseFollowupReply：要 / 提前X分钟|半小时|1小时 / 8点半提醒我 / 不用）。
// 返回：{ ok:true, kind:'event'|'routine', title, start?, end?, allDay, reminders, hasReminderWord, repeat? }
// 失败：{ ok:false, reason:'no_time'|'no_date'|'bad_time'|'bad_date'|'past'|'unsupported_recurrence', status? , past? , label? }
const OFFSET_MS = 8 * 3600e3; // Asia/Shanghai
const pad2 = (n) => String(n).padStart(2, '0');
const WEEKDAYS = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 0, 天: 0 };
const CN_NUM = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };

function shanghaiOf(ms) {
  const d = new Date(ms + OFFSET_MS);
  return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(), wd: d.getUTCDay(), hh: d.getUTCHours(), mm: d.getUTCMinutes(), ss: d.getUTCSeconds() };
}
function isoOf(y, m, d, hh, mm) {
  return y + '-' + pad2(m) + '-' + pad2(d) + 'T' + pad2(hh) + ':' + pad2(mm) + ':00+08:00';
}
function daysInMonth(y, m) { return new Date(Date.UTC(y, m, 0)).getUTCDate(); }
function epochOf(y, m, d, hh, mm) { return Date.UTC(y, m - 1, d, hh, mm) - OFFSET_MS; }
function addDays(nowP, n) {
  const t = Date.UTC(nowP.y, nowP.m - 1, nowP.d + n);
  const d = new Date(t);
  return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(), wd: d.getUTCDay() };
}
function addMonths(nowP, n) {
  const total = (nowP.m - 1) + n;
  const y = nowP.y + Math.floor(total / 12);
  const m = ((total % 12) + 12) % 12 + 1;
  return { y, m };
}

export function cnToNum(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  if (/^[0-9０-９]+$/.test(s)) return Number(s.replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)));
  if (s === '半') return 0.5;
  if (s === '十') return 10;
  if (s.length === 1) return Object.prototype.hasOwnProperty.call(CN_NUM, s) ? CN_NUM[s] : null;
  const m = /^([一二三四五六七八九])?十([一二三四五六七八九])?$/.exec(s);
  if (m) return (m[1] ? CN_NUM[m[1]] : 1) * 10 + (m[2] ? CN_NUM[m[2]] : 0);
  return null;
}

const REL_DAY_RE = /(大后天|后天|明天|明早|明晚|今晚|今天|今早|昨天|前天|大前天|昨晚|前晚)/;
const REL_DAY_OFFSET = { 今天: 0, 今早: 0, 今晚: 0, 明天: 1, 明早: 1, 明晚: 1, 后天: 2, 大后天: 3, 昨天: -1, 昨晚: -1, 前天: -2, 前晚: -2, 大前天: -3 };
const PERIOD_RE = /(凌晨|早上|早晨|上午|中午|下午|傍晚|晚上|夜里|夜间)/;
const PERIOD_DEFAULT_HOUR = { 凌晨: 0, 早上: 8, 早晨: 8, 上午: 9, 中午: 12, 下午: 14, 傍晚: 18, 晚上: 19, 夜里: 21, 夜间: 21 };
const REMIND_WORD_RE = /(提醒我|叫醒我|叫我(?:一下|一声|起床|起来)?|喊我(?:一下|一声)?|别忘了)/;
const NEG_REMIND_RE = /(别|不要|不用|甭|不必|无需|没必要)(?:再|老|总|每天)?(?:提醒|叫|喊|催)(?:醒)?(?:我|一下)?/gu;
// 过去时：明确过去词（含 上周X/上个月/去年）→ 不建事件/任务；疑问句交给既有回忆规则
const PAST_RE = /(?:昨天|前天|大前天|昨晚|前晚|上上周|上周|上个月|去年|之前|以前|刚才)/;
// 不支持的周期：每N周/每N天/每小时/每隔…（要么 routine 支持，要么明确回执，绝不误建）
const UNSUPPORTED_RECURRENCE_RE = /(?:每\s*(?:两|二|三|四|五|六|七|八|九|十|[0-9]{1,2})\s*(?:周|个?星期|天|日|个月|月|小时|钟头)|每隔\s*[0-9一二两三四五六七八九十]+\s*(?:周|天|小时|分钟|个月)|每小时|每一个?小时|每半小时)/u;
// 钟点数字：两位中文数（十一/二十三）优先于单字，避免「下下周一九点」把「一九」吞成钟点
const CNY_NUM = '(?:[二三四五六七八九]?十[一二三四五六七八九]?|[零〇一二两三四五六七八九十])';
const CLOCK_SRC = '([0-9０-９]{1,2}|' + CNY_NUM + ')\\s*[点时](?:\\s*(半|一刻|三刻|([0-9０-９]{1,2}|' + CNY_NUM + ')\\s*分?))?';
const RANGE_SEP_RE = /^\s*(?:到|至|~|—|-)\s*$/;

function clockFromMatch(m, baseIndex) {
  // m: [full, hour, suffix?, minuteDigits?]; 支持 "9点" "9点半" "9点一刻" "9点15分" "9点三刻"
  let hh = cnToNum(m[1]);
  let mm = 0;
  const optRaw = m[2] !== undefined ? m[2] : (m[3] !== undefined ? m[3] + '分' : undefined);
  if (optRaw !== undefined && optRaw !== null && optRaw !== '') {
    if (String(optRaw).startsWith('半')) mm = 30;
    else if (String(optRaw).startsWith('一刻')) mm = 15;
    else if (String(optRaw).startsWith('三刻')) mm = 45;
    else { mm = cnToNum(String(optRaw).replace(/分$/, '').trim()); if (mm === null) return { ok: false }; }
  }
  if (hh === null || hh < 0 || hh > 23 || mm === null || mm < 0 || mm > 59) return { ok: false };
  return { ok: true, hh, mm, index: baseIndex, length: m[0].length };
}

// 找出所有钟点 token；用于单时刻/区间（两 token 之间是 到/至/-/~）
function clockTokens(s) {
  const out = [];
  const re = new RegExp(CLOCK_SRC, 'g');
  let m;
  while ((m = re.exec(s))) {
    const c = clockFromMatch(m, m.index);
    if (c.ok === false) return { bad: true };
    out.push(c);
    if (out.length > 4) break;
  }
  // HH:MM 形式（仅当没有 "N点" token 命中时）
  if (!out.length) {
    const re2 = /(?:^|[^\d])([0-9０-９]{1,2})[:：]([0-9０-９]{2})(?!\d)/g;
    while ((m = re2.exec(s))) {
      const hh = cnToNum(m[1]); const mm = cnToNum(m[2]);
      if (hh === null || hh < 0 || hh > 23 || mm === null || mm < 0 || mm > 59) return { bad: true };
      out.push({ ok: true, hh, mm, index: m.index + (m[0].startsWith(m[1]) ? 0 : 1), length: m[0].length });
    }
  }
  // R10.2：点号时间（「每天8.30」「改到9.00」）——只在日程/周期语境里认，避免把日期 12.15 当 12:15。
  if (!out.length) {
    const re3 = /(每天|每日|每周[一二三四五六日天]?|每星期[一二三四五六日天]?|每月|工作日|以后|改到|改成|换成|调到|时间|上午|下午|晚上|早上|中午|凌晨|傍晚)\s*([0-9０-９]{1,2})[.．]([0-5０-５][0-9０-９])(?!\d)/g;
    while ((m = re3.exec(s))) {
      const hh = cnToNum(m[2]); const mm = cnToNum(m[3]);
      if (hh === null || hh < 0 || hh > 23 || mm === null || mm < 0 || mm > 59) return { bad: true };
      out.push({ ok: true, hh, mm, index: m.index + m[0].indexOf(m[2]), length: m[0].length - m[1].length });
    }
  }
  return { tokens: out };
}

function applyPeriod(period, hh) {
  if (!period) return hh;
  if (period === '下午' || period === '傍晚' || period === '晚上' || period === '夜里' || period === '夜间') return hh < 12 ? hh + 12 : hh;
  if (period === '中午') return hh < 11 ? hh + 12 : hh;
  if (period === '凌晨') return hh === 12 ? 0 : hh;
  return hh;
}

// 单次日期：显式日期 / 相对月 / 明年 / 相对日 / 周X（含 下下周/下周/本周/周X）/ 周末
function dateOf(s, nowP, nowMs, clock, { allowPast = false } = {}) {
  let m = /(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(s);
  if (m) {
    const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
    if (mo < 1 || mo > 12 || d < 1 || d > daysInMonth(y, mo)) return { ok: false, reason: 'bad_date' };
    return { ok: true, y, m: mo, d };
  }
  // 明年/后年/今年 + X月X日
  m = /(明年|后年|今年)?\s*(\d{1,2}|[一二三四五六七八九十]{1,2})\s*月\s*(\d{1,2}|[一二三四五六七八九十]{1,2})\s*[日号]/.exec(s);
  if (m) {
    const mo = cnToNum(m[2]); const d = cnToNum(m[3]);
    if (mo === null || d === null || mo < 1 || mo > 12 || d < 1 || d > 31) return { ok: false, reason: 'bad_date' };
    let y = nowP.y + (m[1] === '明年' ? 1 : m[1] === '后年' ? 2 : 0);
    if (!m[1]) { // 无年份：今年的已过（且无过年份提醒）→ 明年
      const cand = epochOf(y, mo, d, clock ? clock.hh : 0, clock ? clock.mm : 0);
      if (cand < nowMs - 86400000 && !allowPast) y += 1;
    }
    if (d > daysInMonth(y, mo)) return { ok: false, reason: 'bad_date' };
    return { ok: true, y, m: mo, d };
  }
  // 下下个月/下个月/这个月/本月 + X号
  m = /(下下个月|下个月|这个月|本月)\s*(\d{1,2}|[一二三四五六七八九十]{1,2})\s*[号日]/.exec(s);
  if (m) {
    const day = cnToNum(m[2]);
    if (day === null || day < 1 || day > 31) return { ok: false, reason: 'bad_date' };
    const offset = m[1] === '下下个月' ? 2 : m[1] === '下个月' ? 1 : 0;
    let { y, m: mo } = addMonths(nowP, offset);
    if (day > daysInMonth(y, mo)) return { ok: false, reason: 'bad_date' };
    if (offset === 0 && epochOf(y, mo, day, clock ? clock.hh : 0, clock ? clock.mm : 0) < nowMs - 86400000) {
      ({ y, m: mo } = addMonths(nowP, 1));
      if (day > daysInMonth(y, mo)) return { ok: false, reason: 'bad_date' };
    }
    return { ok: true, y, m: mo, d: day };
  }
  // 相对日（含过去）
  const rel = REL_DAY_RE.exec(s);
  if (rel && Object.prototype.hasOwnProperty.call(REL_DAY_OFFSET, rel[1])) {
    return { ok: true, ...addDays(nowP, REL_DAY_OFFSET[rel[1]]) };
  }
  // 周末 / 这周末 / 本周末 / 下周末（周六；若今天周日则本周六已过 → 下周六）
  m = /(下|本|这)?周末/.exec(s);
  if (m) {
    const mod = m[1] || '';
    const idxOf = (wd) => (wd + 6) % 7; // 周一=0..周日=6
    const satIdx = 5;
    const nowIdx = idxOf(nowP.wd);
    let delta = satIdx - nowIdx;
    if (mod === '下') delta = (7 - nowIdx) + satIdx;
    else if (delta < 0) delta += 7;
    else if (delta === 0 && clock && epochOf(nowP.y, nowP.m, nowP.d, clock.hh, clock.mm) < nowMs) delta += 7;
    return { ok: true, ...addDays(nowP, delta) };
  }
  // 周X（下下/下/本/这/无）
  m = /(下下|下|本|这)?(?:周|星期|礼拜)([一二三四五六日天])/.exec(s);
  if (m) {
    const target = WEEKDAYS[m[2]];
    const mod = m[1] || '';
    const idxOf = (wd) => (wd + 6) % 7;
    const nowIdx = idxOf(nowP.wd);
    const targetIdx = idxOf(target);
    let delta;
    if (mod === '下下') delta = (7 - nowIdx) + targetIdx + 7;
    else if (mod === '下') delta = (7 - nowIdx) + targetIdx;
    else {
      delta = targetIdx - nowIdx;
      if (delta < 0) delta += 7;
      if (delta === 0 && clock && epochOf(nowP.y, nowP.m, nowP.d, clock.hh, clock.mm) < nowMs) delta += 7;
    }
    return { ok: true, ...addDays(nowP, delta) };
  }
  return { ok: false, reason: 'no_date' };
}

function stripTitle(s, { period }) {
  let t = String(s || '');
  t = t.replace(NEG_REMIND_RE, ' ');
  t = t.replace(/(?:以后|往后|从(?:今天|明天|下周|现在)?起?|从现在开始|从今往后)/g, ' ');
  // 重复词（先于日期/时刻）
  t = t.replace(/(?:每天早上|每天|每日|每周[一二三四五六日天]?|每星期[一二三四五六日天]?|每月\s*[0-9０-９一二三四五六七八九十]{1,3}\s*[号日]|每个工作日|工作日)/g, ' ');
  // 提前量
  t = t.replace(/提前\s*(?:\d+|[一二两三四五六七八九十]+|半)\s*(?:个)?\s*(?:分钟|小时|个小时|钟头|天)/g, ' ');
  // 提醒词
  t = t.replace(/(?:提醒我|叫醒我|叫我(?:一下|一声)?|喊我(?:一下|一声)?|别忘了|提醒|叫我|喊我)/g, ' ');
  // 日期词（长词优先）
  t = t.replace(/(?:大后天|后天|明天|明早|明晚|今晚|今天|今早|昨天|前天|大前天|昨晚|前晚)/g, ' ');
  t = t.replace(/(?:上上周|上周)(?:周|星期|礼拜)?[一二三四五六日天]?/g, ' ');
  t = t.replace(/(?:上个月|下下个月|下个月|这个月|本月)\s*(?:\d{1,2}|[一二三四五六七八九十]{1,3})\s*[号日]/g, ' ');
  t = t.replace(/(?:明年|后年|今年|去年|前年)/g, ' ');
  t = t.replace(/(?:下下个月|下个月|这个月|本月)\s*(?:\d{1,2}|[一二三四五六七八九十]{1,3})\s*[号日]/g, ' ');
  t = t.replace(/(?:\d{1,2}|[一二三四五六七八九十]{1,3})\s*月\s*(?:\d{1,2}|[一二三四五六七八九十]{1,3})\s*[日号]/g, ' ');
  t = t.replace(/\d{4}[-/.]\d{1,2}[-/.]\d{1,2}/g, ' ');
  t = t.replace(/(?:下下|下|本|这)?周末/g, ' ');
  t = t.replace(/(?:下下|下|本|这)?(?:周|星期|礼拜)[一二三四五六日天]/g, ' ');
  if (period) t = t.replace(period, ' ');
  // 所有钟点 + 区间连接词
  t = t.replace(new RegExp(CLOCK_SRC, 'g'), ' ');
  t = t.replace(/[0-9０-９]{1,2}[:：][0-9０-９]{2}/g, ' ');
  t = t.replace(/[0-9０-９]{1,2}[.．][0-5０-５][0-9０-９]/g, ' '); // R10.2 点号时间 8.30
  t = t.replace(/(?:到|至)\s*(?=[\s，,。]|$)/g, ' ');
  t = t.replace(/(?:一下|一声|这个点|的时候|开始)/g, ' ');
  t = t.replace(/[，,。.!！？?～~；;：:\s]+/g, ' ').trim();
  t = t.replace(/^(?:ok|OK|Ok|好的|好|嗯|行|可以)[，,。.!！\s]*/g, ' ');
  t = t.replace(/^\s+/g, '');
  t = t.replace(/(?:今天)?也要推送?/g, ' ');
  t = t.replace(/^(?:(?:请|麻烦|你|帮我|给我|我|要|得|想|准备|记一下|记下|记住|以后|往后|的|把|给|去|在|到|和|跟|还有)+)+/g, '');
  t = t.replace(/^\s+/g, '');
  t = t.replace(/(?:吧|啊|哦|呀|了|哈|呢|嘛)+$/g, '');
  t = t.trim();
  if (!t || /^(?:提醒|日程|安排|事情|事)$/.test(t)) return '';
  return t.slice(0, 60);
}

export function parsePastStatement(text, { nowMs = Date.now() } = {}) {
  const s = String(text || '').trim();
  if (!s || !PAST_RE.test(s)) return null;
  const now = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  const nowP = shanghaiOf(now);
  // 上个月 X 号 / 上周X 单独处理（dateOf 的 周X 分支默认“最近未来”；过去语义另算）
  let ymd = null;
  let m;
  if ((m = /上个月\s*(\d{1,2}|[一二三四五六七八九十]{1,2})\s*[号日]/.exec(s))) {
    const day = cnToNum(m[1]);
    if (day && day >= 1 && day <= 31) {
      const { y, m: mo } = addMonths(nowP, -1);
      if (day <= daysInMonth(y, mo)) ymd = { y, m: mo, d: day };
    }
  } else if ((m = /(上上周|上周)(?:周|星期|礼拜)?([一二三四五六日天])/.exec(s))) {
    const target = WEEKDAYS[m[2]];
    const idxOf = (wd) => (wd + 6) % 7;
    const nowIdx = idxOf(nowP.wd);
    let delta = target - 0;
    const targetIdx = idxOf(target);
    delta = targetIdx - nowIdx;
    if (delta >= 0) delta -= 7; // 本周该日还没到（或今天）→ 上周
    if (m[1] === '上上周') delta -= 7;
    ymd = addDays(nowP, delta);
  } else if ((m = /(去年)\s*(?:(\d{1,2}|[一二三四五六七八九十]{1,2})\s*月\s*(\d{1,2}|[一二三四五六七八九十]{1,2})\s*[日号])?/.exec(s))) {
    const y = nowP.y - 1;
    const mo = m[2] ? cnToNum(m[2]) : nowP.m;
    const d = m[3] ? cnToNum(m[3]) : 1;
    if (mo >= 1 && mo <= 12 && d >= 1 && d <= daysInMonth(y, mo)) ymd = { y, m: mo, d };
  } else {
    const r = REL_DAY_RE.exec(s);
    if (r && Object.prototype.hasOwnProperty.call(REL_DAY_OFFSET, r[1])) ymd = addDays(nowP, REL_DAY_OFFSET[r[1]]);
  }
  if (!ymd) return null;
  const ct = clockTokens(s);
  let clock = ct && !ct.bad && ct.tokens && ct.tokens.length ? ct.tokens[0] : null;
  const period = (PERIOD_RE.exec(s) || [])[1] || null;
  // 「今晚/明晚/昨晚」隐含晚上，「明早/今早」隐含早上（否则 8 点会当 08:00）
  const periodEff = period || (/今晚|明晚|昨晚/.test(s) ? '晚上' : /明早|今早/.test(s) ? '早上' : null);
  if (!clock && period && Object.prototype.hasOwnProperty.call(PERIOD_DEFAULT_HOUR, period)) clock = { hh: PERIOD_DEFAULT_HOUR[period], mm: 0 };
  const hh = clock ? applyPeriod(periodEff, clock.hh) : 0;
  const mm = clock ? clock.mm : 0;
  const start = isoOf(ymd.y, ymd.m, ymd.d, hh, mm);
  const title = stripTitle(s, { period }) || '';
  return { start, allDay: !clock, title, humanWhen: humanWhen(start, { allDay: !clock }) };
}

// 只说日期没说钟点的提醒默认几点响（收敛 T3）
export const DEFAULT_REMINDER_HOUR = 9;

export function parseWorkTime(text, { nowMs = Date.now() } = {}) {
  const s = String(text || '').trim();
  if (!s) return { ok: false, reason: 'no_time' };
  const now = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  const nowP = shanghaiOf(now);

  // 0) 过去时（明确过去词）→ 交调用方给说明，不建日程/任务
  if (PAST_RE.test(s) && !NEG_REMIND_RE.test(s)) {
    const past = parsePastStatement(s, { nowMs: now });
    return { ok: false, reason: 'past', past };
  }
  // 0b) 不支持的周期（每两周/每N天/每小时/每隔…）→ 明确回执/追问，绝不误建
  const unsupported = UNSUPPORTED_RECURRENCE_RE.exec(s);
  if (unsupported && !/每周[一二三四五六日天]?|每星期|每天|每日|每月/.test(s.replace(unsupported[0], ''))) {
    return { ok: false, reason: 'unsupported_recurrence', label: unsupported[0] };
  }
  // 每两周/每N周 即使带 周X 也走 unsupported（不误当每周）
  if (unsupported && /每\s*(?:两|二|三|四|五|六|七|八|九|十|[0-9]{1,2})\s*(?:周|个?星期)/.test(unsupported[0])) {
    return { ok: false, reason: 'unsupported_recurrence', label: unsupported[0] };
  }

  // 2026-12-15（R8.8）：相对时长提醒——「一分钟后提醒我睡觉」「1分钟后提醒我喝水」「十分钟后提醒我…」「过一分钟…」「一小时后…」。
  // 之前只认日期+钟点 → 这类话 parseWorkTime 失败，被当 task 进模型/草案卡（时间待确认）。这里直接换算成事件时刻（now + N 分钟/小时），
  // 带提醒词 → routeIntent=event → 聊天层规则分支 workActions.performEvent 确定性落库+挂准点提醒，30s 内到点推送。
  {
    const rel = /(\d+|[零一二两三四五六七八九十百两]+)\s*(?:个)?\s*(秒钟?|分钟|分|小时|钟头)\s*(?:后|之后|以后|过后)/.exec(s)
      || /过\s*(\d+|[零一二两三四五六七八九十百两]+)\s*(?:个)?\s*(秒钟?|分钟|分|小时|钟头)/.exec(s);
    if (rel) {
      const n = cnToNum(rel[1]);
      if (n !== null && n > 0) {
        const unit = rel[2];
        const isSecond = unit === '秒钟' || unit === '秒';
        const isHour = unit === '小时' || unit === '钟头';
        const deltaMs = isSecond ? n * 1000 : (isHour ? n * 3600000 : n * 60000);
        if (deltaMs >= 1000 && deltaMs <= 7 * 24 * 3600000) {
          const hasRem = REMIND_WORD_RE.test(s.replace(NEG_REMIND_RE, ' '));
          const startMs = now + deltaMs;
          const start = new Date(startMs).toISOString();
          const title = stripTitle(s.replace(rel[0], ' '), { period: null }) || (hasRem ? '提醒' : '日程');
          // 纯提醒只设一个时间点，不再虚构「start–start+1分钟」的区间；
          // 非提醒类相对事项仍保留 1 分钟默认时长。
          return { ok: true, kind: 'event', title, start, ...(hasRem ? {} : { end: new Date(startMs + 60000).toISOString() }), allDay: false, hasReminderWord: hasRem, reminders: hasRem ? [{ minutesBefore: 0 }] : [], relativeMs: deltaMs };
        }
      }
    }
  }

  // ---- 重复（Routine）----
  let repeat = null;
  let m;
  if (/(?:每天|每日)/.test(s)) repeat = { type: 'daily' };
  else if (/(?:每周|每星期)/.test(s)) {
    m = /(?:每周|每星期)\s*([一二三四五六日天])?/.exec(s);
    const wd = m && m[1] ? WEEKDAYS[m[1]] : null;
    repeat = { type: 'weekly', days: wd === null ? [0, 1, 2, 3, 4, 5, 6] : [wd] };
  } else if (/每月/.test(s)) {
    m = /每月\s*([0-9０-９]{1,2}|[一二三四五六七八九十]{1,3})\s*[号日]/.exec(s);
    const day = m ? cnToNum(m[1]) : null;
    if (day !== null && day >= 1 && day <= 31) repeat = { type: 'monthly', day };
  } else if (/(?:每个工作日|工作日)/.test(s)) repeat = { type: 'weekly', days: [1, 2, 3, 4, 5] };

  // ---- 钟点（单时刻 / 区间）----
  const ct = clockTokens(s);
  if (ct.bad) return { ok: false, reason: 'bad_time' };
  const tokens = ct.tokens || [];
  let startClock = null; let endClock = null;
  if (tokens.length >= 2) {
    const between = s.slice(tokens[0].index + tokens[0].length, tokens[1].index);
    if (RANGE_SEP_RE.test(between)) { startClock = tokens[0]; endClock = tokens[1]; }
    else startClock = tokens[0];
  } else if (tokens.length === 1) startClock = tokens[0];
  const period = (PERIOD_RE.exec(s) || [])[1] || (/今晚|明晚|昨晚/.test(s) ? '晚上' : /明早|今早/.test(s) ? '早上' : null);
  let clock = startClock;
  if (!clock && tokens.length === 0 && period && Object.prototype.hasOwnProperty.call(PERIOD_DEFAULT_HOUR, period)) {
    clock = { hh: PERIOD_DEFAULT_HOUR[period], mm: 0 };
  }
  // 无日期且无周期、只有"9点"类似：保留 clock 供 no_date 判定
  const hasReminderWord = REMIND_WORD_RE.test(s.replace(NEG_REMIND_RE, ' '));
  const explicitLead = /提前\s*([0-9０-９]{1,3}|[一二两三四五六七八九十]{1,3}|半)\s*(?:个)?\s*(分钟|小时|个小时|钟头|天)/.exec(s);
  const reminders = [];
  if (explicitLead) {
    const n = cnToNum(explicitLead[1]);
    if (n !== null && n > 0) {
      const unit = explicitLead[2];
      const mins = Math.round(n * (unit === '分钟' ? 1 : unit === '天' ? 24 * 60 : 60));
      if (mins > 0 && mins <= 7 * 24 * 60) reminders.push({ minutesBefore: mins });
    }
  } else if (hasReminderWord) reminders.push({ minutesBefore: 0 });

  if (repeat) {
    if (!clock) return { ok: false, reason: 'no_time' };
    const hh = applyPeriod(period, clock.hh);
    const at = pad2(hh) + ':' + pad2(clock.mm);
    const schedule = repeat.type === 'daily' ? { type: 'daily', at }
      : repeat.type === 'weekly' ? { type: 'weekly', at, days: repeat.days.slice().sort((a, b) => a - b) }
      : { type: 'monthly', at, day: repeat.day };
    const title = stripTitle(s, { period }) || '提醒';
    return { ok: true, kind: 'routine', title, repeat: schedule, hasReminderWord, reminders, allDay: false };
  }

  // ---- 一次性事件（Event）----
  const date = dateOf(s, nowP, now, clock);
  if (!date.ok) {
    if (date.reason === 'no_date') {
      return { ok: false, reason: 'no_date', hasClock: !!clock, hasRange: !!endClock, hasReminderWord };
    }
    return { ok: false, reason: date.reason || 'bad_date' };
  }
  const hhRaw = clock ? clock.hh : (startClock ? startClock.hh : 0);
  const hh = clock ? applyPeriod(period, hhRaw) : 0;
  const mm = clock ? clock.mm : 0;
  if (clock && hh > 23) return { ok: false, reason: 'bad_time' };
  // 2026-12-19 收敛 T3：只给了日期的提醒（「明天提醒我交电费」「周五提醒我交房租」）此前是全天日程 + 准点提醒 → 半夜 0:00 响。
  // 改为当天早上 9:00 的定时提醒，并标 defaultClock，回执里说明「没说几点，先按早上 9 点」。纯日程（无提醒词）仍是全天。
  const defaultClock = !clock && !endClock && hasReminderWord;
  const start = defaultClock ? isoOf(date.y, date.m, date.d, DEFAULT_REMINDER_HOUR, 0) : isoOf(date.y, date.m, date.d, hh, mm);
  let end = null;
  let allDay = !clock && !defaultClock;
  if (endClock) {
    const ehh = applyPeriod(period, endClock.hh);
    const emm = endClock.mm;
    if (ehh > 23) return { ok: false, reason: 'bad_time' };
    let endMs = epochOf(date.y, date.m, date.d, ehh, emm);
    const startMs = Date.parse(start);
    if (endMs <= startMs) {
      // 跨午夜或时段写反：尝试按次日；仍不合理则丢 end 并交给调用方追问
      if (ehh < 12) endMs = epochOf(date.y, date.m, date.d + 1, ehh, emm);
      if (endMs <= startMs) return { ok: false, reason: 'bad_time' };
    }
    end = new Date(endMs).toISOString();
    allDay = false;
  }
  // 唯一时刻 + 时段但无具体钟点：dateOf 用的是 clock（已含默认时段钟点）→ 若 clock 为空且 allDay，则用上面 hh=0
  const title = stripTitle(s, { period }) || (hasReminderWord ? '提醒' : '日程');
  return { ok: true, kind: 'event', title, start, ...(end ? { end } : {}), allDay, hasReminderWord, reminders, ...(defaultClock ? { defaultClock: true } : {}) };
}

// 给回执用的人话时间：2026-12-15 09:00 → 「12月15日（周二） 9:00」（全天 → 「…全天」）
export function humanWhen(iso, { allDay = false } = {}) {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  const p = shanghaiOf(ms);
  const wd = '日一二三四五六'[p.wd];
  const head = p.m + '月' + p.d + '日（周' + wd + '）';
  if (allDay) return head + '全天';
  return head + ' ' + p.hh + ':' + pad2(p.mm) + (p.ss ? ':' + pad2(p.ss) : '');
}

// ---- 追问回复解析（P0-1：「要提前提醒吗？」的答复；纯函数，配合 workFollowupStore 使用）----
const AFFIRM_RE = /^(?:要|要的|好的?|好呀|好吧|行|行吧|可以|可以的|可以呀|嗯+|嗯嗯|需要|设吧|设|提醒吧|要提前提醒|提前提醒吧?|好的谢谢|好谢谢|那就设吧|那就提前提醒吧?)[。！!～~，,\s]*$/u;
const DECLINE_RE = /^(?:不用|不用了|不要|不要了|不需要|算了|别设了?|不必了?|不用提醒了?|不要提醒了?|不用设了?|没事|不用啦|不要啦|打消|取消吧)[。！!～~，,\s]*$/u;
const LEAD_PREFIX = '(?:好的?|嗯+|行|可以|那|要|那就|就|嗯嗯|也行)?[，,、\\s]*';
const LEAD_MIN_RE = new RegExp('^' + LEAD_PREFIX + '(?:提前|早)\\s*(\\d{1,3}|[二两三四五六七八九十]{1,3}|半)\\s*(?:个)?\\s*(分钟|小时|个小时|钟头|天)?\\s*(?:提醒我?|叫我|喊我|通知我)?(?:吧|啊|哦)?[。！!～~，,\\s]*$', 'u');
const LEAD_CLOCK_RE = new RegExp('^' + LEAD_PREFIX + '(?:(\\d{1,2}|[零〇一二两三四五六七八九十]{1,3})\\s*[点时](?:\\s*(半|一刻|三刻|(\\d{1,2})\\s*分?))?|(\\d{1,2})[:：](\\d{2}))\\s*(?:提醒我?|叫我|喊我|通知我)(?:吧|啊|哦)?[。！!～~，,\\s]*$', 'u');

export function parseFollowupReply(text, { nowMs = Date.now(), eventStart = null } = {}) {
  const s = String(text || '').trim();
  if (!s) return null;
  const startMs = Date.parse(String(eventStart || ''));
  // 1) 提前X（分钟|小时|天|半小时）
  let m = LEAD_MIN_RE.exec(s);
  if (m) {
    const n = cnToNum(m[1]);
    const unit = m[2] || '分钟';
    if (n === null || n <= 0) return { kind: 'invalid', message: '提前量没听清——说「提前15分钟」或「提前1小时」都行。' };
    const mins = Math.round(n * (unit === '分钟' ? 1 : unit === '天' ? 24 * 60 : 60));
    if (!(mins > 0) || mins > 7 * 24 * 60) return { kind: 'invalid', message: '提前量有点大（最多提前 7 天），换个小点的？' };
    return { kind: 'lead', minutesBefore: mins };
  }
  // 2) 「8点半提醒我」→ 按事件当天反推
  m = LEAD_CLOCK_RE.exec(s);
  if (m) {
    let hh = m[1] !== undefined ? cnToNum(m[1]) : cnToNum(m[4]);
    let mm = 0;
    if (m[2] === '半') mm = 30;
    else if (m[2] === '一刻') mm = 15;
    else if (m[2] === '三刻') mm = 45;
    else if (m[3] !== undefined) mm = cnToNum(m[3]);
    else if (m[5] !== undefined) mm = cnToNum(m[5]);
    if (hh === null || mm === null || hh < 0 || hh > 23 || mm < 0 || mm > 59) return { kind: 'invalid', message: '提醒时间没听清，说「提前15分钟」或「8点半提醒我」。' };
    if (!Number.isFinite(startMs)) return { kind: 'invalid', message: '这条日程时间不明确，先不设提前提醒。' };
    const sp = shanghaiOf(startMs);
    let fireMs = epochOf(sp.y, sp.m, sp.d, hh, mm);
    if (fireMs > startMs) {
      if (hh >= 12 || mm > 0) {
        // 当天该钟点晚于日程开始 → 说明用户说的是更早的钟点但写成了更晚？不猜，追问
        return { kind: 'invalid', message: '提醒时间要在日程开始之前（' + humanWhen(eventStart) + ' 开始）；比如「提前15分钟」或「8点半提醒我」。' };
      }
    }
    if (fireMs === startMs) return { kind: 'lead', minutesBefore: 0, atStart: true };
    const mins = Math.round((startMs - fireMs) / 60000);
    if (mins <= 0 || mins > 7 * 24 * 60) return { kind: 'invalid', message: '提醒时间要在日程开始之前（' + humanWhen(eventStart) + ' 开始）；比如「提前15分钟」或「8点半提醒我」。' };
    return { kind: 'lead', minutesBefore: mins, clock: pad2(hh) + ':' + pad2(mm) };
  }
  // 3) 明确同意 / 拒绝（含「好的，提前提醒吧」）
  if (AFFIRM_RE.test(s)) return { kind: 'affirm' };
  if (DECLINE_RE.test(s)) return { kind: 'decline' };
  const core = s.replace(/^(?:嗯+|好的?|好呀|行吧?|可以|那|要|那就)[，,、\s]*/u, '').replace(/[。！!～~，,\s]+$/u, '').trim();
  if (/^(?:提前提醒|提醒|提醒吧|提前提醒吧|设提醒|设个提醒|提前一点)$/u.test(core)) return { kind: 'affirm' };
  if (/^(?:不用了?|不要了?|不需要了?|算了|别设了?|不用提醒了?|取消)$/u.test(core)) return { kind: 'decline' };
  return null;
}

// 默认提前量（「要」）：提前 15 分钟；若日程 15 分钟内就要开始 → 准点（0）
export function defaultLeadMinutes(eventStart, { nowMs = Date.now() } = {}) {
  const startMs = Date.parse(String(eventStart || ''));
  if (!Number.isFinite(startMs)) return 15;
  const left = Math.floor((startMs - nowMs) / 60000);
  if (left <= 0) return null; // 已过/已到点
  return left >= 15 ? 15 : 0;
}

export default { parseWorkTime, parsePastStatement, parseFollowupReply, defaultLeadMinutes, humanWhen, cnToNum };
