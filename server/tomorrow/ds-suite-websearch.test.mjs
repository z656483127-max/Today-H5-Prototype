// ds-suite ②③④⑤ 集成测试：/api/chat 的「官方服务端联网工具轮次」。
//   ② 路由判定：要联网/含链接 → 该轮只声明 deepseek_web_search / deepseek_read_url（不传普通 tools）；普通聊天照旧；
//   ③ 响应 server_tool_calls / annotations → 既有 tool.started/tool.result 事件 + citations 事件（前端据此显示引用）；
//   ④ 多轮：assistant.server_tool_calls（kind/signature）持久化并随下一次请求原样回传；
//   ⑤ 回退：官方工具失败（无 billing 预约）→ suite.fallback + 本轮普通工具决策照常完成。
// 真实 Next 路由 + 真实 SSE + 真实消息存储，只替换模型 HTTP（不出网）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-suite-websearch-'));
const owner = 'ds-suite-websearch-owner';
const MODEL_BASE = 'https://provider.invalid/chat/completions';

Object.assign(process.env, {
  STORE_BACKEND: 'json', STORE_DATA_DIR: path.join(dir, 'store'), LEGACY_STORE_DIR: path.join(dir, 'legacy'),
  TOMORROW_MESSAGES_PATH: path.join(dir, 'messages.json'),
  TOMORROW_MEMORY_PATH: path.join(dir, 'memory.json'),
  TOMORROW_STATE_PATH: path.join(dir, 'state.json'),
  P5_STORE_PATH: path.join(dir, 'p5.sqlite'),
  TOMORROW_DEMO_ACTOR: owner, P5_SESSION_SECRET: 'ds-suite-websearch-secret', TOMORROW_DEMO_SESSION: '1',
  SCHEDULER_ENABLED: '0', REAL_MODEL_ENABLED: '1', TOMORROW_EXTRACT_MODEL: '0',
  DEEPSEEK_BASE_URL: 'https://provider.invalid', DEEPSEEK_API_KEY: 'sk-suite-stub',
  DEEPSEEK_SUITE_MODEL: 'deepseek-flash',
  TOMORROW_SUITE_WEB_TOOLS: '1',
  TOMORROW_AGENT_AUTO_DISPATCH: '0',
});
// 显式关掉会改变事件集合/外部调用的旁路能力，保证本文件基线可复现。
delete process.env.TOMORROW_AUTHN_ENABLED;
delete process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED;
delete process.env.TOMORROW_BILLING_ENABLED;
delete process.env.TOMORROW_CHAT_TOOL_LOOP;
delete process.env.TOMORROW_CHAT_NATIVE_STREAM;
for (const d of [process.env.STORE_DATA_DIR, process.env.LEGACY_STORE_DIR]) {
  try { fs.mkdirSync(d, { recursive: true }); } catch (_) { /* ignore */ }
}

const hook = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'next/server') {
      return { url: pathToFileURL(path.join(ROOT, 'node_modules', 'next', 'server.js')).href, shortCircuit: true };
    }
    if (specifier.startsWith('@/')) {
      const base = path.join(ROOT, specifier.slice(2));
      for (const candidate of [base, base + '.js', path.join(base, 'index.js')]) {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          return { url: pathToFileURL(candidate).href, shortCircuit: true };
        }
      }
    }
    return next(specifier, context);
  },
});
after(() => {
  try { hook.deregister(); } catch (_) { /* ignore */ }
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) { /* ignore */ }
});

const { issueSession } = await import('../p5/auth.js');
const { POST } = await import('../../app/api/chat/route.js');
const { createMessageStore } = await import('./messageStore.js');
const { suiteIntentFor } = await import('./chat/suiteIntent.js');

const token = issueSession(owner);

const preview = (value, max = 400) => {
  try { const text = typeof value === 'string' ? value : JSON.stringify(value); return text.length > max ? text.slice(0, max) + '…' : text; } catch (_) { return String(value); }
};
function parseSse(raw) {
  const events = [];
  for (const chunk of String(raw).split('\n\n')) {
    if (!chunk.trim()) continue;
    const lines = chunk.split('\n');
    const eventLine = lines.find((line) => line.startsWith('event: '));
    const dataLine = lines.find((line) => line.startsWith('data: '));
    let data;
    try { data = dataLine === undefined ? undefined : JSON.parse(dataLine.slice('data: '.length)); } catch (error) { assert.fail('SSE data 行不是合法 JSON：' + String(error && error.message)); }
    events.push({ event: eventLine === null ? null : eventLine.slice('event: '.length), data });
  }
  return events;
}
const deltasOf = (events) => events.filter((item) => item.event === 'message.delta').map((item) => item.data.delta).join('');

function captureFetch(t, script) {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const urlStr = String(url);
    assert.equal(urlStr, MODEL_BASE, '❌ 不得真联网：只允许被拦截的模型端点');
    const body = options && typeof options.body === 'string' ? JSON.parse(options.body) : null;
    calls.push(body);
    const result = script(calls.length, body);
    return result instanceof Response ? result : Response.json(result);
  });
  return calls;
}

const finalText = (content) => ({ choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } });
const SEARCH_URL = 'https://api-docs.deepseek.com/zh-cn/updates/';
function searchResponse() {
  return {
    choices: [{
      index: 0,
      finish_reason: 'stop',
      message: {
        role: 'assistant',
        content: 'DeepSeek V4.1 的更新包括联网搜索与阅读链接。',
        reasoning_content: '',
        annotations: [{ type: 'url_citation', url_citation: { url: SEARCH_URL, title: '更新日志', start_index: 0, end_index: 4 } }],
        server_tool_calls: [{
          index: 0,
          reasoning_content: '',
          calls: [{
            index: 0, id: 'srvtoolu_s_00_it1', type: 'deepseek_web_search', kind: 'search',
            action: { type: 'search', queries: ['DeepSeek V4.1 更新'] }, status: 'completed',
            sources: [{ type: 'url', url: SEARCH_URL, title: '更新日志', snippet: 'V4.1', site_name: 'DeepSeek API Docs', published_at: '2026-11-13T00:00:00+00:00' }],
          }],
        }],
      },
    }],
    usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120, server_tool_use: { tool_search: 1 } },
  };
}
function readLinkResponse(signature = 'sig-read-link-1') {
  return {
    choices: [{
      index: 0,
      finish_reason: 'stop',
      message: {
        role: 'assistant',
        content: 'example.com 是专门用于文档示例的域名。',
        annotations: [{ type: 'url_citation', url_citation: { url: 'https://example.com/a', title: 'Example Domain', start_index: 0, end_index: 6 } }],
        server_tool_calls: [{
          index: 0,
          reasoning_content: '',
          calls: [{
            index: 0, id: 'srvtoolu_rl_00_it1', type: 'deepseek_read_url', kind: 'read_link',
            action: { type: 'read_link', url: 'https://example.com/a' }, status: 'completed',
            page: { url: 'https://example.com/a', title: 'Example Domain', published_at: null },
            signature,
          }],
        }],
      },
    }],
    usage: { prompt_tokens: 80, completion_tokens: 10, total_tokens: 90, server_tool_use: { tool_fetch: 1 } },
  };
}

let serial = 0;
async function chat(text, { conversationId, turnId, noTools = true } = {}) {
  const conv = conversationId || 'suite-' + ++serial;
  const tid = turnId || 'suite-turn-' + ++serial;
  const res = await POST(new Request('http://local/api/chat', {
    method: 'POST',
    headers: { 'x-p5-session': token, 'content-type': 'application/json' },
    body: JSON.stringify({ text, conversationId: conv, turnId: tid, noTools }),
  }));
  assert.equal(res.status, 200, '❌ 夹具：POST /api/chat 应 200');
  return { events: parseSse(await res.text()), conversationId: conv, turnId: tid };
}

// ==================================================================================
// ①/② 正例：要联网 → 官方服务端工具轮次（无普通 tools）+ 事件 + 引用
// ==================================================================================
test('正例：帮我查DeepSeek V4.1更新 → 联网搜索轮次、工具事件与引用，且不混用普通 tools', async (t) => {
  const calls = captureFetch(t, () => searchResponse());
  const { events, conversationId } = await chat('帮我查DeepSeek V4.1更新');

  assert.equal(calls.length, 1, '联网轮次只调用一次模型（服务端工具不走本地工具回填）');
  const body = calls[0];
  assert.equal(body.model, 'deepseek-flash', '服务端工具必须用 deepseek-flash');
  assert.deepEqual(body.tools, [{ type: 'deepseek_web_search' }, { type: 'deepseek_read_url' }], '只声明官方服务端工具');
  assert.equal(Object.hasOwn(body, 'tool_choice'), false, 'tool_choice 不能指定服务端工具');
  assert.equal(body.messages.some((m) => m && m.role === 'tool'), false, '不得出现本地工具回填');
  assert.match(String(body.messages[0].content), /【联网】/, '本轮 system 带官方联网引导');

  const started = events.filter((e) => e.event === 'tool.started');
  const results = events.filter((e) => e.event === 'tool.result');
  assert.equal(started.length, 1, '每个服务端调用一条 tool.started');
  assert.equal(results.length, 1, '每个服务端调用一条 tool.result');
  assert.equal(started[0].data.tool, 'deepseek_web_search');
  assert.equal(started[0].data.suite, true);
  assert.deepEqual(started[0].data.args, { action: 'search', queries: ['DeepSeek V4.1 更新'] });
  assert.equal(results[0].data.suite, true);
  assert.equal(results[0].data.ok, true);
  assert.equal(results[0].data.resultCount, 1);

  const citations = events.find((e) => e.event === 'citations');
  assert.ok(citations, '缺少 citations 事件；事件序列=' + preview(events.map((e) => e.event)));
  assert.equal(citations.data.citations.length, 1);
  assert.equal(citations.data.citations[0].url, SEARCH_URL);
  assert.equal(citations.data.citations[0].title, '更新日志');
  assert.equal(citations.data.suite, true);

  const completed = events.find((e) => e.event === 'turn.completed');
  assert.ok(completed);
  assert.deepEqual(completed.data.tools, ['deepseek_web_search']);
  assert.match(deltasOf(events), /DeepSeek V4\.1 的更新包括联网搜索与阅读链接/);

  // 持久化：引用随助手消息落盘（刷新后仍能显示）；signature 大块只在服务端读面可见，客户端读面剥离。
  const store = createMessageStore();
  const clientView = store.list({ actor: owner, conversationId });
  const assistant = clientView.items.find((it) => it.role === 'assistant');
  assert.ok(assistant);
  assert.equal(assistant.citations.length, 1);
  assert.equal(assistant.serverToolCalls, undefined, '客户端历史不携带 server_tool_calls（含 signature）');
  const serverView = store.list({ actor: owner, conversationId, includeServerTools: true });
  const serverAssistant = serverView.items.find((it) => it.role === 'assistant');
  assert.equal(serverAssistant.serverToolCalls[0].calls[0].id, 'srvtoolu_s_00_it1');
});

// ==================================================================================
// ② 负例：普通聊天不触发（普通 function tools 照旧）
// ==================================================================================
test('负例：普通聊天不触发联网轮次，普通 tools 与请求形状照旧', async (t) => {
  const calls = captureFetch(t, () => finalText('你好呀，我在。'));
  const { events } = await chat('你好呀，今天心情怎么样', { noTools: false });

  assert.equal(calls.length, 1);
  const body = calls[0];
  assert.equal(body.model, 'deepseek-chat', '非联网轮次仍用 CHAT_MODEL');
  assert.ok(Array.isArray(body.tools) && body.tools.length > 0, '普通轮次仍带 function tools');
  assert.equal(body.tools.some((item) => String(item.type).startsWith('deepseek_')), false, '不得声明服务端工具');
  assert.equal(body.tool_choice, 'auto');
  assert.equal(events.some((e) => e.event === 'citations'), false);
  assert.equal(events.some((e) => e.event === 'suite.fallback'), false);
  assert.equal(events.filter((e) => e.event === 'tool.started' && e.data.suite === true).length, 0);
  assert.equal(deltasOf(events), '你好呀，我在。');
});

// ==================================================================================
// ②③④ 链接轮次 + 多轮：读链接 signature 回传，signature 丢失则网页拼不回
// ==================================================================================
test('链接轮次：deepseek_read_url 单独声明；下一轮原样回传 kind/signature', async (t) => {
  const calls = captureFetch(t, (i) => (i === 1 ? readLinkResponse('sig-roundtrip-42') : finalText('网页第一句是 Example Domain。')));
  const conv = 'suite-link-conv';
  const first = await chat('看看这个 https://example.com/a 讲了什么', { conversationId: conv, turnId: 'suite-link-t1' });
  assert.equal(calls[0].model, 'deepseek-flash');
  assert.deepEqual(calls[0].tools, [{ type: 'deepseek_read_url' }], '给了链接且没有查/搜时只声明阅读链接');
  assert.equal(first.events.find((e) => e.event === 'tool.started').data.tool, 'deepseek_read_url');
  assert.equal(first.events.find((e) => e.event === 'citations').data.citations[0].url, 'https://example.com/a');

  const second = await chat('原样引用这个网页的第一句话', { conversationId: conv, turnId: 'suite-link-t2' });
  assert.equal(second.events.some((e) => e.event === 'citations'), false, '追问本身不含链接，不再声明服务端工具');
  assert.equal(calls.length, 2);
  const body = calls[1];
  assert.equal(body.tools, undefined, '追问轮不带普通 tools（noTools=true）');
  const assistant = (body.messages || []).find((m) => m && m.role === 'assistant');
  assert.ok(assistant, '历史里应有上一轮助手消息');
  assert.ok(Array.isArray(assistant.server_tool_calls) && assistant.server_tool_calls.length === 1, 'assistant.server_tool_calls 必须原样回传');
  const call = assistant.server_tool_calls[0].calls[0];
  assert.equal(call.kind, 'read_link');
  assert.equal(call.signature, 'sig-roundtrip-42', 'signature 是网页正文唯一载体，必须逐字回传');
  assert.equal(call.page.url, 'https://example.com/a');
});

// ==================================================================================
// ⑤ 回退：官方工具失败（无 billing 预约）→ suite.fallback + 普通工具决策照常完成
// ==================================================================================
test('回退：服务端工具 400 → suite.fallback，本轮退回普通工具决策并正常完成', async (t) => {
  const calls = captureFetch(t, (i) => {
    if (i === 1) {
      return new Response(JSON.stringify({ error: { message: 'tools: other tools cannot be used together with deepseek_web_search' } }), {
        status: 400, headers: { 'content-type': 'application/json' },
      });
    }
    return finalText('好的，我先按普通对话回答。');
  });
  const { events } = await chat('帮我查一下最新的 DeepSeek 新闻', { noTools: false });

  assert.equal(calls.length, 2, '第一次联网失败后应回退一次普通决策');
  const firstBody = calls[0];
  assert.deepEqual(firstBody.tools.map((item) => item.type), ['deepseek_web_search', 'deepseek_read_url']);
  const fallback = events.find((e) => e.event === 'suite.fallback');
  assert.ok(fallback, '失败必须如实发 suite.fallback；序列=' + preview(events.map((e) => e.event)));
  assert.match(String(fallback.data.code), /provider_error/);

  const secondBody = calls[1];
  assert.ok(Array.isArray(secondBody.tools) && secondBody.tools.some((item) => item.function && item.function.name), '回退轮使用普通 function tools');
  assert.equal(secondBody.tools.some((item) => String(item.type).startsWith('deepseek_')), false);
  const completed = events.find((e) => e.event === 'turn.completed');
  assert.ok(completed, '回退后本轮仍应正常完成');
  assert.equal(deltasOf(events), '好的，我先按普通对话回答。');
});

// ==================================================================================
// ② 判定纯函数：正例/负例/开关
// ==================================================================================
test('suiteIntentFor：正例命中、内部数据与普通聊天不误判、开关可关', () => {
  const search = suiteIntentFor('帮我查DeepSeek V4.1更新');
  assert.equal(search.reason, 'search');
  assert.deepEqual(search.tools, ['deepseek_web_search', 'deepseek_read_url']);
  const link = suiteIntentFor('https://api-docs.deepseek.com/zh-cn/guides/web_tools/');
  assert.equal(link.reason, 'url');
  assert.deepEqual(link.tools, ['deepseek_read_url']);
  const withLinkAndSearch = suiteIntentFor('帮我查一下 https://example.com/a 这篇报道');
  assert.deepEqual(withLinkAndSearch.tools, ['deepseek_web_search', 'deepseek_read_url']);
  for (const text of ['你好呀，今天心情不错', '帮我查一下我的任务', '帮我查一下我明天有什么安排', '帮我写一份周报', '你还记得我昨天说的吗', '帮我查天气']) {
    assert.equal(suiteIntentFor(text), null, '不应联网：' + text);
  }
  assert.equal(suiteIntentFor('帮我查DeepSeek V4.1更新', { enabled: false }), null, '开关关闭时回到旧行为');
  assert.equal(suiteIntentFor('看看 https://example.com/a', { enabled: false }), null);
});
