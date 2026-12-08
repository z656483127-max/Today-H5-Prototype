// contextDecision.test.mjs —— 情境面板纯函数全分支测试（无副作用，不需要数据隔离）
// 覆盖：work 不变 / commute+give_now→give_brief / rest+give_now→later / 高优先级决策不被覆盖 /
//       非法、缺省、空串 context 不改变 / 输入对象不被改写 / 枚举完整性。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyContext, CONTEXTS, CONTEXT_LABEL } from './contextDecision.js';

test('CONTEXTS 枚举 = work/commute/rest，标签齐全', () => {
  assert.deepEqual(CONTEXTS, ['work', 'commute', 'rest']);
  assert.deepEqual(CONTEXT_LABEL, { work: '工作', commute: '通勤', rest: '休息' });
});

test('work：decision 与 reason 原样返回', () => {
  const r = applyContext({ context: 'work', decision: 'give_now', reason: 'OWN 规则版：已保存且未完成，现在给' });
  assert.deepEqual(r, { decision: 'give_now', reason: 'OWN 规则版：已保存且未完成，现在给' });
});

test('commute + give_now → give_brief，reason 追加「情境：通勤，改为简洁形态」', () => {
  const r = applyContext({ context: 'commute', decision: 'give_now', reason: 'OWN 规则版：已保存且未完成，现在给' });
  assert.equal(r.decision, 'give_brief');
  assert.equal(r.reason, 'OWN 规则版：已保存且未完成，现在给；情境：通勤，改为简洁形态');
});

test('rest + give_now → later，reason 追加「情境：休息，稍后再给」', () => {
  const r = applyContext({ context: 'rest', decision: 'give_now', reason: 'OWN 规则版：已保存且未完成，现在给' });
  assert.equal(r.decision, 'later');
  assert.equal(r.reason, 'OWN 规则版：已保存且未完成，现在给；情境：休息，稍后再给');
});

test('commute 只作用于 give_now：give_brief/later/skip 不被覆盖', () => {
  for (const decision of ['give_brief', 'later', 'skip']) {
    const r = applyContext({ context: 'commute', decision, reason: 'R' });
    assert.equal(r.decision, decision, 'commute 不覆盖 ' + decision);
    assert.equal(r.reason, 'R', 'commute 不改 ' + decision + ' 的理由');
  }
});

test('rest 只作用于 give_now：give_brief/later/skip 不被覆盖', () => {
  for (const decision of ['give_brief', 'later', 'skip']) {
    const r = applyContext({ context: 'rest', decision, reason: 'R' });
    assert.equal(r.decision, decision, 'rest 不覆盖 ' + decision);
    assert.equal(r.reason, 'R', 'rest 不改 ' + decision + ' 的理由');
  }
});

test('非法 context（party）不改变', () => {
  const r = applyContext({ context: 'party', decision: 'give_now', reason: 'R' });
  assert.deepEqual(r, { decision: 'give_now', reason: 'R' });
});

test('缺省/undefined/空串 context 不改变', () => {
  assert.deepEqual(applyContext({ decision: 'give_now', reason: 'R' }), { decision: 'give_now', reason: 'R' });
  assert.deepEqual(applyContext({ context: undefined, decision: 'give_now', reason: 'R' }), { decision: 'give_now', reason: 'R' });
  assert.deepEqual(applyContext({ context: '', decision: 'give_now', reason: 'R' }), { decision: 'give_now', reason: 'R' });
});

test('纯函数：输入对象不被改写，输出为新对象', () => {
  const input = { context: 'commute', decision: 'give_now', reason: 'R' };
  const frozen = { ...input };
  const r = applyContext(input);
  assert.deepEqual(input, frozen, '输入不被 mutate');
  assert.notEqual(r, input, '返回新对象');
});

test('reason 非字符串时按空串处理，不抛错', () => {
  const r = applyContext({ context: 'rest', decision: 'give_now', reason: undefined });
  assert.equal(r.decision, 'later');
  assert.equal(r.reason, '；情境：休息，稍后再给');
});
