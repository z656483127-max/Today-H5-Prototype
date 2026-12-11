// lib/llm-fallback.test.mjs —— G2 能力层 · 模型降级链验收（2026-12-11，DSH）
// 契约（任务卡 G2-②）：
//   开关 TOMORROW_MODEL_FALLBACK 默认关；关着时请求序列/重试/熔断/错误码与改动前逐字一致（无降级）。
//   打开后：主型号熔断打开 / 重试耗尽（429/5xx/传输未发出）→ 按角色用同供应商次级型号 **再试一次**
//   （chat→DEEPSEEK_CHAT_FALLBACK_MODEL，缺省 deepseek-flash；reasoner→DEEPSEEK_REASONER_FALLBACK_MODEL，缺省 deepseek-chat）；
//   仍失败才如实报错（ok:false / 抛错，带 fallback 元数据）；带 billing 预占、官方服务端工具、文件引用轮次不降级；
//   流式只在「流还没吐过任何正文」时降级，已吐字绝不换型号重放（防重复正文）。
// 运行（仓库根）：node --test lib/llm-fallback.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const L = pathToFileURL(path.resolve('lib/llm.js')).href;

function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
}
function close(server) {
  return new Promise((resolve) => server.close(resolve));
}
const chatCompletion = (content) => JSON.stringify({ choices: [{ message: { content } }], usage: { prompt_tokens: 11, completion_tokens: 5, total_tokens: 16 } });
const SSE_BODY = 'data: {"choices":[{"delta":{"content":"你好"}}]}\n\ndata: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":7,"completion_tokens":3}}\n\ndata: [DONE]\n\n';

// 本地供应商替身：按请求序回放；bodies 记录每次请求体（含 model），用来断言「主 3 次 → 次 1 次」。
function scriptedServer(scripted) {
  let hits = 0;
  const bodies = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      try { bodies.push(JSON.parse(raw)); } catch { bodies.push(null); }
      const step = scripted[Math.min(hits, scripted.length - 1)];
      hits += 1;
      const entry = typeof step === 'function' ? step() : step;
      const { status, body, headers } = entry || { status: 500, body: '{"error":"boom"}' };
      res.writeHead(status, { 'Content-Type': 'application/json', ...(headers || {}) });
      res.end(body);
    });
  });
  return { server, hits: () => hits, bodies, models: () => bodies.map((b) => b && b.model) };
}

function cleanEnv() {
  for (const key of Object.keys(process.env)) {
    if (key.startsWith('LLM_') || key.startsWith('DEEPSEEK_') || key === 'REAL_MODEL_ENABLED' || key === 'TOMORROW_MODEL_FALLBACK') delete process.env[key];
  }
}

const FALLBACK_ENV = {
  DEEPSEEK_CHAT_MODEL: 'deepseek-chat',
  DEEPSEEK_CHAT_FALLBACK_MODEL: 'deepseek-flash',
  DEEPSEEK_REASONER_FALLBACK_MODEL: 'deepseek-chat',
  TOMORROW_MODEL_FALLBACK: '1',
};
const PRIMARY_FAILURES = [
  { status: 503, body: '{"error":"unavailable"}' },
  { status: 503, body: '{"error":"unavailable"}' },
  { status: 503, body: '{"error":"unavailable"}' },
];

async function importFresh(port, extraEnv = {}) {
  cleanEnv();
  Object.assign(process.env, {
    REAL_MODEL_ENABLED: '1',
    DEEPSEEK_API_KEY: 'sk-fallback-test',
    DEEPSEEK_BASE_URL: 'http://127.0.0.1:' + port,
    LLM_RETRY_DELAYS_MS: '0,0,0',
    ...FALLBACK_ENV,
    ...extraEnv,
  });
  return import(L + '?t=' + Date.now() + '-' + Math.random().toString(36).slice(2));
}

const fakeDispatch = () => {
  const calls = [];
  return {
    calls,
    beforeFetch(phase) { calls.push(phase); },
    confirmFetch() {},
    hasDispatched() { return calls.length > 0; },
  };
};

// ==================================================================================
// 非流式：熔断/重试耗尽 → 次级型号再试一次
// ==================================================================================
test('complete：503 连续重试耗尽 → 次级型号成功（主 3 次 + 次 1 次），结果带 fallback 元数据', async () => {
  const stub = scriptedServer([...PRIMARY_FAILURES, { status: 200, body: chatCompletion('降级成功') }]);
  const port = await listen(stub.server);
  const llm = await importFresh(port, { LLM_CIRCUIT_FAILURE_THRESHOLD: '5' });
  try {
    const r = await llm.complete({ messages: [{ role: 'user', content: '你好' }] });
    assert.equal(r.ok, undefined, '降级成功 = 正常成功（不带 ok:false）');
    assert.equal(r.mocked, false);
    assert.equal(r.content, '降级成功');
    assert.deepEqual(stub.models(), ['deepseek-chat', 'deepseek-chat', 'deepseek-chat', 'deepseek-flash'], '主型号重试 3 次后才换次级型号');
    assert.deepEqual(
      { from: r.fallback.from, to: r.fallback.to, role: r.fallback.role, attempted: r.fallback.attempted },
      { from: 'deepseek-chat', to: 'deepseek-flash', role: 'chat', attempted: true },
    );
    const status = llm.circuitStatus();
    assert.equal(status.state, 'closed', '未到阈值：熔断不打开');
    assert.equal(status.failures, 1, '按逻辑请求记 1 次失败；次级成功不得清零主型号失败计数');
  } finally {
    await close(stub.server);
  }
});

test('complete：熔断已打开 → 零主型号外呼，直接用次级型号（成功也不解除熔断）', async () => {
  const stub = scriptedServer([
    ...PRIMARY_FAILURES,
    { status: 200, body: chatCompletion('主型号失败后的次级回复') },
    { status: 200, body: chatCompletion('熔断下的次级回复') },
  ]);
  const port = await listen(stub.server);
  const llm = await importFresh(port, { LLM_CIRCUIT_FAILURE_THRESHOLD: '1', LLM_CIRCUIT_COOLDOWN_MS: '600000' });
  try {
    const first = await llm.complete({ messages: [{ role: 'user', content: '第一句' }] });
    assert.equal(first.content, '主型号失败后的次级回复');
    assert.equal(llm.circuitStatus().state, 'open', '主型号连续失败到阈值 → 熔断打开');
    assert.equal(stub.hits(), 4, '第 1 句：主型号重试 3 次 + 次级 1 次');

    const second = await llm.complete({ messages: [{ role: 'user', content: '第二句' }] });
    assert.equal(second.ok, undefined, '熔断打开也要能用次级型号答复（可用性兜底）');
    assert.equal(second.content, '熔断下的次级回复');
    assert.equal(second.fallback.reason, 'circuit_open', '降级原因标明熔断打开');
    assert.equal(stub.hits(), 5, '第二句主型号零外呼，只 1 次次级');
    assert.equal(stub.models()[4], 'deepseek-flash');
    assert.equal(llm.circuitStatus().state, 'open', '次级成功不解除主型号熔断（健康信号不混）');
  } finally {
    await close(stub.server);
  }
});

test('complete：主型号与次级型号都失败 → 如实报错（ok:false + 两边原因），次级只试一次不重试', async () => {
  const stub = scriptedServer([...PRIMARY_FAILURES, { status: 503, body: '{"error":"secondary down"}' }]);
  const port = await listen(stub.server);
  const llm = await importFresh(port, { LLM_CIRCUIT_FAILURE_THRESHOLD: '9' });
  try {
    const r = await llm.complete({ messages: [{ role: 'user', content: 'x' }] });
    assert.equal(r.ok, false);
    assert.equal(r.code, 'provider_error');
    assert.equal(r.mocked, false, '绝不伪装成功/mock');
    assert.equal(r.fallback.failed, true);
    assert.equal(r.fallback.fallbackCode, 'provider_error');
    assert.match(r.message, /备用型号 deepseek-flash 也没成功/);
    assert.equal(stub.hits(), 4, '主 3 次 + 次 1 次（次级不重试）');
  } finally {
    await close(stub.server);
  }
});

test('complete：400 客户端错误不降级（换型号不会好，不额外花钱）', async () => {
  const stub = scriptedServer([{ status: 400, body: '{"error":"bad request"}' }]);
  const port = await listen(stub.server);
  const llm = await importFresh(port);
  try {
    const r = await llm.complete({ messages: [{ role: 'user', content: 'x' }] });
    assert.equal(r.ok, false);
    assert.equal(r.fallback, undefined, '400 不降级');
    assert.equal(stub.hits(), 1);
  } finally {
    await close(stub.server);
  }
});

test('complete：带 billing 预占的失败不降级（一次预占一次派发，不破记账口径）', async () => {
  const stub = scriptedServer([{ status: 503, body: '{"error":"unavailable"}' }]);
  const port = await listen(stub.server);
  const llm = await importFresh(port);
  try {
    const dispatch = fakeDispatch();
    const r = await llm.complete({ messages: [{ role: 'user', content: 'x' }], dispatch });
    assert.equal(r.ok, false);
    assert.equal(r.fallback, undefined);
    assert.deepEqual(dispatch.calls, ['decision']);
    assert.equal(stub.hits(), 1, '带预占连主型号重试都不做，更不降级');
  } finally {
    await close(stub.server);
  }
});

test('complete：开关关 → 行为与改动前完全一致（503 重试 3 次后 provider_error，无 fallback 字段）', async () => {
  const stub = scriptedServer([...PRIMARY_FAILURES, { status: 200, body: chatCompletion('不该走到这里') }]);
  const port = await listen(stub.server);
  const llm = await importFresh(port, { TOMORROW_MODEL_FALLBACK: '0' });
  try {
    const r = await llm.complete({ messages: [{ role: 'user', content: 'x' }] });
    assert.equal(r.ok, false);
    assert.equal(r.code, 'provider_error');
    assert.equal(r.fallback, undefined, '关着时没有任何降级痕迹');
    assert.equal(stub.hits(), 3, '只有主型号 3 次重试');
    assert.deepEqual(stub.models(), ['deepseek-chat', 'deepseek-chat', 'deepseek-chat']);
  } finally {
    await close(stub.server);
  }
});

// ==================================================================================
// 流式：只在未吐字时降级
// ==================================================================================
test('streamText：建连阶段 503 重试耗尽 → 次级型号流式成功（未吐字前才换型号）', async () => {
  const stub = scriptedServer([
    ...PRIMARY_FAILURES,
    { status: 200, body: SSE_BODY, headers: { 'Content-Type': 'text/event-stream' } },
  ]);
  const port = await listen(stub.server);
  const llm = await importFresh(port, { LLM_CIRCUIT_FAILURE_THRESHOLD: '9' });
  try {
    const out = [];
    for await (const delta of llm.streamText({ messages: [{ role: 'user', content: '你好' }] })) out.push(delta);
    assert.deepEqual(out, ['你好']);
    assert.equal(stub.hits(), 4);
    assert.deepEqual(stub.models(), ['deepseek-chat', 'deepseek-chat', 'deepseek-chat', 'deepseek-flash']);
  } finally {
    await close(stub.server);
  }
});

test('streamText：主与次都失败 → 抛错并带 fallback 元数据（不伪装成功）', async () => {
  const stub = scriptedServer([...PRIMARY_FAILURES, { status: 503, body: '{"error":"secondary down"}' }]);
  const port = await listen(stub.server);
  const llm = await importFresh(port, { LLM_CIRCUIT_FAILURE_THRESHOLD: '9' });
  try {
    let threw = null;
    try {
      for await (const _ of llm.streamText({ messages: [{ role: 'user', content: 'x' }] })) { /* */ }
    } catch (error) { threw = error; }
    assert.ok(threw, '两边都失败必须抛错');
    assert.equal(threw.fallback.failed, true);
    assert.equal(threw.fallback.fallbackCode, 'upstream_http_503');
    assert.equal(threw.primary.code, 'upstream_http_503');
    assert.equal(stub.hits(), 4, '次级只试一次');
  } finally {
    await close(stub.server);
  }
});

test('streamText：已经吐出正文后断流 → 绝不换型号重放（防重复正文）', async () => {
  const server = http.createServer((req, res) => {
    req.on('data', () => {});
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('data: {"choices":[{"delta":{"content":"半句"}}]}\n\n');
      setTimeout(() => { try { res.destroy(); } catch { /* 已断开 */ } }, 30);
    });
  });
  const port = await listen(server);
  const llm = await importFresh(port, { LLM_CIRCUIT_FAILURE_THRESHOLD: '9' });
  try {
    let threw = null;
    const out = [];
    try {
      for await (const delta of llm.streamText({ messages: [{ role: 'user', content: 'x' }] })) out.push(delta);
    } catch (error) { threw = error; }
    assert.ok(threw, '断流必须抛错');
    assert.deepEqual(out, ['半句'], '已吐出的正文照常产出');
    assert.equal(threw.fallback, undefined, '已吐字后不降级');
  } finally {
    server.closeAllConnections?.();
    await close(server);
  }
});

test('streamText：开关关 → 503 重试耗尽照旧抛 upstream_http_503（无 fallback 元数据）', async () => {
  const stub = scriptedServer([...PRIMARY_FAILURES, { status: 200, body: SSE_BODY, headers: { 'Content-Type': 'text/event-stream' } }]);
  const port = await listen(stub.server);
  const llm = await importFresh(port, { TOMORROW_MODEL_FALLBACK: '0' });
  try {
    let threw = null;
    try {
      for await (const _ of llm.streamText({ messages: [{ role: 'user', content: 'x' }] })) { /* */ }
    } catch (error) { threw = error; }
    assert.ok(threw);
    assert.equal(threw.code, 'upstream_http_503');
    assert.equal(threw.fallback, undefined);
    assert.equal(stub.hits(), 3);
  } finally {
    await close(stub.server);
  }
});

test('complete：reasoner 角色按角色配置选次级型号（可配）', async () => {
  const stub = scriptedServer([
    ...PRIMARY_FAILURES,
    { status: 200, body: chatCompletion('reasoner 降级成功') },
  ]);
  const port = await listen(stub.server);
  const llm = await importFresh(port, { LLM_CIRCUIT_FAILURE_THRESHOLD: '9', DEEPSEEK_REASONER_MODEL: 'deepseek-reasoner', DEEPSEEK_REASONER_FALLBACK_MODEL: 'deepseek-chat' });
  try {
    const r = await llm.complete({ messages: [{ role: 'user', content: 'x' }], model: 'deepseek-reasoner' });
    assert.equal(r.content, 'reasoner 降级成功');
    assert.equal(r.fallback.role, 'reasoner');
    assert.equal(r.fallback.to, 'deepseek-chat');
    assert.equal(stub.models()[3], 'deepseek-chat');
  } finally {
    await close(stub.server);
  }
});

test('complete：官方服务端工具轮次不降级（服务端工具只认 deepseek-flash，换型号会被 400）', async () => {
  const stub = scriptedServer([...PRIMARY_FAILURES]);
  const port = await listen(stub.server);
  const llm = await importFresh(port, { LLM_CIRCUIT_FAILURE_THRESHOLD: '9' });
  try {
    const r = await llm.complete({ messages: [{ role: 'user', content: 'x' }], suiteTools: ['deepseek_web_search'] });
    assert.equal(r.ok, false);
    assert.equal(r.fallback, undefined);
    assert.equal(stub.hits(), 3);
  } finally {
    await close(stub.server);
  }
});
