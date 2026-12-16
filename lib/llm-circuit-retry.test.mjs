// lib/llm-circuit-retry.test.mjs —— 第二批 ②+③ 验收（filter-1to7 合并）：熔断器 + retryPolicy 接线
// 基线：master 4362207。
// 契约（本文件按此验收 lib/llm.js 的熔断与重试接线）：
//   ② 熔断器：连续 provider 失败（429/5xx/request_not_sent）≥ LLM_CIRCUIT_FAILURE_THRESHOLD → OPEN；
//     冷却 LLM_CIRCUIT_COOLDOWN_MS 后下一次请求为半开探针（同一时刻仅一个）；成功恢复 CLOSED、失败再断。
//     落在 complete/streamText 真实路径入口；open/half_open 快速失败返回 code:'provider_error'（不回退 mock）、
//     且绝不触碰 billing 预占（beforeFetch 零调用）。
//   ③ retryPolicy：429/502/503/504 自动重试（最多 3 次，默认退避 0.5/1.5/3s；LLM_RETRY_DELAYS_MS 可覆盖）；
//     4xx 客户端错误不重试；重试耗尽 → 显式 provider_error（ok:false / 流式抛错），绝不回退 mock；
//     带 billing dispatch（预占台账）的请求不自动重放（一次预占一次派发）。
// 运行（仓库根）：node --test lib/llm-circuit-retry.test.mjs
// 注：本文件未登记进 p5 清单（package.json p5TestFiles / scripts/p5-manifest.json 不在本批写域），
//     由调用方显式运行；登记动作见任务报告。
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
function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const chatCompletion = (content) => JSON.stringify({ choices: [{ message: { content } }], usage: { total_tokens: 7 } });
const SSE_BODY = 'data: {"choices":[{"delta":{"content":"你好"}}]}\n\ndata: [DONE]\n\n';

// 本地供应商替身：按请求序回放 scripted（每项 {status, body} 或返回该项的函数）；记录命中数。
function scriptedServer(scripted) {
  let hits = 0;
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      const step = scripted[Math.min(hits, scripted.length - 1)];
      hits += 1;
      const entry = typeof step === 'function' ? step() : step;
      const { status, body, headers } = entry || { status: 500, body: '{"error":"boom"}' };
      res.writeHead(status, { 'Content-Type': 'application/json', ...(headers || {}) });
      res.end(body);
    });
  });
  return { server, hits: () => hits };
}

function cleanEnv() {
  for (const key of Object.keys(process.env)) {
    if (key.startsWith('LLM_') || key.startsWith('DEEPSEEK_') || key === 'REAL_MODEL_ENABLED') delete process.env[key];
  }
}

async function importFresh(port, extraEnv = {}) {
  cleanEnv();
  Object.assign(process.env, {
    REAL_MODEL_ENABLED: '1',
    DEEPSEEK_API_KEY: 'sk-circuit-retry-test',
    DEEPSEEK_BASE_URL: 'http://127.0.0.1:' + port,
    LLM_RETRY_DELAYS_MS: '0,0,0',
    ...extraEnv,
  });
  return import(L + '?t=' + Date.now() + '-' + Math.random().toString(36).slice(2));
}

const fakeDispatch = () => {
  const calls = [];
  return {
    calls,
    beforeFetch(phase, signal) { calls.push(phase); },
    confirmFetch(phase) { /* 替身：不回写台账 */ },
    hasDispatched() { return calls.length > 0; },
  };
};

// ==================================================================================
// ② 熔断器
// ==================================================================================
test('熔断：连续 3 次 5xx → 断开，第 4 次快速失败且零外呼（显式 provider_error，不回退 mock）', async () => {
  const stub = scriptedServer([{ status: 500, body: '{"error":"boom"}' }]);
  const port = await listen(stub.server);
  const llm = await importFresh(port, { LLM_CIRCUIT_FAILURE_THRESHOLD: '3', LLM_CIRCUIT_COOLDOWN_MS: '600000' });
  try {
    for (let n = 1; n <= 3; n += 1) {
      const r = await llm.complete({ messages: [{ role: 'user', content: '你好' }] });
      assert.equal(r.ok, false, '第 ' + n + ' 次：失败必须显式');
      assert.equal(r.code, 'provider_error');
      assert.equal(r.mocked, false, '绝不伪装成 mock');
      assert.equal(r.status, 500, '上游状态码透出');
      assert.equal(r.content, '');
      assert.equal(stub.hits(), n);
    }
    const open = await llm.complete({ messages: [{ role: 'user', content: '你好' }] });
    assert.equal(open.ok, false);
    assert.equal(open.code, 'provider_error', '熔断拒绝仍是显式 provider_error');
    assert.equal(open.mocked, false);
    assert.equal(open.circuit, 'open', '熔断拒绝带 circuit 标记');
    assert.equal(open.content, '');
    assert.equal(stub.hits(), 3, '断开后零外呼');
    assert.equal(llm.circuitStatus().state, 'open');
    assert.equal(llm.circuitStatus().failures, 3);
    assert.equal(llm.circuitStatus().threshold, 3);
  } finally {
    await close(stub.server);
  }
});

test('熔断：冷却结束 → 半开探针失败 → 再次断开（冷却重计）', async () => {
  const stub = scriptedServer([{ status: 500, body: '{"error":"boom"}' }]);
  const port = await listen(stub.server);
  const llm = await importFresh(port, { LLM_CIRCUIT_FAILURE_THRESHOLD: '2', LLM_CIRCUIT_COOLDOWN_MS: '120' });
  try {
    await llm.complete({ messages: [{ role: 'user', content: 'x' }] });
    await llm.complete({ messages: [{ role: 'user', content: 'x' }] });
    assert.equal(stub.hits(), 2);
    assert.equal(llm.circuitStatus().state, 'open');
    const blocked = await llm.complete({ messages: [{ role: 'user', content: 'x' }] });
    assert.equal(blocked.circuit, 'open');
    assert.equal(stub.hits(), 2, '冷却期内零外呼');

    await wait(160); // 超过 120ms 冷却
    const probe = await llm.complete({ messages: [{ role: 'user', content: 'x' }] });
    assert.equal(probe.ok, false, '探针仍失败');
    assert.equal(probe.status, 500, '探针真实外呼并透出状态');
    assert.equal(probe.circuit, undefined, '真实失败不带 circuit 字段');
    assert.equal(stub.hits(), 3, '半开恰好一个探针');
    assert.equal(llm.circuitStatus().state, 'open', '探针失败 → 再次断开');

    const blocked2 = await llm.complete({ messages: [{ role: 'user', content: 'x' }] });
    assert.equal(blocked2.circuit, 'open');
    assert.equal(stub.hits(), 3, '再断后继续零外呼');
  } finally {
    await close(stub.server);
  }
});

test('熔断：半开探针成功 → 恢复 closed、失败计数清零、后续正常外呼', async () => {
  const stub = scriptedServer([
    { status: 500, body: '{"error":"boom"}' },
    { status: 500, body: '{"error":"boom"}' },
    { status: 200, body: chatCompletion('恢复成功') },
  ]);
  const port = await listen(stub.server);
  const llm = await importFresh(port, { LLM_CIRCUIT_FAILURE_THRESHOLD: '2', LLM_CIRCUIT_COOLDOWN_MS: '120' });
  try {
    await llm.complete({ messages: [{ role: 'user', content: 'x' }] });
    await llm.complete({ messages: [{ role: 'user', content: 'x' }] });
    assert.equal(llm.circuitStatus().state, 'open');

    await wait(160);
    const probe = await llm.complete({ messages: [{ role: 'user', content: 'x' }] });
    assert.equal(probe.ok, undefined, '成功回复不带 ok:false');
    assert.equal(probe.mocked, false);
    assert.equal(probe.content, '恢复成功');
    assert.equal(stub.hits(), 3);

    const status = llm.circuitStatus();
    assert.equal(status.state, 'closed', '探针成功 → 恢复 closed');
    assert.equal(status.failures, 0, '计数清零');

    const next = await llm.complete({ messages: [{ role: 'user', content: 'x' }] });
    assert.equal(next.content, '恢复成功');
    assert.equal(stub.hits(), 4, '恢复后正常外呼');
  } finally {
    await close(stub.server);
  }
});

test('熔断：半开探针在途时并发请求快速失败（同一时刻仅一个探针）', async () => {
  let hits = 0;
  let slow = false;
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      hits += 1;
      if (slow) {
        // 探针挂 150ms：期间并发请求应被 half_open 快速拒绝
        setTimeout(() => {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(chatCompletion('探针成功'));
        }, 150);
      } else {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end('{"error":"boom"}');
      }
    });
  });
  const port = await listen(server);
  const llm = await importFresh(port, { LLM_CIRCUIT_FAILURE_THRESHOLD: '1', LLM_CIRCUIT_COOLDOWN_MS: '100' });
  try {
    const first = await llm.complete({ messages: [{ role: 'user', content: 'x' }] });
    assert.equal(first.ok, false);
    assert.equal(llm.circuitStatus().state, 'open');

    await wait(140); // 冷却 100ms 已过
    slow = true;
    const probePromise = llm.complete({ messages: [{ role: 'user', content: 'x' }] });
    await wait(30); // 让探针进入 half_open 并在途
    const concurrent = await llm.complete({ messages: [{ role: 'user', content: 'x' }] });
    assert.equal(concurrent.ok, false);
    assert.equal(concurrent.code, 'provider_error');
    assert.equal(concurrent.circuit, 'half_open', '探针在途时并发请求快速失败');
    assert.equal(hits, 2, '并发请求零外呼（只有 1 次失败 + 1 个探针）');

    const probe = await probePromise;
    assert.equal(probe.content, '探针成功');
    assert.equal(llm.circuitStatus().state, 'closed', '探针成功 → 恢复');
  } finally {
    await close(server);
  }
});

test('熔断：streamText 入口断开 → 立即抛 provider_error、零外呼', async () => {
  const stub = scriptedServer([{ status: 500, body: '{"error":"boom"}' }]);
  const port = await listen(stub.server);
  const llm = await importFresh(port, { LLM_CIRCUIT_FAILURE_THRESHOLD: '1', LLM_CIRCUIT_COOLDOWN_MS: '600000' });
  try {
    await llm.complete({ messages: [{ role: 'user', content: 'x' }] });
    assert.equal(stub.hits(), 1);
    assert.equal(llm.circuitStatus().state, 'open');
    let threw = null;
    try {
      for await (const _ of llm.streamText({ messages: [{ role: 'user', content: 'x' }] })) { /* */ }
    } catch (error) {
      threw = error;
    }
    assert.ok(threw, '熔断开启时流式必须抛错');
    assert.equal(threw.code, 'provider_error');
    assert.equal(threw.circuit, 'open');
    assert.match(String(threw.message), /circuit/i);
    assert.equal(stub.hits(), 1, '断开后流式零外呼');
  } finally {
    await close(stub.server);
  }
});

// ==================================================================================
// ③ retryPolicy 接线
// ==================================================================================
test('retry：429 一次后成功 → 自动重试返回真实内容（幂等只读重放安全）', async () => {
  const stub = scriptedServer([
    { status: 429, body: '{"error":"rate limited"}' },
    { status: 200, body: chatCompletion('重试成功') },
  ]);
  const port = await listen(stub.server);
  const llm = await importFresh(port);
  try {
    const r = await llm.complete({ messages: [{ role: 'user', content: '你好' }] });
    assert.equal(r.ok, undefined, '成功回复不带 ok:false');
    assert.equal(r.mocked, false, '真实路径，非 mock');
    assert.equal(r.content, '重试成功');
    assert.equal(stub.hits(), 2, '恰好 2 次外呼（1 次 429 + 1 次成功）');
    assert.equal(llm.circuitStatus().state, 'closed', '中途 429 被成功清零');
  } finally {
    await close(stub.server);
  }
});

test('retry：502/503 连续后成功 → 白名单内多种状态码都重试', async () => {
  const stub = scriptedServer([
    { status: 502, body: '{"error":"bad gateway"}' },
    { status: 503, body: '{"error":"unavailable"}' },
    { status: 200, body: chatCompletion('最终成功') },
  ]);
  const port = await listen(stub.server);
  const llm = await importFresh(port);
  try {
    const r = await llm.complete({ messages: [{ role: 'user', content: 'x' }] });
    assert.equal(r.content, '最终成功');
    assert.equal(stub.hits(), 3);
  } finally {
    await close(stub.server);
  }
});

test('retry：429 连续 3 次 → 重试耗尽 → 显式 provider_error（不回退 mock，attempts=3）', async () => {
  const stub = scriptedServer([{ status: 429, body: '{"error":"rate limited"}' }]);
  const port = await listen(stub.server);
  const llm = await importFresh(port, { LLM_CIRCUIT_FAILURE_THRESHOLD: '3' });
  try {
    const r = await llm.complete({ messages: [{ role: 'user', content: '你好' }] });
    assert.equal(r.ok, false, '耗尽后必须显式失败');
    assert.equal(r.code, 'provider_error');
    assert.equal(r.mocked, false, '绝不回退 mock');
    assert.equal(r.status, 429, '上游状态码透出');
    assert.equal(r.attempts, 3, 'attempts 透出（3 次已完）');
    assert.equal(r.content, '');
    assert.equal(stub.hits(), 3, '恰好 3 次外呼后停止');
  } finally {
    await close(stub.server);
  }
});

test('retry：400 客户端错误不重试（1 次外呼即失败，不计熔断）', async () => {
  const stub = scriptedServer([{ status: 400, body: '{"error":"bad request"}' }]);
  const port = await listen(stub.server);
  const llm = await importFresh(port);
  try {
    const r = await llm.complete({ messages: [{ role: 'user', content: 'x' }] });
    assert.equal(r.ok, false);
    assert.equal(r.code, 'provider_error');
    assert.equal(r.status, 400);
    assert.equal(r.attempts, undefined, '未重试不携带 attempts');
    assert.equal(stub.hits(), 1, '400 不重试');
    assert.equal(llm.circuitStatus().failures, 0, '客户端错误不计熔断');
    assert.equal(llm.circuitStatus().state, 'closed');
  } finally {
    await close(stub.server);
  }
});

test('retry：退避序列默认沿用 H7 口径（0.5/1.5s，两次退避合计 ≥ 2s）', async () => {
  const stub = scriptedServer([
    { status: 429, body: '{"error":"rate limited"}' },
    { status: 429, body: '{"error":"rate limited"}' },
    { status: 200, body: chatCompletion('退避后成功') },
  ]);
  const port = await listen(stub.server);
  cleanEnv();
  process.env.REAL_MODEL_ENABLED = '1';
  process.env.DEEPSEEK_API_KEY = 'sk-circuit-retry-test';
  process.env.DEEPSEEK_BASE_URL = 'http://127.0.0.1:' + port;
  // 不设 LLM_RETRY_DELAYS_MS → 走 retryPolicy 默认 500/1500/3000
  const llm = await import(L + '?t=' + Date.now() + '-delay');
  try {
    const started = Date.now();
    const r = await llm.complete({ messages: [{ role: 'user', content: 'x' }] });
    const elapsed = Date.now() - started;
    assert.equal(r.content, '退避后成功');
    assert.equal(stub.hits(), 3);
    assert.ok(elapsed >= 1900, '两次退避（500+1500ms）实际耗时 ' + elapsed + 'ms 应 ≥ 1900ms');
  } finally {
    await close(stub.server);
  }
});

// ==================================================================================
// billing 预占互操作（熔断 = 停止外呼，不是计费；带预占不自动重放）
// ==================================================================================
test('billing 互操作：带 dispatch 的 429 不自动重试（一次预占一次派发，beforeFetch 恰一次）', async () => {
  const stub = scriptedServer([{ status: 429, body: '{"error":"rate limited"}' }]);
  const port = await listen(stub.server);
  const llm = await importFresh(port);
  try {
    const dispatch = fakeDispatch();
    const r = await llm.complete({ messages: [{ role: 'user', content: 'x' }], dispatch });
    assert.equal(r.ok, false);
    assert.equal(r.code, 'provider_error');
    assert.equal(r.status, 429);
    assert.deepEqual(dispatch.calls, ['decision'], '预占台账只派发一次');
    assert.equal(stub.hits(), 1, '带预占不自动重放');
  } finally {
    await close(stub.server);
  }
});

test('billing 互操作：熔断开启时连 beforeFetch 都不碰（熔断 = 停止外呼，不是计费）', async () => {
  const stub = scriptedServer([{ status: 500, body: '{"error":"boom"}' }]);
  const port = await listen(stub.server);
  const llm = await importFresh(port, { LLM_CIRCUIT_FAILURE_THRESHOLD: '1', LLM_CIRCUIT_COOLDOWN_MS: '600000' });
  try {
    await llm.complete({ messages: [{ role: 'user', content: 'x' }] });
    assert.equal(llm.circuitStatus().state, 'open');
    const dispatch = fakeDispatch();
    const r = await llm.complete({ messages: [{ role: 'user', content: 'x' }], dispatch });
    assert.equal(r.ok, false);
    assert.equal(r.circuit, 'open');
    assert.deepEqual(dispatch.calls, [], '熔断拒绝不触碰 billing 预占');
    assert.equal(stub.hits(), 1, '零外呼');
  } finally {
    await close(stub.server);
  }
});

// ==================================================================================
// 流式 + 边界
// ==================================================================================
test('streamText：初始 fetch 429 → 自动重试成功（流未建立，重放安全）', async () => {
  const stub = scriptedServer([
    { status: 429, body: '{"error":"rate limited"}' },
    { status: 200, body: SSE_BODY, headers: { 'Content-Type': 'text/event-stream' } },
  ]);
  const port = await listen(stub.server);
  const llm = await importFresh(port);
  try {
    const out = [];
    for await (const delta of llm.streamText({ messages: [{ role: 'user', content: '你好' }] })) out.push(delta);
    assert.deepEqual(out, ['你好']);
    assert.equal(stub.hits(), 2);
  } finally {
    await close(stub.server);
  }
});

test('streamText：重试耗尽 → 抛错（不回退 mock，attempts 透出）', async () => {
  const stub = scriptedServer([{ status: 503, body: '{"error":"unavailable"}' }]);
  const port = await listen(stub.server);
  const llm = await importFresh(port);
  try {
    let threw = null;
    try {
      for await (const _ of llm.streamText({ messages: [{ role: 'user', content: 'x' }] })) { /* */ }
    } catch (error) {
      threw = error;
    }
    assert.ok(threw, '耗尽后流式必须抛错');
    assert.match(String(threw.message), /stream failed/, '保留既有失败消息形态');
    assert.equal(threw.code, 'upstream_http_503');
    assert.equal(threw.attempts, 3);
    assert.equal(stub.hits(), 3);
  } finally {
    await close(stub.server);
  }
});

test('mock 路径不受熔断影响：门禁关闭时仍走确定性 mock、熔断保持 closed', async () => {
  cleanEnv();
  process.env.REAL_MODEL_ENABLED = '0';
  process.env.DEEPSEEK_API_KEY = '';
  const llm = await import(L + '?t=' + Date.now() + '-mock');
  const r = await llm.complete({ messages: [{ role: 'user', content: '你好' }] });
  assert.equal(r.mocked, true, '演示模式 mock 保留');
  assert.ok(r.content.length > 0);
  assert.equal(llm.circuitStatus().state, 'closed', 'mock 路径不触发熔断');
});

test('resetCircuitBreaker：测试复位出口可用', async () => {
  const stub = scriptedServer([{ status: 500, body: '{"error":"boom"}' }]);
  const port = await listen(stub.server);
  const llm = await importFresh(port, { LLM_CIRCUIT_FAILURE_THRESHOLD: '1', LLM_CIRCUIT_COOLDOWN_MS: '600000' });
  try {
    await llm.complete({ messages: [{ role: 'user', content: 'x' }] });
    assert.equal(llm.circuitStatus().state, 'open');
    llm.resetCircuitBreaker();
    const status = llm.circuitStatus();
    assert.equal(status.state, 'closed');
    assert.equal(status.failures, 0);
  } finally {
    await close(stub.server);
  }
});

// ==================================================================================
// 2026-12-10 稳定性线：超时语义（provider_timeout）与熔断去放大
// ==================================================================================
test('熔断去放大：一条消息内 429 重试 3 次只计 1 次失败；3 条不同消息才断', async () => {
  const stub = scriptedServer([{ status: 429, body: '{"error":"rate limited"}' }]);
  const port = await listen(stub.server);
  const llm = await importFresh(port, { LLM_CIRCUIT_FAILURE_THRESHOLD: '3', LLM_CIRCUIT_COOLDOWN_MS: '600000' });
  try {
    const first = await llm.complete({ messages: [{ role: 'user', content: '第一句' }] });
    assert.equal(first.ok, false);
    assert.equal(first.attempts, 3, '一条消息内部仍重试 3 次');
    assert.equal(stub.hits(), 3);
    assert.equal(llm.circuitStatus().state, 'closed', '单条消息耗尽重试不应把全站熔断');
    assert.equal(llm.circuitStatus().failures, 1, '按逻辑请求计 1 次失败');

    await llm.complete({ messages: [{ role: 'user', content: '第二句' }] });
    assert.equal(llm.circuitStatus().failures, 2, '第二条不同消息计 2');
    assert.equal(llm.circuitStatus().state, 'closed');

    await llm.complete({ messages: [{ role: 'user', content: '第三句' }] });
    assert.equal(llm.circuitStatus().failures, 3, '第三条不同消息计 3');
    assert.equal(llm.circuitStatus().state, 'open', '连续 3 条不同消息失败才断开');
  } finally {
    await close(stub.server);
  }
});

test('超时语义：非流式超时 → provider_timeout（可重试），不是 cancelled', async () => {
  const server = http.createServer((req, res) => {
    req.on('data', () => {});
    req.on('end', () => { setTimeout(() => { try { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(chatCompletion('迟到的回复')); } catch {} }, 600); });
  });
  const port = await listen(server);
  const llm = await importFresh(port, { LLM_COMPLETE_TIMEOUT_MS: '120', LLM_CIRCUIT_FAILURE_THRESHOLD: '1', LLM_CIRCUIT_COOLDOWN_MS: '600000' });
  try {
    const r = await llm.complete({ messages: [{ role: 'user', content: '你好' }] });
    assert.equal(r.ok, false);
    assert.equal(r.code, 'provider_timeout', '超时必须是独立 code');
    assert.notEqual(r.code, 'cancelled', '绝不能判成取消');
    assert.equal(r.retryable, true);
    assert.match(String(r.message), /超时/);
    assert.equal(llm.circuitStatus().state, 'closed', '超时不按 provider 故障计熔断');
    assert.equal(llm.circuitStatus().failures, 0);
  } finally {
    server.closeAllConnections?.();
    await close(server);
  }
});

test('超时语义：流式读取超时 → 抛 provider_timeout，不是 cancelled', async () => {
  const server = http.createServer((req, res) => {
    req.on('data', () => {});
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('data: {"choices":[{"delta":{"content":"半句"}}]}\n\n');
      setTimeout(() => { try { res.end(); } catch {} }, 800);
    });
  });
  const port = await listen(server);
  const llm = await importFresh(port, { LLM_STREAM_TIMEOUT_MS: '120', LLM_CIRCUIT_FAILURE_THRESHOLD: '1' });
  try {
    let threw = null;
    const out = [];
    try {
      for await (const delta of llm.streamText({ messages: [{ role: 'user', content: '你好' }] })) out.push(delta);
    } catch (error) { threw = error; }
    assert.ok(threw, '流式超时必须抛错');
    assert.equal(threw.code, 'provider_timeout');
    assert.notEqual(threw.code, 'cancelled');
    assert.match(String(threw.message), /超时/);
    assert.deepEqual(out, ['半句'], '超时前已产出的正文仍如实产出');
    assert.equal(llm.circuitStatus().state, 'closed', '超时不触发熔断');
  } finally {
    server.closeAllConnections?.();
    await close(server);
  }
});

test('provider observation: 402 is not retried, alert excludes payload, verified success clears', async t => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const {default: health} = await import('../server/tomorrow/providerHealth.cjs');
  const {default: watch} = await import('../server/tomorrow/loopWatch.cjs');
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'mock-provider-'));
  const saved = {...process.env};
  const {server,hits} = scriptedServer([{status:402,body:'private-response'}, {status:200,body:chatCompletion('ok')}]);
  t.after(async()=>{
    await close(server);
    for(const k of Object.keys(process.env)) if(!(k in saved)) delete process.env[k];
    Object.assign(process.env,saved);
    fs.rmSync(root,{recursive:true,force:true});
  });
  delete process.env.LOOP_ALERT_WEBHOOK;
  delete process.env.LOOP_ALERT_PATH;
  process.env.STORE_DATA_DIR=root;
  health.install();
  const llm = await importFresh(await listen(server));
  const ask = () => llm.complete({messages:[{role:'user',content:'private-input'}]});
  assert.equal((await ask()).status,402);
  assert.equal(hits(),1);
  assert.equal(health.snapshot().reason,'balance');
  const alerts = watch.loopAlertSnapshot();
  assert.equal(alerts.items[0].note,'balance');
  assert.doesNotMatch(JSON.stringify(alerts),/private-/);
  assert.equal((await ask()).content,'ok');
  assert.equal(health.snapshot().failures,0);
  assert.equal(health.snapshot().status,'ok');
});
