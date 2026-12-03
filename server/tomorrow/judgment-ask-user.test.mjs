// 提问结构 / 选项规范化 / 自由文本 / 答复判定 / 六缺件衔接 / 非法输入显式失败。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { askUserToolSchema, buildAskUser, buildGapAsks, isAskUserPending } from './application/askUser.js';
import { screenGaps } from './application/gapDetect.js';

function assertInvalid(result, label) {
  assert.equal(result.ok, false, String(label));
  assert.equal(result.code, 'invalid_input', String(label));
  assert.equal(typeof result.error, 'string', String(label));
  assert.ok(result.error.length > 0, String(label));
}

test('提问结构：文案去空格，默认允许自由文本', () => {
  assert.deepEqual(buildAskUser({ question: '  什么样才算合格？  ' }), {
    ok: true,
    ask: { question: '什么样才算合格？', options: [], allowFreeText: true },
  });
  const closed = buildAskUser({ question: '谁负责推进？', options: ['我负责', '别人负责'], allowFreeText: false });
  assert.equal(closed.ok, true);
  assert.equal(closed.ask.allowFreeText, false);
  assert.equal(closed.ask.options.length, 2);
});

test('选项规范化：字符串与 {id,label} 对象都转成稳定结构，label/description 去空白', () => {
  const result = buildAskUser({
    question: '谁负责推进？',
    options: [{ id: ' self ', label: ' 我负责 ', description: ' 我自己验收 ' }, '别人负责'],
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.ask.options, [
    { id: 'self', label: '我负责', description: '我自己验收' },
    { id: '别人负责', label: '别人负责' },
  ]);
  const six = Array.from({ length: 6 }, (_, index) => ({ id: 'o' + index, label: '选项' + index }));
  assert.equal(buildAskUser({ question: '选一个', options: six }).ok, true);
  assert.equal(buildAskUser({ question: '选一个', options: six }).ask.options.length, 6);
});

test('非法输入显式失败：问题/选项/自由文本开关/长度', () => {
  assertInvalid(buildAskUser(), '缺参');
  assertInvalid(buildAskUser(null), 'null');
  assertInvalid(buildAskUser('把客厅装一下'), '非对象');
  assertInvalid(buildAskUser({ question: '   ' }), '空问题');
  assertInvalid(buildAskUser({ question: 42 }), '非字符串问题');
  assertInvalid(buildAskUser({ question: 'x'.repeat(301) }), '超长问题');
  assertInvalid(buildAskUser({ question: '选一个', options: '我负责' }), '选项非数组');
  assertInvalid(buildAskUser({ question: '选一个', options: ['只有一项'] }), '只有一项');
  assertInvalid(buildAskUser({ question: '选一个', options: Array.from({ length: 7 }, (_, i) => '选项' + i) }), '超过 6 项');
  assertInvalid(buildAskUser({ question: '选一个', options: ['重复', '重复'] }), '字符串 id 重复');
  assertInvalid(buildAskUser({ question: '选一个', options: [{ id: 'a' }] }), '缺 label');
  assertInvalid(buildAskUser({ question: '选一个', options: [{ id: 'a', label: 'A' }, { id: 'a', label: 'B' }] }), '对象 id 重复');
  assertInvalid(buildAskUser({ question: '选一个', options: ['A', 'B'], allowFreeText: 'yes' }), '开关非布尔');
  assertInvalid(buildAskUser({ question: '选一个', options: [], allowFreeText: false }), '无选项且不允许自由文本');
});

test('答复判定：占位与语气词仍待回答，实质内容算已回答', () => {
  for (const answer of ['', '   ', '待定', '不知道', '嗯，不知道', '随便', '都行', '你看着办', '看情况吧', '？？？', '好', '收到', '好的吧']) {
    assert.equal(isAskUserPending(answer), true, JSON.stringify(answer));
  }
  for (const answer of ['我负责，我自己验收', '小张负责。', '不超过两千', '3', '标准是简单弄弄', '给家里人用']) {
    assert.equal(isAskUserPending(answer), false, JSON.stringify(answer));
  }
  for (const answer of [null, undefined, 42, {}, []]) {
    assert.equal(isAskUserPending(answer), true, '非文本答复视为待回答');
  }
});

test('传入 ask 时点选或复述选项算已回答，即使该选项文案本身是“还没定”', () => {
  const built = buildAskUser({
    question: '谁负责推进？',
    options: [{ id: 'owner.self', label: '我负责，我自己验收' }, { id: 'owner.undecided', label: '还没定' }],
  });
  assert.equal(built.ok, true);
  assert.equal(isAskUserPending('owner.self', built.ask), false);
  assert.equal(isAskUserPending('我负责，我自己验收', built.ask), false);
  assert.equal(isAskUserPending('还没定', built.ask), false);
  assert.equal(isAskUserPending('以后再说', built.ask), true);
});

test('与六缺件衔接：缺件追问转结构化提问，文案沿用 gapDetect 的确定性提问', () => {
  const gaps = screenGaps({ text: '把客厅装一下吧' });
  assert.equal(gaps.triggered, true);
  const wired = buildGapAsks(gaps);
  assert.equal(wired.ok, true);
  assert.deepEqual(wired.asks.map(ask => ask.question), gaps.questions.slice(0, 3));
  assert.ok(wired.asks.length >= 1 && wired.asks.length <= 3);
  for (const ask of wired.asks) {
    assert.equal(ask.allowFreeText, true);
    assert.equal(ask.required, true);
    assert.ok(['standard', 'owner', 'need', 'problem', 'context', 'subtext'].includes(ask.key), ask.key);
    assert.ok(ask.options.length >= 2 && ask.options.length <= 6, ask.key);
    for (const option of ask.options) {
      assert.equal(typeof option.id, 'string');
      assert.ok(option.id.length > 0);
      assert.equal(typeof option.label, 'string');
      assert.ok(option.label.length > 0);
    }
  }
  // 直接传 gaps 数组等价于传 screenGaps 结果，前端可按需只取一段。
  assert.deepEqual(buildGapAsks(gaps.gaps).asks.map(ask => ask.key), wired.asks.map(ask => ask.key));
});

test('临时答复槽位不重复追问，全部满足与非任务轮都不产生提问', () => {
  const provisional = screenGaps({ text: '把客厅装一下吧。标准：暂定保留地板' });
  assert.equal(provisional.gaps.find(row => row.slot === 'standard').state, 'answered');
  assert.equal(buildGapAsks(provisional).asks.some(ask => ask.key === 'standard'), false);
  const done = screenGaps({
    text: '项目推进一下。需求方：产品部门；问题：客户无法填写；现状：已有初稿；标准：可以提交；顾虑：尽量少改；执行人：小李；验收人：小周',
  });
  assert.equal(done.gaps.filter(row => row.missing).length, 0);
  assert.deepEqual(buildGapAsks(done), { ok: true, asks: [] });
  assert.deepEqual(buildGapAsks(screenGaps({ text: '你好，今天过得怎么样' })), { ok: true, asks: [] });
});

test('缺件衔接的非法输入显式失败且不抛异常', () => {
  for (const input of [null, '把客厅装一下', 42, {}, { questions: [] }, { gaps: 'x' }]) {
    const result = buildGapAsks(input);
    assert.equal(result.ok, false, JSON.stringify(input));
    assert.equal(result.code, 'invalid_input', JSON.stringify(input));
    assert.deepEqual(result.asks, []);
  }
});

test('工具 schema 与 xagent ask_user plugin.go 对齐，且每次返回新对象', () => {
  const tool = askUserToolSchema();
  assert.equal(tool.type, 'function');
  assert.equal(tool.function.name, 'ask_user');
  const questions = tool.function.parameters.properties.questions;
  assert.equal(questions.minItems, 1);
  assert.equal(questions.maxItems, 3);
  assert.equal(questions.items.properties.options.maxItems, 6);
  assert.deepEqual(questions.items.properties.type.enum, ['single', 'multiple', 'text']);
  assert.deepEqual(questions.items.required, ['key', 'title', 'type']);
  assert.deepEqual(tool.function.parameters.required, ['questions']);
  questions.maxItems = 99;
  assert.equal(askUserToolSchema().function.parameters.properties.questions.maxItems, 3);
});

test('纯判定模块不引入第三方包或业务模块，可由任意层装配', () => {
  const source = readFileSync(new URL('./application/askUser.js', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /^\s*import\s/m);
  assert.doesNotMatch(source, /\brequire\s*\(/u);
});
