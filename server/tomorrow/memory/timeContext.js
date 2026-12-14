// P0-2 时间归一（2026-12-13，xagent NormalizeTime 口径 + 3.0「时间戳程序生成」原则）：
// 「判归智能体、做归程序」——LLM 负责挑出记忆内容，程序负责把相对时间机械归一成显式日期。
// 口径（严格对齐 xagent）：
//   · 相对词只支持 前天/昨天/今天/明天/后天（以 anchorAt 的业务日期为唯一锚）；
//   · 显式日期：YYYY[-/年]M[-/月]D[日号]、N月N日、N号、周几（取锚点之后最近的那个）；
//   · 时段/钟点词（凌晨/早上/上午/中午/下午/晚上/深夜 + N点/N点半）→ precision='datetime'；
//   · 循环词（每天/每周/每两周/每月）→ precision='recurrence'（不落单日，给 nextDate）；
//   · N天/周/个月后 → 可精确换算，resolved；
//   · 其余（下周/月底/下个月/过几天/这周末…）→ status='unconfirmed'：不得当确定事实直写。
// 纯函数、零依赖；时区与 businessDay 同口径（TOMORROW_BUSINESS_TZ 可覆盖，默认 Asia/Shanghai）。
import { businessTimeZone, businessDayKey } from '../businessDay.js';

export const DEFAULT_TIMEZONE = 'Asia/Shanghai';

export function timezoneOf(env = process.env) {
  // 与 businessDay 同一口径：TOMORROW_BUSINESS_TZ 覆盖，默认 Asia/Shanghai；非法时区回落默认。
  const tz = businessTimeZone(env);
  try {
    if (tz) new Intl.DateTimeFormat('en', { timeZone: tz }); // 非法时区会抛
    return tz || DEFAULT_TIMEZONE;
  } catch {
    return DEFAULT_TIMEZONE;
  }
}

// 锚点日期（业务时区）：从 businessDay 的 now 文本解析，保证与注入时钟同源。
export function anchorDateOf(anchorAt = Date.now(), timezone = DEFAULT_TIMEZONE) {
  return businessDayKey(anchorAt, timezone); // YYYY-MM-DD（业务时区，与注入时钟同源）
}

const pad = (n) => String(n).padStart(2, '0');

export function addDays(dateStr, days) {
  const d = new Date(dateStr + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

// 周几：返回锚点之后（含当天）最近的那个 weekday（0=周日…6=周六）的日期
export function nextWeekdayOf(dateStr, weekday) {
  const d = new Date(dateStr + 'T00:00:00Z');
  const offset = (weekday - d.getUTCDay() + 7) % 7;
  return addDays(dateStr, offset);
}

const WEEKDAY = { 日: 0, 天: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6 };
const RELATIVE = { 前天: -2, 昨天: -1, 今天: 0, 明天: 1, 后天: 2 };

const PERIOD_BASE = { 凌晨: 0, 早上: 8, 早: 8, 上午: 9, 中午: 12, 下午: 14, 晚上: 19, 晚: 19, 夜里: 21, 深夜: 22 };

// N点/N点半 在时段词下的 24 小时换算：上午/早上原样；中午 12 点特殊；下午/晚上/深夜 +12（12 点除外）。
function hourWithPeriod(period, hour, half) {
  if (period === '凌晨') return hour === 12 ? 0 : hour;
  if (period === '早上' || period === '早' || period === '上午') return hour === 12 ? 12 : hour;
  if (period === '中午') return hour === 12 ? 12 : hour + 12;
  return hour === 12 ? 0 : hour + 12; // 晚上12点/深夜12点 = 0 点；其余 +12
}

// 钟点归一：优先看时段词，再叠加「N点/N点半/N:MM」；只有钟点没有时段词 → 原样保留（歧义不猜）。
function clockOf(text) {
  const period = Object.keys(PERIOD_BASE).find((p) => text.includes(p)) || null;
  const m = text.match(/([0-2]?[0-9])\s*[点时](半)?|([0-1]?[0-9]|2[0-3]):([0-5][0-9])/);
  if (!period && !m) return { clock: null, matched: null };
  if (m && m[4] !== undefined) return { clock: pad(m[3]) + ':' + pad(m[4]), matched: m[0] };
  if (period && m) {
    const hour = hourWithPeriod(period, Number(m[1]), !!m[2]);
    return { clock: pad(hour % 24) + (m[2] ? ':30' : ':00'), matched: m[0] };
  }
  if (period) return { clock: pad(PERIOD_BASE[period]) + ':00', matched: period };
  return { clock: null, matched: m ? m[0] : null };
}

/**
 * 归一一段文本里的时间表达。
 * @param {string} text 事实正文
 * @param {{anchorAt?: number, timezone?: string}} opts
 * @returns {{status:'none'} | {status:'resolved', date: string|null, precision: 'date'|'datetime'|'recurrence', timezone: string, recurrence: string|null, nextDate: string|null, clock: string|null, matched: string} | {status:'unconfirmed', matched: string, reason: string}}
 */
export function normalizeTimeContext(text, { anchorAt = Date.now(), timezone = DEFAULT_TIMEZONE } = {}) {
  const s = String(text || '');
  const today = anchorDateOf(anchorAt, timezone);

  // 1) 明确不支持的模糊表达 → unconfirmed（严格对齐 xagent：不支持就拒绝，不猜）
  const UNSUPPORTED = /下周|下下周|这周末|周末|(?<!每)月底|(?<!每)月初|年底|年初|下个月|下月|明年|过几天|过两天|大后天|这周|上周|上上周|本月|这几天|最近|快了|马上|到时候|回头|再说/;
  const fuzzy = UNSUPPORTED.exec(s);
  if (fuzzy) return { status: 'unconfirmed', matched: fuzzy[0], reason: 'unsupported_relative' };

  // 2) N天/周/个月后 → 精确换算
  let m = s.match(/([0-9一两俩二三四五六七八九十]{1,2})\s*(天|周|个?月)\s*[后以后]/);
  if (m) {
    const n = Number(/[0-9]/.test(m[1]) ? m[1] : { 一: 1, 二: 2, 两: 2, 俩: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 }[m[1]] || NaN);
    if (Number.isFinite(n) && n >= 1 && n <= 60) {
      const unit = m[2];
      const d = new Date(today + 'T00:00:00Z');
      if (unit === '天') d.setUTCDate(d.getUTCDate() + n);
      else if (unit === '周') d.setUTCDate(d.getUTCDate() + n * 7);
      else d.setUTCMonth(d.getUTCMonth() + n);
      const { clock, matched: clockMatch } = clockOf(s);
      return { status: 'resolved', date: d.toISOString().slice(0, 10), precision: clock ? 'datetime' : 'date', timezone, recurrence: null, nextDate: null, clock, matched: m[0] + (clockMatch ? clockMatch : '') };
    }
  }

  // 3) 循环词 → recurrence
  const rec = /每天|每日/.test(s) ? 'daily' : /每两周|隔周|每两星期/.test(s) ? 'biweekly' : /每周|每星期/.test(s) ? 'weekly' : /每月|每个月|每月底/.test(s) ? 'monthly' : null;
  if (rec) {
    let nextDate = null;
    if (rec === 'daily') nextDate = addDays(today, 1);
    else if (rec === 'weekly') {
      const wd = s.match(/每(?:周|星期)([日一二三四五六天])/);
      nextDate = nextWeekdayOf(today, wd ? WEEKDAY[wd[1]] : new Date(today + 'T00:00:00Z').getUTCDay());
      if (!wd) nextDate = addDays(today, 7);
    }
    return { status: 'resolved', date: null, precision: 'recurrence', timezone, recurrence: rec, nextDate, clock: null, matched: /每天|每日|每两周|隔周|每周|每星期|每月|每个月|每月底/.exec(s)[0] };
  }

  // 4) 相对词（前天~后天）
  for (const [word, delta] of Object.entries(RELATIVE)) {
    if (s.includes(word)) {
      const { clock, matched: clockMatch } = clockOf(s);
      return { status: 'resolved', date: addDays(today, delta), precision: clock ? 'datetime' : 'date', timezone, recurrence: null, nextDate: null, clock, matched: word + (clockMatch ? clockMatch : '') };
    }
  }

  // 5) 显式日期：YYYY-MM-DD / YYYY年M月D日 / M月D日 / N号 / 周几
  {
    const ymd = s.match(/(20\d{2})[-/年](\d{1,2})[-/月](\d{1,2})[日号]?/);
    const md = s.match(/(\d{1,2})月(\d{1,2})[日号]/);
    const year = ymd ? Number(ymd[1]) : null;
    const month = ymd ? Number(ymd[2]) : (md ? Number(md[1]) : NaN);
    const day = ymd ? Number(ymd[3]) : (md ? Number(md[2]) : NaN);
    const matched = ymd ? ymd[0] : (md ? md[0] : null);
    if (matched && month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      let date = `${year ?? new Date(today + 'T00:00:00Z').getUTCFullYear()}-${pad(month)}-${pad(day)}`;
      if (!year && date < today) {
        // 无年份的日期已过：按月/按年顺延（12月3号 在 12月13号之后说 → 明年；3号 在 13号之后说 → 下月）
        if (s.includes('月')) date = `${new Date(today + 'T00:00:00Z').getUTCFullYear() + 1}-${pad(month)}-${pad(day)}`;
        else {
          const d = new Date(today + 'T00:00:00Z');
          d.setUTCMonth(d.getUTCMonth() + 1);
          date = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(day)}`;
        }
      }
      const { clock, matched: clockMatch } = clockOf(s);
      return { status: 'resolved', date, precision: clock ? 'datetime' : 'date', timezone, recurrence: null, nextDate: null, clock, matched: matched + (clockMatch ? clockMatch : '') };
    }
  }
  // 5b) 裸「N号」（无月）：本月 N 号；已过 → 下月
  m = s.match(/(?<!\d)(\d{1,2})\s*[日号]/);
  if (m) {
    const day = Number(m[1]);
    if (day >= 1 && day <= 31) {
      const d = new Date(today + 'T00:00:00Z');
      let date = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(day)}`;
      if (date < today) {
        d.setUTCMonth(d.getUTCMonth() + 1);
        date = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(day)}`;
      }
      const { clock, matched: clockMatch } = clockOf(s);
      return { status: 'resolved', date, precision: clock ? 'datetime' : 'date', timezone, recurrence: null, nextDate: null, clock, matched: m[0] + (clockMatch ? clockMatch : '') };
    }
  }
  const wd = s.match(/周([日一二三四五六天])/);
  if (wd) {
    const { clock, matched: clockMatch } = clockOf(s);
    return { status: 'resolved', date: nextWeekdayOf(today, WEEKDAY[wd[1]]), precision: clock ? 'datetime' : 'date', timezone, recurrence: null, nextDate: null, clock, matched: wd[0] + (clockMatch ? clockMatch : '') };
  }

  return { status: 'none' };
}

// 注入/展示用：把归一结果渲染成确定文字；unconfirmed 显式标注「时间待定」，绝不装作确定日期。
export function timeMarkOf(timeContext) {
  if (!timeContext) return '';
  if (timeContext.status === 'unconfirmed') return '（时间待定）';
  if (timeContext.status === 'resolved' && timeContext.precision === 'recurrence') {
    return '（每' + { daily: '天', weekly: '周', biweekly: '两周', monthly: '月' }[timeContext.recurrence] + (timeContext.nextDate ? '，最近 ' + timeContext.nextDate : '') + '）';
  }
  if (timeContext.status === 'resolved' && timeContext.date) return '（' + timeContext.date + '）';
  return '';
}

// 候选事实装配：给候选附上 timeContext；时间说不清 → timeUnconfirmed 且确定性降级 inferred（不得当确定事实直写/直提交）。
export function attachTimeContext(fact, { anchorAt = Date.now(), timezone = DEFAULT_TIMEZONE } = {}) {
  if (!fact || typeof fact !== 'object') return fact;
  const ctx = normalizeTimeContext(String(fact.text || ''), { anchorAt, timezone });
  const out = { ...fact };
  if (ctx.status === 'none') return out;
  out.timeContext = ctx;
  if (ctx.status === 'unconfirmed') {
    out.timeUnconfirmed = true;
    if (out.certainty === 'stated') out.certainty = 'inferred'; // 时间没定死的不算“亲口确定的”
  }
  return out;
}
