// 交叉验证 12-09：模型说「派出去了」但没调 agent_task_create → 回复末尾当场更正
import test from 'node:test';
import assert from 'node:assert/strict';
import { dispatchClaimCorrection } from './chat/reply.js';

test('声称派了但本轮没有成功派发 → 给更正', () => {
  assert.match(dispatchClaimCorrection('刚刚派出去了，查完发到这里。', []), /没派成功/);
  assert.match(dispatchClaimCorrection('我把它并进去了——查的人会按这个来做，结果出来一起发到这里。', []), /没派成功/);
  assert.match(dispatchClaimCorrection('已派出后台任务', [{ name: 'agent_task_create', ok: false }]), /没派成功/);
  assert.equal(dispatchClaimCorrection('刚刚派了，在跑', [], { idle: false }), '', '真有在跑的任务时不更正');
});
test('「刚刚派了，在跑」这种说法也拦', () => {
  assert.match(dispatchClaimCorrection('刚刚派了，任务在跑。我没有重复派。', [], { idle: true }), /没派成功/);
});
test('真派成功 / 没声称 → 不打扰', () => {
  assert.equal(dispatchClaimCorrection('派出去了，查完发到这里', [{ name: 'agent_task_create', ok: true }]), '');
  assert.equal(dispatchClaimCorrection('好的，记下了', []), '');
  assert.equal(dispatchClaimCorrection('你老婆下周被外派了，要提前准备吗？', []), '');
  assert.equal(dispatchClaimCorrection('你最近还在跑步吗？外卖已经派送了。', []), '', '日常话题里的「在跑/派送」不误伤');
});
test('「还在查」：后台真有在跑的任务时不更正，没有时更正', () => {
  assert.equal(dispatchClaimCorrection('还在查，出来我直接发这里。', [], { idle: false }), '');
  assert.match(dispatchClaimCorrection('还在查，出来我直接发这里。', [], { idle: true }), /没派成功/);
});
