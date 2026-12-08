// P6 自动截断验收
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { truncateMiddle, escapedBytesOf, P6_MAX_BYTES } from './textTruncate.js';

test('未超限：原样返回，不标记截断', () => {
  const r = truncateMiddle('短文本', 100);
  assert.equal(r.truncated, false);
  assert.equal(r.text, '短文本');
});

test('超限：头 60% + 尾 40% 结构，带省略标记，保留字节不超预算', () => {
  const s = 'a'.repeat(1000) + 'MIDDLE' + 'z'.repeat(1000);
  const r = truncateMiddle(s, 400);
  assert.equal(r.truncated, true);
  assert.ok(r.keptBytes <= 400);
  assert.ok(r.text.includes('中间省略'));
  assert.ok(r.text.startsWith('a'));
  assert.ok(r.text.endsWith('z'));
  assert.ok(r.droppedBytes > 0);
});

test('中文按 UTF-8 字节计（3 字节/字），预算生效', () => {
  const s = '中'.repeat(1000);
  const r = truncateMiddle(s, 600); // 600 字节 ≈ 200 字
  assert.equal(r.truncated, true);
  assert.ok(r.keptBytes <= 600);
  assert.ok(r.text.length < 1000);
});

test('emoji 代理对不被切坏', () => {
  const s = '😀'.repeat(500);
  const r = truncateMiddle(s, 300);
  assert.equal(r.truncated, true);
  // 不应出现孤立代理项（\uD800-\uDBFF 后面必须跟低位）
  let bad = false;
  for (let i = 0; i < r.text.length; i++) {
    const c = r.text.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const n = r.text.charCodeAt(i + 1);
      if (!(n >= 0xdc00 && n <= 0xdfff)) bad = true;
      else i++;
    }
  }
  assert.equal(bad, false);
});

test('默认上限为 1 MiB；escapedBytesOf 对转义字符计数正确', () => {
  assert.equal(P6_MAX_BYTES, 1024 * 1024);
  assert.equal(escapedBytesOf('abc'), 3);
  assert.equal(escapedBytesOf('"'), 2);
  assert.equal(escapedBytesOf('\\'), 2);
  assert.equal(escapedBytesOf('\n'), 6);
});
