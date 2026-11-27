import { test } from 'node:test';
import assert from 'node:assert/strict';

// KEY 在首次 import llm.js 前固定（llm.js 顶层读取并缓存 KEY/BASE/MODEL）
process.env.DEEPSEEK_API_KEY = 'sk-synthetic-local-test-only';
const cap = await import('./capability.js');
const mdl = await import('./model.js');

test('W1 门禁：默认三开关全关', () => {
  delete process.env.REAL_MODEL_ENABLED;
  delete process.env.EXTERNAL_ACTION_ENABLED;
  delete process.env.REAL_OBSERVATION_ENABLED;
  assert.equal(cap.gate(cap.CAP.REAL_MODEL).ok, false);
  assert.equal(cap.gate(cap.CAP.REAL_MODEL).code, 'capability_disabled');
  assert.equal(cap.gate(cap.CAP.EXTERNAL_ACTION).ok, false);
  assert.equal(cap.providerConfigured(), true, 'key 存在即 configured');
});

test('W1 门禁：enabled 但 key 缺失 → provider_not_configured', () => {
  const g = cap.gate(cap.CAP.REAL_MODEL, { REAL_MODEL_ENABLED: '1' });
  assert.equal(g.ok, false);
  assert.equal(g.code, 'provider_not_configured');
});

test('W1 模型端口：门禁关（有 key 也不外呼）→ mock，0 次真实外呼', async () => {
  let fetched = 0;
  globalThis.fetch = async () => { fetched++; return { ok: true, json: async () => ({ choices: [{ message: { content: 'x' } }], usage: {} }) }; };
  delete process.env.REAL_MODEL_ENABLED;
  mdl.resetModelLedger();
  const r = await mdl.modelComplete({ messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(r.mode, 'mock');
  assert.equal(r.mocked, true);
  assert.equal(fetched, 0, '门禁关时不得真实外呼');
  assert.equal(mdl.modelLedger().realRequests, 0);
});

test('W1 模型端口：enabled+key+fetch stub → real，外呼 1 次', async () => {
  let fetched = 0;
  globalThis.fetch = async () => { fetched++; return { ok: true, json: async () => ({ choices: [{ message: { content: 'real' } }], usage: { total_tokens: 42 } }) }; };
  process.env.REAL_MODEL_ENABLED = '1';
  mdl.resetModelLedger();
  const r = await mdl.modelComplete({ messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(r.mode, 'real');
  assert.equal(r.mocked, false);
  assert.equal(fetched, 1);
  assert.equal(mdl.modelLedger().realRequests, 1);
  assert.equal(mdl.modelLedger().totalTokensEstimate, 42);
});

test('W1 模型端口：预算硬停（maxRequests=1）→ 第二次拒绝不调用', async () => {
  let fetched = 0;
  globalThis.fetch = async () => { fetched++; return { ok: true, json: async () => ({ choices: [{ message: { content: 'x' } }], usage: {} }) }; };
  process.env.REAL_MODEL_ENABLED = '1';
  mdl.resetModelLedger();
  await mdl.modelComplete({ messages: [{ role: 'user', content: 'a' }], budget: { maxRequests: 1 } });
  const r2 = await mdl.modelComplete({ messages: [{ role: 'user', content: 'b' }], budget: { maxRequests: 1 } });
  assert.equal(r2.ok, false);
  assert.equal(r2.code, 'budget_exhausted');
  assert.equal(mdl.modelLedger().realRequests, 1, '仅第一次外呼');
});

test('W1 门禁：providerConfigured != providerEnabled（有 key ≠ 已授权连接）', () => {
  delete process.env.REAL_MODEL_ENABLED;
  assert.equal(cap.providerConfigured(), true);
  assert.equal(mdl.modelStatus().providerEnabled, false);
});

test('F3 legacy 门禁：REAL_MODEL 关 + 合成 key + fetch stub → lib/llm.complete 0 外呼 mock', async () => {
  let fetched = 0;
  globalThis.fetch = async () => { fetched++; return { ok: true, json: async () => ({ choices: [{ message: { content: 'x' } }], usage: {} }) }; };
  delete process.env.REAL_MODEL_ENABLED;
  const llm = await import('../../lib/llm.js');
  const r = await llm.complete({ messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(r.mocked, true);
  assert.equal(fetched, 0, '门禁关时旧适配器也不外呼');
});
