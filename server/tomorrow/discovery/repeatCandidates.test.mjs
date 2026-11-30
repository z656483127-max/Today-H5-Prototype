// 照见候选聚合纯函数验收（批次 2 地基）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { repeatCandidatesOf, shouldEscalateToDeep } from './repeatCandidates.js';

const mk = (daysAgo, topicKey, channel = 'memory') => ({
  event_id: 'evt-' + Math.random().toString(36).slice(2, 10),
  recorded_at: new Date(Date.now() - daysAgo * 86400000).toISOString(),
  topicKey, channel,
});

test('7 天窗口内 ≥3 次 → 候选（按次数降序）', () => {
  const events = [
    mk(1, '工作'), mk(2, '工作'), mk(3, '工作'),
    mk(1, '健康'), mk(2, '健康'),
    mk(1, '一次'),
  ];
  const out = repeatCandidatesOf(events);
  assert.equal(out.length, 1);
  assert.equal(out[0].topicKey, '工作');
  assert.equal(out[0].count, 3);
  assert.equal(out[0].eventIds.length, 3);
});

test('窗口外不计（8 天前的重复不凑数）', () => {
  const events = [mk(8, '工作'), mk(9, '工作'), mk(1, '工作')];
  const out = repeatCandidatesOf(events);
  assert.equal(out.length, 0, '窗口内只有 1 条，不足 3');
});

test('channels 去重聚合', () => {
  const events = [mk(1, '奶茶', 'memory'), mk(2, '奶茶', 'taboo'), mk(3, '奶茶', 'chat')];
  const out = repeatCandidatesOf(events);
  assert.equal(out[0].channels.length, 3);
});

test('升档判据：mid + 重复≥3 → true；deep 不参与', () => {
  assert.equal(shouldEscalateToDeep({ depth: 'mid', topicStats: { count: 3 } }), true);
  assert.equal(shouldEscalateToDeep({ depth: 'mid', topicStats: { count: 2 } }), false);
  assert.equal(shouldEscalateToDeep({ depth: 'deep', topicStats: { count: 5 } }), false);
});

test('红线：输出只有聚合事实，无「习惯/性格」推断文案', () => {
  const out = repeatCandidatesOf([mk(1, 'x'), mk(2, 'x'), mk(3, 'x')]);
  const json = JSON.stringify(out);
  assert.ok(!json.includes('习惯'));
  assert.ok(!json.includes('性格'));
  assert.ok(!json.includes('总是'));
});
