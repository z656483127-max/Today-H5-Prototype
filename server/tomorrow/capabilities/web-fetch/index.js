// capabilities/web-fetch —— 读网页正文（cc 2026-12-08，AGENT-ROLES §9 任务执行者的 web_fetch）【L1】
// 只读公开网页：http/https；拒绝本机/内网/保留地址（SSRF）——字面 IP 直接判，域名先解析再判，每一跳重定向都重判；
// 解析失败 = 显式失败（不放行）。15 秒超时、最多读 1.5MB、最多 3 次重定向；HTML 去标签成纯文本，截 6000 字。
// 红线：失败显式（ok:false + code），不编造内容；只返回真实抓到的文字。
import dns from 'node:dns/promises';
import net from 'node:net';

export const WEB_FETCH_LIMITS = Object.freeze({ TIMEOUT_MS: 15000, MAX_BYTES: 1.5 * 1024 * 1024, MAX_CHARS: 6000, MAX_REDIRECTS: 3 });

const fail = (code, message) => ({ ok: false, code, message });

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

// 判一个 URL 能不能抓：返回 {ok:true, url} 或失败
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

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const decodeEntities = (t) => t.replace(/&(#\d+|#x[0-9a-f]+|\w+);/gi, (m, e) => {
  if (e[0] === '#') { const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : ' '; }
  return ENTITIES[e.toLowerCase()] ?? m;
});
export function htmlToText(html) {
  const titleMatch = String(html).match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const body = decodeEntities(String(html)
    .replace(/<(script|style|noscript|svg|head|nav|footer|iframe|template)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(br|p|div|li|tr|h[1-6]|section|article)\b[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' '))
    .replace(/[ \t\f\v\r]+/g, ' ')
    .replace(/ *\n[ \n]*/g, '\n')
    .trim();
  const title = titleMatch ? decodeEntities(titleMatch[1].replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim() : '';
  return { title, text: body };
}

async function readCapped(res, maxBytes) {
  const reader = res.body && res.body.getReader ? res.body.getReader() : null;
  if (!reader) return { buf: Buffer.from(await res.arrayBuffer()).subarray(0, maxBytes), truncated: false };
  const chunks = [];
  let n = 0;
  let truncated = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(Buffer.from(value));
    n += value.length;
    if (n >= maxBytes) { truncated = true; try { await reader.cancel(); } catch { /* 已读够 */ } break; }
  }
  return { buf: Buffer.concat(chunks).subarray(0, maxBytes), truncated };
}

/** 读一个网页：{ok, url(最终), title, text, truncated} 或 {ok:false, code, message} */
// 按响应头 / <meta charset> 定编码（国内站常见 gbk/gb2312），认不出的回落 utf-8
export function decodeBody(buf, type = '') {
  const head = new TextDecoder('latin1').decode(buf.subarray(0, 2048));
  const m = /charset\s*=\s*["']?([\w-]+)/i.exec(type) || /<meta[^>]+charset\s*=\s*["']?([\w-]+)/i.exec(head);
  let cs = m ? m[1].toLowerCase() : 'utf-8';
  if (cs === 'gb2312') cs = 'gbk';
  try { return new TextDecoder(cs, { fatal: false }).decode(buf); } catch { return new TextDecoder('utf-8', { fatal: false }).decode(buf); }
}

export async function webFetch({ url, signal, fetchImpl = fetch, lookup, maxChars = WEB_FETCH_LIMITS.MAX_CHARS } = {}) {
  let target = await checkTarget(url, lookup ? { lookup } : {});
  if (!target.ok) return target;
  const timeout = AbortSignal.timeout(WEB_FETCH_LIMITS.TIMEOUT_MS);
  const sig = signal ? AbortSignal.any([signal, timeout]) : timeout;
  try {
    let res;
    for (let hop = 0; ; hop++) {
      res = await fetchImpl(target.url.href, { redirect: 'manual', signal: sig, headers: { 'User-Agent': 'Mozilla/5.0 (compatible; TomorrowReader/1.0)', Accept: 'text/html,text/plain,application/xhtml+xml;q=0.9,*/*;q=0.5' } });
      if (res.status < 300 || res.status >= 400) break;
      const loc = res.headers.get('location');
      if (!loc) break;
      if (hop >= WEB_FETCH_LIMITS.MAX_REDIRECTS) return fail('fetch.too_many_redirects', '跳转次数太多');
      target = await checkTarget(new URL(loc, target.url).href, lookup ? { lookup } : {});
      if (!target.ok) return target;
    }
    if (!res.ok) return fail('fetch.http_' + res.status, '网页返回 ' + res.status);
    const type = String(res.headers.get('content-type') || '').toLowerCase();
    if (type && !/text\/|html|xml|json/.test(type)) return fail('fetch.unsupported_type', '不是文字网页（' + type.split(';')[0] + '）');
    const { buf, truncated } = await readCapped(res, WEB_FETCH_LIMITS.MAX_BYTES);
    const raw = decodeBody(buf, type);
    const { title, text } = /html|xml/.test(type) || /<html|<body|<p[\s>]/i.test(raw.slice(0, 4000)) ? htmlToText(raw) : { title: '', text: raw.trim() };
    if (!text) return fail('fetch.empty', '网页没有可读的文字');
    const clipped = [...text].slice(0, maxChars).join('');
    return { ok: true, url: target.url.href, title: title.slice(0, 200), text: clipped, truncated: truncated || clipped.length < text.length };
  } catch (e) {
    if (signal && signal.aborted) return fail('cancelled', '已取消');
    if (e && (e.name === 'TimeoutError' || e.name === 'AbortError')) return fail('fetch.timeout', '网页读取超时');
    return fail('fetch.failed', '网页读取失败：' + String((e && e.message) || e).slice(0, 120));
  }
}
