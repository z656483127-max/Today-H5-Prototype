// 订阅匹配验收（施工任务书 §1.4 格式：wants{channel[],depth[],tags{}}）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchSubscriptions, repeatHit, SUBSCRIPTIONS } from './subscriptions.js';

test('judge.feed 命中 plan 深档', () => {
  const hits = matchSubscriptions({ channel: 'plan', depth: 'deep', tags: {} });
  assert.ok(hits.includes('judge.feed'));
});

test('judge.feed 不命中 shallow', () => {
  const hits = matchSubscriptions({ channel: 'plan', depth: 'shallow', tags: {} });
  assert.ok(!hits.includes('judge.feed'));
});

test('memory.index 只命中 deep + life∈{long,never}', () => {
  const hits = matchSubscriptions({ channel: 'memory', depth: 'deep', tags: { T7: { value: 'long' } } });
  assert.ok(hits.includes('memory.index'));
  const no = matchSubscriptions({ channel: 'memory', depth: 'deep', tags: { T7: { value: 'once' } } });
  assert.ok(!no.includes('memory.index'));
});

test('relation.recent 命中提到人的事件（persons 非空）', () => {
  const hits = matchSubscriptions({ channel: 'plan', depth: 'deep', tags: { T2: { value: [{ name: '王总', resolved: true }] } } });
  assert.ok(hits.includes('relation.recent'));
  const no = matchSubscriptions({ channel: 'plan', depth: 'deep', tags: { T2: { value: [] } } });
  assert.ok(!no.includes('relation.recent'));
});

test('state.counters 订阅全部三档（宪法无零影响）', () => {
  for (const d of ['deep', 'mid', 'shallow']) {
    const hits = matchSubscriptions({ channel: 'chat', depth: d, tags: {} });
    assert.ok(hits.includes('state.counters'), d + ' 必须命中 state.counters');
  }
});

test('repeatHit：7 天 3 次', () => {
  const wants = { repeat: { within: '7d', atLeast: 3 } };
  const mk = (daysAgo) => ({ recorded_at: new Date(Date.now() - daysAgo * 86400000).toISOString() });
  assert.equal(repeatHit(wants, [mk(1), mk(2), mk(3)]), true);
  assert.equal(repeatHit(wants, [mk(1), mk(2)]), false);
  assert.equal(repeatHit(wants, [mk(8), mk(9), mk(10)]), false);
});

test('订阅表声明格式：每条有 id/wants/why', () => {
  for (const s of SUBSCRIPTIONS) {
    assert.ok(s.id && s.wants && typeof s.why === 'string');
  }
});
