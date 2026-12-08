// 规则整理器主入口（cc 2026-12-06）：生产默认 TOMORROW_PLANNER_MODE=rule，输入框判成 plan 的句子都在这里拆事项名/时间原词。
import test from 'node:test';
import assert from 'node:assert/strict';
const { generateChecklist } = await import('./rules.js');
const { RULE_ENTRY, RULE_ENTRY_HOLDOUT } = await import('../../evals/planner/rule-entry.mjs');

const pairs = (t) => { const r = generateChecklist(t); return r.ok ? r.draft.items.map((i) => [i.what, i.when]) : 'ABSTAIN'; };

for (const [name, set] of [['主入口集', RULE_ENTRY], ['留出集', RULE_ENTRY_HOLDOUT]]) {
  test('规则整理器 ' + name + '：事项名不带时间/指令/主语，时间原词完整（重复/截止/日期/含糊）', () => {
    const wrong = set.filter(([t, exp]) => JSON.stringify(pairs(t)) !== JSON.stringify(exp)).map(([t, exp]) => t + ' 实际 ' + JSON.stringify(pairs(t)) + ' 期望 ' + JSON.stringify(exp));
    assert.deepEqual(wrong, []);
  });
}

test('裸的「一/天/日」不再被当成日子（整理一下 / 每天 / 工作日）', () => {
  for (const t of ['整理一下书架', '每天喝水', '工作日写日报', '帮我想一想']) {
    const r = generateChecklist(t);
    if (r.ok) for (const i of r.draft.items) assert.ok(!['一', '天', '日'].includes(i.when), t + ' when=' + i.when);
  }
});

test('「前台/前面」不是截止词；没说时间的事项照旧标待确认、不编造', () => {
  assert.deepEqual(pairs('明天前台取个快递'), [['前台取个快递', '明天']]);
  const r = generateChecklist('帮我买牛奶');
  assert.equal(r.draft.items[0].when, null);
  assert.equal(r.draft.items[0].confirmNeeded, true);
});
