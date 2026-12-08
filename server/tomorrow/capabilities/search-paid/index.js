// capabilities/search-paid/index.js —— 真实联网搜索部件（2026-12-01）
// 架构移植自旧项目 xagent（已验证跑通）：ports/search.go 契约 + adapters/{deepseek,tavily} + platform/searchresult 规范化。
// 分级路由：basic → DeepSeek 官方纯搜索 POST /v1/tools/search；advanced → Tavily POST /search。
// 原则（继承 xagent）：失败不自动切换供应商（显式失败）；来源保留原始日期与"未核实"说明；
//   去重 + 条数/摘要截断（snippet≤150、summary≤800、模型上下文≤10）。
// 红线：只返回真实供应商结果；无 key/失败 = 显式 ok:false，不编造。
import { BillingDispatchError, createProviderDispatch } from '../../billing/providerDispatch.js';

export const SEARCH_PAID_LIMITS = { MAX_CONTEXT_ITEMS: 10, MAX_SNIPPET: 150, MAX_SUMMARY: 800 };

function keyOf(env = process.env) {
  return { deepseek: env.DEEPSEEK_API_KEY || '', tavily: env.TAVILY_API_KEY || '' };
}
function deepseekBase(env = process.env) {
  return String(env.DEEPSEEK_SEARCH_BASE_URL || 'https://api.deepseek.com').replace(/\/+$/, '');
}
function tavilyBase(env = process.env) {
  return String(env.TAVILY_BASE_URL || 'https://api.tavily.com').replace(/\/+$/, '');
}

// 按 rune 截断（CJK 安全）
export function truncateRunes(s, max) {
  const str = String(s == null ? '' : s);
  const runes = [...str];
  if (max <= 0) return '';
  if (runes.length <= max) return str;
  if (max <= 3) return runes.slice(0, max).join('');
  return runes.slice(0, max - 3).join('') + '...';
}

// 来源规范化（移植 searchresult.DedupeByURL + LimitForModel）
export function normalizeSources(sources) {
  const seen = new Set();
  const out = [];
  for (const s of Array.isArray(sources) ? sources : []) {
    const url = String((s && s.url) || '').trim();
    if (!url || seen.has(url)) continue;
    seen.add(url);
    out.push({
      url,
      title: String(s.title || '').slice(0, 200),
      snippet: truncateRunes(s.snippet, SEARCH_PAID_LIMITS.MAX_SNIPPET),
      summary: truncateRunes(s.summary, SEARCH_PAID_LIMITS.MAX_SUMMARY),
      publishedRaw: String(s.publishedRaw || ''),
      publishedNote: String(s.publishedNote || '供应商未返回发布日期'),
    });
    if (out.length >= SEARCH_PAID_LIMITS.MAX_CONTEXT_ITEMS) break;
  }
  return out;
}

// DeepSeek 官方搜索（Anthropic 兼容端点 + web_search 工具；实测 /v1/tools/search 在该账号 404，故走此路）
export async function deepseekSearch({ query, count = 8, env = process.env, actor, requestId, signal } = {}) {
  const q = String(query || '').trim().slice(0, 128);
  if (!q) return { ok: false, message: '查询不能为空' };
  const key = keyOf(env).deepseek;
  if (!key) return { ok: false, message: '未配置 DEEPSEEK_API_KEY' };
  const base = String(env.DEEPSEEK_SEARCH_BASE_URL || 'https://api.deepseek.com/anthropic').replace(/\/+$/, '');
  const model = env.DEEPSEEK_SEARCH_MODEL || 'deepseek-flash';
  const maxUses = Math.max(1, Math.min(10, Number(env.DEEPSEEK_SEARCH_MAX_USES) || 5));
  const n = Math.max(1, Math.min(50, Number(count) || 8));
  const dispatch = createProviderDispatch({ actor, requestId, dimension: 'deepseek_search_requests', units: Math.floor(maxUses), env });
  try {
    const url = base + '/v1/messages';
    const options = {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': key,
        Authorization: 'Bearer ' + key,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model,
        max_tokens: 4096,
        messages: [{ role: 'user', content: '请联网搜索以下内容并返回结果：' + q }],
        tools: [{ type: 'web_search_20250305', name: 'web_search', max_uses: dispatch ? Math.floor(maxUses) : maxUses }],
      }),
      signal: AbortSignal.any([AbortSignal.timeout(60000), ...(signal ? [signal] : [])]),
      ...(dispatch ? { redirect: 'error' } : {}),
    };
    if (dispatch) {
      new Request(url, options);
      dispatch.beforeFetch('search', options.signal);
    }
    const r = await fetch(url, options);
    const raw = await r.text();
    if (r.status !== 200) return { ok: false, message: 'deepseek 搜索返回 ' + r.status, detail: raw.slice(0, 200) };
    let j = null;
    try { j = JSON.parse(raw); } catch (_) { return { ok: false, message: 'deepseek 搜索响应解析失败', detail: raw.slice(0, 200) }; }
    if (j.error) return { ok: false, message: 'deepseek 搜索错误：' + String(j.error.message || '') };
    const blocks = Array.isArray(j.content) ? j.content : [];
    const rawSources = [];
    let searchRequests = (j.usage && j.usage.server_tool_use && j.usage.server_tool_use.search_requests) || 0;
    let counted = 0;
    for (const block of blocks) {
      if (block && block.type === 'web_search_tool_result') counted++;
      if (!block || block.type !== 'web_search_tool_result' || !Array.isArray(block.content)) continue;
      for (const item of block.content) {
        if (!item || item.type !== 'web_search_result' || !item.url) continue;
        const snippet = (Array.isArray(item.citations) && item.citations[0] && item.citations[0].cited_text) || '';
        rawSources.push({
          url: item.url,
          title: item.title || '',
          snippet,
          summary: snippet,
          publishedRaw: item.page_age || '',
          publishedNote: item.page_age ? '供应商提供的页面年龄，非核实发布日期' : '供应商未返回发布日期',
        });
      }
    }
    if (dispatch) {
      // xagent's Anthropic adapter reads web_search_requests, falling back to tool-result blocks when usage is present.
      const toolUsage = j.usage?.server_tool_use;
      const reported = toolUsage?.web_search_requests ?? toolUsage?.search_requests;
      const actual = Number.isSafeInteger(reported) && reported > 0 ? reported
        : j.usage && counted > 0 ? counted
          : reported === 0 ? 0 : null;
      if (actual === null) {
        return { ok: false, code: 'billing.reconciliation_required', message: 'DeepSeek 搜索未返回可核对的请求用量' };
      }
      dispatch.confirmFetch('search');
      dispatch.finish(actual);
      searchRequests = actual;
    }
    if (!rawSources.length) return { ok: false, message: 'deepseek 搜索未返回结构化结果' };
    if (searchRequests === 0) searchRequests = counted;
    const sources = normalizeSources(rawSources).slice(0, n);
    return {
      ok: true, provider: 'deepseek', sources,
      usage: {
        searchRequests,
        inputTokens: ((j.usage && j.usage.input_tokens) || 0) + ((j.usage && j.usage.cache_creation_input_tokens) || 0),
        outputTokens: (j.usage && j.usage.output_tokens) || 0,
      },
      basis: 'DeepSeek Anthropic 兼容搜索（web_search 工具，按搜索请求计费）',
    };
  } catch (e) {
    if (e instanceof BillingDispatchError) return { ok: false, code: e.code, message: e.message };
    return { ok: false, message: 'deepseek 搜索失败：' + String((e && e.message) || e) };
  } finally {
    try { dispatch?.finish(); } catch (_) { /* 保留预占待核对。 */ }
  }
}

// Tavily 深搜
export async function tavilySearch({ query, maxResults = 8, searchDepth = 'basic', env = process.env, actor, requestId, signal } = {}) {
  const q = String(query || '').trim();
  if (!q) return { ok: false, message: '查询不能为空' };
  const key = keyOf(env).tavily;
  if (!key) return { ok: false, message: '未配置 TAVILY_API_KEY' };
  const body = { query: q.slice(0, 400), search_depth: searchDepth === 'advanced' ? 'advanced' : 'basic', include_answer: false };
  if (maxResults > 0) body.max_results = Math.max(1, Math.min(20, Number(maxResults) || 8));
  const units = body.search_depth === 'advanced' ? 2 : 1;
  const dispatch = createProviderDispatch({ actor, requestId, dimension: 'tavily_credits', units, env });
  try {
    const url = tavilyBase(env) + '/search';
    const options = {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
      body: JSON.stringify(body),
      signal: AbortSignal.any([AbortSignal.timeout(30000), ...(signal ? [signal] : [])]),
      ...(dispatch ? { redirect: 'error' } : {}),
    };
    if (dispatch) {
      new Request(url, options);
      dispatch.beforeFetch('search', options.signal);
    }
    const r = await fetch(url, options);
    const raw = await r.text();
    if (r.status !== 200) {
      const code = r.status === 401 ? 'tavily.unauthorized' : (r.status === 429 ? 'tavily.rate_limited' : 'tavily.http_' + r.status);
      return { ok: false, code, message: 'tavily 搜索返回 ' + r.status, detail: raw.slice(0, 200) };
    }
    let j = null;
    try { j = JSON.parse(raw); } catch (_) { return { ok: false, message: 'tavily 响应解析失败', detail: raw.slice(0, 200) }; }
    const upstreamResults = j?.response?.results ?? j?.results;
    if (dispatch) {
      if (!Array.isArray(upstreamResults)) {
        return { ok: false, code: 'billing.reconciliation_required', message: 'Tavily 搜索未返回可核对的回执' };
      }
      // xagent charges the configured depth on a valid response, independently of token_usage.
      dispatch.confirmFetch('search');
      dispatch.finish(units);
    }
    const results = (j && j.response && Array.isArray(j.response.results)) ? j.response.results : (Array.isArray(j.results) ? j.results : []);
    const sources = normalizeSources(results.map((it) => ({
      url: it.url,
      title: it.title,
      snippet: String(it.content || '').trim(),
      summary: String(it.content || '').trim(),
      publishedRaw: it.published_date ? String(it.published_date).trim() : '',
      publishedNote: it.published_date ? '供应商提供的发布日期，未核实' : '供应商未返回发布日期',
    })));
    const tokens = (j && j.response && j.response.token_usage && j.response.token_usage.total_tokens) || 0;
    return { ok: true, provider: 'tavily', sources, usage: { tokens }, basis: 'Tavily 搜索（credits 计费）' };
  } catch (e) {
    if (e instanceof BillingDispatchError) return { ok: false, code: e.code, message: e.message };
    return { ok: false, message: 'tavily 搜索失败：' + String((e && e.message) || e) };
  } finally {
    try { dispatch?.finish(); } catch (_) { /* 保留预占待核对。 */ }
  }
}

// 简版分级路由：短查询/简单问答→DeepSeek（便宜）；长查询/多约束/研究型→Tavily（深）
export function chooseTier(query) {
  const q = String(query || '');
  const long = [...q].length > 30;
  const complex = /对比|分析|调研|研究|趋势|为什么|怎么样|原因|影响|推荐/.test(q);
  return (long || complex) ? 'advanced' : 'basic';
}

export const searchPaidCapability = {
  meta: {
    id: 'search-paid',
    kind: 'search',
    label: '联网搜索（DeepSeek 官方 + Tavily，分级路由）',
    cost: 'per-call',
    enabled: !!keyOf().deepseek, // 默认：有 DeepSeek key 即启用（Tavily 可选）
  },

  async probe() {
    const k = keyOf();
    return {
      ok: !!(k.deepseek || k.tavily),
      detail: 'DeepSeek 搜索：' + (k.deepseek ? '已配置' : '未配置') + '；Tavily：' + (k.tavily ? '已配置' : '未配置'),
    };
  },

  describe() {
    return {
      kind: 'search',
      inputs: { query: '检索词', tier: 'basic|advanced（缺省自动路由）', count: '条数（默认 8）' },
      outputs: { ok: 'boolean', provider: 'deepseek|tavily', sources: '[{url,title,snippet,summary,publishedRaw,publishedNote}]' },
      note: '价格：DeepSeek 按成功请求；Tavily 按 credits。失败显式，不跨供应商自动回退',
    };
  },

  async run({ query = '', tier = '', count = 8, actor, requestId, env = process.env, signal } = {}) {
    const t = tier === 'basic' || tier === 'advanced' ? tier : chooseTier(query);
    const shared = { query, actor, requestId, env, signal };
    const r = t === 'advanced'
      ? await tavilySearch({ ...shared, maxResults: count })
      : await deepseekSearch({ ...shared, count });
    return { ...r, data: { sources: r.sources || [], provider: r.provider || '' } };
  },
};
