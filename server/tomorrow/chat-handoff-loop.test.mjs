// chat-handoff-loop.test.mjs —— 显式 handoff（OpenAI 循环规则 b）：handoff 事件 / 换 agent 后上下文 / 循环护栏不变。
// 隔离：fetch 替身（不出网）；TOMORROW_CHAT_HANDOFF 默认关（反例冻结）。
import assert from 'node:assert/strict';
import { test, after, beforeEach } from 'node:test';

Object.assign(process.env, {
  REAL_MODEL_ENABLED: '1', DEEPSEEK_BASE_URL: 'https://provider.invalid', DEEPSEEK_API_KEY: 'sk-handoff-stub',
  TOMORROW_CHAT_TOOL_LOOP: '1', TOMORROW_CHAT_HANDOFF: '1', REAL_OBSERVATION_ENABLED: '1',
});
const { generateReply, HANDOFF_TOOL_NAME } = await import('./chat/reply.js');
const { routeHandoffRequest, routeIntentStamped, HANDOFF_TARGETS } = await import('./intentRouter.js');
const realFetch = globalThis.fetch;
after(() => { globalThis.fetch = realFetch; });
beforeEach(() => { process.env.TOMORROW_CHAT_HANDOFF = '1'; delete process.env.TOMORROW_CHAT_MAX_TOOL_TURNS; });

const sys = (c) => ({ role: 'system', content: c });
const usr = (c) => ({ role: 'user', content: c });
const ho = (target, id = 'h1') => ({ id, type: 'function', function: { name: HANDOFF_TOOL_NAME, arguments: JSON.stringify({ target }) } });
const resp = (message, usage = { prompt_tokens: 10, completion_tokens: 2 }) => ({ choices: [{ message }], usage });
const BASE_TOOLS = [{ type: 'function', function: { name: 'generate_document', parameters: { type: 'object', properties: {} } } }];

function scripted(responses, seen) {
  let i = 0;
  globalThis.fetch = async (_u, opts) => {
    seen.push(JSON.parse(opts.body));
    const r = responses[Math.min(i++, responses.length - 1)];
    return { ok: true, status: 200, json: async () => r, text: async () => JSON.stringify(r) };
  };
}
async function run({ target = 'chat.plain', hop = 0, via = [], maxHops = 3 } = {}) {
  const events = []; const usages = [];
  const reply = { messages: [sys('persona'), usr('帮我弄个文档')], maxTokens: 256, model: { requestMode: 'real' }, tools: BASE_TOOLS, included: [], questions: [], toolContext: null, thinking: false,
    intent: { ok: true, intent: 'chat', decision: 'route', target, handoff: { target, hop, maxHops, via, status: 'stamped' } } };
  const r = await generateReply({ actor: 'a', reply, signal: new AbortController().signal, dispatch: null, emit: (e, d) => events.push([e, d]), onUsage: (u) => usages.push(u) });
  return { r, events, usages };
}
const ev = (events, name) => events.filter(([e]) => e === name).map(([, d]) => d);

test('routeHandoffRequest：盖戳字段由部署端给；四不变量（hop 上限/回环/未知目标）显式拒绝', () => {
  const ok = routeHandoffRequest('documents.generate', { hop: 1, maxHops: 3, via: ['chat.plain'], nowMs: 42 });
  assert.equal(ok.ok, true); assert.equal(ok.decision, 'handoff'); assert.equal(ok.handoff.status, 'stamped');
  assert.deepEqual([ok.handoff.hop, ok.handoff.stampedAt, ok.handoff.via], [1, 42, ['chat.plain']]);
  assert.match(ok.routeId, /^rt-/);
  const limit = routeHandoffRequest('tasks.create', { hop: 4, maxHops: 3, via: [] });
  assert.deepEqual([limit.ok, limit.decision, limit.reasonCode, limit.handoff.status], [false, 'route_failed', 'ak7-hop-limit-exceeded', 'refused']);
  const loop = routeHandoffRequest('chat.plain', { hop: 2, maxHops: 3, via: ['chat.plain', 'documents.generate'] });
  assert.equal(loop.reasonCode, 'ak7-handoff-loop');
  const unknown = routeHandoffRequest('rm -rf', { hop: 1, maxHops: 3, via: [] });
  assert.equal(unknown.reasonCode, 'ak7-handoff-unknown-target'); assert.equal(unknown.ok, false);
  assert.deepEqual([...HANDOFF_TARGETS].sort(), ['chat.plain', 'documents.generate', 'memory.append', 'tasks.create']);
  // 既有入口不回归：不传 meta = A-K7 原 shape
  assert.equal(routeIntentStamped('你好').handoff, undefined);
});

test('handoff 事件 + 重跑：交接受理 → 发 handoff 事件、下一轮请求带交接上下文与回填对、用量逐轮入账', async () => {
  const seen = [];
  scripted([resp({ content: '', tool_calls: [ho('documents.generate')] }, { prompt_tokens: 20 }), resp({ content: '好，文档处理中', tool_calls: [] }, { prompt_tokens: 30 })], seen);
  const { r, events, usages } = await run();
  assert.equal(r.ok, true, JSON.stringify(r));
  const [h] = ev(events, 'handoff');
  assert.deepEqual([h.from, h.to, h.hop, h.maxHops, h.status, h.round], ['chat.plain', 'documents.generate', 1, 3, 'stamped', 1]);
  assert.match(h.routeId, /^rt-/);
  assert.equal(seen.length, 2, '交接后重跑一轮');
  assert.deepEqual(usages, [{ prompt_tokens: 20 }, { prompt_tokens: 30 }], '每轮 usage 原样入账');
  assert.deepEqual(r.handoffChain.map((c) => [c.from, c.to, c.hop]), [['chat.plain', 'documents.generate', 1]]);
  assert.equal(r.text, '好，文档处理中');
});

test('交接后上下文正确：system 追加交接段、保留原 persona；回填成对；工具集按目标重选', async () => {
  const seen = [];
  scripted([resp({ content: '', tool_calls: [ho('documents.generate')] }), resp({ content: 'ok', tool_calls: [] })], seen);
  await run();
  const second = seen[1];
  assert.match(second.messages[0].content, /^persona\n\n【交接上下文】本轮已由「chat\.plain」交接给「documents\.generate」/);
  const assistant = second.messages.find((m) => m.role === 'assistant');
  const tool = second.messages.find((m) => m.role === 'tool');
  assert.equal(assistant.tool_calls[0].id, 'h1'); assert.equal(tool.tool_call_id, 'h1');
  assert.match(tool.content, /交接已受理/);
  assert.ok(second.tools.some((t) => t.function.name === 'generate_document'), '文档 agent 保留文档工具');
  assert.ok(second.tools.some((t) => t.function.name === HANDOFF_TOOL_NAME));
  assert.ok(seen[0].tools.some((t) => t.function.name === HANDOFF_TOOL_NAME), '首轮即暴露 handoff 工具');
  // 交接到 chat.plain（从任务 agent 回聊天）：无工具
  const seen2 = [];
  scripted([resp({ content: '', tool_calls: [ho('chat.plain')] }), resp({ content: '聊聊', tool_calls: [] })], seen2);
  const { r } = await run({ target: 'tasks.create' });
  assert.equal(r.ok, true);
  assert.equal(seen2[1].tools, undefined, '交接到普通聊天后不再给工具');
  assert.match(seen2[1].messages[0].content, /普通聊天/);
});

test('循环保护不变：A→B→A 回环被拒（route.failed + 说出口 + 不再调模型）', async () => {
  const seen = [];
  scripted([resp({ content: '', tool_calls: [ho('documents.generate', 'h1')] }), resp({ content: '', tool_calls: [ho('chat.plain', 'h2')] }), resp({ content: 'SHOULD-NOT-REACH' })], seen);
  const { r, events } = await run();
  assert.equal(seen.length, 2, '回环被拒后不再调模型');
  const [fail] = ev(events, 'route.failed');
  assert.deepEqual([fail.reasonCode, fail.status], ['ak7-handoff-loop', 'refused']);
  assert.match(r.text, /路由失败回执/);
  assert.equal(r.routeReceipt.reasonCode, 'ak7-handoff-loop');
  assert.equal(ev(events, 'handoff').length, 1, '只有首跳被受理');
  assert.ok(!r.text.includes('SHOULD-NOT-REACH'));
});

test('循环保护不变：hop 超上限 / 未知目标显式拒绝；handoff 不绕过 max_turns', async () => {
  const seen = [];
  scripted([resp({ content: '', tool_calls: [ho('tasks.create')] })], seen);
  const lim = await run({ hop: 3, maxHops: 3 });
  assert.equal(ev(lim.events, 'route.failed')[0].reasonCode, 'ak7-hop-limit-exceeded');
  assert.equal(seen.length, 1);
  const seen2 = [];
  scripted([resp({ content: '', tool_calls: [ho('bad.target')] })], seen2);
  const unk = await run();
  assert.equal(ev(unk.events, 'route.failed')[0].reasonCode, 'ak7-handoff-unknown-target');
  assert.match(unk.r.text, /路由失败回执/);
  // max_turns=1：交接占一轮；第二次决策仍要工具 → 硬停，不再继续
  process.env.TOMORROW_CHAT_MAX_TOOL_TURNS = '1';
  const seen3 = [];
  scripted([resp({ content: '', tool_calls: [ho('documents.generate')] }), resp({ content: '', tool_calls: [{ id: 'g', type: 'function', function: { name: 'generate_document', arguments: '{}' } }] })], seen3);
  const capped = await run();
  // P0-A：硬停后新增 1 次无工具收尾（第 3 次模型请求），仍不执行 pending 的 generate_document、不绕过 max_turns。
  assert.equal(seen3.length, 3);
  assert.equal(seen3[2].tools, undefined, '收尾不再携带工具');
  assert.equal(ev(capped.events, 'loop.hard_stop').length, 1);
});

test('同轮并发工具：handoff 优先，其它工具不执行并回填“被交接取代”', async () => {
  const seen = [];
  const other = { id: 'w1', type: 'function', function: { name: 'weather_get', arguments: '{}' } };
  scripted([resp({ content: '', tool_calls: [other, ho('documents.generate', 'h9')] }), resp({ content: 'ok', tool_calls: [] })], seen);
  const { events } = await run();
  assert.equal(ev(events, 'tool.started').length, 0, '被取代的工具不执行');
  const tools = seen[1].messages.filter((m) => m.role === 'tool');
  assert.deepEqual(tools.map((t) => t.tool_call_id), ['w1', 'h9']);
  assert.match(tools[0].content, /未执行/);
});

test('反例冻结：默认关闭 → 请求不含 handoff 工具、不发 handoff 事件', async () => {
  process.env.TOMORROW_CHAT_HANDOFF = '0';
  const seen = [];
  scripted([resp({ content: '直接回答', tool_calls: [] })], seen);
  const { r, events } = await run();
  assert.equal(r.ok, true);
  assert.ok(!seen[0].tools.some((t) => t.function.name === HANDOFF_TOOL_NAME));
  assert.equal(ev(events, 'handoff').length, 0);
  assert.equal(r.handoffChain, undefined, '返回形状不增字段');
});
