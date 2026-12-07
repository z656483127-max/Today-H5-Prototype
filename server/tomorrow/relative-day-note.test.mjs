// 相对日期注释（cc 2026-12-07）：R1 记忆基准里模型算错 / 不给日期的那几题，在这里按说话那天确定性算对。
import test from 'node:test';
import assert from 'node:assert/strict';
const { resolveRelativeDays, annotateRelativeDays } = await import('./relativeDayNote.js');
const bj = (iso) => Date.parse(iso + '+08:00');

test('R1 的四道时间题：下下周三 / 下周四 / 上上周五 / 上周三，按说话那天算（一周从周一起）', () => {
  assert.equal(annotateRelativeDays('我下下周三有个答辩。', bj('2026-12-05T10:00:00')), '我下下周三有个答辩。（「下下周三」= 12月16日 周三）');
  assert.deepEqual(resolveRelativeDays('我下周四要去参加家长会。', bj('2026-12-07T10:00:00')), [{ phrase: '下周四', date: '12月17日 周四' }]);
  assert.deepEqual(resolveRelativeDays('我上上周五去看了房子。', bj('2026-12-07T10:00:00')), [{ phrase: '上上周五', date: '11月27日 周五' }]);
  assert.deepEqual(resolveRelativeDays('我上周三去做胃镜了。', bj('2026-12-02T10:00:00')), [{ phrase: '上周三', date: '11月25日 周三' }]);
});

test('大后天不被当成后天；周日算一周最后一天；跨月跨年', () => {
  assert.deepEqual(resolveRelativeDays('我大后天要面试，后天先去理发', bj('2026-12-07T10:00:00')).map((x) => x.date), ['12月10日 周四', '12月9日 周三']);
  assert.deepEqual(resolveRelativeDays('下周日回老家', bj('2026-12-07T10:00:00')), [{ phrase: '下周日', date: '12月20日 周日' }]);
  assert.deepEqual(resolveRelativeDays('这周日加班', bj('2026-12-06T10:00:00')), [{ phrase: '这周日', date: '12月6日 周日' }], '周日说「这周日」= 当天');
  assert.deepEqual(resolveRelativeDays('明天去', bj('2026-12-31T22:00:00')), [{ phrase: '明天', date: '1月1日 周五' }]);
});

test('不注：今天、范围词（这周末/下周）、不带前缀的「周三」、没有相对日期的话', () => {
  for (const s of ['今天上班好累', '这周末想睡懒觉', '下周要忙了', '周三开会', '我在腾讯上班']) assert.equal(annotateRelativeDays(s, bj('2026-12-07T10:00:00')), s, s);
});

test('按北京时间算，与机器时区无关：北京 12-08 00:30 说的「明天」是 12-09', () => {
  assert.deepEqual(resolveRelativeDays('明天交报告', bj('2026-12-08T00:30:00')), [{ phrase: '明天', date: '12月9日 周三' }]);
});
