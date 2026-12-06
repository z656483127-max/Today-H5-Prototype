// 业务日（唯一口径）：按业务时区（默认 Asia/Shanghai，TOMORROW_BUSINESS_TZ 可覆盖）取 YYYY-MM-DD。
// 修复「toISOString().slice(0,10)」按 UTC 取日导致北京时间 0–8 点算成「昨天」的问题。
// 纯函数、零依赖；非法时区/非法毫秒回落默认时区/当前时间，绝不产出 "NaN-NaN-NaN"。
const FORMATTERS = new Map();
export function businessTimeZone(env = process.env) {
  const z = env && typeof env.TOMORROW_BUSINESS_TZ === 'string' ? env.TOMORROW_BUSINESS_TZ.trim() : '';
  return z || 'Asia/Shanghai';
}
function formatterOf(zone) {
  if (!FORMATTERS.has(zone)) {
    try { FORMATTERS.set(zone, new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' })); }
    catch { FORMATTERS.set(zone, null); }
  }
  return FORMATTERS.get(zone);
}
export function businessDayKey(ms = Date.now(), zone = businessTimeZone()) {
  const n = Number(ms);
  const at = new Date(Number.isFinite(n) ? n : Date.now());
  const f = formatterOf(zone) || formatterOf('Asia/Shanghai');
  return f.format(at);
}

// 给模型看的「当前时间」：业务时区、分钟精度、带星期与 UTC 偏移（如 2026-12-05 03:06 周六（Asia/Shanghai, UTC+08:00））。
// 修复：此前直接给模型 UTC ISO（含毫秒），北京 0–8 点说「明天」会被模型按 UTC 日期解析成当天；
// 分钟精度也让同一分钟内的前缀字节稳定（利于 provider 前缀缓存）。
const NOW_FORMATTERS = new Map();
export function modelNowText(ms = Date.now(), zone = businessTimeZone()) {
  const n = Number(ms);
  const at = new Date(Number.isFinite(n) ? n : Date.now());
  let f = NOW_FORMATTERS.get(zone);
  if (f === undefined) {
    try { f = new Intl.DateTimeFormat('en-GB', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false, weekday: 'short', timeZoneName: 'longOffset' }); }
    catch { f = null; }
    NOW_FORMATTERS.set(zone, f);
  }
  if (!f) return modelNowText(at.getTime(), 'Asia/Shanghai');
  const p = Object.fromEntries(f.formatToParts(at).map((x) => [x.type, x.value]));
  const WEEK = { Mon: '周一', Tue: '周二', Wed: '周三', Thu: '周四', Fri: '周五', Sat: '周六', Sun: '周日' };
  const hour = p.hour === '24' ? '00' : p.hour;
  const offset = (p.timeZoneName || 'GMT').replace('GMT', 'UTC') || 'UTC';
  return `${p.year}-${p.month}-${p.day} ${hour}:${p.minute} ${WEEK[p.weekday] || p.weekday}（${zone}, ${offset === 'UTC' ? 'UTC+00:00' : offset}）`;
}

// 给模型/卡片看的「素材时间」：业务时区（与 modelNowText 同一口径）的 "MM-DD HH:mm"。
// 修复：素材时间此前直接截 UTC ISO（slice(0,16)），与业务时区的"现在"混用，北京 18:10 的对话被写成"上午 10:11"。
// 非法时间返回 ''（调用方据此不写时间）；非法时区回落 Asia/Shanghai。
const LOCAL_FORMATTERS = new Map();
export function localTimeText(iso, zone = businessTimeZone()) {
  const ms = typeof iso === 'number' ? iso : Date.parse(String(iso ?? ''));
  if (!Number.isFinite(ms)) return '';
  let f = LOCAL_FORMATTERS.get(zone);
  if (f === undefined) {
    try { f = new Intl.DateTimeFormat('en-GB', { timeZone: zone, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }); }
    catch { f = null; }
    LOCAL_FORMATTERS.set(zone, f);
  }
  if (!f) return zone === 'Asia/Shanghai' ? '' : localTimeText(ms, 'Asia/Shanghai');
  const p = Object.fromEntries(f.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return `${p.month}-${p.day} ${p.hour === '24' ? '00' : p.hour}:${p.minute}`;
}
