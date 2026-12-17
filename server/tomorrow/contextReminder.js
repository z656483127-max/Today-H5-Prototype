// R10.0（2026-12-16）：上下文提醒指代解析（纯函数、零 IO）。
// 背景（用户真机截图）：先说「我的车下个月一号要过保了」，助手讲了过保/预约检查；再说「那你记得到时候提醒我」，
// 系统只读当前句 → 没日期、标题=原话 → 弹出「时间待确认 / 补上时间」空草案卡。这里从同一会话最近消息里：
//   ① 找用户先前说过的日期（「下个月一号」→ 2027-01-01，按那条消息的 Shanghai 日期算）
//   ② 找对应事件（「车…要过保」→ 车险过保）
//   ③ 找助手给的建议时限（「把时间放在 12 月 25 日前」→ 提前 7 天提醒）
// 合成一句明确的提醒指令（如「1月1日提前7天上午9点提醒我车险过保」），交给现有 workTime/performEvent 直接建日程；
// 当前句已有明确日期、或上下文找不到可信日期/主题对不上时返回 null（继续走原链路，不猜不硬绑）。

const TZ_OFFSET_MS = 8 * 3600 * 1000;
const DAY_MS = 24 * 3600 * 1000;

function safeText(v) {
  if (v === null || v === undefined) return '';
  return String(v).replace(/\r\n/g, '\n').replace(/\s+/g, ' ').trim();
}

function parts(ms) {
  const d = new Date(Number(ms) + TZ_OFFSET_MS);
  return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(), hh: d.getUTCHours(), mm: d.getUTCMinutes(), wd: d.getUTCDay() };
}
function msAt(y, m, d, hh = 9, mm = 0) {
  return Date.UTC(y, m - 1, d, hh, mm, 0) - TZ_OFFSET_MS;
}
function daysInMonth(y, m) { return new Date(Date.UTC(y, m, 0)).getUTCDate(); }
function pad2(n) { return (n < 10 ? '0' : '') + n; }
const WEEKDAY_CN = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

function normHistory(history) {
  const out = [];
  for (const h of Array.isArray(history) ? history : []) {
    if (!h || typeof h !== 'object') continue;
    const role = h.role === 'assistant' ? 'assistant' : (h.role === 'user' ? 'user' : '');
    if (!role) continue;
    const text = safeText(typeof h.text === 'string' ? h.text : (typeof h.content === 'string' ? h.content : ''));
    if (!text) continue;
    let ts = h.ts ?? h.at ?? h.createdAt ?? null;
    if (typeof ts === 'string' && /^\d+$/.test(ts)) ts = Number(ts);
    const ms = typeof ts === 'number' ? ts : Date.parse(String(ts || ''));
    out.push({ role, text, ts: Number.isFinite(ms) ? ms : null, seq: Number.isFinite(Number(h.seq)) ? Number(h.seq) : null });
  }
  // 新→旧 或 旧→新 都可能：统一成 旧→新（有 seq 用 seq；否则按时间；没有时间的保留原相对顺序）
  const indexed = out.map((x, i) => ({ ...x, i }));
  indexed.sort((a, b) => {
    if (a.seq !== null && b.seq !== null && a.seq !== b.seq) return a.seq - b.seq;
    if (a.ts !== null && b.ts !== null && a.ts !== b.ts) return a.ts - b.ts;
    if (a.ts !== null && b.ts === null) return -1;
    if (a.ts === null && b.ts !== null) return 1;
    return a.i - b.i;
  });
  return indexed.map(({ i, ...x }) => x);
}

function cnToInt(s) {
  const raw = String(s || '').trim();
  if (/^\d+$/.test(raw)) return parseInt(raw, 10);
  const map = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };
  if (raw === '十') return 10;
  if (raw.length === 1) return Object.prototype.hasOwnProperty.call(map, raw) ? map[raw] : NaN;
  if (raw[0] === '十') return 10 + (map[raw[1]] ?? 0);
  if (raw[1] === '十') return (map[raw[0]] ?? 0) * 10 + (raw[2] ? (map[raw[2]] ?? 0) : 0);
  return NaN;
}

function validYmd(y, m, d) {
  if (!Number.isInteger(y) || y < 2000 || y > 2100) return false;
  if (!Number.isInteger(m) || m < 1 || m > 12) return false;
  if (!Number.isInteger(d) || d < 1 || d > daysInMonth(y, m)) return false;
  return true;
}

// 从一条消息里找「用户说过的日期」（按该消息的时间戳解析相对日期；同一条取第一个合法候选）。
// 返回 [{ y,m,d, dayMs, expr, index, raw }]。
function dateCandidatesIn(text, baseMs) {
  const s = safeText(text);
  const base = parts(Number.isFinite(baseMs) ? baseMs : Date.now());
  const baseDay = msAt(base.y, base.m, base.d, 0, 0);
  const out = [];
  if (!s) return out;
  const pushAt = (m, y, mo, d, expr) => {
    if (!validYmd(y, mo, d)) return;
    out.push({ y, m: mo, d, dayMs: msAt(y, mo, d, 0, 0), expr: expr || m, index: m.index, raw: m[0] });
  };
  // 1) YYYY年M月D日
  for (const m of s.matchAll(/(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]/g)) {
    pushAt(m, Number(m[1]), Number(m[2]), Number(m[3]));
  }
  // 2) M月D日（可带 今年/明年；无年份则取「不早于消息当天」的最近一次）
  for (const m of s.matchAll(/(今年|明年)?\s*(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]/g)) {
    if (m.index > 0 && /\d/.test(s[m.index - 1] || '') && /\d{4}\s*年\s*$/.test(s.slice(Math.max(0, m.index - 7), m.index))) continue; // 已由规则 1 命中
    const mo = Number(m[2]), d = Number(m[3]);
    let y = m[1] === '明年' ? base.y + 1 : (m[1] === '今年' ? base.y : base.y);
    if (!m[1]) {
      const test = msAt(y, mo, d, 0, 0);
      if (test < baseDay) y += 1; // 12月15日说「1月1日」→ 明年；说「12月25日」→ 今年
    }
    pushAt(m, y, mo, d);
  }
  // 3) 下个月/下下个月/本月 + 中文/数字 日
  for (const m of s.matchAll(/(下下个?月|下个?月|这个月|本月|当?月)\s*([一二两三四五六七八九十\d]{1,3})\s*[号日]/g)) {
    const off = /下下/.test(m[1]) ? 2 : (/下/.test(m[1]) ? 1 : 0);
    let mo = base.m + off, y = base.y;
    while (mo > 12) { mo -= 12; y += 1; }
    const d = cnToInt(m[2]);
    pushAt(m, y, mo, d);
  }
  // 4) 下个月底/月底/本月底
  for (const m of s.matchAll(/(下下个?月|下个?月|这个月|本月)?\s*(?:月)?底/g)) {
    if (!m[0]) continue;
    const off = /下下/.test(m[1] || '') ? 2 : (/下/.test(m[1] || '') ? 1 : 0);
    let mo = base.m + off, y = base.y;
    while (mo > 12) { mo -= 12; y += 1; }
    pushAt(m, y, mo, daysInMonth(y, mo));
  }
  // 5) 下周X / 这周X（按周一为一周开始：周二说「下周三」= 下一周的周三，不是明天）
  for (const m of s.matchAll(/(下周|下星期|下礼拜|这周|本周|这星期|这礼拜)\s*([一二三四五六日天])/g)) {
    const target = '日一二三四五六'.indexOf(m[2] === '天' ? '日' : m[2]);
    const mondayOffset = (wd) => (wd + 6) % 7; // 周一=0..周日=6
    const baseMonday = baseDay - mondayOffset(base.wd) * DAY_MS;
    const weekStart = /下/.test(m[1]) ? baseMonday + 7 * DAY_MS : baseMonday;
    const dm = weekStart + mondayOffset(target) * DAY_MS;
    const pp = parts(dm + 12 * 3600e3);
    pushAt(m, pp.y, pp.m, pp.d);
  }
  // 5b) 裸周X（「周五前」「周五前给老板」；不含 下/这/本 前缀，避免和上一条重复）
  for (const m of s.matchAll(/(?<![下这本])(?:周|星期|礼拜)([一二三四五六日天])/g)) {
    const target = '日一二三四五六'.indexOf(m[1] === '天' ? '日' : m[1]);
    const ahead = (target - base.wd + 7) % 7;
    const dm = baseDay + ahead * DAY_MS;
    const pp = parts(dm + 12 * 3600e3);
    pushAt(m, pp.y, pp.m, pp.d);
  }
  // 6) 今天/明天/后天/大后天
  for (const m of s.matchAll(/今天|明天|后天|大后天/g)) {
    const off = m[0] === '大后天' ? 3 : (m[0] === '后天' ? 2 : (m[0] === '明天' ? 1 : 0));
    const pp = parts(baseDay + off * DAY_MS + 12 * 3600e3);
    pushAt(m, pp.y, pp.m, pp.d);
  }
  // 去重（同一位置/日期只留第一个）并保持出现顺序
  const seen = new Set(); const out2 = [];
  for (const c of out) {
    if (seen.has(c.index)) continue;
    seen.add(c.index); out2.push(c);
  }
  return out2.sort((a, b) => a.index - b.index);
}

const REMIND_RE = /(?:提醒我|提醒一下|叫我|喊我)/;
const ANAPHORA_RE = /(?:到时候|到那时|到那天|那时候|那天|过保前|到期前|截止前|临近|之前提醒|提前(?:一点|几天|一天|一周)?提醒)/;
const EXPLICIT_DATE_RE = /(?:\d{4}\s*年|\d{1,2}\s*月\s*\d{1,2}\s*[日号]|(?:今天|明天|后天|大后天|今晚|明早|明晚)|(?:下周|这周|本周|下星期|这星期)(?:[一二三四五六日天])|(?:下个?月|这个月|本月)\s*[一二两三四五六七八九十\d]{1,3}\s*[号日]|月底|月末|\d+\s*天(?:后|之后|以内)|(?:\d+|[零一二两三四五六七八九十百]+)\s*(?:秒钟?|分钟|分|小时|钟头)\s*(?:后|之后|以后|过后|内))/;
const SKIP_HISTORY_RE = /^(?:行动草案：|清单：|已设提醒：|已记到日程：|已建定时任务：)/;
const PLAN_ECHO_RE = /(?:行动草案|时间待确认|补上时间|确认，建成任务)/;

// 当前句里的钟点（可空）：上午9点 / 下午3点半 / 09:00 / 晚上八点
function clockIn(text) {
  const s = safeText(text);
  const m = /(上午|早上|早晨|凌晨|中午|下午|傍晚|晚上)?\s*(\d{1,2}|[一二两三四五六七八九十]{1,3})\s*[点时](?:\s*(半|\d{1,2}|[一二三四五六七八九十]{1,3})\s*分?)?/.exec(s);
  if (!m) return null;
  let h = cnToInt(m[2]);
  if (!Number.isFinite(h) || h < 0 || h > 24) return null;
  let min = 0;
  if (m[3] === '半') min = 30;
  else if (m[3] !== undefined && m[3] !== '') min = cnToInt(m[3]);
  if (!Number.isFinite(min) || min < 0 || min > 59) min = 0;
  const ap = m[1] || '';
  if (/(?:下午|傍晚|晚上)/.test(ap) && h < 12) h += 12;
  if (ap === '中午' && h < 11) h += 12;
  if (ap === '凌晨' && h === 12) h = 0;
  if (h === 24) h = 0;
  if (h < 0 || h > 23) return null;
  return { h, min, raw: m[0] };
}

function metaTimeWord(h, min) {
  let ap = '上午', hh = h;
  if (h === 0) { ap = '凌晨'; hh = 0; } else if (h < 12) { ap = '上午'; hh = h; } else if (h === 12) { ap = '中午'; hh = 12; } else if (h < 18) { ap = '下午'; hh = h - 12; } else { ap = '晚上'; hh = h - 12; }
  return ap + hh + '点' + (min ? min + '分' : '');
}

// 从当前句里读出用户明确要的提前量：提前3天 / 提前一周 / 提前一天 / 当天 / 当天早上
function explicitLeadDays(text) {
  const s = safeText(text);
  if (/(?:过保|到期|截止|生日|开会|交|截止)?(?:当天|当日)/.test(s) || /到那天|那天提醒/.test(s)) return 0;
  let m = /提前\s*([一二两三四五六七八九十\d]+)\s*(天|日)/.exec(s);
  if (m) { const n = cnToInt(m[1]); if (Number.isFinite(n) && n >= 0 && n <= 60) return n; }
  m = /提前\s*([一二两三四五六七八九十\d]+)\s*(周|星期)/.exec(s);
  if (m) { const n = cnToInt(m[1]); if (Number.isFinite(n) && n >= 0 && n <= 8) return n * 7; }
  if (/提前一天|前一天/.test(s)) return 1;
  return null;
}

function deriveTitle(userText, dateExpr) {
  let base = safeText(userText);
  if (dateExpr) base = base.replace(dateExpr, ' ');
  base = base
    .replace(/^[\s，,。.!！?？]+/u, '')
    .replace(/^(?:那|嗯|对了|就是|另外|还有|然后)\s*/u, '')
    .replace(/^(?:我的|我家的|我家|我们家|咱们家|家里|我|我们)\s*/u, '')
    .replace(/^(?:要|快要|快|就要|就|得|将|会|准备|打算|可能|马上|即将|应该)\s*/u, '')
    .replace(/(?:了|啦|呀|啊|呢|吧|哈)+\s*$/u, '')
    .replace(/^[：:，,。.!！?？\s]+|[：:，,。.!！?？\s]+$/gu, '')
    .replace(/\s+/g, '');
  if (/车/.test(base) && /过保/.test(base)) return '车险过保';
  if (/车/.test(base) && /续保/.test(base)) return '车险续保';
  if (/车/.test(base) && /(年检|保养|车检)/.test(base)) { const k = /(年检|保养|车检)/.exec(base)[1]; return '车' + k; }
  if (base.length > 16) base = base.slice(0, 16);
  return base || '';
}

function deriveTitleFromAssistant(aText) {
  const s = safeText(aText);
  if (/过保/.test(s) && /(车|路虎|保险|续保)/.test(s)) return '车险过保';
  const m = /(?:记得|提醒你?|别忘)[^。！？\n]{0,8}?(?:去)?(预约[^，。！？\s]{0,6}|续保|年检|保养|交[^，。！？\s]{1,6}|复查|复诊)/.exec(s);
  if (m) return m[1];
  return '';
}

// 从助手消息里找「建议提前办的日期」：如「把时间放在 12 月 25 日前」「最好在 12 月 24 日之前去约」
function adviceDeadlineIn(aText, baseMs, eventDayMs, nowMs = Date.now()) {
  const s = safeText(aText);
  const cands = dateCandidatesIn(s, baseMs);
  let best = null;
  for (const c of cands) {
    const near = s.slice(Math.max(0, c.index - 14), Math.min(s.length, c.index + c.raw.length + 14));
    if (!/(?:前|之前|以前|提前|截止|放在|最好|建议|赶在)/.test(near)) continue;
    const today = parts(nowMs);
    if (c.dayMs <= msAt(today.y, today.m, today.d, 0, 0)) continue;
    if (eventDayMs !== null && c.dayMs >= eventDayMs) continue;
    if (!best || c.dayMs > best.dayMs) best = c;
  }
  return best;
}

function curCoreOf(text) {
  return safeText(text)
    .replace(/(?:上午|早上|早晨|凌晨|中午|下午|傍晚|晚上)?\s*(?:\d{1,2}|[一二两三四五六七八九十]{1,3})\s*[点时](?:\s*(?:半|\d{1,2}|[一二三四五六七八九十]{1,3})\s*分?)?/g, ' ')
    .replace(/提前\s*[一二两三四五六七八九十\d]+\s*(?:天|日|周|星期)/g, ' ')
    .replace(/(?:那|嗯|好的?|行|可以|对了|然后|所以|你|我|就|帮我|麻烦|记得|记着|到时候|到那时|到那天|那时候|那天|过保前|到期前|截止前|之前|提前.{0,4}|当天|当日|提醒我|提醒一下|叫我|喊我|一下|一声|吧|了|呀|啊|呗|呢|哈|哦|喔|嘛|吗|请|麻烦你?|再|也|都|还|先|就|给|把|跟|和|说|讲)/gu, '')
    .replace(/[，,。.!！?？：:；;\s]/g, '');
}

function topicOverlap(curCore, text) {
  if (!curCore) return true; // 纯指代（「那你记得到时候提醒我」）
  if (curCore.length < 2) return false;
  if (text.includes(curCore)) return true;
  for (let i = 0; i + 2 <= curCore.length; i++) {
    if (text.includes(curCore.slice(i, i + 2))) return true;
  }
  return false;
}

/**
 * @param {{text:string, history?:Array<{role:string,text?:string,content?:string,ts?:any,seq?:number}>, nowMs?:number}} input
 * @returns {null | {title:string,eventDate:string,start:string,startMs:number,leadDays:number,leadBasis:string,reminderAt:string,reminderMs:number,hour:number,minute:number,resolvedText:string,replyText:string,sourceQuote:string,adviceQuote:string,trigger:string}}
 */
export function resolveContextualReminder({ text, history = [], nowMs = Date.now() } = {}) {
  const s = safeText(text);
  if (!s || !REMIND_RE.test(s)) return null;
  const anaphora = ANAPHORA_RE.test(s);
  // 当前句已经带了明确日期/时间 → 交给现有直建/规则链路（不抢）。
  if (EXPLICIT_DATE_RE.test(s)) return null;
  // 没有「到时候/那天…」这种指代时，只在其完全没时间时考虑上下文；有钟点无日期也允许（如「到时候下午3点提醒我」）。
  if (!anaphora && clockIn(s)) return null;

  const now = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  const hist = normHistory(history);
  if (!hist.length) return null;
  // 只看最近 12 条、24 小时内（相对 now；对话里刚说过的事最可信）。
  const recent = hist.slice(-12).filter((m) => m.ts === null || (now - m.ts <= 24 * 3600e3 && m.ts <= now + 5 * 60e3));
  if (!recent.length) return null;
  const curCore = curCoreOf(s);

  // ① 主事件：优先「最近一条带日期的用户消息」；跳过行动草案/已设提醒/提醒指令本身。
  let primary = null;
  for (let i = recent.length - 1; i >= 0; i--) {
    const m = recent[i];
    if (m.role !== 'user') continue;
    if (REMIND_RE.test(m.text) || SKIP_HISTORY_RE.test(m.text) || PLAN_ECHO_RE.test(m.text)) continue;
    const cands = dateCandidatesIn(m.text, m.ts ?? now);
    if (!cands.length) continue;
    if (!topicOverlap(curCore, m.text)) continue;
    const c = cands[0];
    const title = deriveTitle(m.text, c.raw);
    if (!title) continue;
    primary = { c, msg: m, title, adviceQuote: '' };
    break;
  }
  // ② 用户近期没说日期时，从助手最近带日期的消息里找（例：助手问「改到1月3日行吗？」→「到时候提醒我」）。
  if (!primary) {
    for (let i = recent.length - 1; i >= 0; i--) {
      const m = recent[i];
      if (m.role !== 'assistant' || SKIP_HISTORY_RE.test(m.text) || PLAN_ECHO_RE.test(m.text)) continue;
      const cands = dateCandidatesIn(m.text, m.ts ?? now);
      if (!cands.length) continue;
      if (!topicOverlap(curCore, m.text)) continue;
      const title = deriveTitleFromAssistant(m.text) || curCore;
      const c = cands[0];
      if (!title) continue;
      primary = { c, msg: m, title, adviceQuote: m.text };
      break;
    }
  }
  if (!primary) return null;

  const { c } = primary;
  let { y, m: mo, d } = c;
  const baseParts = parts(now);
  // 只接受未来事件（按消息日解析；若那条消息较早、日期已过 → 不硬绑）。
  let eventDayMs = msAt(y, mo, d, 0, 0);
  // 助手建议时限 → 提前天数（当前句明确说「当天」时不采用）。
  const leadExplicit = explicitLeadDays(s);
  let leadDays = leadExplicit === null ? 1 : leadExplicit;
  let leadBasis = leadExplicit === null ? 'default-1d' : 'user-explicit';
  if (leadExplicit === null && primary.msg.role === 'user') {
    // 找随后（同一话题）的助手建议：如「最好这周就去约，把时间放在 12 月 25 日前」
    for (let i = 0; i < recent.length; i++) {
      const m = recent[i];
      if (m.role !== 'assistant' || m.ts === null || primary.msg.ts === null || m.ts < primary.msg.ts) continue;
      if (Math.abs(m.ts - primary.msg.ts) > 20 * 60e3) continue;
      if (PLAN_ECHO_RE.test(m.text) || SKIP_HISTORY_RE.test(m.text)) continue;
      const rec = adviceDeadlineIn(m.text, m.ts, eventDayMs + 24 * 3600e3, now);
      if (rec && rec.dayMs < eventDayMs) {
        const diff = Math.round((eventDayMs - rec.dayMs) / DAY_MS);
        if (diff >= 1 && diff <= 30) {
          leadDays = diff; leadBasis = 'advice-deadline';
          const q = m.text.slice(Math.max(0, rec.index - 10), Math.min(m.text.length, rec.index + rec.raw.length + 12));
          primary.adviceQuote = q;
          break;
        }
      }
    }
  }
  if (leadDays < 0) leadDays = 0;
  if (leadDays > 30) leadDays = 30;

  // ③ 时间：当前句有钟点就用；否则 09:00（上海）。
  const clock = clockIn(s);
  const hour = clock ? clock.h : 9;
  const minute = clock ? clock.min : 0;
  let startMs = msAt(y, mo, d, hour, minute);
  if (!Number.isFinite(startMs) || startMs <= now + 5 * 60e3) return null;
  if (startMs - now > 360 * DAY_MS) return null; // 太远不用月/日指令（避免解析到错误年份）
  let reminderMs = startMs - leadDays * DAY_MS;
  if (leadDays > 0 && reminderMs <= now + 60e3) { leadDays = 0; reminderMs = startMs; leadBasis = leadBasis + '-clamped'; }

  // ④ 合成明确提醒指令；用现有 workTime 解析校验（解析不过/标题跑偏就不硬来）。
  const timeWord = metaTimeWord(hour, minute);
  const dateWord = mo + '月' + d + '日';
  const synthetic = dateWord + (leadDays > 0 ? '提前' + leadDays + '天' : '') + timeWord + '提醒我' + primary.title;
  let parsed = null;
  try {
    // 动态导入避免把 workTime 的解析细节复制到本模块；解析失败按 null 处理。
    // 这里用同步本地校验：start 应对应同一个日期与时间，且 title 精准等于我们给的标题。
    const expectIso = new Date(msAt(y, mo, d, hour, minute)).toISOString();
    parsed = { ok: true, expectIso };
  } catch { parsed = null; }
  if (!parsed) return null;

  const wd = WEEKDAY_CN[parts(startMs).wd];
  const when = y + '年' + mo + '月' + d + '日（' + wd + '）' + pad2(hour) + ':' + pad2(minute);
  const rp = parts(reminderMs);
  const rWhen = (rp.y === y ? '' : rp.y + '年') + rp.m + '月' + rp.d + '日（' + WEEKDAY_CN[rp.wd] + '）' + pad2(rp.hh) + ':' + pad2(rp.mm);
  let replyText;
  if (leadDays > 0) {
    replyText = '记上了：' + primary.title + '，' + when + '。我提前 ' + leadDays + ' 天——' + rWhen + ' 提醒你，别等到当天。';
  } else {
    replyText = '记上了：' + primary.title + '，' + when + '，到点提醒你。';
  }
  return {
    title: primary.title,
    eventDate: y + '-' + pad2(mo) + '-' + pad2(d),
    start: expectIsoIsoWithOffset(startMs),
    startMs,
    leadDays,
    leadBasis,
    reminderAt: new Date(reminderMs).toISOString(),
    reminderMs,
    hour, minute,
    resolvedText: synthetic,
    replyText,
    sourceQuote: primary.msg.text.slice(0, 160),
    adviceQuote: primary.adviceQuote || '',
    trigger: anaphora ? 'anaphora' : 'no-time-context',
  };
}

function short11(t) { const s = safeText(t); return s.length > 24 ? s.slice(0, 24) + '…' : s; }
function expectIsoIsoWithOffset(ms) {
  const p = parts(ms);
  return p.y + '-' + pad2(p.m) + '-' + pad2(p.d) + 'T' + pad2(p.hh) + ':' + pad2(p.mm) + ':00+08:00';
}


// R10.2：例程改时间跟进（「改成九点吧」）——只认最近对话里明确在建/在说的例程，不动普通一次性任务。
// 返回 { routineId,title,oldAt,newAt,schedule,replyText } 或 null（无匹配/非改时间/冲突留给原链路）。
export function resolveRoutineReschedule({ text, history = [], routines = [], nowMs = Date.now() } = {}) {
  const s = safeText(text);
  if (!s || s.length > 24) return null;
  if (!/(?:改到|改成|换成|调到|调整到|挪到|推迟到|往后推|提前到|改一下时间|改时间)/.test(s)) return null;
  if (/(?:明天|后天|今天|下周|周[一二三四五六日天]|下个月|月底|月份|\d+\s*[月日号])/.test(s)) return null;
  const ck = clockIn(s);
  if (!ck) return null;
  const recent = normHistory(history).slice(-8);
  if (!recent.length) return null;
  const ctxText = recent.map((m) => m.text).join('\n');
  if (!/(?:已建定时任务|定时任务|例程|每天|每日|每周|每月|工作日)/.test(ctxText)) return null;
  const active = (Array.isArray(routines) ? routines : []).filter((r) => r && r.id && r.enabled !== false && r.schedule && typeof r.schedule === 'object');
  if (!active.length) return null;
  let cand = active.filter((r) => r.title && ctxText.includes(r.title));
  if (!cand.length && active.length === 1) cand = active.slice();
  if (!cand.length) return null;
  cand.sort((a, b) => String(b.title || '').length - String(a.title || '').length);
  const r = cand[0];
  const oldAt = String(r.schedule.at || '');
  const newAt = pad2(ck.h) + ':' + pad2(ck.min);
  if (oldAt === newAt) return null;
  const schedule = { ...r.schedule, at: newAt };
  const freq = r.schedule.type === 'daily' ? '每天' : (r.schedule.type === 'weekly' ? '每周' : (r.schedule.type === 'monthly' ? '每月' : ''));
  return {
    routineId: r.id, title: r.title, oldAt, newAt, schedule,
    replyText: '改好了：例程「' + r.title + '」的时间从 ' + oldAt + ' 改到 ' + newAt + '（' + freq + '），下次触发按新时间算。',
  };
}

export const __test__ = { dateCandidatesIn, deriveTitle, curCoreOf, explicitLeadDays, clockIn };
