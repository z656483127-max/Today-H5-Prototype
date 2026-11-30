// 阶段 A：时间结构化 + 规则拆句不丢时刻（2026-11-30）
import test from 'node:test';
import assert from 'node:assert/strict';
import { dueOf, dueOfTask, isOverdue, cnNum } from './dueTime.js';
import { generateChecklist } from './rules.js';

const B = new Date('2026-11-29T20:00:00').getTime();
const at = (s) => new Date(s).getTime();
const items = (t) => generateChecklist(t).draft.items.map((i) => [i.what, i.when]);

test('拆句：「明天下午三点和王总开会」时刻留在 when，不进事项名', () => {
  assert.deepEqual(items('明天下午三点和王总开会'), [['跟王总开会', '明天下午三点']]);
});
test('拆句：各种时刻写法', () => {
  assert.deepEqual(items('明天下午三点半开会'), [['开会', '明天下午三点半']]);
  assert.deepEqual(items('后天上午十点一刻面试'), [['面试', '后天上午十点一刻']]);
  assert.deepEqual(items('今天15:30交周报'), [['交周报', '今天15:30']]);
  assert.deepEqual(items('明天3点20打电话给客户'), [['打电话给客户', '明天3点20']]);
});
test('拆句：不在句首的数字不当时刻（不误伤）', () => {
  assert.deepEqual(items('本周进度汇报'), [['进度汇报', '本周']]);
  assert.deepEqual(items('写三点建议'), [['写三点建议', null]]);
});
test('拆句：有时刻时去掉「未提供具体时间点」不确定项', () => {
  assert.ok(!generateChecklist('明天下午三点和王总开会').draft.uncertainties.some((u) => u.includes('未提供具体时间点')));
  assert.ok(generateChecklist('明天下午整理报价').draft.uncertainties.some((u) => u.includes('未提供具体时间点')));
});
test('中文数字', () => {
  for (const [s, n] of [['三', 3], ['十', 10], ['十一', 11], ['二十', 20], ['二十三', 23], ['两', 2], ['15', 15]]) assert.equal(cnNum(s), n);
});
test('dueOf：分钟精度', () => {
  assert.deepEqual(dueOf('明天下午三点', B), { dueAt: at('2026-11-30T15:00:00'), precision: 'minute', graceUntil: at('2026-11-30T15:00:00') });
  assert.equal(dueOf('明天晚上九点半', B).dueAt, at('2026-11-30T21:30:00'));
  assert.equal(dueOf('今天15:30', B).dueAt, at('2026-11-29T15:30:00'));
  assert.equal(dueOf('明天上午十点一刻', B).dueAt, at('2026-11-30T10:15:00'));
});
test('dueOf：无时段的「三点」按下午；「凌晨三点」照实', () => {
  assert.equal(dueOf('明天三点', B).dueAt, at('2026-11-30T15:00:00'));
  assert.equal(dueOf('明天凌晨三点', B).dueAt, at('2026-11-30T03:00:00'));
  assert.equal(dueOf('明天八点', B).dueAt, at('2026-11-30T08:00:00'));
});
test('dueOf：只有时段 → 取时段结束 + slot 精度 + 宽限到次日 0 点', () => {
  const d = dueOf('明天下午', B);
  assert.equal(d.dueAt, at('2026-11-30T18:00:00')); assert.equal(d.precision, 'slot');
  assert.equal(isOverdue(d, at('2026-11-30T19:00:00')), false, '19:00 看不显示过期');
  assert.equal(isOverdue(d, at('2026-12-01T00:00:00')), true);
});
test('dueOf：分钟精度不加宽限', () => {
  const d = dueOf('明天下午三点', B);
  assert.equal(isOverdue(d, at('2026-11-30T15:01:00')), true);
  assert.equal(isOverdue(d, at('2026-11-30T14:59:00')), false);
});
test('dueOf：只有日 / 本周 / 月底', () => {
  assert.equal(dueOf('后天', B).precision, 'day');
  assert.equal(dueOf('后天', B).dueAt, at('2026-12-01T23:59:00'));
  assert.equal(dueOf('本周', B).precision, 'week');
  assert.equal(dueOf('月底', B).dueAt, at('2026-11-30T23:59:00'));
});
test('dueOf：没有时间 → null，不编', () => {
  for (const w of [null, '', '尽快', '有空的时候']) assert.equal(dueOf(w, B).dueAt, null);
});
test('dueOfTask：多事项取最早；基准为任务创建时间；旧任务无时间 → 无期限', () => {
  const t = { createdAt: '2026-11-29T20:00:00', result: { items: [{ when: '明天下午' }, { when: '明天上午九点' }, { when: null }] } };
  const d = dueOfTask(t);
  assert.equal(d.dueAt, at('2026-11-30T09:00:00')); assert.equal(d.when, '明天上午九点');
  assert.equal(dueOfTask({ result: { items: [{ when: null }] } }).dueAt, null);
  assert.equal(dueOfTask({}).dueAt, null);
});
test('补答也结构化：clarify 写回的 when 同样可解析', () => {
  assert.equal(dueOf('明天上午', B).dueAt, at('2026-11-30T12:00:00'));
});
