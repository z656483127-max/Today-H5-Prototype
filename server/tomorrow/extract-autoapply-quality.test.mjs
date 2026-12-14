// P0-quality 生产集成回归（lead 真机发现，2026-12-14）：
// TOMORROW_EXTRACT_AUTO_APPLY=1 时，pending 里的问句/寒暄/纯请求不能再被后台清扫直接写成 facts
// （3803 生产开着 auto-apply；「我是做什么工作的」pending 30s 后被落成 fact → 污染事故复发）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { autoApplyHoldReason, applyPendingCandidate } from './application/extractAutoApply.js';

test('auto-apply 守卫：问句/寒暄/纯请求候选不自动落 facts（保留 pending 待用户确认）', () => {
  assert.equal(autoApplyHoldReason({ text: '我睡得好不好' }), 'non_statement_pending');
  assert.equal(autoApplyHoldReason({ text: '我是做什么工作的' }), 'non_statement_pending');
  assert.equal(autoApplyHoldReason({ text: '你好' }), 'non_statement_pending');
  assert.equal(autoApplyHoldReason({ text: '帮我写一份周报模板' }), 'non_statement_pending');
  assert.equal(autoApplyHoldReason({ text: '你好', originText: '你好' }), 'non_statement_pending');
});

test('auto-apply 守卫：原话是问句/请求（未明说记住）时，即使候选是陈述句也不自动落库', () => {
  assert.equal(autoApplyHoldReason({ text: '用户睡眠很差', originText: '我睡得好不好' }), 'non_statement_origin_pending');
  assert.equal(autoApplyHoldReason({ text: '用户住在西安', originText: '我住在哪个城市？' }), 'non_statement_origin_pending');
  assert.equal(autoApplyHoldReason({ text: '用户计划周末带豆包去洗澡', originText: '帮我记一件待办：周末带豆包去洗澡' }), 'non_statement_origin_pending');
});

test('auto-apply 守卫：陈述性自述 / 明说“记住”照常放行；命中守卫时绝不写 store', () => {
  assert.equal(autoApplyHoldReason({ text: '用户最喜欢的颜色是墨绿色', originText: '我最喜欢的颜色是墨绿色' }), '');
  assert.equal(autoApplyHoldReason({ text: '用户喜欢喝乌龙茶', originText: '记住：我喜欢喝乌龙茶' }), '');
  let touched = 0;
  const store = { touch() { touched += 1; } };
  const r = applyPendingCandidate(store, 'actor-1', { id: 'ex-1', text: '我睡得好不好', type: 'fact', originText: '我睡得好不好' });
  assert.deepEqual(r, { applied: false, reason: 'non_statement_pending' });
  assert.equal(touched, 0);
});
