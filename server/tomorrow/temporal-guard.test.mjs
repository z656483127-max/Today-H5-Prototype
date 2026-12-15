// R7.2 QA 兜底：聊天自由文本时间逻辑（绝对日期+星期 / 相对日+星期 / 周X+今晚|明天 声明）必须与 Asia/Shanghai 真实日历一致。
import test from 'node:test';
import assert from 'node:assert/strict';
import { guardTemporalLogic, fixRelativeWeekdays } from './chat/reply.js';

const TUE = Date.parse('2026-12-15T10:00:00+08:00'); // 2026-12-15 周二
const WED = Date.parse('2026-12-16T10:00:00+08:00');

test('绝对日期+星期：2026-12-15 是周二（12-15 周一→周二；12-16 周三保持；12-18 周五/12-19 周六正确）', () => {
  assert.equal(guardTemporalLogic('2026-12-15 周一', TUE), '2026-12-15 周二');
  assert.equal(guardTemporalLogic('12月15日（周一）', TUE), '12月15日（周二）');
  assert.equal(guardTemporalLogic('12-15 周一', TUE), '12-15 周二');
  assert.equal(guardTemporalLogic('明天（12-16 周三）', TUE), '明天（12-16 周三）');
  assert.equal(guardTemporalLogic('12月19日（周五）', TUE), '12月19日（周六）');
  assert.equal(guardTemporalLogic('明天 12月16日', TUE), '明天 12月16日');
});

test('相对日+星期：明天周二→明天周三；后天星期三→后天星期四；今天（周二）不动', () => {
  assert.equal(guardTemporalLogic('明天周二有几件', TUE), '明天周三有几件');
  assert.equal(guardTemporalLogic('明天是周二', TUE), '明天是周三');
  assert.equal(guardTemporalLogic('今天（周二）', TUE), '今天（周二）');
  assert.equal(guardTemporalLogic('后天星期三', TUE), '后天星期四');
  assert.equal(guardTemporalLogic('明天要交房租', TUE), '明天要交房租');
});

test('周X + 今晚/明天 声明：周三拳击是今晚（周二）→是明天；远于后天改具体日期；真正今晚不乱改', () => {
  const sentence = '晚上 7 点拳击。周三拳击是今晚，所以这点要注意。';
  assert.equal(guardTemporalLogic(sentence, TUE), '晚上 7 点拳击。周三拳击是明天，所以这点要注意。');
  assert.equal(guardTemporalLogic('周三拳击是今晚。', WED), '周三拳击是今晚。');
  assert.equal(guardTemporalLogic('周一开会是今晚', TUE), '周一开会是12月21日（周一）');
  assert.equal(guardTemporalLogic('周五提案是今晚', TUE), '周五提案是12月18日（周五）');
  // 兼容旧入口：fixRelativeWeekdays 仍可用（含相对日+星期）
  assert.equal(fixRelativeWeekdays('明天周二', TUE), '明天周三');
});

test('流式兜底：分片拼接后整段一致（含跨片「周X…今晚」），不会二次破坏正确文本', () => {
  const raw = '今天没有当天到期的事。明天 12月16日是满的一天。周三拳击是今晚，所以这点要注意。另外 18 号提案在后面。';
  const a = guardTemporalLogic(raw.slice(0, 23), TUE) + guardTemporalLogic(raw.slice(23), TUE);
  assert.equal(a, '今天没有当天到期的事。明天 12月16日是满的一天。周三拳击是明天，所以这点要注意。另外 18 号提案在后面。');
  const once = guardTemporalLogic(a, TUE);
  assert.equal(once, a, '幂等：再次过兜底不改变已正确文本');
});
