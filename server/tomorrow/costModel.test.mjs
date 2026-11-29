// costModel.test.mjs — B4 #64 成本模型纯函数测试（无副作用）。
// 覆盖：常量表结构、env 覆盖（合法生效/非法忽略告警/不污染常量）、estimateRun 汇总（字符串/对象步骤、count、byOp）、
//      非法输入 fail-closed、无「实际计费」红线字段、默认演示链。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  COST_OPS,
  COST_TABLE,
  COST_RULE,
  COST_ENV_PREFIX,
  COST_FORBIDDEN_FIELDS,
  costTable,
  estimateRun,
  defaultChainSteps,
} from './costModel.js';

test('常量表：5 档操作齐全、字段完整、无计费字段', () => {
  assert.deepEqual([...COST_OPS], ['plan', 'confirm', 'chat', 'voice-asr', 'voice-tts']);
  for (const op of COST_OPS) {
    const c = COST_TABLE[op];
    assert.equal(typeof c.label, 'string');
    assert.ok(Number.isInteger(c.tokensIn) && c.tokensIn >= 0);
    assert.ok(Number.isInteger(c.tokensOut) && c.tokensOut >= 0);
    assert.ok(Number.isInteger(c.timeMs) && c.timeMs >= 0);
    assert.equal(typeof c.note, 'string');
  }
  assert.equal(COST_TABLE['voice-asr'].tokensIn, 0);
  assert.match(COST_RULE, /预算模型·非实际计费/);
  const flat = JSON.stringify(COST_TABLE);
  for (const k of COST_FORBIDDEN_FIELDS) assert.ok(!flat.includes('"' + k + '"'), '常量表不得含计费字段 ' + k);
});

test('env 覆盖：合法值生效并标记 overridden；不修改冻结常量表', () => {
  const baseChatIn = COST_TABLE.chat.tokensIn;
  const baseChatOut = COST_TABLE.chat.tokensOut;
  const res = costTable({ TOMORROW_COST_CHAT_IN_TOKENS: '999', TOMORROW_COST_CHAT_TIME_MS: '123' });
  assert.equal(res.ok, true);
  assert.equal(res.table.chat.tokensIn, 999);
  assert.equal(res.table.chat.timeMs, 123);
  assert.ok(res.table.chat.overridden.includes('tokensIn'));
  assert.ok(res.table.chat.overridden.includes('timeMs'));
  assert.equal(res.table.chat.tokensOut, baseChatOut, '未覆盖字段保持常量');
  assert.equal(res.overrides.length, 2);
  assert.ok(res.overrides.every((o) => o.envKey.startsWith(COST_ENV_PREFIX)));
  assert.equal(COST_TABLE.chat.tokensIn, baseChatIn, '常量表冻结不被污染');
});

test('env 覆盖：非法值忽略并告警（不静默改预算）', () => {
  const res = costTable({ TOMORROW_COST_PLAN_IN_TOKENS: '-5', TOMORROW_COST_PLAN_OUT_TOKENS: '1.5', TOMORROW_COST_PLAN_TIME_MS: 'abc' });
  assert.equal(res.table.plan.tokensIn, COST_TABLE.plan.tokensIn);
  assert.equal(res.table.plan.tokensOut, COST_TABLE.plan.tokensOut);
  assert.equal(res.table.plan.timeMs, COST_TABLE.plan.timeMs);
  assert.equal(res.warnings.length, 3);
  assert.ok(res.warnings.every((w) => /忽略/.test(w.reason)));
  assert.equal(res.overrides.length, 0);
});

test('estimateRun：字符串步骤汇总（totals/byOp/明细）', () => {
  const r = estimateRun({ steps: ['plan', 'chat'] });
  assert.equal(r.ok, true);
  assert.equal(r.mode, 'budget');
  assert.match(r.rule, /预算模型·非实际计费/);
  assert.equal(r.totals.tokensIn, COST_TABLE.plan.tokensIn + COST_TABLE.chat.tokensIn);
  assert.equal(r.totals.tokensOut, COST_TABLE.plan.tokensOut + COST_TABLE.chat.tokensOut);
  assert.equal(r.totals.tokens, r.totals.tokensIn + r.totals.tokensOut);
  assert.equal(r.totals.timeMs, COST_TABLE.plan.timeMs + COST_TABLE.chat.timeMs);
  assert.equal(r.totals.steps, 2);
  assert.deepEqual(Object.keys(r.byOp).sort(), ['chat', 'plan']);
  assert.equal(r.byOp.plan.count, 1);
  assert.equal(r.steps.length, 2);
  assert.equal(JSON.stringify(r).includes('"usd"'), false);
});

test('estimateRun：对象步骤 + count 放大；byOp 合并同 op', () => {
  const r = estimateRun({ steps: [{ op: 'confirm', count: 2 }, { op: 'plan' }] });
  assert.equal(r.ok, true);
  assert.equal(r.totals.tokensIn, COST_TABLE.confirm.tokensIn * 2 + COST_TABLE.plan.tokensIn);
  assert.equal(r.totals.timeMs, COST_TABLE.confirm.timeMs * 2 + COST_TABLE.plan.timeMs);
  assert.equal(r.byOp.confirm.count, 2);
  assert.equal(r.steps.find((s) => s.op === 'confirm').count, 2);
});

test('estimateRun：空步骤 → 全 0；默认演示链非空', () => {
  const empty = estimateRun({ steps: [] });
  assert.equal(empty.ok, true);
  assert.deepEqual(empty.totals, { tokensIn: 0, tokensOut: 0, tokens: 0, timeMs: 0, steps: 0 });
  const chain = defaultChainSteps();
  assert.deepEqual(chain, ['plan', 'confirm', 'chat']);
  const def = estimateRun({ steps: chain });
  assert.ok(def.totals.tokens > 0 && def.totals.timeMs > 0);
});

test('estimateRun：env 覆盖影响估算结果', () => {
  const r = estimateRun({ steps: ['chat'], env: { TOMORROW_COST_CHAT_IN_TOKENS: '1', TOMORROW_COST_CHAT_OUT_TOKENS: '2', TOMORROW_COST_CHAT_TIME_MS: '3' } });
  assert.equal(r.totals.tokensIn, 1);
  assert.equal(r.totals.tokensOut, 2);
  assert.equal(r.totals.timeMs, 3);
  assert.equal(r.overrides.length, 3);
});

test('estimateRun：非法输入 fail-closed（code=cost.invalid_input）', () => {
  const bad = [
    null, [], 'x',
    { steps: 'plan' },
    { steps: [null] },
    { steps: [123] },
    { steps: ['bogus'] },
    { steps: [{ op: 'bogus' }] },
    { steps: [{ op: 'plan', count: 0 }] },
    { steps: [{ op: 'plan', count: -1 }] },
    { steps: [{ op: 'plan', count: 1.5 }] },
    { steps: [{}] },
  ];
  for (const input of bad) {
    const r = estimateRun(input);
    assert.equal(r.ok, false, JSON.stringify(input));
    assert.equal(r.error.code, 'cost.invalid_input');
  }
});

test('红线：输出不含实际计费/账单字段', () => {
  const r = estimateRun({ steps: ['plan', 'voice-asr'] });
  for (const k of COST_FORBIDDEN_FIELDS) assert.equal(Object.prototype.hasOwnProperty.call(r, k), false, '顶层不得有 ' + k);
  const flat = JSON.stringify(r);
  for (const k of COST_FORBIDDEN_FIELDS) assert.ok(!flat.includes('"' + k + '"'), '输出不得含字段 ' + k);
  assert.match(r.note, /预算模型·非实际计费/);
});
