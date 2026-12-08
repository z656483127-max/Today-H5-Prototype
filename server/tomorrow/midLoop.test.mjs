// midLoop 中回路验收：① 同 person 多事件聚合 ② 24h 外不算 ③ 上限 8 ④ 建议文案无评分
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bundlePlan, bundleSuggest, MAX_BUNDLES } from './midLoop.js';

const NOW = Date.now();
const H = 60 * 60 * 1000;
const mk = (over = {}) => ({
  identity_key: '主题|',
  channel: 'memory',
  recorded_at: new Date(NOW - H).toISOString(),
  ...over,
});

test('① 同 person 多事件聚合：不同 identity_key 也按人物段并进一捆', () => {
  const events = [
    mk({ identity_key: '和王总开会|王总|task', channel: 'memory' }),
    mk({ identity_key: '和王总开会|王总|task', channel: 'task' }),
    mk({ identity_key: '和王总确认安排|王总|task', channel: 'memory' }),
    mk({ identity_key: '和王总确认安排|王总|task', channel: 'memory' }),
  ];
  const { bundles } = bundlePlan({ events, now: NOW });
  assert.equal(bundles.length, 1);
  const b = bundles[0];
  assert.equal(b.key, '王总');
  assert.equal(b.person, '王总');
  assert.equal(b.count, 4);
  assert.deepEqual(b.channels, ['memory', 'task']);
  assert.ok(b.lastAt >= NOW - 24 * H);
  const sug = bundleSuggest(bundles);
  assert.equal(sug[0], '王总 4 件事可以并成一条看看');
});

test('② 24h 外不算：最近一条超 24h 的 identity_key 不成捆，24h 内的仍成捆', () => {
  const old = new Date(NOW - 25 * H).toISOString();
  const events = [
    mk({ identity_key: '旧事|某人', recorded_at: old }),
    mk({ identity_key: '旧事|某人', recorded_at: old }),
    mk({ identity_key: '新事|', channel: 'memory' }),
    mk({ identity_key: '新事|', channel: 'memory' }),
  ];
  const { bundles } = bundlePlan({ events, now: NOW });
  assert.equal(bundles.length, 1, '25h 前的两条不应成捆');
  assert.equal(bundles[0].key, '新事');
  // 边界：恰好 24h 内（含边界）算
  const edge = new Date(NOW - 24 * H).toISOString();
  const { bundles: edgeBundles } = bundlePlan({ events: [mk({ identity_key: '边界|', recorded_at: edge }), mk({ identity_key: '边界|', recorded_at: edge })], now: NOW });
  assert.equal(edgeBundles.length, 1, '恰好 24h 边界应算成捆');
});

test('③ 上限 8：候选超过上限截断，且按 count 降序', () => {
  const events = [];
  for (let i = 0; i < 12; i++) {
    const key = '主题' + i + '|P人' + i;
    events.push(mk({ identity_key: key }), mk({ identity_key: key }));
  }
  // P人0 再加两条，让它的 count 明显最大
  events.push(mk({ identity_key: '主题0|P人0', channel: 'task' }), mk({ identity_key: '主题0|P人0', channel: 'task' }));
  const { bundles } = bundlePlan({ events, now: NOW });
  assert.equal(bundles.length, MAX_BUNDLES);
  assert.equal(bundles[0].count, 4, '最大捆应排最前');
  for (let i = 1; i < bundles.length; i++) {
    assert.ok(bundles[i - 1].count >= bundles[i].count, 'count 应降序');
  }
});

test('④ 建议文案无评分：人话建议且不含评分/分数/置信', () => {
  const events = [
    mk({ identity_key: '和王总开会|王总|task' }),
    mk({ identity_key: '和王总开会|王总|task' }),
    mk({ identity_key: '工作|' }),
    mk({ identity_key: '工作|' }),
  ];
  const { bundles } = bundlePlan({ events, now: NOW });
  const sug = bundleSuggest(bundles);
  assert.equal(sug.length, 2);
  assert.equal(sug[0], '王总 2 件事可以并成一条看看');
  assert.ok(sug[1].includes('「工作」'), '无人物时用主题兜底');
  const json = JSON.stringify(sug);
  assert.ok(!json.includes('评分'));
  assert.ok(!json.includes('分数'));
  assert.ok(!json.includes('score'));
});
