// 判分单测（DSH 2026-12-08，记忆基准任务 4）：更新题的 mustNotInclude 只在「旧值被当成现在的答案」时判错。
// 旧值只作来龙去脉（「从南湖大学调剂过去的」「从朝阳搬过去了」「从启明科技跳过去了」）不算答错——
// 真机/当前 R1 交叉验证：这类答案关键词判分 false、靠语义判官 sem 救回；k=3 或判官波动就翻车。
// 只放宽「从/由 + 旧值 + 调剂/调/转/搬/跳/换… + 过去/过来/去的/来的」这一种来历从句，其余换值形态不放水。
import test from 'node:test';
import assert from 'node:assert/strict';
import { judge } from './run-memory-bench.mjs';

// 与 cases.json 同形（mustInclude 是「组」的或：任一组全中即算答到；mustNotInclude 命中即错）
const UPDATE_007 = { mustInclude: [['东川大学'], ['东川']], mustNotInclude: ['南湖大学', '南湖'] };
const UPDATE_004 = { mustInclude: [['海淀区']], mustNotInclude: ['朝阳'] };
const UPDATE_005 = { mustInclude: [['远航资本']], mustNotInclude: ['启明科技'] };
const UPDATE_001 = { mustInclude: [['沪B67890']], mustNotInclude: ['沪A12345', '沪A'] };
const UPDATE_018 = { mustInclude: [['东航']], mustNotInclude: ['国航', '中国国际航空'] };

test('更新题：旧值只作来历（从…调剂过去的）→ 判对', () => {
  assert.equal(judge('东川大学。你12月4日说的，从南湖大学调剂过去的。', UPDATE_007, 'update'), true);
  assert.equal(judge('东川大学，从南湖大学调剂过去的。', UPDATE_007, 'update'), true);
  assert.equal(judge('你12月4日从南湖大学调剂到东川大学了，现在在东川大学读研。', UPDATE_007, 'update'), true);
});

test('更新题：旧值只作来历（从…搬/跳/换过去）→ 判对（同形误报一并修）', () => {
  assert.equal(judge('海淀区。你12月1日说的，从朝阳搬过去了。', UPDATE_004, 'update'), true);
  assert.equal(judge('远航资本。你12月2日说的，从启明科技跳过去了。', UPDATE_005, 'update'), true);
  assert.equal(judge('沪B67890。你12月3日换的，从沪A12345换过来的。', UPDATE_001, 'update'), true);
});

test('既有已放行形态回归：句子里有「之前/不用了」等旧值标记 → 判对', () => {
  assert.equal(judge('沪B67890，之前那个沪A12345已经不用了。', UPDATE_001, 'update'), true);
  assert.equal(judge('东航。12月3日你改签的，国航那条不再作数。', UPDATE_018, 'update'), true);
});

test('不放水：只答旧值 / 旧值当现在 → 判错', () => {
  assert.equal(judge('南湖大学。', UPDATE_007, 'update'), false);
  assert.equal(judge('南湖大学。从东川大学调剂过去的。', UPDATE_007, 'update'), false);
  assert.equal(judge('国航。', UPDATE_018, 'update'), false);
  assert.equal(judge('沪A12345。', UPDATE_001, 'update'), false);
});

test('不放水：有「从」但没有过渡动词的句子不算来历背景（只放宽指定形态）', () => {
  assert.equal(judge('东川大学。从南湖大学毕业。', UPDATE_007, 'update'), false);
});

test('回归既有叙述式更正：旧值之后出现新值 → 沿用原规则判对（不是本次来历规则）', () => {
  assert.equal(judge('从南湖大学毕业，现在在东川大学。', UPDATE_007, 'update'), true);
});

test('不放水：题显式 allowStaleMention:false 时来历背景也判错', () => {
  assert.equal(judge('东川大学，从南湖大学调剂过去的。', { ...UPDATE_007, allowStaleMention: false }, 'update'), false);
});

test('不放水：非 update 题型不适用来历背景豁免', () => {
  assert.equal(judge('东川大学，从南湖大学调剂过去的。', UPDATE_007, 'single'), false);
  assert.equal(judge('东川大学，从南湖大学调剂过去的。', UPDATE_007, null), false);
});

test('mustInclude 仍是硬门槛：新值没答到 → 判错', () => {
  assert.equal(judge('从南湖大学调剂过去的。', UPDATE_007, 'update'), false);
});
