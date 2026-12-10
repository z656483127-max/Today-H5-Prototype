// capabilities/web-fetch —— 读网页正文（cc 2026-12-08，AGENT-ROLES §9 任务执行者的 web_fetch）【L1】
// 只读公开网页：http/https；拒绝本机/内网/保留地址（SSRF）——判定在 guard.js（官方 Fetch 与自写直连共用）。
// 解析失败 = 显式失败（不放行）。15 秒超时、最多读 1.5MB、最多 3 次重定向；HTML 去标签成纯文本，截 6000 字。
//
// 2026-12-10（cc 复审第七节 P0）：后台任务读链接改「官方 Fetch 优先，自写直连兜底」——
//   fetchPage() 先走 DeepSeek 官方 POST /v1/tools/fetch（official.js；我们这台机器的直连限制不再是瓶颈），
//   官方失败（403/404/402/429/超时/没给正文）或只给回验证壳时再回落本文件的 webFetch()（保留原行为，零改动）。
//   开关 TOMORROW_TASK_OFFICIAL_FETCH=0 完全回到自写直连；官方成功按次入 usageLedger。
// 红线：失败显式（ok:false + code），不编造内容；只返回真实抓到的文字。
import { checkTarget, fail, isPrivateAddress } from './guard.js';
import { officialFetchEnabled, officialFetchKey, officialWebFetch, looksLikeBlockPage } from './official.js';

export { checkTarget, isPrivateAddress };

export const WEB_FETCH_LIMITS = Object.freeze({ TIMEOUT_MS: 15000, MAX_BYTES: 1.5 * 1024 * 1024, MAX_CHARS: 6000, MAX_REDIRECTS: 3 });
// 原文命中门槛：少于 40 字、或命中验证/拦截页特征，都只算「读到了壳」——上层据此决定是否回落
export const FETCH_PAGE_LIMITS = Object.freeze({ MIN_GOOD_CHARS: 40 });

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

/** 读一个网页（自写直连）：{ok, url(最终), title, text, truncated} 或 {ok:false, code, message} */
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

// 读到的东西值几分：0 = 没读到；1 = 只读到壳（太短/验证页）；2 = 读到原文（可交模型当依据）
function quality(r) {
  if (!r || r.ok === false) return 0;
  const text = String(r.text || '');
  if (text.length < FETCH_PAGE_LIMITS.MIN_GOOD_CHARS || r.weak || looksLikeBlockPage(text)) return 1;
  return 2;
}

/**
 * 后台任务读链接（2026-12-10 P0）：官方 Fetch 优先，自写直连兜底；两边都只给壳时把最长的一份标 weak 交出去。
 * 返回统一形状：{ ok:true, url, title, text, truncated, provider:'deepseek'|'local', fallback, official, weak? }
 *             或 { ok:false, code, message, official }（自写直连的失败原因最贴近可解释口径，优先透出它）。
 * deps 可注入（official/local/lookup）：测试不碰网络。计费不在本层（L1 不写账本），调用方按 provider/requests 记账。
 */
export async function fetchPage({ url, signal, env = process.env, official = null, local = null, lookup } = {}) {
  const localFetch = local || ((o) => webFetch(o));
  const useOfficial = officialFetchEnabled(env) && !!officialFetchKey(env);
  const shared = { url, signal, ...(lookup ? { lookup } : {}) };
  let face = null;
  let reason = useOfficial ? 'fetch.failed' : 'disabled';
  if (useOfficial) {
    try { face = await (official || officialWebFetch)({ ...shared, env }); } catch (e) { face = fail('fetch.failed', String((e && e.message) || e)); }
    if (signal && signal.aborted) return fail('cancelled', '已取消');
    if (quality(face) === 2) return { ...(face.provider ? face : { ...face, provider: 'deepseek' }), fallback: false };
    reason = face && face.ok ? 'weak' : String((face && face.code) || 'fetch.failed');
  }
  let near = null;
  try { near = await localFetch(shared); } catch (e) { near = fail('fetch.failed', String((e && e.message) || e)); }
  if (signal && signal.aborted) return fail('cancelled', '已取消');
  if (quality(near) === 2) return { ...near, provider: 'local', fallback: useOfficial, official: reason };
  // 两边都不理想：优先给出更长的一份真实文字（标 weak，渲染时提醒模型「可能是验证/拦截页，别当原文用」）
  const faceOk = !!(face && face.ok);
  const nearOk = !!(near && near.ok);
  if (faceOk && (!nearOk || String(face.text || '').length >= String(near.text || '').length)) return { ...face, provider: face.provider || 'deepseek', fallback: false, weak: true };
  if (nearOk) return { ...near, provider: 'local', fallback: useOfficial, official: reason, weak: true };
  return { ...(near || {}), ok: false, code: (near && near.code) || 'fetch.failed', message: (near && near.message) || '网页读取失败', official: reason };
}
