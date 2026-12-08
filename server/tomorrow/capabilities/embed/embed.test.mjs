import { test } from 'node:test';
import assert from 'node:assert/strict';
import { embedCapability } from './index.js';

test('向量按输入索引复位；缺项、重复、非法索引及无效维度显式失败', async t => {
  const key = process.env.DASHSCOPE_API_KEY;
  process.env.DASHSCOPE_API_KEY = 'test-only';
  t.after(() => {
    if (key === undefined) delete process.env.DASHSCOPE_API_KEY;
    else process.env.DASHSCOPE_API_KEY = key;
  });
  let rows;
  t.mock.method(globalThis, 'fetch', async () => Response.json({ output: { embeddings: rows } }));
  const row = i => ({ text_index: i, embedding: new Array(1024).fill(i + 1) });
  const request = () => embedCapability.run({ texts: ['第一条', '第二条'] });
  rows = [row(1), row(0)];
  const complete = await request();
  assert.equal(complete.ok, true);
  assert.deepEqual(complete.data.embeddings.map(e => e[0]), [1, 2]);
  for (const partial of [[row(1)], [row(0), row(0)], [row(0), row(2)], [row(0), {text_index: 1, embedding: []}]]) {
    rows = partial;
    assert.equal((await request()).code, 'embed.invalid_response');
  }
  assert.equal((await embedCapability.run({ texts: ['第一条', ' '] })).code, 'embed.invalid_input');
});
