// ds-suite ① + ④ 单元测试：lib/llm.js 的官方服务端工具（联网搜索 / 阅读链接）请求与响应契约。
//   ① suiteTools 独立参数：与普通 tools / json 互斥；请求只带服务端工具、不发 tool_choice；
//   ③ 响应 server_tool_calls + annotations 归一成 suite.calls / suite.citations；
//   ④ 多轮：带 kind/signature 的 assistant 消息（server_tool_calls）原样进下一次请求。
// 只替换 globalThis.fetch，不出网；不写任何数据文件。
import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';

Object.assign(process.env, {
  REAL_MODEL_ENABLED: '1',
  DEEPSEEK_API_KEY: 'sk-suite-unit',
  DEEPSEEK_BASE_URL: 'https://provider.invalid',
  DEEPSEEK_SUITE_MODEL: 'deepseek-flash',
  DEEPSEEK_THINKING: '0',
});
delete process.env.DEEPSEEK_MODEL;
delete process.env.DEEPSEEK_CHAT_MODEL;

const {
  complete, resetCircuitBreaker, SUITE_MODEL,
  normalizeServerToolCalls, normalizeSuiteCitations, normalizeSuiteToolNames,
  suiteCallsPersistable,
} = await import('./llm.js');

const BASE = 'https://provider.invalid/chat/completions';
after(() => resetCircuitBreaker());
beforeEach(() => resetCircuitBreaker());

function captureFetch(t, responder) {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(String(url), BASE, '只允许调用被拦截的模型端点');
    const body = options && typeof options.body === 'string' ? JSON.parse(options.body) : null;
    calls.push(body);
    const result = responder(calls.length, body);
    return result instanceof Response ? result : Response.json(result);
  });
  return calls;
}

// Chat Completions 扩展响应：message.server_tool_calls（步骤 → 调用）+ message.annotations（url_citation）。
const SUITE_MESSAGE = {
  role: 'assistant',
  content: 'DeepSeek V4.1 的更新主要有联网搜索与阅读链接。',
  reasoning_content: '',
  annotations: [
    { type: 'url_citation', url_citation: { url: 'https://api-docs.deepseek.com/zh-cn/updates/', title: '更新日志', start_index: 0, end_index: 11 } },
  ],
  server_tool_calls: [
    {
      index: 0,
      reasoning_content: '',
      calls: [
        {
          index: 0,
          id: 'srvtoolu_s_00_unit1',
          type: 'deepseek_web_search',
          kind: 'search',
          action: { type: 'search', queries: ['DeepSeek V4.1 更新'] },
          status: 'completed',
          sources: [
            { type: 'url', url: 'https://api-docs.deepseek.com/zh-cn/updates/', title: '更新日志', snippet: 'V4.1', site_name: 'DeepSeek API Docs', published_at: '2026-11-13T00:00:00+00:00' },
            { type: 'url', url: 'https://example.com/news', title: 'Example 报道', snippet: '...', site_name: 'Example', published_at: null },
          ],
        },
      ],
    },
  ],
};
const suiteResponse = (message = SUITE_MESSAGE) => ({
  id: 'chatcmpl-suite-unit',
  choices: [{ index: 0, message, finish_reason: 'stop' }],
  usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120, server_tool_use: { tool_search: 1, tool_fetch: 0 } },
});

test('① suiteTools 请求只带服务端工具：无普通 tools、无 tool_choice、模型取 deepseek-flash', async (t) => {
  assert.equal(SUITE_MODEL, 'deepseek-flash');
  const calls = captureFetch(t, () => suiteResponse());
  const result = await complete({
    messages: [{ role: 'user', content: '帮我查DeepSeek V4.1更新' }],
    suiteTools: ['deepseek_web_search', 'deepseek_read_url'],
  });
  assert.equal(result.ok, undefined, '成功路径沿用既有返回形状（无 ok:false）');
  assert.equal(calls.length, 1);
  const body = calls[0];
  assert.equal(body.model, 'deepseek-flash');
  assert.deepEqual(body.tools, [{ type: 'deepseek_web_search' }, { type: 'deepseek_read_url' }]);
  assert.equal(Object.hasOwn(body, 'tool_choice'), false, 'tool_choice 不能指定服务端工具，整个字段都不发');
  assert.equal(body.thinking.type, 'disabled');
  assert.equal(body.response_format, undefined, '服务端工具轮次 response_format 必须为 text');
});

test('① 服务端工具与普通 tools 互斥：混用显式失败且零外呼', async (t) => {
  const calls = captureFetch(t, () => suiteResponse());
  const result = await complete({
    messages: [{ role: 'user', content: '帮我查一下' }],
    tools: [{ type: 'function', function: { name: 'weather_get', parameters: { type: 'object', properties: {} } } }],
    suiteTools: ['deepseek_web_search'],
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'llm.suite_tools_conflict');
  assert.equal(calls.length, 0, '互斥冲突必须在发请求前失败');
});

test('① suiteTools + json/outputSchema 也互斥（response_format 不能是 json_object）', async (t) => {
  const calls = captureFetch(t, () => suiteResponse());
  const r1 = await complete({ messages: [{ role: 'user', content: 'x' }], suiteTools: ['deepseek_web_search'], json: true });
  const r2 = await complete({ messages: [{ role: 'user', content: 'x' }], suiteTools: ['deepseek_web_search'], outputSchema: { name: 'x', schema: { type: 'object' } } });
  assert.equal(r1.ok, false);
  assert.equal(r1.code, 'llm.suite_tools_conflict');
  assert.equal(r2.ok, false);
  assert.equal(r2.code, 'llm.suite_tools_conflict');
  assert.equal(calls.length, 0);
});

test('① 非法/空 suiteTools 显式失败（不静默退化成普通工具）', async (t) => {
  const calls = captureFetch(t, () => suiteResponse());
  const bad = await complete({ messages: [{ role: 'user', content: 'x' }], suiteTools: ['web_search'] });
  const empty = await complete({ messages: [{ role: 'user', content: 'x' }], suiteTools: [] });
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 'llm.invalid_suite_tools');
  assert.equal(empty.ok, false);
  assert.equal(empty.code, 'llm.invalid_suite_tools');
  assert.equal(calls.length, 0);
});

test('③ 响应解析：server_tool_calls → suite.calls，annotations → suite.citations（含展示字段与引用文本）', async (t) => {
  captureFetch(t, () => suiteResponse());
  const result = await complete({
    messages: [{ role: 'user', content: '帮我查DeepSeek V4.1更新' }],
    suiteTools: ['deepseek_web_search', 'deepseek_read_url'],
  });
  assert.equal(result.content, SUITE_MESSAGE.content);
  assert.deepEqual(result.toolCalls, [], '服务端工具不进入普通 tool_calls 回填循环');
  const suite = result.suite;
  assert.ok(suite, '必须带 suite 解析结果');
  assert.deepEqual(suite.requested, ['deepseek_web_search', 'deepseek_read_url']);
  assert.equal(suite.calls.length, 1);
  const call = suite.calls[0];
  assert.equal(call.name, 'deepseek_web_search');
  assert.equal(call.kind, 'search');
  assert.deepEqual(call.action, { type: 'search', queries: ['DeepSeek V4.1 更新'] });
  assert.equal(call.status, 'completed');
  assert.equal(call.sources.length, 2);
  assert.equal(call.sources[0].siteName, 'DeepSeek API Docs');
  assert.equal(call.sources[0].pageAge, '2026-11-13T00:00:00+00:00');
  assert.equal(suite.citations.length, 1);
  assert.equal(suite.citations[0].url, 'https://api-docs.deepseek.com/zh-cn/updates/');
  assert.equal(suite.citations[0].title, '更新日志');
  assert.equal(suite.citations[0].startIndex, 0);
  assert.equal(suite.citations[0].endIndex, 11);
  assert.equal(suite.citations[0].citedText, [...SUITE_MESSAGE.content].slice(0, 11).join(''));
  assert.equal(suite.serverToolCalls[0].calls[0].id, 'srvtoolu_s_00_unit1');
  assert.equal(result.usage.server_tool_use.tool_search, 1);
});

test('③ 阅读链接：signature/page/kind=read_link 保留（该块是网页正文的唯一载体）', async (t) => {
  const readMessage = {
    role: 'assistant',
    content: 'example.com 是文档示例域名。',
    annotations: [{ type: 'url_citation', url_citation: { url: 'https://example.com/a', title: 'Example', start_index: 0, end_index: 8 } }],
    server_tool_calls: [{
      index: 0,
      reasoning_content: '读一下',
      calls: [{
        index: 0,
        id: 'srvtoolu_rl_01_unit', type: 'deepseek_read_url', kind: 'read_link',
        action: { type: 'read_link', url: 'https://example.com/a' }, status: 'completed',
        page: { url: 'https://example.com/a', title: 'Example Domain', published_at: '2026-01-01' },
        signature: 'tQU8k+8Ko7MY5XDAvJd0-SIGNATURE',
      }],
    }],
  };
  captureFetch(t, () => suiteResponse(readMessage));
  const result = await complete({ messages: [{ role: 'user', content: '总结 https://example.com/a' }], suiteTools: ['deepseek_read_url'] });
  const call = result.suite.calls[0];
  assert.equal(call.name, 'deepseek_read_url');
  assert.equal(call.kind, 'read_link');
  assert.equal(call.page.title, 'Example Domain');
  assert.equal(call.signature, 'tQU8k+8Ko7MY5XDAvJd0-SIGNATURE');
  assert.equal(result.suite.serverToolCalls[0].calls[0].signature, 'tQU8k+8Ko7MY5XDAvJd0-SIGNATURE');
});

test('④ 多轮回传：assistant.server_tool_calls（kind/signature）原样进下一次请求', async (t) => {
  const calls = captureFetch(t, () => suiteResponse({
    role: 'assistant', content: '按上面网页回答。',
    server_tool_calls: [{
      index: 0, reasoning_content: '',
      calls: [{ index: 0, id: 'srvtoolu_rl_02', type: 'deepseek_read_url', kind: 'read_link', action: { type: 'read_link', url: 'https://example.com/a' }, status: 'completed', page: { url: 'https://example.com/a', title: 'Example' }, signature: 'sig-roundtrip' }],
    }],
  }));
  const roundTripped = [{
    index: 0,
    reasoning_content: '',
    calls: [{ index: 0, id: 'srvtoolu_rl_01', type: 'deepseek_read_url', kind: 'read_link', action: { type: 'read_link', url: 'https://example.com/a' }, status: 'completed', page: { url: 'https://example.com/a', title: 'Example' }, signature: 'sig-roundtrip' }],
  }];
  await complete({
    messages: [
      { role: 'user', content: '用一句话总结 https://example.com/a' },
      { role: 'assistant', content: 'example.com 是文档示例域名。', server_tool_calls: roundTripped },
      { role: 'user', content: '原样引用这个网页的第一句话' },
    ],
    suiteTools: ['deepseek_read_url'],
  });
  const body = calls[0];
  const assistant = body.messages.find((m) => m.role === 'assistant');
  assert.ok(assistant, 'assistant 历史消息必须保留');
  assert.deepEqual(assistant.server_tool_calls, roundTripped, 'kind/signature 必须原样回传');
});

test('④ 持久化归一：超大数据只剥思考、保留 signature；citations 保留有效 URL', () => {
  const steps = [{ index: 0, reasoning_content: 'x'.repeat(300000), calls: [{ index: 0, id: 'c1', type: 'deepseek_read_url', kind: 'read_link', action: { type: 'read_link', url: 'https://example.com/a' }, status: 'completed', signature: 'sig-keep' }] }];
  const compact = suiteCallsPersistable(steps);
  assert.ok(JSON.stringify(compact).length <= 262144);
  assert.equal(compact[0].reasoning_content, undefined, '只剥思考文本');
  assert.equal(compact[0].calls[0].signature, 'sig-keep', 'signature 必须保留');
  const normalized = normalizeServerToolCalls([{ index: 0, calls: [{ index: 0, id: 'c2', type: 'deepseek_web_search', kind: 'search', action: { type: 'search', queries: ['q'] }, status: 'failed', error: { code: 'unavailable' }, sources: [{ url: 'not-a-url', title: 'x' }] }] }]);
  assert.equal(normalized[0].status, 'failed');
  assert.equal(normalized[0].error, 'unavailable');
  assert.deepEqual(normalized[0].sources, [], '非 http(s) 来源丢弃');
  const citations = normalizeSuiteCitations({ content: '😀abc', annotations: [{ type: 'url_citation', url_citation: { url: 'https://example.com/x', title: '', start_index: 0, end_index: 2 } }] });
  assert.equal(citations[0].title, 'https://example.com/x', 'title 缺失时用 URL');
  assert.equal(citations[0].citedText, '😀a', 'start/end 按 Unicode 码点计数');
});

test('① 普通 tools 路径零回退：仍然带 tool_choice=auto（回归护栏）', async (t) => {
  const calls = captureFetch(t, () => ({ choices: [{ message: { content: '好的', tool_calls: [] } }] }));
  await complete({
    messages: [{ role: 'user', content: '普通聊天' }],
    tools: [{ type: 'function', function: { name: 'weather_get', parameters: { type: 'object', properties: {} } } }],
  });
  assert.deepEqual(calls[0].tools[0].function.name, 'weather_get');
  assert.equal(calls[0].tool_choice, 'auto');
  assert.equal(calls[0].tools.some((tItem) => String(tItem.type).startsWith('deepseek_')), false);
});

test('③ 供应商 4xx：显式 provider_error（不重试、不静默 mock）', async (t) => {
  const calls = captureFetch(t, () => new Response(JSON.stringify({ error: { message: 'tool_choice: deepseek_web_search cannot be forced' } }), { status: 400, headers: { 'content-type': 'application/json' } }));
  const result = await complete({ messages: [{ role: 'user', content: '帮我查' }], suiteTools: ['deepseek_web_search'] });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'provider_error');
  assert.equal(result.status, 400);
  assert.equal(calls.length, 1, '4xx 不进入重试环');
});

test('suiteTools 参数归一：接受字符串/对象/去重，拒绝未知工具名', () => {
  assert.deepEqual(normalizeSuiteToolNames('deepseek_web_search'), { ok: true, names: ['deepseek_web_search'] });
  assert.deepEqual(normalizeSuiteToolNames([{ type: 'deepseek_read_url' }, 'deepseek_read_url']), { ok: true, names: ['deepseek_read_url'] });
  assert.equal(normalizeSuiteToolNames(null).names, null);
  assert.equal(normalizeSuiteToolNames(['deepseek_web_search', 'web_search']).code, 'llm.invalid_suite_tools');
});
