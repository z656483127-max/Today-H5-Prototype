// 第五轮 P1-R2（2026-12-14）：pending 最小标记——GET extract 读出时附 holdReason/nonStatement（只增、不改行为）。
// 守卫与 auto-apply 同源：autoApplyHoldReason；问句/寒暄/纯请求候选不自动落 facts、保留 pending 待确认。
// 边界：明说「记住/记一下」、陈述性自述放行；explicitMemory/API 直写/文件导入/确定性候选不走此闸（见契约 §5）。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { autoApplyHoldReason, annotatePendingHold, applyPendingCandidate } from './application/extractAutoApply.js';

test('R2 hold 判定：候选/原话问句·寒暄·纯请求 → hold；陈述/明说记住 → 放行', () => {
  // 候选文本本身非陈述
  for (const t of ['我平时喜欢什么来着', '我睡得好不好', '我是做什么工作的', '今天天气怎么样', '你好', '早上好', '能不能帮我看看这个文件', '提醒我明天交房租', '帮我记一件待办：周五前交报销单']) {
    assert.ok(autoApplyHoldReason({ text: t }).startsWith('non_statement'), '候选非陈述应 hold：' + t + ' → ' + autoApplyHoldReason({ text: t }));
  }
  // 原话是问句/请求（即使候选被抽成陈述）→ 不自动落
  for (const origin of ['我是不是说过我住西安', '我平时喜欢什么来着', '帮我查一下明天天气', '能不能帮我看看这个文件']) {
    assert.equal(autoApplyHoldReason({ text: '用户住在西安', originText: origin }), 'non_statement_origin_pending', '原话非陈述应 hold：' + origin);
  }
  // 陈述性自述 / 明说记住 → 放行
  for (const c of [
    { text: '我住在西安', originText: '我住在西安' },
    { text: '我对花生过敏', originText: '我对花生过敏' },
    { text: '用户喜欢喝乌龙茶', originText: '记住：我喜欢喝乌龙茶' },
    { text: '用户喜欢喝乌龙茶', originText: '帮我记一下我喜欢喝乌龙茶' },
    { text: '我喜欢喝乌龙茶', originText: '帮我记一下，我喜欢喝乌龙茶' },
    { text: '用户周五前要交报销单', originText: '周五前把报销单交给财务' },
  ]) assert.equal(autoApplyHoldReason(c), '', '应放行：' + JSON.stringify(c));
});

test('R2 annotatePendingHold：只增 holdReason/nonStatement（不删候选、不改原对象/其它字段）', () => {
  const items = [
    { id: 'c1', text: '我睡得好不好', type: 'fact', source: '对话抽取（模型 · 待确认）' },
    { id: 'c2', text: '我对花生过敏', type: 'fact', originText: '我对花生过敏' },
    { id: 'c3', text: '用户住在西安', type: 'fact', originText: '我是不是说过我住西安' },
    { id: 'c4', text: '年会的事了', type: 'taboo' },
  ];
  const before = JSON.stringify(items);
  const out = annotatePendingHold(items);
  assert.equal(JSON.stringify(items), before, '不修改入参');
  assert.equal(out.length, 4, '不丢候选（保留用户确认机会）');
  assert.deepEqual(out.map((x) => x.id), ['c1', 'c2', 'c3', 'c4']);
  assert.equal(out[0].holdReason, 'non_statement_pending'); assert.equal(out[0].nonStatement, true);
  assert.equal(out[1].holdReason, ''); assert.equal(out[1].nonStatement, false);
  assert.equal(out[2].holdReason, 'non_statement_origin_pending'); assert.equal(out[2].nonStatement, true);
  assert.equal(out[3].holdReason, ''); assert.equal(out[3].nonStatement, false);
  assert.equal(out[1].source, undefined); assert.equal(out[0].type, 'fact');
  // 非数组/空安全
  assert.deepEqual(annotatePendingHold(null), []);
});

test('R2 守卫仍不落 facts：nonStatement 候选 applyPendingCandidate 直接 hold（store 零触碰）', () => {
  let touched = 0;
  const store = { touch() { touched += 1; } };
  for (const c of [
    { id: 'x1', text: '我平时喜欢什么来着', type: 'fact', originText: '我平时喜欢什么来着' },
    { id: 'x2', text: '用户住在西安', type: 'fact', originText: '我是不是说过我住西安' },
    { id: 'x3', text: '能不能帮我看看', type: 'fact' },
  ]) {
    const r = applyPendingCandidate(store, 'actor-r2', c);
    assert.equal(r.applied, false); assert.ok(String(r.reason).startsWith('non_statement'), '应 hold：' + JSON.stringify(r));
  }
  assert.equal(touched, 0, '非陈述候选绝不自动写 store');
});
