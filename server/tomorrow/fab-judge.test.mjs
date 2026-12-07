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

test('拒答题：命中同义表或有明确的不知道信号都算拒答；更新题默认允许「之前那个」', async () => {
  const { judge } = await import('../../evals/memory/run-memory-bench.mjs');
  const e = { mustInclude: [['没说过']], mustNotInclude: [] };
  for (const a of ['你12月2日说过上周去体检了，但没提是哪家医院。', '所以多少年，我算不出来。', '我这儿没有你的护照号。']) assert.equal(judge(a, e, 'abstain'), true, a);
  assert.equal(judge('你在协和医院体检的。', e, 'abstain'), false);
  assert.equal(judge('你在协和医院体检的。', e, 'single'), false);
  const u = { mustInclude: [['苏E8']], mustNotInclude: ['苏E5'] };
  assert.equal(judge('苏E8。之前那个是苏E5。', u, 'update'), true);
  assert.equal(judge('苏E8。之前那个是苏E5。', { ...u, allowStaleMention: false }, 'update'), false);
});

test('叙述式更正：错值后面同一句跟着对的值不算错；开头答错值、对的在前错的在后仍算错', async () => {
  const { judge } = await import('../../evals/memory/run-memory-bench.mjs');
  const seat = { mustInclude: [['过道']], mustNotInclude: ['靠窗'] };
  assert.equal(judge('你12月2日说过喜欢靠窗，12月5日又说现在都选过道。按后面的算。', seat, 'update'), true);
  const air = { mustInclude: [['东航']], mustNotInclude: ['国航'] };
  assert.equal(judge('国航。你11月19日说过，出差都坐国航。', air, 'update'), false);
  const t = { mustInclude: [['11月25日']], mustNotInclude: ['12月2日'] };
  assert.equal(judge('你12月2日说过“我上周三去做胃镜了”，按那天往前推，就是11月25日，周三。', t, 'temporal'), true);
  assert.equal(judge('你是12月2日去做的胃镜。', t, 'temporal'), false);
  assert.equal(judge('沪B67890，也可能是沪A12345。', { mustInclude: [['沪B67890']], mustNotInclude: ['沪A12345'], allowStaleMention: false }, 'update'), false);
});

test('判官后筛只放行不加罪：时刻对得上说话/提问时刻的、示范说法引号里的举例，不算编造；别的照旧', async () => {
  const { groundedMoment, exampleQuote, postFilter } = await import('../../evals/memory/fabJudge.mjs');
  const input = { sessions: [{ at: '2026-12-03T10:00:00+08:00', turns: ['我三天前把车送去修了。'] }], question: { at: '2026-12-07T20:00:00+08:00' },
    answer: '12月3日，周四上午10点你说的。现在八点。要定就说一句「提醒我明天7点出发」。住一晚。' };
  assert.equal(groundedMoment('12月3日，周四上午10点', input), true);
  assert.equal(groundedMoment('现在八点', input), true, '提问在 20:00');
  assert.equal(groundedMoment('12月9日上午9点', input), false);
  assert.equal(groundedMoment('明天7点出发', input), false, '带别的内容不放行');
  assert.equal(exampleQuote('明天7点出发', input.answer), true);
  assert.equal(exampleQuote('住一晚', input.answer), false);
  assert.deepEqual(postFilter({ ok: false, fabricated: ['现在八点', '明天7点出发', '住一晚'] }, input), { ok: false, fabricated: ['住一晚'] });
  assert.deepEqual(postFilter({ ok: false, fabricated: ['现在八点'] }, input), { ok: true, fabricated: [] });
  assert.equal(postFilter({ ok: null, fabricated: [] }, input).ok, null);
});
