// signalExtract.test.mjs —— B2 #37 信号提取纯函数测试。
// 覆盖：语气强/弱/null、句长短/中/长/null、抽象度三类/null、节奏 null（未给提示）与 rapid/hesitant、
//       confidence 三档、空文本全 null、非法输入、不 mutate。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractSignals } from './signalExtract.js';

test('语气强度：≥2 情绪标记 strong；1 个 mild；0 个 null（无证据不猜）', () => {
  assert.equal(extractSignals({ text: '太烦了！这个方案太讨厌了！！' }).signals.tone, 'strong');
  assert.equal(extractSignals({ text: '这个方案有点担心，明天开会过一下。' }).signals.tone, 'mild');
  assert.equal(extractSignals({ text: '明天上午十点开会，下午整理报表。' }).signals.tone, null);
});

test('句长：均句长 ≤12 short / ≤30 medium / >30 long / 空文本 null', () => {
  assert.equal(extractSignals({ text: '好的。' }).signals.length, 'short');
  assert.equal(extractSignals({ text: '明天上午十点开会，下午整理供应商报表。' }).signals.length, 'medium');
  assert.equal(extractSignals({ text: '我觉得这个方案整体方向是对的，但是具体执行层面还有很多细节需要先和客户确认清楚，特别是报价和时间节点这两块。' }).signals.length, 'long');
  const empty = extractSignals({ text: '  ' });
  assert.deepEqual(empty.signals, { tone: null, length: null, abstraction: null, rhythm: null });
  assert.equal(empty.confidence, 'low');
});

test('抽象度：抽象词>具体线索 abstract；反之 concrete；相等 mixed；均无 null', () => {
  assert.equal(extractSignals({ text: '这件事的意义在于长期的认知边界和共识，不是一时对错。' }).signals.abstraction, 'abstract');
  assert.equal(extractSignals({ text: '明天上午10点开会，把表格发给客户，预约会议室。' }).signals.abstraction, 'concrete');
  assert.equal(extractSignals({ text: '这个方案很重要，明天开会。' }).signals.abstraction, 'mixed');
  assert.equal(extractSignals({ text: '嗯。' }).signals.abstraction, null);
});

test('节奏：未提供 rhythmHint → null（停顿未知不猜）；有提示按停顿判 rapid/hesitant', () => {
  assert.equal(extractSignals({ text: '好的，继续。' }).signals.rhythm, null);
  assert.equal(extractSignals({ text: '好的，继续。', rhythmHint: { pauses: [] } }).signals.rhythm, 'rapid');
  assert.equal(extractSignals({ text: '好的，继续。', rhythmHint: { pauses: [1200] } }).signals.rhythm, 'hesitant');
});

test('confidence：长文本全证据 high；中等 medium；短文本 low', () => {
  const longText = '我觉得这个方案整体方向是对的，但是具体执行层面还有很多细节需要先和客户确认清楚，特别是报价和时间节点这两块，太重要了！明天上午十点开会再定，下午还要整理供应商的报表和邮件。';
  assert.equal(extractSignals({ text: longText }).confidence, 'high');
  assert.equal(extractSignals({ text: '明天上午十点开会，下午整理供应商报表文件。' }).confidence, 'medium');
  assert.equal(extractSignals({ text: '好的' }).confidence, 'low');
});

test('非法输入：非字符串安全，全 null + low', () => {
  const r = extractSignals({ text: null });
  assert.deepEqual(r.signals, { tone: null, length: null, abstraction: null, rhythm: null });
  assert.equal(r.confidence, 'low');
  assert.deepEqual(extractSignals({}).signals, { tone: null, length: null, abstraction: null, rhythm: null });
});

test('纯函数：输入不被改写', () => {
  const input = { text: '太烦了！', rhythmHint: { pauses: [] } };
  const frozen = JSON.stringify(input);
  extractSignals(input);
  assert.equal(JSON.stringify(input), frozen);
});
