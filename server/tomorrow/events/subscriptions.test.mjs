// 订阅匹配验收
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchSubscriptions, SUBSCRIPTIONS } from './subscriptions.js';

test('全局订阅命中一切', () => {
  const hits = matchSubscriptions({ channel: 'chat', depth: 'shallow' });
  assert.ok(hits.includes('page-today'));
});

test('任务域命中 intent=task', () => {
  const hits = matchSubscriptions({ tags: { T5: { value: 'task' } }, channel: 'chat', depth: 'deep' });
  assert.ok(hits.includes('tasks'));
});

test('禁忌域命中 channel=taboo', () => {
  const hits = matchSubscriptions({ channel: 'taboo', depth: 'deep' });
  assert.ok(hits.includes('taboo'));
});

test('照见只命中 deep 背景', () => {
  const hitsDeep = matchSubscriptions({ channel: 'insight', depth: 'deep' });
  assert.ok(hitsDeep.includes('insight'));
  const hitsShallow = matchSubscriptions({ channel: 'insight', depth: 'shallow' });
  assert.ok(!hitsShallow.includes('insight'));
});

test('订阅表声明格式：每条有 id/label/match', () => {
  for (const s of SUBSCRIPTIONS) {
    assert.ok(s.id && s.label && typeof s.match === 'object');
  }
});
