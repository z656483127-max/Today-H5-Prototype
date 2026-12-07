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

test('顺口自述被说成「记下了/我记着」→ 判为空口声明（要补更正）；其余不误伤', async () => {
  const { unbackedMemoryClaim } = await import('./chat/reply.js');
  assert.equal(unbackedMemoryClaim('我最近在减肥', '减肥这事我记着。下午茶别吃甜的了。'), '我记着');
  assert.equal(unbackedMemoryClaim('我女儿今年上一年级', '记下了，一年级最费人。'), '记下了');
  assert.equal(unbackedMemoryClaim('我最近在减肥', '减肥这事先记成候选。'), null, '说了候选');
  assert.equal(unbackedMemoryClaim('帮我记住我的车牌是沪A1', '记住了。'), null, '显式记忆');
  assert.equal(unbackedMemoryClaim('我最近在减肥', '记住了。', true), null, '本轮真写入');
  assert.equal(unbackedMemoryClaim('你还记得我车牌吗', '记着呢，沪A1。'), null, '问句/回忆');
  assert.equal(unbackedMemoryClaim('我最近在减肥', '这个我还没记下了'), null, '否定语境');
  assert.equal(unbackedMemoryClaim('今天好累', '我记着你上周也说累。'), null, '不是自述轮');
});
