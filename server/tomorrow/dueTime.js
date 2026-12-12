// dueTime.js —— 阶段 A 时间结构化（2026-11-30）：把事项的中文 when（「明天下午三点」）算成 dueAt。纯函数、零 IO。
// （口径单一来源 = 本文件 dueOf（when→dueAt 唯一计算）；rules.js 的 DAY/SLOT/CLOCK_RE 仅负责拆句取 when，为兼容保留，勿合并）
// 读时计算（不改冻结草案、不加迁移）：基准时间 = 任务创建时间（「明天」相对于你说话那天）。
// 红线（不编造）：
//   只有时刻/时段/日的部分才算；完全没时间 → null（保持「时间待确认」）。
//   precision：'minute'（有时刻）| 'slot'（只到时段，取时段代表时刻）| 'day'（只到日，取当天 09:00）| 'week'（本周/下周，取周日 23:59）
//   slot/day/week 精度的过期判断宽限到次日 0 点（「明天下午」→14:00，19:00 看时不显示已过期）。
// 默认时刻规则（DSH 2026-12-07，Today 口径；完整规则/依据/跨时区口径见 docs/plan/时间默认规则-20261207.md）：
//   只有日期 → 当天 09:00（Today 定时任务官方默认「工作日 9:00」是旁证；旧口径 23:59 会把「下周三」拖到半夜提醒）。
//   只有时段 → 时段代表时刻（SLOT_DEFAULT）；若该时刻已过（相对基准，如当天下午才说「今天上午」）→ 退回时段结束（SLOT_END，旧口径），
//     避免默认时刻落在过去；时段结束也过了 → 退回当日结束。
//   截止词（前/之前/以前，与 rules.js DEADLINE 同口径）→ 不取默认时刻，保持「该日/该时段结束」（旧口径）：
//     「下周三前」= 周三结束前、「明天下午前」= 下午结束。
//   只有日期且当天 09:00 已过（如下午才说「今天」）→ 退回当天 23:59（旧口径，不把当天事项一创建就判成过去）。
//   本周/下周/月底 = 范围词，取范围结束 23:59（期限语义，不是「某天几点」），不取默认时刻。
// 只认「今天及以后」的日词（前天/昨天是过去，任务不该以过去日为期限）；「大后天」必须收进来：
// 旧实现按对象键序 find，`'我大后天要面试'.includes('后天')` 先命中 → 大后天被算成后天（temporal-009 根因之一）。
const DAY_OFFSET = { 大后天: 3, 今天: 0, 明天: 1, 后天: 2 };
// 匹配按词长从长到短，避免短词抢走长词（「大后天」先于「后天」；与 rules.js DAY 的「大后天须在后天前」同口径）
const DAY_WORDS = Object.keys(DAY_OFFSET).sort((a, b) => b.length - a.length);
// 时段「结束」旧口径（截止词 / 默认时刻已过时兜底）：凌晨6 早上9 上午12 中午14 下午18 傍晚19 晚上22 夜里24
const SLOT_END = { 凌晨: 6, 早上: 9, 上午: 12, 中午: 14, 下午: 18, 傍晚: 19, 晚上: 22, 夜里: 24 };
// 时段「代表时刻」默认口径（Today 口径 + 常识）：凌晨5 早上8 上午10 中午12 下午14 傍晚18 晚上19 夜里22
const SLOT_DEFAULT = { 凌晨: 5, 早上: 8, 上午: 10, 中午: 12, 下午: 14, 傍晚: 18, 晚上: 19, 夜里: 22 };
const DATE_DEFAULT_HOUR = 9; // 只有日期 → 当天 09:00
const DATE_DEFAULT_MINUTE = 0;
// 截止词与 rules.js DEADLINE 同口径：「前台/前面/前往」等不是截止
const DEADLINE_RE = /(?:之前|以前|前)(?![台面往天门夫任辈景途排方进后])/;
// 2026-12-12 相对时间（演示翻车修复）：「一分钟后 / N分钟后 / 半小时后 / N小时后」。
// 这些是"从现在起算"，不是日历日词——必须在日词分支之前处理，否则「一分钟后」会被当成"没时间"。
const REL_MIN_RE = /(\d{1,3}|[零一二两三四五六七八九十]{1,3})\s*分钟(?:后|之后|以后|内)/;
const REL_HOUR_RE = /(\d{1,2}|[零一二两三四五六七八九十]{1,3})\s*(?:个)?小时(?:后|之后|以后|内)/;
const REL_HALF_RE = /半(?:个)?小时(?:后|之后|以后|内)/;
const PM_SLOTS = new Set(['下午', '傍晚', '晚上', '夜里']);
const CN = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };

export function cnNum(s) {
  if (/^\d+$/.test(s)) return Number(s);
  if (!s) return NaN;
  if (s === '十') return 10;
  if (s[0] === '十') return 10 + (CN[s[1]] ?? 0);
  if (s.length === 2 && s[1] === '十') return CN[s[0]] * 10;
  if (s.length === 3 && s[1] === '十') return CN[s[0]] * 10 + CN[s[2]];
  return s.length === 1 && s in CN ? CN[s] : NaN;
}

function startOfDay(ms) { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); }
function localTime(ms, hour, minute = 0) {
  const d = new Date(ms);
  return d.setHours(hour, minute, 0, 0);
}
function endOfDay(ms, precision) {
  return { dueAt: localTime(ms, 23, 59), precision, graceUntil: localTime(ms, 24) };
}
// 默认时刻结果：dueAt 取指定钟点，宽限到次日 0 点（slot/day 精度不把「当天过了默认点」判成过期）
function defaultMoment(ms, hour, precision) {
  return { dueAt: localTime(ms, hour, DATE_DEFAULT_MINUTE), precision, graceUntil: localTime(ms, 24) };
}

function parseClock(t) {
  let m = /(\d{1,2})\s*[:：]\s*(\d{2})/.exec(t);
  if (m) return { h: Number(m[1]), min: Number(m[2]) };
  m = /([零一二两三四五六七八九十\d]{1,3})\s*[点时]\s*(半|一刻|三刻|([零一二三四五六七八九十\d]{1,3})\s*分?)?/.exec(t);
  if (!m) return null;
  const h = cnNum(m[1]);
  if (!Number.isFinite(h) || h > 24) return null;
  let min = 0;
  if (m[2] === '半') min = 30; else if (m[2] === '一刻') min = 15; else if (m[2] === '三刻') min = 45; else if (m[3]) min = cnNum(m[3]);
  if (!Number.isFinite(min) || min > 59) return null;
  return { h, min };
}

// when + 基准时间 → { dueAt(ms)|null, precision, graceUntil(ms)|null }
// 「今晚/明早/明晚/今早」= 日 + 时段（cc 2026-12-06：此前不认，「今晚八点」被算成今天早上 8 点）
const DAY_SLOT_WORDS = { 今晚: ['今天', '晚上'], 明晚: ['明天', '晚上'], 今早: ['今天', '早上'], 明早: ['明天', '早上'] };
// 时区口径：本文件与判断层统一用进程本地时区（见 valueOrder D7 测试）；部署须让进程 TZ = 业务时区
// （Docker 设 TZ=Asia/Shanghai，见 DEPLOY-DOCKER；启动时 server-entry 会对不一致告警）。
export function dueOf(when, baseMs = Date.now()) {
  let t = String(when || '').trim();
  if (!t) return { dueAt: null, precision: null, graceUntil: null };
  // 相对时间优先（「一分钟后」不是日历日词）
  const relMin = REL_MIN_RE.exec(t);
  if (relMin) {
    const n = cnNum(relMin[1]);
    if (Number.isFinite(n) && n > 0) {
      const at = baseMs + n * 60_000;
      return { dueAt: at, precision: 'minute', graceUntil: at + 5 * 60_000 };
    }
  }
  if (REL_HALF_RE.test(t)) {
    const at = baseMs + 30 * 60_000;
    return { dueAt: at, precision: 'minute', graceUntil: at + 5 * 60_000 };
  }
  const relHour = REL_HOUR_RE.exec(t);
  if (relHour) {
    const n = cnNum(relHour[1]);
    if (Number.isFinite(n) && n > 0) {
      const at = baseMs + n * 3_600_000;
      return { dueAt: at, precision: 'minute', graceUntil: at + 5 * 60_000 };
    }
  }
  for (const [w, [d, sl]] of Object.entries(DAY_SLOT_WORDS)) if (t.includes(w)) t = t.replace(w, d + sl);
  const dayWord = DAY_WORDS.find((d) => t.includes(d));
  const slot = Object.keys(SLOT_END).find((s) => t.includes(s));
  const clock = parseClock(t);
  const deadline = DEADLINE_RE.test(t);
  const base = startOfDay(baseMs);
  let base2 = null;
  const wk = /(下下|下|本|这)?(?:周|星期|礼拜)([一二三四五六日天])/.exec(t);
  if (wk && !dayWord) {
    const target = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 0, 天: 0 }[wk[2]];
    const d = new Date(base); const dow = d.getDay();
    const toMon = (dow === 0 ? -6 : 1 - dow);
    const weeks = wk[1] === '下下' ? 2 : wk[1] === '下' ? 1 : 0;
    d.setDate(d.getDate() + toMon + weeks * 7 + (target === 0 ? 6 : target - 1));
    const d0w = d.getTime();
    if (clock || slot) { /* 落到下面按当天算 */ base2 = d0w; }
    else if (deadline) return endOfDay(d0w, 'day'); // 「下周三前」= 周三结束前，不取默认 09:00
    else return dateDefaultOf(d0w, baseMs);
  }
  if (!dayWord && !slot && !clock) {
    if (/本周|这周|下周/.test(t)) {
      const d = new Date(base); const dow = d.getDay();
      d.setDate(d.getDate() + (dow === 0 ? 0 : 7 - dow) + (/下周/.test(t) ? 7 : 0)); d.setHours(23, 59, 0, 0);
      return endOfDay(d.getTime(), 'week');
    }
    if (/月底/.test(t)) {
      const d = new Date(base); d.setMonth(d.getMonth() + 1, 0); d.setHours(23, 59, 0, 0);
      return endOfDay(d.getTime(), 'day');
    }
    return { dueAt: null, precision: null, graceUntil: null };
  }
  const day = new Date(base2 ?? base); if (base2 === null) day.setDate(day.getDate() + (dayWord ? DAY_OFFSET[dayWord] : 0));
  const d0 = day.getTime();
  if (clock) {
    let h = clock.h;
    if (h < 12 && slot && PM_SLOTS.has(slot)) h += 12;
    else if (!slot && h >= 1 && h <= 6) h += 12; // 无时段的「三点」按下午（凌晨须明说「凌晨三点」）
    if (h === 24) h = 0;
    const at = new Date(d0); at.setHours(h, clock.min, 0, 0);
    return { dueAt: at.getTime(), precision: 'minute', graceUntil: at.getTime() };
  }
  if (slot) {
    // 截止词保持旧口径（时段结束）；默认时刻若已过（相对基准）退回时段结束，再退回当日结束
    if (deadline) return slotEndOf(d0, slot);
    if (localTime(d0, SLOT_DEFAULT[slot]) > baseMs) return defaultMoment(d0, SLOT_DEFAULT[slot], 'slot');
    const end = SLOT_END[slot];
    if (end < 24 && localTime(d0, end) > baseMs) return defaultMoment(d0, end, 'slot');
    return endOfDay(d0, 'slot');
  }
  if (deadline) return endOfDay(d0, 'day');
  return dateDefaultOf(d0, baseMs);
}

// 只有日期：默认当天 09:00；若该时刻已过（相对基准，通常就是「今天」下午）→ 退回当天 23:59，避免落在过去
function dateDefaultOf(d0, baseMs) {
  const at = localTime(d0, DATE_DEFAULT_HOUR, DATE_DEFAULT_MINUTE);
  if (at > baseMs) return { dueAt: at, precision: 'day', graceUntil: localTime(d0, 24) };
  return endOfDay(d0, 'day');
}
// 截止词 / 默认兜底用「时段结束」旧口径；夜里=24 即当日结束
function slotEndOf(d0, slot) {
  if (SLOT_END[slot] === 24) return endOfDay(d0, 'slot');
  return { dueAt: localTime(d0, SLOT_END[slot]), precision: 'slot', graceUntil: localTime(d0, 24) };
}

// 任务创建时的精度归一：模型给的 dueAt（ISO / 中文 when / 数字毫秒）+ 用户原话 → { dueAt, precision }。
// 口径（DSH 2026-12-07 任务页精度显示）：值本身能被 dueOf 解释（中文 when）→ 直接采信 dueAt/precision；
// 值是 ISO/绝对时间（dueOf 解不出）→ 保留模型给的 dueAt，precision 由同一句用户原话的 dueOf 校准：
//   minute 看 ±90 分钟是否对得上；day/slot/week 看是否落在同一个本地日历日（模型可能把「下周三」补成当天任意钟点）。
// 对不上 → precision=null（不猜，前端按旧口径显示具体时刻，不把 09:00 当承诺时间猜成「全天」）。
const MINUTE_TOLERANCE_MS = 90 * 60 * 1000;
function sameLocalDay(a, b) {
  const x = new Date(a), y = new Date(b);
  return x.getFullYear() === y.getFullYear() && x.getMonth() === y.getMonth() && x.getDate() === y.getDate();
}
export function duePlan(value, utterance = '', baseMs = Date.now()) {
  const raw = typeof value === 'string' ? value.trim() : '';
  const numeric = typeof value === 'number' && Number.isFinite(value) ? value : NaN;
  const parsedAbs = Number.isFinite(numeric) ? numeric : (raw ? Date.parse(raw) : NaN);
  // ISO/绝对时间必须先按绝对时间解析：dueOf 会把 ISO 里的「09:00」误当中文时刻按基准日重算，
  // 所以只有 Date.parse 解不出的中文 when 才交给 dueOf（单一来源）。
  const fromValue = (!Number.isFinite(parsedAbs) && raw) ? dueOf(raw, baseMs) : { dueAt: null, precision: null };
  if (fromValue.dueAt !== null) return { dueAt: fromValue.dueAt, precision: fromValue.precision };
  const fromText = dueOf(String(utterance || ''), baseMs);
  if (Number.isFinite(parsedAbs)) {
    let precision = null;
    if (fromText.dueAt !== null && fromText.precision) {
      precision = fromText.precision === 'minute'
        ? (Math.abs(fromText.dueAt - parsedAbs) <= MINUTE_TOLERANCE_MS ? 'minute' : null)
        : (sameLocalDay(fromText.dueAt, parsedAbs) ? fromText.precision : null);
    }
    return { dueAt: parsedAbs, precision };
  }
  // 模型没给时间（或给了解析不了）→ 用同一句原话的 dueOf 结果（单一来源）；解不出 → null（不编造）
  return { dueAt: fromText.dueAt, precision: fromText.dueAt !== null ? fromText.precision : null };
}

// 任务 → 最早的 dueAt（多事项取最早；全无时间 → null）
export function dueOfTask(task) {
  const items = (task && task.result && Array.isArray(task.result.items)) ? task.result.items : [];
  const base = Date.parse((task && (task.createdAt || task.created_at)) || '') || Date.now();
  let best = null;
  for (const it of items) {
    const d = dueOf(it && it.when, base);
    if (d.dueAt !== null && (!best || d.dueAt < best.dueAt)) best = { ...d, when: it.when };
  }
  return best || { dueAt: null, precision: null, graceUntil: null, when: null };
}

// 过期判断（带宽限）：slot/day/week 精度宽限到次日 0 点
export function isOverdue(due, nowMs = Date.now()) {
  return !!due && due.dueAt !== null && nowMs >= due.graceUntil;
}
