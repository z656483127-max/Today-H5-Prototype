// E0 双写对账计数（2026-12-11）【infrastructure】：各迁移域在 dual 模式下「JSON 为准、SQLite 同步、读时比一次」的差异计数。
// 不一致时打 [store-parity] 日志（运维按这个前缀看）；/api/health 等可读 parityStats() 汇总。
const KEY = Symbol.for('tomorrow.storeParity');
function all() { return (globalThis[KEY] ||= {}); }
function of(domain) { return (all()[domain] ||= { reads: 0, writes: 0, mismatches: 0, last: null }); }

export function noteRead(domain) { of(domain).reads += 1; }
export function noteWrite(domain) { of(domain).writes += 1; }
export function noteMismatch(domain, op, detail) {
  const p = of(domain);
  p.mismatches += 1;
  p.last = { op, at: new Date().toISOString(), detail: String(detail).slice(0, 200) };
  try { console.warn('[store-parity] ' + domain + '.' + op + ' 不一致：' + p.last.detail); } catch { /* ignore */ }
}
export function parityStats(domain = null) {
  if (domain) return { ...of(domain) };
  return Object.fromEntries(Object.entries(all()).map(([k, v]) => [k, { ...v }]));
}
