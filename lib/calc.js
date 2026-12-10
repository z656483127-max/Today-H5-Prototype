// 确定性计算工具（基座补全 #6，2026-12-11）：日期推算 / 四则运算交给代码算，不让模型心算。
// 纯函数、零依赖、零 IO：日期一律按 Asia/Shanghai 的「日历日」算（不涉及时分），避免时区把日子算错一天。
const WEEK_CN = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const DATE_RE = /^(\d{4})-(\d{1,2})-(\d{1,2})$/;

/** 上海时区的今天 → { y, m, d } */
export function todayInShanghai(nowMs = Date.now()) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(nowMs));
  const [y, m, d] = parts.split('-').map(Number);
  return { y, m, d };
}

function parseDate(text) {
  const hit = DATE_RE.exec(String(text || '').trim());
  if (!hit) return null;
  const [y, m, d] = [Number(hit[1]), Number(hit[2]), Number(hit[3])];
  const t = Date.UTC(y, m - 1, d);
  const back = new Date(t);
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== m - 1 || back.getUTCDate() !== d) return null;
  return t;
}

const DAY = 86400000;
const fmt = (t) => { const x = new Date(t); return x.getUTCFullYear() + '-' + String(x.getUTCMonth() + 1).padStart(2, '0') + '-' + String(x.getUTCDate()).padStart(2, '0'); };
const intOr0 = (v) => (Number.isInteger(Number(v)) ? Number(v) : 0);

function addMonths(t, n) {
  const x = new Date(t);
  const y = x.getUTCFullYear(); const m = x.getUTCMonth() + n; const d = x.getUTCDate();
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate(); // 1 月 31 日 + 1 个月 → 2 月最后一天
  return Date.UTC(y, m, Math.min(d, last));
}

/**
 * 日期推算。args：
 *   from        起点 YYYY-MM-DD（缺省 = 上海今天）
 *   add_days / add_weeks / add_months  在起点上加减（可为负）
 *   weekday     1-7（周一..周日）：取「起点所在周 + week_offset 周」的那一天（周一为一周开始；0=本周，1=下周，2=下下周）
 *   to          另一个日期：算两者相差几天
 */
export function dateCalc(args = {}, { nowMs = Date.now() } = {}) {
  let base;
  if (args.from !== undefined && args.from !== null && String(args.from).trim()) {
    base = parseDate(args.from);
    if (base === null) return { ok: false, code: 'date_calc.bad_date', text: '起点日期格式不对，要 YYYY-MM-DD：' + String(args.from).slice(0, 20) };
  } else {
    const { y, m, d } = todayInShanghai(nowMs);
    base = Date.UTC(y, m - 1, d);
  }
  let t = base;
  if (args.weekday !== undefined && args.weekday !== null) {
    const w = Number(args.weekday);
    if (!Number.isInteger(w) || w < 1 || w > 7) return { ok: false, code: 'date_calc.bad_weekday', text: 'weekday 要 1-7（周一到周日）' };
    const cur = (new Date(t).getUTCDay() + 6) % 7; // 周一=0
    t = t - cur * DAY + (w - 1) * DAY + intOr0(args.week_offset) * 7 * DAY;
  }
  if (intOr0(args.add_months)) t = addMonths(t, intOr0(args.add_months));
  t += (intOr0(args.add_weeks) * 7 + intOr0(args.add_days)) * DAY;
  const out = { date: fmt(t), weekday: WEEK_CN[new Date(t).getUTCDay()], from: fmt(base) };
  let text = out.date + '（' + out.weekday + '）';
  if (args.to !== undefined && args.to !== null && String(args.to).trim()) {
    const to = parseDate(args.to);
    if (to === null) return { ok: false, code: 'date_calc.bad_date', text: 'to 日期格式不对，要 YYYY-MM-DD' };
    out.to = fmt(to);
    out.diffDays = Math.round((to - t) / DAY);
    text = '从 ' + out.date + ' 到 ' + out.to + '（' + WEEK_CN[new Date(to).getUTCDay()] + '）相差 ' + out.diffDays + ' 天';
  }
  return { ok: true, text, data: out };
}

// ── 四则运算：只认数字、+ - * / % ^ 括号；不 eval ──
function tokenize(src) {
  const s = String(src || '').replace(/[×xX]/g, '*').replace(/÷/g, '/').replace(/（/g, '(').replace(/）/g, ')').replace(/，/g, '').replace(/,/g, '');
  const out = [];
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (/\s/.test(c)) { i += 1; continue; }
    if (/[0-9.]/.test(c)) {
      let j = i; while (j < s.length && /[0-9.]/.test(s[j])) j += 1;
      let num = Number(s.slice(i, j));
      if (!Number.isFinite(num)) return null;
      if (s[j] === '%' && !/[0-9.(]/.test((s.slice(j + 1).match(/\S/) || [''])[0])) { num /= 100; j += 1; } // 「15%」= 0.15
      out.push({ t: 'n', v: num }); i = j; continue;
    }
    if ('+-*/%^()'.includes(c)) { out.push({ t: c }); i += 1; continue; }
    return null;
  }
  return out;
}

export function evaluate(expr) {
  const toks = tokenize(expr);
  if (!toks || !toks.length || toks.length > 200) return null;
  let p = 0;
  const peek = () => toks[p];
  function primary() {
    const tk = toks[p++];
    if (!tk) throw new Error('end');
    if (tk.t === 'n') return tk.v;
    if (tk.t === '-') return -factor();
    if (tk.t === '+') return factor();
    if (tk.t === '(') { const v = sum(); if (!toks[p] || toks[p++].t !== ')') throw new Error('paren'); return v; }
    throw new Error('token');
  }
  function factor() { const b = primary(); if (peek() && peek().t === '^') { p += 1; return Math.pow(b, factor()); } return b; }
  function term() {
    let v = factor();
    while (peek() && '*/%'.includes(peek().t)) {
      const op = toks[p++].t; const r = factor();
      if ((op === '/' || op === '%') && r === 0) throw new Error('div0');
      v = op === '*' ? v * r : op === '/' ? v / r : v % r;
    }
    return v;
  }
  function sum() {
    let v = term();
    while (peek() && (peek().t === '+' || peek().t === '-')) { const op = toks[p++].t; const r = term(); v = op === '+' ? v + r : v - r; }
    return v;
  }
  try {
    const v = sum();
    if (p !== toks.length || !Number.isFinite(v)) return null;
    return Number(v.toPrecision(12));
  } catch { return null; }
}

export function calc(args = {}) {
  const expr = String(args.expression || '').slice(0, 300);
  const v = evaluate(expr);
  if (v === null) return { ok: false, code: 'calc.bad_expression', text: '算式看不懂（只支持数字、+ - × ÷ % ^ 和括号）：' + expr.slice(0, 60) };
  return { ok: true, text: expr + ' = ' + v, data: { expression: expr, value: v } };
}

/** 这句话像要算日期/算数吗（宁可漏，不误开工具）。 */
export function calcStatement(text) {
  const s = String(text || '');
  if (/(下下|下个?|上个?|这个?|本)(周|星期|礼拜)[一二三四五六日天]|(还有|距离?|离)[^，。？?]{0,12}(几天|多少天|多久)|几号|星期几|周几|(\d+|[一二三四五六七八九十两]+)(天|周|个?星期|个月)(后|以后|之后|前|以前)/u.test(s)) return true;
  if (/\d+(\.\d+)?\s*[+\-*/×÷^%]\s*\d/.test(s) && /[=＝?？]|多少|等于|算/.test(s)) return true;
  if (/(打|几)折|折后|分摊|平摊|AA|每人.{0,4}多少|利息|总共多少钱|一共多少/u.test(s)) return true;
  return false;
}
