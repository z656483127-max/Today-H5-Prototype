// 第五轮 P1-R2（2026-12-14）：pending 最小标记——GET extract 读出时附 holdReason/nonStatement（只增、不改行为）。
// 第六轮 P1-1 R2（2026-12-15）：语料扩到 30 条（问句/寒暄/请求 hold；陈述/「记住：…」/明说「记一下」放行；
//   原话非陈述而候选是陈述 → origin hold），并补 8 条「误杀/漏判」边界；annotate 再增只读 expiresAt（hold 项）。
// 守卫与 auto-apply 同源：autoApplyHoldReason；问句/寒暄/纯请求候选不自动落 facts、保留 pending 待确认；
// hold 候选的保留期治理（TTL 默认 7 天 / 每 actor 上限默认 50，只清 hold）见 extract-pending-governance.test.mjs。
//
// 不走此闸的边界（设计如此，勿在别处重复套用）：
//   · 明说「记住/记一下/记下来/…」的陈述（isExplicitRemember）→ 放行（候选是普通待确认，可被 auto-apply 直接落 facts，
//     不受 hold TTL/上限清理；也不经 hold 清理丢确认机会）。
//   · POST /api/tomorrow/memory 直写、文件导入（memoryFiles/fileCommitEligible）、确定性候选（P0-R1 显式待办、
//     durable corrections、任务路由）根本不经过 autoApplyHoldReason / pending hold 治理；本闸只作用于
//     extract-pending 队列里「抽出来的候选」的自动应用与保留期。
//   · 禁忌 type=taboo 不是 hold（holdReason=''），保留待确认；不参与 hold TTL/上限清理，也不被自动应用。
//   · 已知误杀（安全侧：误 hold 只是不自动落 facts、留在 pending 等确认/TTL，不丢确认机会）；
//     已知漏判（纯请求/寒暄漏过 → 可能被 auto-apply 当普通候选落库）——下方逐条锁住当前行为，便于后续调词表。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { autoApplyHoldReason, annotatePendingHold, applyPendingCandidate } from './application/extractAutoApply.js';

test('R2 hold 判定语料 30 条：候选/原话问句·寒暄·纯请求 → hold；陈述/明说记住 → 放行', () => {
  // ① 候选文本本身非陈述（14 条）：问句（含自问/边界「我平时喜欢什么来着」「我是不是说过我住西安」）、
  //    寒暄（你好/早上好/在吗）、纯请求（能不能帮我…/帮我写…/提醒我…/帮我记一件待办…）。
  const holdTexts = [
    '我平时喜欢什么来着', '我睡得好不好', '我是做什么工作的', '今天天气怎么样',
    '你好', '早上好', '在吗',
    '能不能帮我看看这个文件', '提醒我明天交房租', '帮我记一件待办：周五前交报销单', '帮我写一份周报模板',
    '我是不是说过我住西安', '我昨天说的那个安排是什么来着', '我住在哪个城市？',
  ];
  // ② 陈述性自述 / 明说记住（12 条）：陈述放行；「记住：」「帮我记一下」「帮我记一下，」等明说记住放行
  //    （含边界「我吃什么都行」——什么+都 是陈述用法，不算疑问）；候选文本是陈述、原话明说记住也放行。
  const passCases = [
    { text: '我住在西安', originText: '我住在西安' },
    { text: '我对花生过敏', originText: '我对花生过敏' },
    { text: '我养了一只猫', originText: '我养了一只猫' },
    { text: '我最喜欢的颜色是墨绿色', originText: '我最喜欢的颜色是墨绿色' },
    { text: '我搬到上海了', originText: '我搬到上海了' },
    { text: '我在学做饭', originText: '我在学做饭' },
    { text: '周五前把报销单交给财务', originText: '周五前把报销单交给财务' },
    { text: '我吃什么都行', originText: '我吃什么都行' },
    { text: '用户喜欢喝乌龙茶', originText: '记住：我喜欢喝乌龙茶' },
    { text: '用户喜欢喝乌龙茶', originText: '帮我记一下我喜欢喝乌龙茶' },
    { text: '我喜欢喝乌龙茶', originText: '帮我记一下，我喜欢喝乌龙茶' },
    { text: '用户喜欢猫', originText: '帮我记一下我喜欢猫' },
  ];
  // ③ 原话是问句/请求（未明说记住），即使候选被抽成陈述 → origin hold（4 条）。
  const originHoldCases = [
    { text: '用户住在西安', originText: '我是不是说过我住西安' },
    { text: '用户睡眠很差', originText: '我睡得好不好' },
    { text: '用户计划周末带豆包去洗澡', originText: '帮我记一件待办：周末带豆包去洗澡' },
    { text: '用户住在西安', originText: '我住在哪个城市？' },
  ];
  assert.equal(holdTexts.length + passCases.length + originHoldCases.length, 30, '语料总数锁 30 条');

  for (const text of holdTexts) {
    assert.equal(autoApplyHoldReason({ text }), 'non_statement_pending', '候选非陈述应 hold：' + text);
  }
  for (const c of passCases) {
    assert.equal(autoApplyHoldReason(c), '', '应放行：' + JSON.stringify(c));
  }
  for (const c of originHoldCases) {
    assert.equal(autoApplyHoldReason(c), 'non_statement_origin_pending', '原话非陈述应 hold：' + JSON.stringify(c));
  }
  // 禁忌 type=taboo 是独立安全闸（永不自动落 facts），即使文本形似问句也不算非陈述 hold，不进 hold TTL/上限清理。
  assert.equal(autoApplyHoldReason({ text: '我睡得好不好', type: 'taboo' }), '', '禁忌不归入非陈述 hold');

  // ④ 误杀/漏判边界 8 条（当前规则行为锁定；调词表时需同步复核，不应无声漂移）。
  // 误杀（安全侧：陈述含「什么/吃什么」被判成问句 → hold、不自动落 facts，仍留 pending 可在 TTL/上限内确认）：
  for (const text of ['我喜欢什么不重要', '我不知道吃什么', '我没什么想说的', '我在想吃什么']) {
    assert.equal(autoApplyHoldReason({ text }), 'non_statement_pending', '已知误杀（保持安全侧 hold）：' + text);
  }
  // 漏判（纯请求/寒暄/应答未被词表覆盖 → 放行；若被抽成候选且 auto-apply 开，可能当普通候选落 facts——已知风险）：
  for (const text of ['我想了解一下这个功能', '祝我生日快乐', '今天也要加油呀', '谢谢啦']) {
    assert.equal(autoApplyHoldReason({ text }), '', '已知漏判（当前放行）：' + text);
  }
});

test('R2 annotatePendingHold：只增 holdReason/nonStatement/expiresAt（不删候选、不改原对象/其它字段；普通候选不加 expiresAt）', () => {
  const items = [
    { id: 'c1', text: '我睡得好不好', type: 'fact', source: '对话抽取（模型 · 待确认）', at: '2026-12-14T00:00:00.000Z' },
    { id: 'c2', text: '我对花生过敏', type: 'fact', originText: '我对花生过敏', at: '2026-12-14T00:00:00.000Z' },
    { id: 'c3', text: '用户住在西安', type: 'fact', originText: '我是不是说过我住西安', createdAt: '2026-12-01T00:00:00.000Z' },
    { id: 'c4', text: '年会的事了', type: 'taboo' },
    { id: 'c5', text: '你好', type: 'fact' },
    { id: 'c6', text: '我睡得好不好', type: 'taboo' },
  ];
  const before = JSON.stringify(items);
  const out = annotatePendingHold(items);
  assert.equal(JSON.stringify(items), before, '不修改入参');
  assert.equal(out.length, 6, '不丢候选（保留用户确认机会）');
  assert.deepEqual(out.map((x) => x.id), ['c1', 'c2', 'c3', 'c4', 'c5', 'c6']);
  assert.equal(out[0].holdReason, 'non_statement_pending'); assert.equal(out[0].nonStatement, true);
  assert.equal(out[0].expiresAt, '2026-12-21T00:00:00.000Z', 'hold 项只读 expiresAt = at + 默认 7 天');
  assert.equal(out[1].holdReason, ''); assert.equal(out[1].nonStatement, false);
  assert.equal('expiresAt' in out[1], false, '普通陈述不加 expiresAt（形状/语义不变）');
  assert.equal(out[2].holdReason, 'non_statement_origin_pending'); assert.equal(out[2].nonStatement, true);
  assert.equal(out[2].expiresAt, '2026-12-08T00:00:00.000Z', 'expiresAt = createdAt + 7 天');
  assert.equal(out[3].holdReason, ''); assert.equal(out[3].nonStatement, false);
  assert.equal('expiresAt' in out[3], false, '禁忌不是 hold，不加 expiresAt');
  assert.equal(out[4].holdReason, 'non_statement_pending'); assert.equal(out[4].nonStatement, true);
  assert.equal(out[4].expiresAt, null, '无时间戳的 hold：expiresAt=null（不伪造到期时间）');
  assert.equal(out[5].holdReason, ''); assert.equal(out[5].nonStatement, false);
  assert.equal('expiresAt' in out[5], false, '禁忌不是 hold（哪怕文本像问句），不加 expiresAt');
  assert.equal(out[1].source, undefined); assert.equal(out[0].type, 'fact');
  // env 可调：TTL=1 天 → expiresAt 随之变化；非法/0 回落默认 7 天。
  const oneDay = annotatePendingHold(items, { env: { TOMORROW_EXTRACT_HOLD_TTL_DAYS: '1' } });
  assert.equal(oneDay[0].expiresAt, '2026-12-15T00:00:00.000Z');
  assert.equal(oneDay[2].expiresAt, '2026-12-02T00:00:00.000Z');
  assert.equal(oneDay[4].expiresAt, null);
  assert.equal(annotatePendingHold(items, { env: { TOMORROW_EXTRACT_HOLD_TTL_DAYS: '0' } })[0].expiresAt, '2026-12-21T00:00:00.000Z');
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
