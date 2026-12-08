// 投影深度判定验收（施工任务书 §1.5）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { depthOf } from './depth.js';

test('有投影 → deep', () => {
  assert.equal(depthOf({ hasProjection: true, tags: {}, channel: 'plan' }), 'deep');
});

test('敏感 T9 → deep（红线）', () => {
  for (const v of ['health', 'finance', 'others_privacy']) {
    assert.equal(depthOf({ hasProjection: false, tags: { T9: { value: v } }, channel: 'memory' }), 'deep');
  }
});

test('T8 情境明确命中 → deep', () => {
  assert.equal(depthOf({ hasProjection: false, tags: { T8: { value: ['ctxWork'] } }, channel: 'chat' }), 'deep');
});

test('情绪词 → mid', () => {
  assert.equal(depthOf({ hasProjection: false, tags: { T5: { value: 'mood' } }, channel: 'chat' }), 'mid');
});

test('反馈 → mid', () => {
  assert.equal(depthOf({ hasProjection: false, tags: {}, channel: 'feedback' }), 'mid');
});

test('其余 → shallow（浅档绝不为零影响，由 state.counters 订阅保证）', () => {
  assert.equal(depthOf({ hasProjection: false, tags: {}, channel: 'chat' }), 'shallow');
});
