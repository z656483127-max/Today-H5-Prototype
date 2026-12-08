// search-paid 部件验收（纯函数部分；真实供应商调用另做手动联调，不在单测里烧钱）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { truncateRunes, normalizeSources, chooseTier, searchPaidCapability, SEARCH_PAID_LIMITS } from './index.js';

test('truncateRunes：CJK 安全截断，含省略号', () => {
  assert.equal(truncateRunes('短', 5), '短');
  const long = '这是一个很长很长的中文摘要内容需要被截断';
  const t = truncateRunes(long, 10);
  assert.equal([...t].length, 10, '截断后长度应等于上限（含省略号）');
  assert.ok(t.endsWith('...'));
  assert.equal(truncateRunes('', 5), '');
});

test('normalizeSources：URL 去重、条数上限、snippet/summary 截断、日期说明保留', () => {
  const src = [
    { url: 'https://a.com/1', title: 'A', snippet: 'x'.repeat(500), summary: 'y'.repeat(2000), publishedRaw: '2026-01-01', publishedNote: '供应商提供的发布时间（UTC RFC 3339），未核实' },
    { url: 'https://a.com/1', title: '重复', snippet: 'dup' },
    { url: '', title: '无URL' },
    ...Array.from({ length: 15 }, (_, i) => ({ url: 'https://b.com/' + i, title: 'B' + i, snippet: 's' + i })),
  ];
  const out = normalizeSources(src);
  assert.ok(out.length <= SEARCH_PAID_LIMITS.MAX_CONTEXT_ITEMS, '条数不超过模型上下文上限');
  assert.equal(new Set(out.map((s) => s.url)).size, out.length, 'URL 不得重复');
  assert.ok(!out.some((s) => !s.url), '无 URL 的应被丢弃');
  assert.equal([...out[0].snippet].length, SEARCH_PAID_LIMITS.MAX_SNIPPET);
  assert.equal([...out[0].summary].length, SEARCH_PAID_LIMITS.MAX_SUMMARY);
  assert.equal(out[0].publishedRaw, '2026-01-01');
  assert.ok(out[0].publishedNote.includes('未核实'), '日期语义说明必须保留');
});

test('chooseTier：短/简单→basic，长/复杂→advanced', () => {
  assert.equal(chooseTier('AI新闻'), 'basic');
  assert.equal(chooseTier('今天有什么新闻'), 'basic');
  assert.equal(chooseTier('分析一下今年AI行业的趋势和原因'), 'advanced');
  assert.equal(chooseTier('帮我对比这几家公司的产品差异'), 'advanced');
});

test('部件元信息：search-paid 为 per-call，describe 给出输入输出', async () => {
  assert.equal(searchPaidCapability.meta.id, 'search-paid');
  assert.equal(searchPaidCapability.meta.cost, 'per-call');
  const d = searchPaidCapability.describe();
  assert.equal(d.kind, 'search');
  assert.ok(d.inputs.query && d.outputs.sources);
  const probe = await searchPaidCapability.probe();
  assert.ok(typeof probe.ok === 'boolean', 'probe 必须显式返回 ok');
});

test('无 key 时显式失败（不编造）', async () => {
  const { deepseekSearch, tavilySearch } = await import('./index.js');
  const env = {}; // 无 key
  const ds = await deepseekSearch({ query: 'x', env });
  assert.equal(ds.ok, false);
  assert.ok(String(ds.message).includes('未配置'));
  const tv = await tavilySearch({ query: 'x', env });
  assert.equal(tv.ok, false);
  assert.ok(String(tv.message).includes('未配置'));
});
