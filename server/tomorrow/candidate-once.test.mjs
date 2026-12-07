// Q1（cc 2026-12-07）：顺口信息的"候选/去记忆页确认"一个会话只说一次。
import test from 'node:test';
import assert from 'node:assert/strict';
const { prepareReply } = await import('./chat/reply.js');
const sys = (history, extra = {}) => prepareReply({ history, taskTurns: null, replay: null, memory: null, noTools: true, ...extra }).messages[0].content;

test('已说过候选 → 引导里叫它别再提；没说过 → 不加', () => {
  const said = [{ role: 'user', content: '我叫小林' }, { role: 'assistant', content: '小林，这条我先记成候选，记忆页确认一下。' }, { role: 'user', content: '我最近在减肥' }];
  const fresh = [{ role: 'user', content: '我最近在减肥' }];
  assert.match(sys(said), /【候选已提过】/);
  assert.doesNotMatch(sys(fresh), /【候选已提过】/);
  // 显式"帮我记住"这轮走「刚刚已记住」，不叠加
  assert.doesNotMatch(sys(said, { remembered: { text: '我车牌是沪A1' } }), /【候选已提过】/);
});
