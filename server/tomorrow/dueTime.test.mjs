// 阶段 A：时间结构化 + 规则拆句不丢时刻（2026-11-30）
// DSH 2026-12-07：补默认时刻规则（只有日期→09:00；时段→代表时刻；截止词/当天已过往旧口径兜底）。
// 规则全文与依据：docs/plan/时间默认规则-20261207.md
import test from 'node:test';
import assert from 'node:assert/strict';
import { dueOf, dueOfTask, duePlan, isOverdue, cnNum } from './dueTime.js';
import { generateChecklist } from './rules.js';

const B = new Date('2026-11-29T20:00:00').getTime(); // 周日 20:00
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
test('默认时刻规则（DSH 2026-12-07 工作单）：「下周三」→周三 09:00；「明天下午」→14:00；「晚上8点」→20:00', () => {
  assert.equal(dueOf('下周三', B).dueAt, at('2026-12-02T09:00:00'));
  assert.equal(dueOf('明天下午', B).dueAt, at('2026-11-30T14:00:00'));
  assert.equal(dueOf('晚上8点', B).dueAt, at('2026-11-29T20:00:00'));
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
test('dueOf：只有时段 → 时段代表时刻 + slot 精度 + 宽限到次日 0 点（默认时刻规则）', () => {
  const d = dueOf('明天下午', B);
  assert.equal(d.dueAt, at('2026-11-30T14:00:00')); assert.equal(d.precision, 'slot');
  assert.equal(d.graceUntil, at('2026-12-01T00:00:00'));
  assert.equal(isOverdue(d, at('2026-11-30T19:00:00')), false, '19:00 看不显示过期');
  assert.equal(isOverdue(d, at('2026-12-01T00:00:00')), true);
});
test('dueOf：时段默认表（凌晨5 / 早上8 / 上午10 / 中午12 / 下午14 / 傍晚18 / 晚上19 / 夜里22）', () => {
  const want = { 凌晨: 5, 早上: 8, 上午: 10, 中午: 12, 下午: 14, 傍晚: 18, 晚上: 19, 夜里: 22 };
  for (const [slot, hour] of Object.entries(want)) {
    const d = dueOf('明天' + slot, B);
    assert.equal(new Date(d.dueAt).getHours(), hour, slot);
    assert.equal(new Date(d.dueAt).getMinutes(), 0, slot);
    assert.equal(d.precision, 'slot', slot);
    assert.equal(d.graceUntil, at('2026-12-01T00:00:00'), slot);
  }
});
test('dueOf：分钟精度不加宽限', () => {
  const d = dueOf('明天下午三点', B);
  assert.equal(isOverdue(d, at('2026-11-30T15:01:00')), true);
  assert.equal(isOverdue(d, at('2026-11-30T14:59:00')), false);
});
test('dueOf：只有日期 → 当天 09:00（day 精度、宽限次日 0 点）', () => {
  const d = dueOf('后天', B);
  assert.equal(d.precision, 'day');
  assert.equal(d.dueAt, at('2026-12-01T09:00:00'));
  assert.equal(d.graceUntil, at('2026-12-02T00:00:00'));
  assert.equal(dueOf('明天', B).dueAt, at('2026-11-30T09:00:00'));
  assert.equal(dueOf('明天', B).precision, 'day');
});
test('dueOf：「大后天」= 今天 +3 天，不被「后天」抢匹配（temporal-009 根因）', () => {
  // B = 11-29 周日 20:00 → 明天 11-30 / 后天 12-01 / 大后天 12-02
  assert.equal(dueOf('后天', B).dueAt, at('2026-12-01T09:00:00'));
  assert.equal(dueOf('大后天', B).dueAt, at('2026-12-02T09:00:00'));
  assert.equal(dueOf('大后天', B).precision, 'day');
  assert.equal(dueOf('我大后天要面试', B).dueAt, at('2026-12-02T09:00:00'));
  assert.equal(dueOf('大后天下午', B).dueAt, at('2026-12-02T14:00:00'), '日+时段也按 +3 天');
  // 模型只给中文 when（不给 ISO）时，duePlan 也必须落到 +3 天
  assert.deepEqual(duePlan('大后天', '我大后天要面试', B), { dueAt: at('2026-12-02T09:00:00'), precision: 'day' });
});
test('dueOf：范围词（本周/月底）不取默认时刻，仍取范围结束 23:59', () => {
  assert.equal(dueOf('本周', B).precision, 'week');
  assert.equal(dueOf('本周', B).dueAt, at('2026-11-29T23:59:00'));
  assert.equal(dueOf('月底', B).precision, 'day');
  assert.equal(dueOf('月底', B).dueAt, at('2026-11-30T23:59:00'));
});
test('dueOf：截止词（前/之前）不取默认时刻，保持该日/该时段结束', () => {
  assert.equal(dueOf('下周三前', B).dueAt, at('2026-12-02T23:59:00'));
  assert.equal(dueOf('明天之前', B).dueAt, at('2026-11-30T23:59:00'));
  assert.equal(dueOf('明天下午前', B).dueAt, at('2026-11-30T18:00:00'));
});
test('dueOf：默认时刻已过（相对基准）→ 退回旧口径（时段结束 / 当日结束）', () => {
  // 「今天」下午 20:00 说 → 09:00 已过 → 当天 23:59（不把当天事项一创建就判成过去）
  assert.equal(dueOf('今天', B).dueAt, at('2026-11-29T23:59:00'));
  // 「今天下午」15:00 说 → 默认 14:00 已过 → 时段结束 18:00
  assert.equal(dueOf('今天下午', at('2026-11-29T15:00:00')).dueAt, at('2026-11-29T18:00:00'));
  // 「今天上午」11:00 说 → 默认 10:00 已过 → 时段结束 12:00
  assert.equal(dueOf('今天上午', at('2026-11-29T11:00:00')).dueAt, at('2026-11-29T12:00:00'));
  // 「今天晚上」18:00 说 → 默认 19:00 未过 → 仍取 19:00
  assert.equal(dueOf('今天晚上', at('2026-11-29T18:00:00')).dueAt, at('2026-11-29T19:00:00'));
  // 「今天晚上」22:30 说 → 默认 19:00 与时段结束 22:00 都已过 → 当日结束
  assert.equal(dueOf('今天晚上', at('2026-11-29T22:30:00')).dueAt, at('2026-11-29T23:59:00'));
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
  assert.equal(dueOf('明天上午', B).dueAt, at('2026-11-30T10:00:00'));
});
