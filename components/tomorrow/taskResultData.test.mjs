// TaskResult 数据规范化测试（缺项与异常数据防崩溃）。
// 只测 normalizeTaskResult 纯函数，不复制组件实现。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeTaskResult } from './taskResultData.js';

test('加固：result 为 null / undefined → 空态（无成果）', () => {
  assert.equal(normalizeTaskResult(null), null);
  assert.equal(normalizeTaskResult(undefined), null);
});

test('加固：result 为非普通对象（数字/字符串/数组）→ 空态，不崩溃', () => {
  assert.equal(normalizeTaskResult(42), null);
  assert.equal(normalizeTaskResult('hello'), null);
  assert.equal(normalizeTaskResult([]), null);
  assert.equal(normalizeTaskResult([1, 2]), null);
});

test('加固：正常样本全字段保留', () => {
  const r = normalizeTaskResult({
    title: 't',
    items: [
      { what: '整理项目方案', when: '明天上午', sourceQuote: '明天上午整理项目方案', confirmNeeded: false, note: null },
      { what: '联系供应商', when: null, sourceQuote: '下午联系供应商', confirmNeeded: true, note: '对象未提供，未编造' },
    ],
    evidence: { sourceText: '明天上午整理项目方案', quotes: ['明天上午整理项目方案'] },
    uncertainties: ['未提供具体时间点'],
    sourceText: '明天上午整理项目方案',
    runId: 'run-abc123',
  });
  assert.ok(r);
  assert.equal(r.hasResult, true);
  assert.equal(r.items.length, 2);
  assert.equal(r.items[0].what, '整理项目方案');
  assert.equal(r.items[1].confirmNeeded, true);
  assert.equal(r.uncertainties.length, 1);
  assert.equal(r.uncertaintiesRecorded, true);
  assert.equal(r.sourceText, '明天上午整理项目方案');
  assert.equal(r.quotes.length, 1);
  assert.equal(r.runId, 'run-abc123');
});

test('加固：items 非数组 → 空事项，不崩溃', () => {
  for (const bad of ['x', 42, null, {}, true]) {
    const r = normalizeTaskResult({ items: bad });
    assert.ok(r);
    assert.deepEqual(r.items, [], 'items=' + JSON.stringify(bad));
  }
});

test('加固：items 元素异常（null/数字/字符串/缺 what）→ 过滤，不崩溃', () => {
  const r = normalizeTaskResult({
    items: [
      { what: '正常事项' },
      null,
      42,
      'str',
      { when: '明天' }, // 缺 what → 过滤
      { what: 42 }, // what 非字符串 → what='' → 过滤
      { what: '' }, // 空 what → 过滤
    ],
  });
  assert.ok(r);
  assert.equal(r.items.length, 1, '只保留合法条目');
  assert.equal(r.items[0].what, '正常事项');
});

test('加固：uncertainties 非数组 → 空且 uncertaintiesRecorded=false', () => {
  const r = normalizeTaskResult({ uncertainties: 'not-array' });
  assert.ok(r);
  assert.deepEqual(r.uncertainties, []);
  assert.equal(r.uncertaintiesRecorded, false);
});

test('加固：uncertainties 为数组但元素非字符串 → 过滤', () => {
  const r = normalizeTaskResult({ uncertainties: ['有效', 42, null, '', '   ', {}, ' 带空格 '] });
  assert.ok(r);
  assert.deepEqual(r.uncertainties, ['有效', '带空格'], '过滤非字符串/空白并 trim');
});

test('加固：evidence 非对象（null/字符串/数组）→ sourceText 为空，不崩溃', () => {
  for (const bad of [null, 'x', 42, []]) {
    const r = normalizeTaskResult({ items: [], evidence: bad });
    assert.ok(r);
    assert.equal(r.sourceText, '', 'evidence=' + JSON.stringify(bad));
    assert.deepEqual(r.quotes, []);
  }
});

test('加固：sourceText 优先级 = 顶层 sourceText > evidence.sourceText', () => {
  const a = normalizeTaskResult({ sourceText: '顶层', evidence: { sourceText: '证据层' } });
  assert.equal(a.sourceText, '顶层');
  const b = normalizeTaskResult({ evidence: { sourceText: '证据层' } });
  assert.equal(b.sourceText, '证据层');
});

test('加固：runId 非字符串 → null（如实标缺失）', () => {
  for (const bad of [42, null, undefined, {}, [], '']) {
    const r = normalizeTaskResult({ runId: bad });
    assert.ok(r);
    assert.equal(r.runId, null, 'runId=' + JSON.stringify(bad));
  }
});

test('加固：长文本不截断（完整保留，换行由 CSS 处理）', () => {
  const long = '长'.repeat(500); // 500 字原文
  const r = normalizeTaskResult({
    sourceText: long,
    items: [{ what: long, sourceQuote: long }],
    uncertainties: [long],
  });
  assert.ok(r);
  assert.equal(r.sourceText.length, 500, '原文不截断');
  assert.equal(r.items[0].what.length, 500, '事项不截断');
  assert.equal(r.uncertainties[0].length, 500, '待确认不截断');
});

test('加固：空 uncertainties 数组 → uncertaintiesRecorded=true（区分未记录 vs 记录为空）', () => {
  const r = normalizeTaskResult({ uncertainties: [] });
  assert.ok(r);
  assert.equal(r.uncertaintiesRecorded, true);
  assert.deepEqual(r.uncertainties, []);
});
