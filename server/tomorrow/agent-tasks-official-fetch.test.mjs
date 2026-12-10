// 后台任务读链接：官方 Fetch 优先 + 自写直连兜底（2026-12-10 P0，cc 复审第七节）
// 覆盖：官方请求形状/正文归一/截断/计费口径、错误码映射、SSRF 守卫、回落顺序、开关关闭、执行器接线与 weak 提示。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { officialWebFetch, markdownToText, looksLikeBlockPage, officialFetchEnabled } from './capabilities/web-fetch/official.js';
import { fetchPage } from './capabilities/web-fetch/index.js';
import { defaultExecutorTools } from './agentTasks/tools.js';
import { runAgentTask } from './agentTasks/executor.js';

const KEY = { DEEPSEEK_API_KEY: 'test-key', DEEPSEEK_BASE_URL: 'https://api.example.test' };
const publicLookup = async () => [{ address: '93.184.216.34', family: 4 }];
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const call = (id, name, args) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });

test('官方 Fetch：POST /v1/tools/fetch，鉴权/请求体对齐文档；正文转纯文本并截断', async () => {
  const seen = [];
  const r = await officialWebFetch({
    url: 'https://news.example/a#top', env: KEY, lookup: publicLookup,
    fetchImpl: async (url, options) => {
      seen.push({ url, options });
      return json(200, { title: '示例文章', content: '## 标题\n\n正文 **加粗** 与 [链接](https://news.example/x) ![图](https://news.example/i.png)\n\n> 引用' });
    },
  });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, 'https://api.example.test/v1/tools/fetch', '走 DEEPSEEK_BASE_URL 拼 /v1/tools/fetch');
  assert.equal(seen[0].options.method, 'POST');
  assert.equal(seen[0].options.headers.Authorization, 'Bearer test-key');
  assert.deepEqual(JSON.parse(seen[0].options.body), { url: 'https://news.example/a#top' }, '原样提交网址（带 #片段）');
  assert.equal(r.ok, true);
  assert.equal(r.provider, 'deepseek');
  assert.equal(r.requests, 1, '能力层只报告成功请求数，记账由调用方（L2）做');
  assert.equal(r.title, '示例文章');
  assert.equal(r.text, '标题\n正文 加粗 与 链接\n引用', 'markdown 标题/链接/图片/引用符去掉、空行收紧，正文留下');
  assert.equal(r.truncated, false);
});

test('官方 Fetch：超过 6000 字截断并标记；标题缺省为空串', async () => {
  const r = await officialWebFetch({ url: 'https://a.example/', env: KEY, lookup: publicLookup, fetchImpl: async () => json(200, { content: '字'.repeat(7000) }) });
  assert.equal(r.ok, true);
  assert.equal([...r.text].length, 6000);
  assert.equal(r.truncated, true);
  assert.equal(r.title, '');
});

test('官方 Fetch：文档里的错误码逐个显式映射（400/401/402/403/404/408/413/429/500/504），失败不记账', async () => {
  const cases = {
    400: 'fetch.invalid_url', 401: 'fetch.unauthorized', 402: 'billing.quota_exceeded', 403: 'fetch.blocked',
    404: 'fetch.unavailable', 408: 'fetch.timeout', 413: 'fetch.too_large', 429: 'fetch.rate_limited',
    500: 'fetch.upstream', 504: 'fetch.timeout',
  };
  for (const [status, code] of Object.entries(cases)) {
    const r = await officialWebFetch({
      url: 'https://a.example/', env: KEY, lookup: publicLookup,
      fetchImpl: async () => json(Number(status), { error: { message: 'x', type: 'invalid_request_error', param: null, code: 'x' } }),
    });
    assert.equal(r.ok, false, status);
    assert.equal(r.code, code, status);
    assert.equal(r.requests, undefined, status + ' 失败不报成功请求数（调用方据此不记账）');
  }
});

test('官方 Fetch：200 但没正文 = 显式失败且不计费；空 key 直接拒绝', async () => {
  const empty = await officialWebFetch({ url: 'https://a.example/', env: KEY, lookup: publicLookup, fetchImpl: async () => json(200, { title: '空壳', content: '  ' }) });
  assert.equal(empty.code, 'fetch.empty');
  assert.equal((await officialWebFetch({ url: 'https://a.example/', env: {}, lookup: publicLookup, fetchImpl: async () => json(200, { content: 'x' }) })).code, 'fetch.no_key');
});

test('官方 Fetch：本机/内网/带账号密码网址不交给第三方（不发请求）；我们这边解析不了域名时仍交给官方', async () => {
  let network = 0;
  const fetchImpl = async () => { network++; return json(200, { content: 'x'.repeat(50) }); };
  for (const url of ['http://127.0.0.1:3000/admin', 'http://10.0.0.5/', 'http://localhost/', 'http://user:pw@a.example/']) {
    const r = await officialWebFetch({ url, env: KEY, lookup: publicLookup, fetchImpl });
    assert.equal(r.ok, false, url);
  }
  assert.equal(network, 0, '内网/非法网址一个都不许发出去');
  const body = [];
  const r = await officialWebFetch({
    url: 'https://example.com/', env: KEY,
    lookup: async () => { throw Object.assign(new Error('nx'), { code: 'ENOTFOUND' }); },
    fetchImpl: async (u, o) => { body.push(JSON.parse(o.body)); return json(200, { content: '远端抓到的正文'.repeat(10) }); },
  });
  assert.equal(r.ok, true, '本机 DNS 解析不了不等于官方抓不到');
  assert.equal(body[0].url, 'https://example.com/');
});

test('官方 Fetch：超时/取消显式返回；验证壳标 weak 但仍是 ok（内容不编）', async () => {
  const timeout = await officialWebFetch({ url: 'https://a.example/', env: KEY, lookup: publicLookup, fetchImpl: async () => { throw Object.assign(new Error('timed out'), { name: 'TimeoutError' }); } });
  assert.equal(timeout.code, 'fetch.timeout');
  const ctl = new AbortController(); ctl.abort();
  assert.equal((await officialWebFetch({ url: 'https://a.example/', env: KEY, signal: ctl.signal, lookup: publicLookup, fetchImpl: async () => json(200, { content: 'x' }) })).code, 'cancelled');
  const shell = await officialWebFetch({ url: 'http://mp.weixin.example/s', env: KEY, lookup: publicLookup, fetchImpl: async () => json(200, { title: '微信公众平台', content: '环境异常\n当前环境异常，完成验证后即可继续访问。\n去验证' }) });
  assert.equal(shell.ok, true);
  assert.equal(shell.weak, true, '验证页标 weak，不冒充原文');
  assert.equal(looksLikeBlockPage('该内容已被删除'), false);
  assert.equal(looksLikeBlockPage('请开启 JavaScript 后继续'), true);
});

test('markdownToText：标题/粗体/列表/行内代码/围栏代码/表格行都收敛成可读文本', () => {
  assert.equal(markdownToText('# 一\n## 二\n- 甲\n* 乙\n1. 丙\n**粗** `码`\n```js\nlet a=1\n```\n|a|b|\n'), '一\n二\n· 甲\n· 乙\n1. 丙\n粗 码\nlet a=1\n|a|b|');
  assert.equal(markdownToText(null), '');
});

test('读链接优先级：官方原文命中就用官方，不再走自写直连', async () => {
  const local = async () => { throw new Error('不该走自写直连'); };
  const r = await fetchPage({ url: 'https://a.example/', env: KEY, actor: 'u1', lookup: publicLookup, local, official: async () => ({ ok: true, url: 'https://a.example/', title: 't', text: '官方原文'.repeat(30), truncated: false, provider: 'deepseek' }) });
  assert.equal(r.ok, true);
  assert.equal(r.provider, 'deepseek');
  assert.equal(r.fallback, false);
});

test('读链接兜底：官方 404/只给验证壳/被安全策略拒时回落自写直连（这正是原来被拦的那批网页）', async () => {
  const local = async () => ({ ok: true, url: 'https://a.example/', title: '本地', text: '自写直连读到的原文'.repeat(20), truncated: false });
  for (const officialOut of [
    { ok: false, code: 'fetch.unavailable', message: '官方 404' },
    { ok: false, code: 'fetch.blocked', message: '官方 403' },
    { ok: true, url: 'https://a.example/', title: '微信公众平台', text: '环境异常，完成验证后即可继续访问。', truncated: false, weak: true },
  ]) {
    const r = await fetchPage({ url: 'https://a.example/', env: KEY, lookup: publicLookup, local, official: async () => officialOut });
    assert.equal(r.ok, true);
    assert.equal(r.provider, 'local', JSON.stringify(officialOut).slice(0, 60));
    assert.equal(r.fallback, true);
    assert.match(String(r.official), /unavailable|blocked|weak/, '回落原因可观测');
  }
});

test('读链接：官方好、自写直连失败 → 用官方；两边都只给壳 → 给最长的一份并标 weak', async () => {
  const officialGood = await fetchPage({ url: 'https://a.example/', env: KEY, lookup: publicLookup, local: async () => ({ ok: false, code: 'fetch.http_403', message: '网页返回 403' }), official: async () => ({ ok: true, url: 'https://a.example/', title: '官方', text: '官方正文'.repeat(30), truncated: false }) });
  assert.equal(officialGood.provider, 'deepseek');
  assert.equal(officialGood.ok, true);
  const weak = await fetchPage({ url: 'https://a.example/', env: KEY, lookup: publicLookup, local: async () => ({ ok: true, url: 'https://a.example/', title: '本地壳', text: '正在进行安全检测' }), official: async () => ({ ok: true, url: 'https://a.example/', title: '官方壳', text: '环境异常，完成验证后即可继续访问。'.repeat(3), truncated: false, weak: true }) });
  assert.equal(weak.ok, true);
  assert.equal(weak.weak, true);
  assert.match(weak.text, /环境异常/, '两边都只有壳时不让用户两手空空');
  const both = await fetchPage({ url: 'https://a.example/', env: KEY, lookup: publicLookup, local: async () => ({ ok: false, code: 'fetch.http_403', message: '网页返回 403' }), official: async () => ({ ok: false, code: 'fetch.blocked', message: '官方 403' }) });
  assert.equal(both.ok, false);
  assert.equal(both.code, 'fetch.http_403', '失败透出自写直连的原因（更接近用户能理解的口径）');
  assert.equal(both.official, 'fetch.blocked');
});

test('开关：TOMORROW_TASK_OFFICIAL_FETCH=0 或没有 key → 一步都不碰官方，直接自写直连', async () => {
  let officialCalls = 0;
  const official = async () => { officialCalls++; return { ok: true, text: 'x'.repeat(80) }; };
  const local = async () => ({ ok: true, url: 'https://a.example/', title: '本地', text: '自写直连正文'.repeat(20), truncated: false });
  const off = await fetchPage({ url: 'https://a.example/', env: { DEEPSEEK_API_KEY: 'k', TOMORROW_TASK_OFFICIAL_FETCH: '0' }, local, official });
  assert.equal(off.provider, 'local');
  assert.equal(off.official, 'disabled');
  const noKey = await fetchPage({ url: 'https://a.example/', env: {}, local, official });
  assert.equal(noKey.provider, 'local');
  assert.equal(officialCalls, 0);
  assert.equal(officialFetchEnabled({}), true, '默认开（与 TOMORROW_SUITE_WEB_TOOLS 同口径）');
  assert.equal(officialFetchEnabled({ TOMORROW_TASK_OFFICIAL_FETCH: '0' }), false);
});

test('执行器接线：web_fetch 走 fetchPage（官方优先）、官方成功按次记账；开关关时走自写直连且不记账', async () => {
  const calls = [];
  const billed = [];
  const env = { ...KEY };
  const tools = defaultExecutorTools({
    actor: 'u1', env, record: (e) => billed.push(e),
    fetchers: {
      official: async (o) => { calls.push(o); return { ok: true, url: o.url, title: '官方', text: '官方原文'.repeat(30), truncated: false, provider: 'deepseek', requests: 1 }; },
      local: async () => { throw new Error('不该走自写直连'); },
    },
  });
  const r = await tools.web_fetch({ url: 'https://news.example/a' }, {});
  assert.equal(r.provider, 'deepseek');
  assert.equal(calls[0].env, env, 'env 透传给能力层（开关/KEY/base 都在这份 env 里）');
  assert.deepEqual(billed, [{ actor: 'u1', kind: 'fetch', model: 'deepseek-fetch', requests: 1, env }], '官方成功 = 一笔 fetch 账（5 元/1000 次）');
  const offBilled = [];
  const offTools = defaultExecutorTools({ actor: 'u2', env: { DEEPSEEK_API_KEY: 'k', TOMORROW_TASK_OFFICIAL_FETCH: '0' }, record: (e) => offBilled.push(e), fetchers: { official: async () => { throw new Error('开关关了不该调官方'); }, local: async (o) => ({ ok: true, url: o.url, title: '本地', text: '本地正文'.repeat(30), truncated: false, provider: 'local' }) } });
  assert.equal((await offTools.web_fetch({ url: 'https://news.example/b' }, {})).provider, 'local');
  assert.deepEqual(offBilled, [], '自写直连不花钱，不记账');
});

test('执行器：只读到验证壳时，工具结果里提醒模型「别当依据」', async () => {
  const seen = [];
  const complete = async (opts) => {
    seen.push(opts);
    if (seen.length === 1) return { content: '', toolCalls: [call('c1', 'web_fetch', { url: 'https://mp.weixin.example/s' })] };
    return { content: '', toolCalls: [call('c2', 'finish', { summary: '没读到', report: '这页没打开，只有验证提示。', sources: [{ url: 'https://mp.weixin.example/s' }] })] };
  };
  const out = await runAgentTask({
    task: { taskId: 'at-shell', name: 'n', kind: 'generic', brief: '看看 https://mp.weixin.example/s' }, actor: 'u1', complete,
    tools: { web_fetch: async () => ({ ok: true, weak: true, url: 'https://mp.weixin.example/s', title: '微信公众平台', text: '环境异常，完成验证后即可继续访问。' }) },
  });
  assert.equal(out.status, 'succeeded');
  const toolMsg = seen[1].messages.find((m) => m.role === 'tool');
  assert.match(toolMsg.content, /验证\/拦截页/, 'weak 结果带提醒');
  assert.match(toolMsg.content, /别当依据用/);
});
