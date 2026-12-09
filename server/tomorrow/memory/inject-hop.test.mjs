// KG-04 1 跳埋点（注入侧）：assembleSystemDynamic 的 stats.hop = {matched, included, trace}。
// 纪律：只加统计，不改提示文本；trace 不改变任何预算/拼接结果。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assembleSystemDynamic } from './inject.js';

const HOP_REASON = 'R1-图谱关联人物';
const hopFact = { factId: 'f-hop', text: '王丽喜欢郁金香', certainty: 'stated', reason: HOP_REASON };
const hopTrace = [{ path: 'R1b', hop: 1, entity: '王丽', aliasHit: '老婆', edgeIds: ['e1'], factIds: ['f-hop'] }];

const assemble = (retrieved, retrievalTrace = []) => assembleSystemDynamic({
  residents: [], allFacts: [], retrieved, retrievalTrace,
  nowText: '2026-12-09 20:00', userName: '你', agentName: 'Tomorrow',
});

test('KG-04：R1b 进提示 → stats.hop.matched=included=1，trace 透出实体/别名/边', () => {
  const out = assemble([hopFact], hopTrace);
  assert.equal(out.stats.hop.matched, 1);
  assert.equal(out.stats.hop.included, 1);
  assert.deepEqual(out.stats.hop.trace, hopTrace);
  assert.ok(out.text.includes('王丽喜欢郁金香'), '提示文本照旧包含这条事实');
});

test('KG-04：非 1 跳命中不计入 stats.hop', () => {
  const out = assemble([{ factId: 'f1', text: '我喜欢跑步', certainty: 'stated', reason: 'R1-命中主题/人物' }]);
  assert.equal(out.stats.hop.matched, 0);
  assert.equal(out.stats.hop.included, 0);
  assert.deepEqual(out.stats.hop.trace, []);
});

test('KG-04：trace 只影响统计，不影响拼出来的提示文本（不改进提示）', () => {
  const without = assemble([hopFact]);
  const withTrace = assemble([hopFact], hopTrace);
  assert.equal(withTrace.text, without.text);
  assert.deepEqual(withTrace.stats.hop.trace, hopTrace);
});

test('KG-04：预算把 R1b 项裁掉时 matched > included（命中未入提示的可观测信号）', () => {
  const long = (id) => ({ factId: id, text: id + '：' + '很长的记忆内容'.repeat(120), certainty: 'stated' });
  // 5 条（RETRIEVE_LIMIT 上限），hop 放最后：前面的长文本先吃满动态段预算，hop 会在预算处被裁掉。
  const retrieved = [long('f1'), long('f2'), long('f3'), long('f4'), { ...hopFact, text: '王丽喜欢郁金香'.repeat(80) }];
  const out = assemble(retrieved, hopTrace);
  assert.equal(out.stats.hop.matched, 1, '命中了 1 条 1 跳事实');
  assert.equal(out.stats.hop.included, 0, '但预算裁掉、没进提示');
  assert.ok(out.stats.retrievedCount < 5, '确实发生了预算裁剪');
  assert.ok(out.stats.truncated, '如实标记截断');
});

test('KG-04：lean 档同样带 hop 统计（长历史回退时口径一致）', () => {
  const out = assemble([hopFact], hopTrace);
  assert.equal(out.lean.stats.hop.matched, 1);
  assert.equal(typeof out.lean.stats.hop.included, 'number');
});
