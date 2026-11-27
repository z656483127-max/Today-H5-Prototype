// H2 错误契约：五类错误语义 + 用量三态（own 命名，语义对齐 XAgent ports/llm.go）。
// 覆盖：上游 HTTP 按码判重试 / 传输未发出可重发 / 流中失败不重放 / 用量未知≠0 / model.js 显式透传。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { ProviderFault, classifyProviderError, createPlannerGateway } from './plannerGateway.js';

const uid = () => 'h2-' + Math.random().toString(36).slice(2);

test('classify：上游 502 → upstream_http_502，retryable=true', () => {
  const f = classifyProviderError(Object.assign(new Error('bad gateway'), { status: 502 }));
  assert.equal(f.code, 'upstream_http_502');
  assert.equal(f.phase, 'sent');
  assert.equal(f.retryable, true);
  assert.equal(f.status, 502);
});

test('classify：上游 400 → retryable=false', () => {
  const f = classifyProviderError(Object.assign(new Error('bad request'), { status: 400 }));
  assert.equal(f.code, 'upstream_http_400');
  assert.equal(f.retryable, false);
});

test('classify：连接失败（ENOTFOUND）→ request_not_sent，可重发', () => {
  const f = classifyProviderError(new Error('getaddrinfo ENOTFOUND api.example.com'));
  assert.equal(f.code, 'request_not_sent');
  assert.equal(f.phase, 'not_sent');
  assert.equal(f.retryable, true);
});

test('classify：ProviderFault 原样透传', () => {
  const f = new ProviderFault('cancelled', 'streaming');
  assert.equal(classifyProviderError(f), f);
});

test('gateway(fake)：provider 抛 502 → upstream_http_502 retryable', async () => {
  const gw = createPlannerGateway({ mode: 'fake', provider: { kind: 'fake', complete: () => { throw Object.assign(new Error('x'), { status: 502 }); } } });
  const r = await gw.complete({ actor: 'a', requestId: uid(), messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(r.ok, false);
  assert.equal(r.error.code, 'upstream_http_502');
  assert.equal(r.error.retryable, true);
  assert.equal(r.error.status, 502);
  assert.equal(r.error.phase, 'sent');
});

test('gateway(fake)：provider 抛 fetch failed → request_not_sent 可重发', async () => {
  const gw = createPlannerGateway({ mode: 'fake', provider: { kind: 'fake', complete: () => { throw new Error('fetch failed'); } } });
  const r = await gw.complete({ actor: 'a', requestId: uid(), messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(r.error.code, 'request_not_sent');
  assert.equal(r.error.phase, 'not_sent');
  assert.equal(r.error.retryable, true);
});

test('gateway(fake)：流中失败（onText 后抛错）→ phase=streaming 且不重放', async () => {
  const gw = createPlannerGateway({ mode: 'fake', provider: { kind: 'fake', complete: ({ onText }) => { onText('部分内容'); throw new Error('boom mid-stream'); } } });
  const r = await gw.complete({ actor: 'a', requestId: uid(), messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(r.ok, false);
  assert.equal(r.error.phase, 'streaming');
  assert.equal(r.error.retryable, false);
});

test('gateway(fake)：provider 上报 0 用量 → 确认为 0（非未知）', async () => {
  const gw = createPlannerGateway({ mode: 'fake', provider: { kind: 'fake', complete: () => ({ text: 'ok', finish: 'stop', usage: { inputTokens: 0, outputTokens: 0 } }) } });
  const r = await gw.complete({ actor: 'a', requestId: uid(), messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(r.ok, true);
  assert.equal(r.usage.inputTokens, 0);
  assert.equal(r.usage.outputTokens, 0);
  assert.equal(r.usage.source, 'synthetic');
});

test('gateway(fake)：provider 未上报用量 → unknown（不是 0）', async () => {
  const gw = createPlannerGateway({ mode: 'fake', provider: { kind: 'fake', complete: () => ({ text: 'ok', finish: 'stop' }) } });
  const r = await gw.complete({ actor: 'a', requestId: uid(), messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(r.ok, true);
  assert.equal(r.usage.inputTokens, null);
  assert.equal(r.usage.outputTokens, null);
  assert.equal(r.usage.source, 'unknown');
});

test('model.js：真实调用失败显式透传 ok:false（不回退 mock、不强制 ok）', async () => {
  process.env.REAL_MODEL_ENABLED = '1';
  process.env.DEEPSEEK_API_KEY = 'sk-test-placeholder';
  process.env.DEEPSEEK_BASE_URL = 'http://127.0.0.1:9'; // 不可达 → fetch 失败
  const M = new URL('./model.js', import.meta.url).href;
  const { modelComplete, modelLedger } = await import(M + '?h2=' + Date.now());
  const r = await modelComplete({ messages: [{ role: 'user', content: '你好' }] });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'provider_error');
  assert.equal(r.mode, 'real-error');
  const l = modelLedger();
  assert.equal(l.lastRequestMode, 'real-error');
  assert.ok(l.realErrors >= 1);
});
