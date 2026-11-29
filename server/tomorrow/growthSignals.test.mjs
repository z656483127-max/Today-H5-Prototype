// B2 #58 养成：全分支 + 红线字段断言（输出严禁评分/天数/进度条/排名）。
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { STAGES, inertiaOf, mutualOf, stageOf, growthSummaryOf } = await import('./growthSignals.js');

const FORBIDDEN = ['score', 'rating', '评分', '分数', '天数', '连续', 'streak', 'days', 'progress', '进度', '完成率', 'percent', 'rate', 'rank', '排名', '等级值'];

test('B2 growth：inertia = 完成 + 反馈参与（计数，非天数非率）；负数/非数归 0', () => {
  assert.equal(inertiaOf({ weekCompletions: 3, weekFeedbackParticipations: 2 }), 5);
  assert.equal(inertiaOf({}), 0);
  assert.equal(inertiaOf({ weekCompletions: -5, weekFeedbackParticipations: 2.9 }), 2, '负数归0、小数取整（0+2）');
  assert.equal(inertiaOf({ weekCompletions: 'x' }), 0);
});

test('B2 growth：mutual 三项分别可见、合计正确', () => {
  const m = mutualOf({ adopted: 4, corrected: 2, retracted: 1 });
  assert.deepEqual(m, { adopted: 4, corrected: 2, retracted: 1, total: 7 });
  assert.deepEqual(mutualOf({}), { adopted: 0, corrected: 0, retracted: 0, total: 0 });
});

test('B2 growth：level 只出定性词（起步/熟悉/默契），阈值边界正确', () => {
  assert.equal(stageOf(mutualOf({ adopted: 0 })), '起步');
  assert.equal(stageOf(mutualOf({ adopted: 1 })), '起步');
  assert.equal(stageOf(mutualOf({ adopted: 2 })), '熟悉');
  assert.equal(stageOf(mutualOf({ adopted: 4 })), '熟悉');
  assert.equal(stageOf(mutualOf({ adopted: 5 })), '默契');
  assert.equal(stageOf(mutualOf({ adopted: 9 })), '默契');
  assert.ok(STAGES.includes(stageOf(mutualOf({ adopted: 100 }))), '任意输入都在定性词集合内');
});

test('B2 growth：summary 无任何红线字段（评分/天数/进度/排名）且键集固定', () => {
  const s = growthSummaryOf({ inertia: 7, mutual: { adopted: 3, corrected: 1, retracted: 0 } });
  assert.deepEqual(Object.keys(s).sort(), ['inertia', 'level', 'mutual', 'note']);
  assert.equal(s.inertia, 7);
  assert.equal(s.level, '熟悉');
  // note 是诚实标注（其文本否定式提及红线词属预期）；红线断言只对业务键值（inertia/mutual/level）
  assert.ok(s.note.includes('无评分') && s.note.includes('无连续天数') && s.note.includes('无进度条'), 'note 诚实标注');
  const biz = JSON.stringify({ inertia: s.inertia, mutual: s.mutual, level: s.level }).toLowerCase();
  for (const w of FORBIDDEN) assert.equal(biz.includes(w.toLowerCase()), false, '业务键值不得含红线词：' + w);
  assert.equal(STAGES.includes(s.level), true);
  assert.equal(Number.isInteger(s.inertia), true, 'inertia 是整数计数');
});
