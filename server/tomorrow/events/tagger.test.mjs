// 9 维标签器验收（施工任务书 §1.3：T2/T5/T7/T9 新写 + 定稿规则）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { intentOf, lifecycleOf, sensitivityOf, personsOf, CHANNELS } from './tagger.js';

test('T5 行为意图：warn/task/ask/mood/inform', () => {
  assert.equal(intentOf('千万别忘了明天交'), 'warn');
  assert.equal(intentOf('帮我买杯咖啡'), 'task');
  assert.equal(intentOf('你在干嘛呢'), 'ask');
  assert.equal(intentOf('我今天好累'), 'mood');
  assert.equal(intentOf('告诉你个好消息'), 'inform');
});

test('T7 生命周期：有 dueAt → once（施工任务书）；taboo → never', () => {
  assert.equal(lifecycleOf({ text: '下周三复查', hasDueAt: true }), 'once');
  assert.equal(lifecycleOf({ text: '别再提奶茶', type: 'taboo' }), 'never');
  assert.equal(lifecycleOf({ text: '我喜欢美式', hasDueAt: false }), 'long');
  assert.equal(lifecycleOf({ text: '限时优惠', expiresAt: '2026-12-31' }), 'expires');
});

test('T7 生命周期：状态自述强制 once（定稿规则：陈旧自述不得当当前状态）', () => {
  assert.equal(lifecycleOf({ intent: 'mood', text: '我好累' }), 'once');
  assert.equal(lifecycleOf({ text: '我今天没睡好' }), 'once');
});

test('T9 敏感度：4 值域 + subject=other 自动 others_privacy', () => {
  assert.equal(sensitivityOf('我的血压偏高', 'health', 'self'), 'health');
  assert.equal(sensitivityOf('工资到账了', null, 'self'), 'finance');
  assert.equal(sensitivityOf('王总喜欢喝茶', null, 'other'), 'others_privacy');
  assert.equal(sensitivityOf('我喜欢美式', 'life', 'self'), 'normal');
});

test('T2 人物：对象数组带 resolved 标记（未匹配=false）', () => {
  const a = personsOf('和王总开会', ['王总']);
  assert.equal(a[0].name, '王总');
  assert.equal(a[0].resolved, true);
  const b = personsOf('妈妈下周三复查', []);
  assert.equal(b[0].name, '妈妈');
  assert.equal(b[0].resolved, false);
});

test('channel 枚举 = 10 值（定稿 §一③，含 taboo）', () => {
  assert.deepEqual(CHANNELS, ['chat', 'voice', 'plan', 'memory', 'taboo', 'calendar', 'relation', 'feedback', 'insight', 'system']);
});
