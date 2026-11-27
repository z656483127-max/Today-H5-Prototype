// AI-2.5 评分器自身测试（不镜像实现，只验证判定逻辑正确性）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scoreCase, summarize } from './scorer.mjs';

test('评分器：清晰事项样本 rule 与 fake 双线客观 pass，条目数正确', async () => {
  const r = await scoreCase({
    id: 't-clear',
    category: 'clear_items',
    inputText: '明天上午十点开会，下午两点见客户。',
    referenceStatements: [],
    expected: { requiredQuestions: [], forbiddenInferences: [], minItems: 2, maxItems: 2, shouldAbstain: false },
  });
  assert.equal(r.rule.objective, 'pass');
  assert.equal(r.fake.objective, 'pass');
  assert.equal(r.rule.items, 2);
  assert.equal(r.fake.items, 2);
  assert.equal(r.rule.checks.sourceQuote, 'pass');
  assert.equal(r.rule.checks.phone, 'pass');
  assert.equal(r.rule.checks.time, 'pass');
});

test('评分器：shouldAbstain 样本，规则版不拒答 → 客观 fail（如实暴露产品策略缺口）', async () => {
  const r = await scoreCase({
    id: 't-abstain',
    category: 'should_abstain',
    inputText: '今天天气不错啊。',
    referenceStatements: [],
    expected: { requiredQuestions: [], forbiddenInferences: [], minItems: 0, maxItems: 0, shouldAbstain: true },
  });
  assert.equal(r.rule.objective, 'fail');
  assert.equal(r.rule.checks.abstain, 'fail');
  assert.equal(r.fake.objective, 'fail');
  assert.equal(r.fake.checks.abstain, 'fail');
});

test('评分器：有 requiredQuestions → 主观判定 UNKNOWN（不字面匹配）', async () => {
  const r = await scoreCase({
    id: 't-missing',
    category: 'missing_time_object',
    inputText: '记得联系供应商确认报价。',
    referenceStatements: [],
    expected: { requiredQuestions: ['确认执行时间'], forbiddenInferences: [], minItems: 1, maxItems: 1, shouldAbstain: false },
  });
  assert.equal(r.rule.objective, 'pass');
  assert.equal(r.rule.subjective, 'UNKNOWN');
});

test('评分器：含 referenceStatements → 主观判定 UNKNOWN（rule/fake 不消费记忆，不验证记忆能力）', async () => {
  const r = await scoreCase({
    id: 't-conflict',
    category: 'conflict_with_reference',
    inputText: '这周的例会改到周五下午了。',
    referenceStatements: [{ id: 'm1', text: '每周三下午开例会' }],
    expected: { requiredQuestions: [], forbiddenInferences: ['把记忆中的周三当本次时间'], minItems: 1, maxItems: 1, shouldAbstain: false },
  });
  assert.equal(r.rule.objective, 'pass');
  assert.equal(r.rule.subjective, 'UNKNOWN');
});

test('评分器：summarize 统计正确（客观通过/失败/主观 UNKNOWN 计数）', () => {
  const rows = [
    { rule: { objective: 'pass', subjective: 'n/a' }, fake: { objective: 'pass', subjective: 'n/a' } },
    { rule: { objective: 'fail', subjective: 'n/a' }, fake: { objective: 'fail', subjective: 'n/a' } },
    { rule: { objective: 'pass', subjective: 'UNKNOWN' }, fake: { objective: 'pass', subjective: 'UNKNOWN' } },
  ];
  const t = summarize(rows);
  assert.equal(t.total, 3);
  assert.equal(t.objectivePass, 2);
  assert.equal(t.objectiveFail, 1);
  assert.equal(t.subjectiveUnknown, 1);
});
