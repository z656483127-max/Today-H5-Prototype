// prompt-prefix-cache.test.mjs —— 动态前缀缓存：前缀命中 / 变化段拼接 / 用量口径不变。
// 隔离：fetch 替身（不出网）；env 开关 TOMORROW_PROMPT_PREFIX_CACHE 默认关（反例冻结）。
import assert from 'node:assert/strict';
import { test, after } from 'node:test';

Object.assign(process.env, {
  REAL_MODEL_ENABLED: '1', DEEPSEEK_BASE_URL: 'https://provider.invalid', DEEPSEEK_API_KEY: 'sk-prefix-stub',
  TOMORROW_CHAT_TOOL_LOOP: '1', REAL_OBSERVATION_ENABLED: '1',
});
const { createPromptPrefixTracker, readCacheUsage } = await import('../../lib/llm.js');
const { generateReply } = await import('./chat/reply.js');
const realFetch = globalThis.fetch;
after(() => { globalThis.fetch = realFetch; delete process.env.TOMORROW_PROMPT_PREFIX_CACHE; });

const sys = (c) => ({ role: 'system', content: c });
const usr = (c) => ({ role: 'user', content: c });

test('前缀命中：追加尾巴 → 前缀 = 整个旧窗；首轮无可复用', () => {
  const t = createPromptPrefixTracker();
  const base = [sys('persona'), usr('hi')];
  const r1 = t.observe(base);
  assert.deepEqual({ p: r1.prefixMessages, t: r1.tailMessages, reused: r1.reused, round: r1.round }, { p: 0, t: 2, reused: false, round: 1 });
  const r2 = t.observe([...base, { role: 'assistant', content: null, tool_calls: [{ id: 'a', type: 'function', function: { name: 'x', arguments: '{}' } }] }, { role: 'tool', tool_call_id: 'a', content: 'ok' }]);
  assert.deepEqual({ p: r2.prefixMessages, t: r2.tailMessages, reused: r2.reused }, { p: 2, t: 2, reused: true });
  assert.equal(r2.prefixChars, 'persona'.length + 'hi'.length);
});

test('变化段拼接：中间消息变化 → 前缀在变动处截断；system 变化 → 前缀 0；同窗重复 → 全前缀', () => {
  const t = createPromptPrefixTracker();
  t.observe([sys('S'), usr('a'), usr('b')]);
  const mid = t.observe([sys('S'), usr('a'), usr('B2'), usr('c')]);
  assert.deepEqual({ p: mid.prefixMessages, t: mid.tailMessages }, { p: 2, t: 2 });
  const head = t.observe([sys('S2'), usr('a'), usr('B2'), usr('c')]);
  assert.deepEqual({ p: head.prefixMessages, reused: head.reused }, { p: 0, reused: false });
  const same = t.observe([sys('S2'), usr('a'), usr('B2'), usr('c')]);
  assert.equal(same.prefixMessages, 4); assert.equal(same.tailMessages, 0);
  assert.equal(same.prefixKey, t.observe([sys('S2'), usr('a'), usr('B2'), usr('c'), usr('d')]).prefixKey, '同一前缀 → 同 prefixKey');
  // 不同 tracker 互不串扰
  assert.equal(createPromptPrefixTracker().observe([sys('S2')]).prefixMessages, 0);
});

test('readCacheUsage：只读、不改 usage；DeepSeek/OpenAI 口径；未回报不臆造命中', () => {
  const ds = Object.freeze({ prompt_tokens: 100, completion_tokens: 5, prompt_cache_hit_tokens: 80, prompt_cache_miss_tokens: 20 });
  assert.deepEqual(readCacheUsage(ds), { reported: true, promptTokens: 100, hitTokens: 80, missTokens: 20 });
  assert.deepEqual(readCacheUsage({ prompt_tokens: 50, prompt_tokens_details: { cached_tokens: 30 } }), { reported: true, promptTokens: 50, hitTokens: 30, missTokens: 20 });
  assert.deepEqual(readCacheUsage({ prompt_tokens: 10, prompt_cache_hit_tokens: 99 }), { reported: true, promptTokens: 10, hitTokens: 10, missTokens: 0 }, 'hit 钳制到 prompt_tokens');
  assert.equal(readCacheUsage({ prompt_tokens: 10 }).reported, false);
  assert.equal(readCacheUsage({ prompt_tokens: 10 }).hitTokens, 0);
  assert.equal(readCacheUsage(undefined).reported, false);
});

function scriptedFetch(responses, seen) {
  let i = 0;
  globalThis.fetch = async (_url, opts) => {
    seen.push(JSON.parse(opts.body));
    const r = responses[Math.min(i++, responses.length - 1)];
    return { ok: true, status: 200, json: async () => r, text: async () => JSON.stringify(r) };
  };
}
const toolCall = { id: 'c1', type: 'function', function: { name: 'weather_get', arguments: '{}' } };
const mkReply = () => ({ messages: [sys('persona'), usr('天气?')], maxTokens: 256, model: { requestMode: 'real' }, tools: [{ type: 'function', function: { name: 'weather_get', parameters: { type: 'object', properties: {} } } }], included: [], questions: [], toolContext: null, thinking: false, intent: { ok: true, intent: 'chat', decision: 'route', target: 'chat.plain', handoff: { target: 'chat.plain', hop: 0, maxHops: 3, via: [], status: 'stamped' } } });
const run = async () => {
  const events = []; const usages = [];
  const r = await generateReply({ actor: 'a', reply: mkReply(), signal: new AbortController().signal, dispatch: null, emit: (e, d) => events.push([e, d]), onUsage: (u) => usages.push(u) });
  return { r, events, usages };
};
const U1 = { prompt_tokens: 100, completion_tokens: 10, prompt_cache_hit_tokens: 0, prompt_cache_miss_tokens: 100 };
const U2 = { prompt_tokens: 140, completion_tokens: 12, prompt_cache_hit_tokens: 100, prompt_cache_miss_tokens: 40 };
const resp = (msg, usage) => ({ choices: [{ message: msg }], usage });

test('多轮：开启后每轮一条 prompt.cache（第 2 轮命中前缀）；onUsage 每轮恰一次且原样', async () => {
  process.env.TOMORROW_PROMPT_PREFIX_CACHE = '1';
  const seen = [];
  scriptedFetch([resp({ content: '', tool_calls: [toolCall] }, U1), resp({ content: '晴', tool_calls: [] }, U2)], seen);
  const { r, events, usages } = await run();
  assert.equal(r.ok, true, JSON.stringify(r));
  const caches = events.filter(([e]) => e === 'prompt.cache').map(([, d]) => d);
  assert.equal(caches.length, 2);
  assert.deepEqual([caches[0].prefixMessages, caches[0].reused, caches[0].hitTokens], [0, false, 0]);
  assert.deepEqual([caches[1].prefixMessages, caches[1].tailMessages, caches[1].reused, caches[1].hitTokens, caches[1].missTokens], [2, 2, true, 100, 40]);
  assert.deepEqual(usages, [U1, U2], '每轮 usage 原样入账、不多不少');
  assert.equal(seen.length, 2);
  assert.deepEqual(seen[1].messages.slice(0, 2), seen[0].messages, '第 2 轮请求前缀与第 1 轮逐字相同');
});

test('反例冻结：默认关闭 → 无 prompt.cache 事件，请求形状与 usage 记账不变', async () => {
  delete process.env.TOMORROW_PROMPT_PREFIX_CACHE;
  const seen = [];
  scriptedFetch([resp({ content: '', tool_calls: [toolCall] }, U1), resp({ content: '晴', tool_calls: [] }, U2)], seen);
  const { r, events, usages } = await run();
  assert.equal(r.ok, true);
  assert.equal(events.some(([e]) => e === 'prompt.cache'), false);
  assert.deepEqual(usages, [U1, U2]);
});
