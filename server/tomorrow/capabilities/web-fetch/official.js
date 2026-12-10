// capabilities/web-fetch/official.js —— 官方 Fetch（读链接）部件（2026-12-10，cc 复审第七节 P0）
//
// 官方口径（api-docs.deepseek.com/zh-cn/guides/search/，2026-12-10 核）：
//   POST https://api.deepseek.com/v1/tools/fetch  { "url": "<http/https，≤8192，不能带账号密码>" }
//   → 200 { title, content }   content = 抓取后的 Markdown 正文
//   → 400 参数/JSON 错；401 key 无效；402 余额不足；403 安全策略拒绝；404 抓不到可用网页（不可用/被站点策略拦/内容类型不支持/没有可提取正文）；
//     408 读请求体超时；413 体过大；429 超 QPS（账号 25 QPS + 目标域名另有 QPS）；500/504 服务端/下游超时。
//   计费：按「成功请求次数」5 元 / 1000 次；只有 HTTP 200 且返回正文才计费（失败/超时/无正文不计费）。
//   与自写直连的区别：抓取在 DeepSeek 侧完成 → 我们这台机器的出口 IP/直连限制不再是瓶颈
//   （12-10 实测 8 个真实网址：官方直接命中 2、官方 404 后由直连救回 2；改前 3 → 改后 4）。
//
// 红线：只返回官方真实返回的正文；失败显式（ok:false + code），不编造内容。计费只记真实成功请求。
import { checkTarget, fail } from './guard.js';

export const OFFICIAL_FETCH_LIMITS = Object.freeze({ TIMEOUT_MS: 25000, MAX_CHARS: 6000 });

// 验证/拦截页特征：官方偶尔 200 返回「环境异常，完成验证后即可继续访问」这类壳，
// 这种算「读到了但没读到原文」——交给上层决定是否回落自写直连（两边都这样时至少把壳给模型看，并标 weak）。
const BLOCK_PAGE_RE = /请开启\s*JavaScript|访问异常|环境异常|请输入验证码|滑动验证|人机验证|安全验证|正在进行安全检测|Access Denied|403 Forbidden|captcha|登录后(?:查看|阅读)/i;

export function looksLikeBlockPage(text) {
  return BLOCK_PAGE_RE.test(String(text || ''));
}

// 官方正文是 Markdown：去掉图片/链接 URL/标题井号/引用符/代码围栏，留下可读文本（省 token，读起来和自写直连的纯文本一致）
export function markdownToText(md) {
  return String(md == null ? '' : md)
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)\s]*\)/g, '$1')
    .replace(/^#{1,6}\s*/gm, '')
    .replace(/^\s{0,3}>\s?/gm, '')
    .replace(/```[^\n]*\n([\s\S]*?)\n?```/g, '$1')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/^\s*[-*+]\s+/gm, '· ')
    .replace(/[ \t\f\v\r]+/g, ' ')
    .replace(/ *\n[ \n]*/g, '\n')
    .trim();
}

// 开关：默认开（=0 完全回到自写直连）；与 TOMORROW_SUITE_WEB_TOOLS 同口径（代码默认开，显式 0 关）
export function officialFetchEnabled(env = process.env) {
  return env.TOMORROW_TASK_OFFICIAL_FETCH !== '0';
}

// 官方 base 与对话/搜索同一把 key、同一个 DEEPSEEK_BASE_URL（默认 https://api.deepseek.com）
export function officialFetchBase(env = process.env) {
  return String(env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com').replace(/\/+$/, '');
}

export function officialFetchKey(env = process.env) {
  return String(env.DEEPSEEK_API_KEY || '');
}

function officialFailure(status) {
  if (status === 400) return { ...fail('fetch.invalid_url', '官方 Fetch 不接受这个网址'), status };
  if (status === 401) return { ...fail('fetch.unauthorized', '官方 Fetch 鉴权失败（401）'), status };
  if (status === 402) return { ...fail('billing.quota_exceeded', '官方 Fetch 余额不足（402）'), status };
  if (status === 403) return { ...fail('fetch.blocked', '官方 Fetch 被安全策略拒绝（403）'), status };
  if (status === 404) return { ...fail('fetch.unavailable', '官方 Fetch 抓不到这个网页（404）'), status };
  if (status === 408 || status === 504) return { ...fail('fetch.timeout', '官方 Fetch 超时（' + status + '）'), status };
  if (status === 413) return { ...fail('fetch.too_large', '网页超过官方大小限制（413）'), status };
  if (status === 429) return { ...fail('fetch.rate_limited', '官方 Fetch 触发限速（429）'), status };
  if (status >= 500) return { ...fail('fetch.upstream', '官方 Fetch 服务器错误（' + status + '）'), status };
  return { ...fail('fetch.http_' + status, '官方 Fetch 返回 ' + status), status };
}

/**
 * 用官方 Fetch 读一个网页。
 * 返回 { ok:true, url, title, text, truncated, provider:'deepseek', requests:1, weak } 或 { ok:false, code, message, status }。
 * 注：deps 全部可注入（fetchImpl / lookup），测试不碰真网络；计费不在本层（L1 不写账本，由调用方按 requests 记账）。
 */
export async function officialWebFetch({
  url, signal, env = process.env, timeoutMs = OFFICIAL_FETCH_LIMITS.TIMEOUT_MS,
  maxChars = OFFICIAL_FETCH_LIMITS.MAX_CHARS, fetchImpl = fetch, lookup,
} = {}) {
  const key = officialFetchKey(env);
  if (!key) return fail('fetch.no_key', '未配置 DEEPSEEK_API_KEY，无法用官方 Fetch');
  if (signal && signal.aborted) return fail('cancelled', '已取消');
  // 先过 SSRF 守卫：本机/内网/保留地址一律不交给第三方抓；只有「我们这边解析不了域名」才继续交给官方（官方可能解析得到）
  const target = await checkTarget(url, lookup ? { lookup } : {});
  if (!target.ok && target.code !== 'fetch.unresolvable') return target;
  const href = target.ok ? target.url.href : String(url || '').trim();
  const timeout = AbortSignal.timeout(timeoutMs);
  const sig = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let res;
  try {
    res = await fetchImpl(officialFetchBase(env) + '/v1/tools/fetch', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: href }),
      signal: sig,
    });
  } catch (e) {
    if (signal && signal.aborted) return fail('cancelled', '已取消');
    if (e && (e.name === 'TimeoutError' || e.name === 'AbortError')) return fail('fetch.timeout', '官方 Fetch 超时');
    return fail('fetch.failed', '官方 Fetch 调用失败：' + String((e && e.message) || e).slice(0, 120));
  }
  let raw = '';
  try { raw = await res.text(); } catch { /* 读响应体失败按状态码判 */ }
  let body = null;
  try { body = JSON.parse(raw); } catch { /* 非 JSON 响应 */ }
  if (res.status !== 200) return officialFailure(res.status);
  if (body && body.error) return { ...fail('fetch.failed', '官方 Fetch 返回错误：' + String(body.error.message || '').slice(0, 80)) };
  const content = String((body && body.content) || '');
  if (!content.trim()) return { ...fail('fetch.empty', '官方没有返回网页正文'), status: 200 };
  const text = markdownToText(content);
  const clipped = [...text].slice(0, maxChars).join('');
  return {
    ok: true,
    url: href,
    title: String((body && body.title) || '').slice(0, 200),
    text: clipped,
    truncated: clipped.length < [...text].length,
    provider: 'deepseek',
    requests: 1,
    weak: looksLikeBlockPage(clipped),
  };
}
