// 语音链路 ④ 取消不落成功：lib/llm.js 取消语义（无真实网络：aborted signal 在建连前即中止）
import { test } from 'node:test';
import assert from 'node:assert/strict';

// 满足 hasKey() 形式（sk- 前缀）；所有 aborted 用例在建立网络连接前即中止，不会外呼
process.env.DEEPSEEK_API_KEY = 'sk-test-placeholder';

const { complete, streamText } = await import('../../lib/llm.js');

test('complete：信号已取消 → {ok:false, code:"cancelled"}（不记为 provider_error）', async () => {
  process.env.REAL_MODEL_ENABLED = '1';
  const ac = new AbortController();
  ac.abort();
  const r = await complete({ messages: [{ role: 'user', content: '你好' }], signal: ac.signal });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'cancelled');
  assert.equal(r.content, '');
});

test('streamText 真实路径：信号已取消 → 0 增量（预检拦截，不发起请求）', async () => {
  process.env.REAL_MODEL_ENABLED = '1';
  const ac = new AbortController();
  ac.abort();
  const out = [];
  for await (const d of streamText({ messages: [{ role: 'user', content: '你好' }], signal: ac.signal })) out.push(d);
  assert.equal(out.length, 0, '取消后 0 增量');
});

test('streamText mock 路径：取消后停止产出（不再继续吐字）', async () => {
  process.env.REAL_MODEL_ENABLED = '0';
  const ac = new AbortController();
  const out = [];
  for await (const d of streamText({ messages: [{ role: 'user', content: '你好' }], signal: ac.signal })) {
    out.push(d);
    if (out.length === 1) ac.abort();
  }
  assert.ok(out.length <= 2, '取消后停止产出，不会走完全部增量');
});

test('complete mock 路径：未取消正常返回（基线不变）', async () => {
  process.env.REAL_MODEL_ENABLED = '0';
  const r = await complete({ messages: [{ role: 'user', content: '你好' }] });
  assert.equal(r.mocked, true);
  assert.ok(typeof r.content === 'string' && r.content.length > 0);
});
