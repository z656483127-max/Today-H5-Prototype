// hot.test.mjs — B1b #51 feed 九态投递映射 + M05 人物段 7 天热度聚合（纯函数测试，无副作用）。
// 覆盖：feedToDeliveryState 五映射（give_now/give_brief/later/skip/无 judgment）+ suppressed 压住 + J 层口径兼容；
//       hotOf 人物段聚合（identity_key 第 2 段）、7 天窗口过滤、observation_count 观察计数、top5 截断与文案。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { feedToDeliveryState } from './deliveryStates.js';
import { hotOf } from '../../app/api/tomorrow/insight/hot/route.js';

test('feedToDeliveryState 五映射：give_now→push / give_brief→pending / later→deferred_dnd / skip→suppressed / 无 judgment→unknown', () => {
  assert.equal(feedToDeliveryState({ verdict: 'give_now' }), 'push');
  assert.equal(feedToDeliveryState({ verdict: 'give_brief' }), 'pending');
  assert.equal(feedToDeliveryState({ verdict: 'later' }), 'deferred_dnd');
  assert.equal(feedToDeliveryState({ verdict: 'skip' }), 'suppressed');
  assert.equal(feedToDeliveryState({}), 'unknown');
  assert.equal(feedToDeliveryState(null), 'unknown');
  assert.equal(feedToDeliveryState(undefined), 'unknown');
});

test('feedToDeliveryState：suppressed 压住优先 → suppressed；J 层 verdict（keep/reform/defer/drop）兼容口径', () => {
  assert.equal(feedToDeliveryState({ verdict: 'give_now', suppressed: true }), 'suppressed');
  assert.equal(feedToDeliveryState({ verdict: 'later', suppressed: true }), 'suppressed');
  assert.equal(feedToDeliveryState({ verdict: 'keep' }), 'push');
  assert.equal(feedToDeliveryState({ verdict: 'reform' }), 'pending');
  assert.equal(feedToDeliveryState({ verdict: 'defer' }), 'deferred_dnd');
  assert.equal(feedToDeliveryState({ verdict: 'drop' }), 'suppressed');
});

const NOW = Date.parse('2026-11-30T12:00:00Z');
const ev = (identity_key, daysAgo, observation_count) => ({
  identity_key,
  occurred_at: new Date(NOW - daysAgo * 86400000).toISOString(),
  ...(observation_count === undefined ? {} : { observation_count }),
});

test('hotOf：按人物段聚合 7 天内次数 → 降序 top5 → 「最近 7 天出现 N 次」', () => {
  const events = [
    ev('主题A|张三', 1), ev('主题B|张三', 2), ev('主题C|张三', 3),
    ev('主题D|李四', 1), ev('主题E|李四', 4),
    ev('主题F|王五', 2),
    ev('主题G|赵六', 1), ev('主题H|赵六', 1),
    ev('主题I|钱七', 1),
    ev('主题J|孙八', 1),
    ev('主题K|周九', 1),
  ];
  const r = hotOf(events, { now: NOW });
  assert.equal(r.object, 'insight-hot');
  assert.equal(r.items.length, 5, '只取 top5');
  assert.deepEqual(r.items, [
    { key: '张三', text: '最近 7 天出现 3 次', count: 3 },
    { key: '李四', text: '最近 7 天出现 2 次', count: 2 },
    { key: '赵六', text: '最近 7 天出现 2 次', count: 2 },
    { key: '王五', text: '最近 7 天出现 1 次', count: 1 },
    { key: '钱七', text: '最近 7 天出现 1 次', count: 1 },
  ]);
});

test('hotOf：7 天外不计入；observation_count 存在则用观察计数；无人物段退回第 1 段主题', () => {
  const events = [
    ev('话题1|张三', 1, 2),   // 观察计数 2
    ev('话题2|张三', 2, 3),   // 观察计数 3 → 张三合计 5
    ev('话题3|张三', 8),      // 8 天前 → 不在窗口
    ev('无人物段主题', 1),     // 无 '|' → 整段作 key
    ev('话题4|李四', 9),      // 9 天前 → 不在窗口
  ];
  const r = hotOf(events, { now: NOW });
  assert.deepEqual(r.items, [
    { key: '张三', text: '最近 7 天出现 5 次', count: 5 },
    { key: '无人物段主题', text: '最近 7 天出现 1 次', count: 1 },
  ]);
  assert.deepEqual(hotOf([], { now: NOW }).items, []);
});
