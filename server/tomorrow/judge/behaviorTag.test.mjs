// A9 行为打标验收
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tagBehavior, tagBehaviorsOf, behaviorCountsOf, BEHAVIORS } from './behaviorTag.js';

test('五类各命中：inform/warn/feedback/answer/wait', () => {
  assert.equal(tagBehavior({ text: '今天有一场发布会' }).behavior, 'inform');
  assert.equal(tagBehavior({ text: '注意，明天截止，别忘了提交' }).behavior, 'warn');
  assert.equal(tagBehavior({ text: '你做得不对' }).behavior, 'feedback');
  assert.equal(tagBehavior({ text: '答案是先分类再归档' }).behavior, 'answer');
  assert.equal(tagBehavior({ text: '等你回复我再继续' }).behavior, 'wait');
});

test('优先级：warn 优先于 inform（要行动的不能被告知吃掉）', () => {
  assert.equal(tagBehavior({ text: '注意，今天有变动，赶紧看' }).behavior, 'warn');
});

test('规则拟合只给低置信 + basis 可追溯', () => {
  const r = tagBehavior({ text: '注意，明天截止' });
  assert.equal(r.confidence, 'low');
  assert.ok(r.basis.includes('注意'));
});

test('空文本不编，无特征不硬猜', () => {
  assert.equal(tagBehavior({ text: '' }).ok, false);
  const r = tagBehavior({ text: '随便说点什么' });
  assert.equal(r.behavior, '');
  assert.ok(r.basis.includes('不硬猜'));
});

test('批量打标保留原字段并 additive', () => {
  const out = tagBehaviorsOf([{ id: 'a', text: '今天有发布会' }, { id: 'b', text: '注意截止日' }]);
  assert.equal(out[0].id, 'a');
  assert.equal(out[0].behavior, 'inform');
  assert.equal(out[1].behavior, 'warn');
});

test('统计只计数不评分；未知归 unknown', () => {
  const c = behaviorCountsOf([{ behavior: 'warn' }, { behavior: 'warn' }, { behavior: '' }, {}]);
  assert.equal(c.warn, 2);
  assert.equal(c.unknown, 2);
  assert.ok(BEHAVIORS.length === 5);
});
