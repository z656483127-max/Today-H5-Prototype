// C2 mock 静默回退修复：真实调用失败必须显式失败，绝不伪装成 mock 成功。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const L = pathToFileURL(path.resolve('lib/llm.js')).href;

test('gate 关闭/未配置 → 显式 mock（演示模式，mocked:true，未外呼）', async () => {
  process.env.REAL_MODEL_ENABLED = '';
  process.env.DEEPSEEK_API_KEY = '';
  const { complete } = await import(L + '?t=off-' + Date.now());
  const r = await complete({ messages: [{ role: 'user', content: '你好' }] });
  assert.equal(r.mocked, true, '演示模式 mock');
  assert.ok(r.content.includes('mock') || r.content.length > 0);
});

test('gate 开启但真实调用失败 → ok:false 显式失败，不回退 mock', async () => {
  process.env.REAL_MODEL_ENABLED = '1';
  process.env.DEEPSEEK_API_KEY = 'sk-test-placeholder';
  process.env.DEEPSEEK_BASE_URL = 'http://127.0.0.1:9'; // 不可达 → fetch 失败
  const { complete } = await import(L + '?t=err-' + Date.now());
  const r = await complete({ messages: [{ role: 'user', content: '你好' }] });
  assert.equal(r.ok, false, '失败必须显式');
  assert.equal(r.code, 'provider_error');
  assert.equal(r.mocked, false, '绝不伪装成 mock');
  assert.equal(r.content, '');
});

test('gate 开启但真实流式失败 → 抛错，不回退 mock 流', async () => {
  process.env.REAL_MODEL_ENABLED = '1';
  process.env.DEEPSEEK_API_KEY = 'sk-test-placeholder';
  process.env.DEEPSEEK_BASE_URL = 'http://127.0.0.1:9';
  const { streamText } = await import(L + '?t=st-' + Date.now());
  let threw = false;
  try {
    for await (const _ of streamText({ messages: [{ role: 'user', content: '你好' }] })) { /* */ }
  } catch (e) {
    threw = true;
    assert.match(String(e.message || e), /stream failed|ECONNREFUSED|fetch failed/i);
  }
  assert.equal(threw, true, '流式失败必须抛错');
});
