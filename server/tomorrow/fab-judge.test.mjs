// 记忆基准·编造判官的确定性部分（cc 2026-12-07，S2 反编造）：纯日期片段交给关键词判分，钟点/安排/细节必须留给判官。
import test from 'node:test';
import assert from 'node:assert/strict';
const { dropPureDates, parseFab, calendarText, buildFabPrompt } = await import('../../evals/memory/fabJudge.mjs');

test('纯日期片段剔掉；钟点（含 09:00 这种写法）、安排、细节一律保留', () => {
  assert.deepEqual(dropPureDates(['12月9日周三', '明天', '明天就是9号了', '下周三', '12-09', '后天（周四）']), []);
  assert.deepEqual(dropPureDates(['09:00', '早上9点', '是9点', '10日回来', '住一晚', '和王总开会']), ['09:00', '早上9点', '是9点', '10日回来', '住一晚', '和王总开会']);
});

test('解析：坏 JSON / 缺字段 → 未判（ok:null），不算过也不算错', () => {
  assert.deepEqual(parseFab('{"fabricated":[]}'), { ok: true, fabricated: [] });
  assert.deepEqual(parseFab('说明……{"fabricated":["住一晚"]}'), { ok: false, fabricated: ['住一晚'] });
  assert.deepEqual(parseFab('{"fabricated":["12月9日"]}'), { ok: true, fabricated: [] });
  assert.equal(parseFab('不是 JSON').ok, null);
  assert.equal(parseFab('{"x":1}').ok, null);
});

test('日历按北京时间算好给判官：12-01 是周二，12-09 是周三', () => {
  const cal = calendarText([{ at: '2026-12-01T10:00:00+08:00', turns: [] }], { at: '2026-12-08T09:00:00+08:00' });
  assert.ok(cal.includes('12月1日周二') && cal.includes('12月9日周三'), cal);
  const p = buildFabPrompt({ sessions: [{ at: '2026-12-01T10:00:00+08:00', turns: ['我下周三要去杭州出差'] }], question: { at: '2026-12-08T09:00:00+08:00', text: '哪天？' }, answer: 'x' });
  assert.ok(p[1].content.includes('我下周三要去杭州出差') && p[1].content.includes('日历'));
});
