// 9 维标签器验收（4 新写函数 + T4 三轴映射）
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

test('T7 生命周期：状态自述强制 once（定稿规则）', () => {
  assert.equal(lifecycleOf({ intent: 'mood', text: '我好累' }), 'once');
  assert.equal(lifecycleOf({ text: '我今天没睡好' }), 'once');
  assert.equal(lifecycleOf({ text: '我喜欢美式', hasDueAt: false }), 'long');
  assert.equal(lifecycleOf({ text: '下周三复查', hasDueAt: true }), 'expires');
});

test('T9 敏感度：健康/财务/隐私 → high', () => {
  assert.equal(sensitivityOf('我的血压偏高', 'health'), 'high');
  assert.equal(sensitivityOf('工资到账了'), 'high');
  assert.equal(sensitivityOf('我喜欢美式', 'life'), 'normal');
});

test('T2 人物：亲属称谓 + 姓+总', () => {
  assert.ok(personsOf('和王总开会').includes('王总'));
  assert.ok(personsOf('妈妈下周三复查').includes('妈妈'));
});

test('channel 枚举 = 10 值（定稿 §一③，含 taboo）', () => {
  assert.deepEqual(CHANNELS, ['chat', 'voice', 'plan', 'memory', 'taboo', 'calendar', 'relation', 'feedback', 'insight', 'system']);
});
