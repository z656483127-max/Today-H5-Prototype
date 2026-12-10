// capabilities/web-fetch/guard.js —— 读网页的 SSRF 守卫（2026-12-10 从 index.js 拆出，官方 Fetch 与自写直连共用）
// 只放「能不能读」的判定：http/https、不带账号密码、非本机/内网/保留地址（字面 IP 直接判，域名先解析再判）。
// 解析失败 = 显式失败（不放行）；调用方（官方 Fetch）可自行决定「我们这边解析不了」是否仍交给远端抓。
import dns from 'node:dns/promises';
import net from 'node:net';

export const fail = (code, message) => ({ ok: false, code, message });

// 私有/保留地址（v4 + v6，含 v4 映射的 v6）
export function isPrivateAddress(ip) {
  const v = String(ip || '').toLowerCase().replace(/^\[|\]$/g, '');
  const mapped = v.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return isPrivateAddress(mapped[1]);
  if (net.isIPv4(v)) {
    const [a, b] = v.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19));
  }
  if (net.isIPv6(v)) {
    return v === '::' || v === '::1' || /^f[cd]/.test(v) || /^fe[89ab]/.test(v) || /^ff/.test(v) || /^64:ff9b:/.test(v) || /^2001:db8:/.test(v);
  }
  return true; // 认不出的一律当不安全
}

// 判一个 URL 能不能读：返回 {ok:true, url} 或失败
export async function checkTarget(raw, { lookup = (h) => dns.lookup(h, { all: true }) } = {}) {
  let u;
  try { u = new URL(String(raw || '').trim()); } catch { return fail('fetch.invalid_url', '网址不合法'); }
  if (!['http:', 'https:'].includes(u.protocol)) return fail('fetch.blocked', '只能读 http/https 网页');
  if (u.username || u.password) return fail('fetch.blocked', '网址不能带账号密码');
  const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!host || host === 'localhost' || /\.(localhost|local|internal|lan|home|corp)$/.test(host)) return fail('fetch.blocked', '不能读本机或内网地址');
  if (net.isIP(host)) return isPrivateAddress(host) ? fail('fetch.blocked', '不能读本机或内网地址') : { ok: true, url: u };
  let addrs;
  try { addrs = await lookup(host); } catch { return fail('fetch.unresolvable', '域名解析失败'); }
  const list = (Array.isArray(addrs) ? addrs : [addrs]).map((a) => (typeof a === 'string' ? a : a && a.address)).filter(Boolean);
  if (!list.length || list.some(isPrivateAddress)) return fail('fetch.blocked', '不能读本机或内网地址');
  return { ok: true, url: u };
}
