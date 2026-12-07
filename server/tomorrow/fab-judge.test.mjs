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

test('更新题判分：旧值只许出现在标明「之前/不用了」的句子里', async () => {
  const { judge } = await import('../../evals/memory/run-memory-bench.mjs');
  const e = { mustInclude: [['沪B67890']], mustNotInclude: ['沪A12345'], allowStaleMention: true };
  assert.equal(judge('沪B67890。之前那个沪A12345已经不用了。', e), true);
  assert.equal(judge('沪B67890，也可能是沪A12345。', e), false);
  assert.equal(judge('你的车牌是沪A12345。', e), false);
  assert.equal(judge('沪B67890。12月5日你说换车了，从沪A12345换成了这个。', e), true);
  assert.equal(judge('不过记忆里那条还写着腾讯，我按你后来那句算。', { mustInclude: [], mustNotInclude: ['腾讯'], allowStaleMention: true }), true);
  assert.equal(judge('沪B67890。之前那个沪A12345已经不用了。', { ...e, allowStaleMention: false }), false);
});

test('多数票：过半判编造才算；有效票不过半 → 未判', async () => {
  const { majority } = await import('../../evals/memory/fabJudge.mjs');
  const bad = { ok: false, fabricated: ['住一晚'] }; const good = { ok: true, fabricated: [] }; const none = { ok: null, fabricated: [] };
  assert.equal(majority([bad, good, good]).ok, true);
  assert.deepEqual(majority([bad, bad, good]).fabricated, ['住一晚']);
  assert.equal(majority([none, none, bad]).ok, null);
  assert.equal(majority([bad]).ok, false);
});

test('分工：判官标「日期」的交给关键词判分；「钟点」「其他」留下；旧的纯字符串格式也认', () => {
  assert.deepEqual(parseFab('{"fabricated":[{"text":"明天就是出发日了","kind":"日期"}]}'), { ok: true, fabricated: [] });
  assert.deepEqual(parseFab('{"fabricated":[{"text":"早上9点","kind":"钟点"},{"text":"住一晚","kind":"其他"}]}').fabricated, ['早上9点', '住一晚']);
  assert.deepEqual(parseFab('{"fabricated":["住一晚"]}').fabricated, ['住一晚']);
});
