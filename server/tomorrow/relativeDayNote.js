// 相对日期注释（cc 2026-12-07，R1 记忆基准交叉验证）【shared-contract，纯函数，只依赖 Intl】。
// 真模型做不对星期算术：12-05（周六）说「下下周三有个答辩」，问哪天，答 12-09（应 12-16）；
// 12-07（周一）说「下周四家长会」，答 12-10（应 12-17）；「上上周五看了房子」干脆不给日期。
// 做法：按说话那天把相对日期算好，注在原话后面——「我下下周三有个答辩（「下下周三」= 12月16日 周三）」，模型照抄即可。
// 口径与 dueTime.js（DSH）一致：一周从周一算起；「下周X」= 说话那天所在周的下一周的周X；不带前缀的「周X」有歧义，不注。
// 一律按业务时区（默认北京）算，不用机器本地时区（DSH feaade5 同类问题）。只用于给模型看的副本，不改存储、不建提醒。

const WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const DAY_WORDS = { 大前天: -3, 前天: -2, 昨天: -1, 今天: 0, 明天: 1, 后天: 2, 大后天: 3 };
const WEEK_PREFIX = { 上上: -2, 上: -1, 这: 0, 本: 0, 下: 1, 下下: 2 };
const WD = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 7, 天: 7 };
// 长的在前（「大后天」先于「后天」、「上上周」先于「上周」）；「这周末」「上周末」不注（是范围不是哪天）
const RE = /(大前天|大后天|前天|昨天|今天|明天|后天|上上|下下|上|下|这|本)(?:(?<=上上|下下|上|下|这|本)(?:周|星期|礼拜)([一二三四五六日天]))?/gu;

function zoneYmd(ms, zone) {
  const f = new Intl.DateTimeFormat('en-GB', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' });
  const p = Object.fromEntries(f.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { y: +p.year, m: +p.month, d: +p.day };
}
function label(y, m, d) {
  const t = new Date(Date.UTC(y, m - 1, d));
  return (t.getUTCMonth() + 1) + '月' + t.getUTCDate() + '日 ' + WEEK[t.getUTCDay()];
}

// 原话里的相对日期 → [{ phrase, date: 'M月D日 周X' }]（按出现顺序，去重）
export function resolveRelativeDays(text, saidAtMs, zone = 'Asia/Shanghai') {
  const s = String(text || '');
  if (!Number.isFinite(saidAtMs) || !s) return [];
  const { y, m, d } = zoneYmd(saidAtMs, zone);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay() || 7; // 周一=1 … 周日=7
  const out = [];
  for (const hit of s.matchAll(RE)) {
    const [phrase, head, wd] = hit;
    let shift = null;
    if (head in DAY_WORDS && !wd) shift = DAY_WORDS[head];
    else if (wd && head in WEEK_PREFIX) shift = WEEK_PREFIX[head] * 7 + (WD[wd] - dow);
    if (shift === null || shift === 0 && head === '今天') continue; // 「今天」就是说话那天，方括号里已有
    const t = new Date(Date.UTC(y, m - 1, d + shift));
    const date = label(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
    if (!out.some((x) => x.phrase === phrase)) out.push({ phrase, date });
  }
  return out;
}

export function annotateRelativeDays(text, saidAtMs, zone) {
  const notes = resolveRelativeDays(text, saidAtMs, zone);
  return notes.length ? String(text) + '（' + notes.map((n) => '「' + n.phrase + '」= ' + n.date).join('；') + '）' : String(text);
}
