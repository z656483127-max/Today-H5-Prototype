// 全局状态落库验收（期三：bodyState/mood 仅亲口说）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bodyStateOf, moodOf } from './state.js';

test('bodyStateOf：只识别身体自述', () => {
  assert.equal(bodyStateOf('我今天没睡好'), '没睡好');
  assert.equal(bodyStateOf('头疼得厉害'), '头疼');
  assert.equal(bodyStateOf('我喜欢美式'), null, '非自述不提取');
});

test('moodOf：只识别情绪自述', () => {
  assert.equal(moodOf('最近好焦虑'), '焦虑');
  assert.equal(moodOf('你好呀'), null);
  assert.equal(moodOf('心情低落'), '低落');
});
