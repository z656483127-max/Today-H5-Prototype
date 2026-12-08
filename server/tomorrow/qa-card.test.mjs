// qa-card.test.mjs —— 11b QA 卡 v2（QA-ANSWER-PROTOCOL-20261206）：
// 规范化（旧入参兼容/1–3 题/2–10 选项/allowOther 恒真/超限报错）、type 枚举别名兼容（single→select、multiple→multi）、
// 工具 schema 扩展（QA_CARD_V2 门控）、结构化答案校验（协议第四节表格）、可读文本拼法（与服务端 answerTextOf 一致）。
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeAskInput, legacyAsksToV2, v2ToLegacyAsks, validateAskAnswers, answerTextOf,
  QA_V2_MAX_OPTIONS, QA_V2_DEFAULT_SKIP_LABEL,
} from './contracts/askCardV2.js';
import { askUserToolSchema } from './application/askUser.js';

function assertInvalid(result, label) {
  assert.equal(result.ok, false, String(label));
  assert.equal(result.code, 'invalid_input', String(label));
  assert.equal(typeof result.error, 'string', String(label));
}

const selectAsk = () => normalizeAskInput({
  questions: [
    { title: '想几点提醒你？', type: 'select', options: [{ id: 'morning', label: '早上' }, { id: 'night', label: '晚上' }] },
    { title: '周末要不要？', type: 'multi', options: [{ id: 'sat', label: '周六' }, { id: 'sun', label: '周日' }] },
  ],
});

test('v2 规范化：1–3 题、qid 按序、allowOther 恒真、otherMaxLength 500、skipLabel/collects 默认', () => {
  const r = selectAsk();
  assert.equal(r.ok, true);
  assert.equal(r.ask.version, 2);
  assert.deepEqual(r.ask.questions.map((q) => q.qid), ['q1', 'q2']);
  assert.deepEqual(r.ask.questions[0].options, [{ id: 'morning', label: '早上' }, { id: 'night', label: '晚上' }]);
  for (const q of r.ask.questions) {
    assert.equal(q.allowOther, true);
    assert.equal(q.otherMaxLength, 500);
  }
  assert.equal(r.ask.skipLabel, QA_V2_DEFAULT_SKIP_LABEL);
  assert.equal(r.ask.collects, null);
  const withMeta = normalizeAskInput({ questions: [{ title: '几点？', type: 'time' }], skipLabel: '先跳过', collects: 'time' });
  assert.equal(withMeta.ask.skipLabel, '先跳过');
  assert.equal(withMeta.ask.collects, 'time');
  assert.equal(withMeta.ask.questions[0].type, 'time');
});

test('旧入参向后兼容：{question, options, allowFreeText} → 1 题 select/text（协议第二节）', () => {
  const withOptions = normalizeAskInput({ question: '谁负责推进？', options: ['我负责', '别人负责'], allowFreeText: false });
  assert.equal(withOptions.ok, true);
  assert.deepEqual(withOptions.ask.questions, [{
    qid: 'q1', type: 'select', title: '谁负责推进？',
    options: [{ id: '我负责', label: '我负责' }, { id: '别人负责', label: '别人负责' }],
    allowOther: true, otherMaxLength: 500,
  }]);
  const free = normalizeAskInput({ question: '补充一下？' });
  assert.equal(free.ask.questions[0].type, 'text');
  assert.deepEqual(free.ask.questions[0].options, []);
});

test('非法输入显式失败：题数/题型/选项数/id 重复/标题长度/collects', () => {
  assertInvalid(normalizeAskInput(), '缺参');
  assertInvalid(normalizeAskInput({}), '空对象');
  assertInvalid(normalizeAskInput({ questions: [] }), '零题');
  assertInvalid(normalizeAskInput({ questions: [1, 2, 3, 4].map((n) => ({ title: 't' + n, type: 'text' })) }), '超 3 题');
  assertInvalid(normalizeAskInput({ questions: [{ title: 'x'.repeat(301), type: 'text' }] }), '标题超长');
  assertInvalid(normalizeAskInput({ questions: [{ title: '选', type: 'select', options: ['a'] }] }), '选项不足 2');
  assertInvalid(normalizeAskInput({ questions: [{ title: '选', type: 'select', options: Array.from({ length: 11 }, (_, i) => 'o' + i) }] }), '选项超 10');
  assertInvalid(normalizeAskInput({ questions: [{ title: '选', type: 'select', options: ['a', 'a'] }] }), 'id 重复');
  assertInvalid(normalizeAskInput({ questions: [{ title: '写', type: 'text', options: ['a', 'b'] }] }), 'text 带选项');
  assertInvalid(normalizeAskInput({ questions: [{ title: '写', type: 'time', options: ['a', 'b'] }] }), 'time 带选项');
  assertInvalid(normalizeAskInput({ questions: [{ title: '写', type: 'weird' }] }), '未知题型');
  assertInvalid(normalizeAskInput({ questions: [{ title: '写', type: 'text' }], collects: 'nope' }), 'collects 非法');
  assertInvalid(normalizeAskInput({ questions: [{ title: '写', type: 'text' }], skipLabel: 'x'.repeat(21) }), 'skipLabel 超长');
  assertInvalid(normalizeAskInput({ question: '旧', questions: [{ title: '新', type: 'text' }] }), '新旧形状互斥');
});

test('选项放宽到 10：select 允许 10 项（Today 规格 2–10）', () => {
  const ten = normalizeAskInput({ questions: [{ title: '选一个', type: 'select', options: Array.from({ length: 10 }, (_, i) => ({ id: 'o' + i, label: '选项' + i })) }] });
  assert.equal(ten.ok, true);
  assert.equal(ten.ask.questions[0].options.length, QA_V2_MAX_OPTIONS);
});

test('legacyAsksToV2：旧选项卡数组（buildGapAsks 输出）→ v2；v2ToLegacyAsks 过渡字段照旧', () => {
  const v2 = legacyAsksToV2([{ question: '什么样才算合格？', options: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }] }, { question: '补充？' }]);
  assert.equal(v2.ok, true);
  assert.deepEqual(v2.ask.questions.map((q) => q.type), ['select', 'text']);
  const legacy = v2ToLegacyAsks(v2.ask);
  assert.deepEqual(legacy.map((a) => a.question), ['什么样才算合格？', '补充？']);
  assert.deepEqual(legacy[0].options, [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }]);
  assert.equal(legacy[1].options.length, 0);
});

test('答案校验（协议第四节表格）：归属/一条/select 0-1/multi 0-N/长度/ISO/至少一样', () => {
  const ask = selectAsk().ask;
  assert.equal(validateAskAnswers(ask, [{ qid: 'q1', optionIds: ['morning'], other: null }]).ok, true);
  assert.equal(validateAskAnswers(ask, [{ qid: 'q2', optionIds: ['sat', 'sun'], other: null }]).ok, true);
  const bad = (answers, label) => {
    const r = validateAskAnswers(ask, answers);
    assert.equal(r.ok, false, String(label));
    assert.equal(r.code, 'ask.invalid_answer', String(label));
  };
  bad([], '空答案');
  bad([{ qid: 'nope', optionIds: ['morning'], other: null }], 'qid 不属于');
  bad([{ qid: 'q1', optionIds: [], other: null }], '每题至少一样');
  bad([{ qid: 'q1', optionIds: ['morning', 'night'], other: null }], 'select 最多一个');
  bad([{ qid: 'q1', optionIds: ['ghost'], other: null }], '选项不在题内');
  bad([{ qid: 'q1', optionIds: ['morning'], other: 'x'.repeat(501) }], 'other 超 500');
  bad([{ qid: 'q1', optionIds: ['morning'] }, { qid: 'q1', optionIds: ['night'] }], '每题一条');
  bad([{ qid: 'q2', optionIds: 'sat', other: null }], 'optionIds 非数组');
  const textAsk = normalizeAskInput({ questions: [{ title: '补充？', type: 'text' }] }).ask;
  bad2(textAsk, [{ qid: 'q1', optionIds: ['x'], other: null }], 'text 带 optionIds');
  bad2(textAsk, [{ qid: 'q1', text: 'y'.repeat(501), other: null }], 'text 超 500');
  function bad2(a, answers, label) {
    const r = validateAskAnswers(a, answers);
    assert.equal(r.ok, false, String(label));
    assert.equal(r.code, 'ask.invalid_answer', String(label));
  }
  const timeAsk = normalizeAskInput({ questions: [{ title: '几点？', type: 'time' }] }).ask;
  assert.equal(validateAskAnswers(timeAsk, [{ qid: 'q1', time: '2026-12-07T08:00:00+08:00', other: null }]).ok, true);
  bad2(timeAsk, [{ qid: 'q1', time: '明天早上', other: null }], 'time 非法 ISO');
  bad2(timeAsk, [{ qid: 'q1', text: '2026-12-07T08:00', other: null }], 'time 题填 text');
});

test('answerTextOf：与服务端拼法一致（协议第六节示例"想几点提醒你？早上；其他：周末不要"）', () => {
  const ask = selectAsk().ask;
  const text = answerTextOf(ask, [
    { qid: 'q1', optionIds: ['morning'], other: '周末不要' },
    { qid: 'q2', optionIds: ['sat', 'sun'], other: null },
  ]);
  assert.equal(text, '想几点提醒你？早上；其他：周末不要；周末要不要？周六、周日');
  const free = normalizeAskInput({ questions: [{ title: '补充？', type: 'text' }] }).ask;
  assert.equal(answerTextOf(free, [{ qid: 'q1', text: '下周三前' }]), '补充？下周三前');
  const time = normalizeAskInput({ questions: [{ title: '几点？', type: 'time' }] }).ask;
  assert.equal(answerTextOf(time, [{ qid: 'q1', time: '2026-12-07T08:00' }]), '几点？2026-12-07T08:00');
});

test('type 枚举别名兼容：single→select、multiple→multi（历史旧值不拒），输出统一规范名', () => {
  const single = normalizeAskInput({ questions: [{ title: '选一个', type: 'single', options: ['a', 'b'] }] });
  assert.equal(single.ok, true);
  assert.equal(single.ask.questions[0].type, 'select');
  const multiple = normalizeAskInput({ questions: [{ title: '选多个', type: 'multiple', options: ['a', 'b'] }] });
  assert.equal(multiple.ok, true);
  assert.equal(multiple.ask.questions[0].type, 'multi');
  // 别名同样走 select/multi 的 2–10 选项约束
  assertInvalid(normalizeAskInput({ questions: [{ title: '选', type: 'single', options: ['a'] }] }), '别名 single 选项不足 2');
  assertInvalid(normalizeAskInput({ questions: [{ title: '选', type: 'multiple', options: Array.from({ length: 11 }, (_, i) => 'o' + i) }] }), '别名 multiple 选项超 10');
  // 别名规范化后答案校验照常工作
  const ask = single.ask;
  assert.equal(validateAskAnswers(ask, [{ qid: 'q1', optionIds: ['a'], other: null }]).ok, true);
  assert.equal(validateAskAnswers(ask, [{ qid: 'q1', optionIds: ['a', 'b'], other: null }]).ok, false);
  // 未收录的旧名仍拒绝
  assertInvalid(normalizeAskInput({ questions: [{ title: '选', type: 'multiple_choice', options: ['a', 'b'] }] }), 'multiple_choice 仍拒绝');
  assertInvalid(normalizeAskInput({ questions: [{ title: '选', type: 'single_choice', options: ['a', 'b'] }] }), 'single_choice 仍拒绝');
});

test('工具 schema：type 枚举按协议 select/multi（QA_CARD_V2=1 再加 time 题型 + 选项放宽 10 + title 必填）', () => {
  const legacy = askUserToolSchema();
  assert.deepEqual(legacy.function.parameters.properties.questions.items.properties.type.enum, ['select', 'multi', 'text']);
  assert.equal(legacy.function.parameters.properties.questions.items.properties.options.maxItems, 6);
  assert.deepEqual(legacy.function.parameters.properties.questions.items.required, ['key', 'title', 'type']);
  assert.equal(legacy.function.parameters.properties.skipLabel, undefined);
  const v2 = askUserToolSchema({ QA_CARD_V2: '1' });
  assert.deepEqual(v2.function.parameters.properties.questions.items.properties.type.enum, ['select', 'multi', 'text', 'time']);
  assert.equal(v2.function.parameters.properties.questions.items.properties.options.maxItems, 10);
  assert.deepEqual(v2.function.parameters.properties.questions.items.required, ['title', 'type']);
  assert.ok(v2.function.parameters.properties.skipLabel);
  assert.ok(v2.function.parameters.properties.collects);
  // 每次返回新对象（旧冻结口径不变）
  legacy.function.parameters.properties.questions.maxItems = 99;
  assert.equal(askUserToolSchema().function.parameters.properties.questions.maxItems, 3);
});
