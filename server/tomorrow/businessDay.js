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
