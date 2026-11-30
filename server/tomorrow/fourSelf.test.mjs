// fourSelf.test.mjs —— B3 #40 四我卡位（gateway 禁用 + 规则基线 + 红线4）测试。
// 覆盖：minObs 门槛（<5 null / ≥5 候选 low）、三种模式映射、无主导模式 null、
//       自述优先（self-stated）、llmImplemented:false、非法输入、不 mutate。
// 追加（2026-11-30 接真模型）：fourSelfPrompt 输出要求 / validSelves 白名单 / 模型路径空输入 / selfProfile 规则基线。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fourSelfOf, FOUR_SELF_MODEL, FOUR_SELF_VALUES, FOUR_SELF_MODEL_VALUES, validSelves, fourSelfWithModel, selfProfile } from './fourSelf.js';
import { fourSelfPrompt } from '../../lib/prompts.js';

const obs = (n, signals) => Array.from({ length: n }, (_, i) => ({ date: '2026-11-2' + i + 'T10:00:00.000Z', signals }));

test('FOUR_SELF_VALUES 四值与 model 默认禁用', () => {
  assert.deepEqual(FOUR_SELF_VALUES, ['自我', '真我', '超我', '无我']);
  assert.deepEqual(FOUR_SELF_MODEL, { llmImplemented: false });
});

test('样本不足（<minObs）→ fourSelf=null（红线4），note 规则标注', () => {
  const r = fourSelfOf({ observations: obs(4, { tone: null, abstraction: 'abstract' }) });
  assert.equal(r.fourSelf, null);
  assert.equal(r.sampleCount, 4);
  assert.equal(r.minObs, 5);
  assert.equal(r.llmImplemented, false);
  assert.ok(r.rule.includes('样本不足为 null 不猜测'));
});

test('≥minObs 且抽象占比≥60% → 超我（confidence=low，basis 弱先验）', () => {
  const r = fourSelfOf({ observations: [...obs(3, { tone: null, abstraction: 'abstract' }), ...obs(2, { tone: null, abstraction: 'concrete' })] });
  assert.deepEqual(r.fourSelf, { value: '超我', confidence: 'low', basis: '弱先验：表达高度抽象（概念/规范倾向）' });
});

test('≥minObs 且情绪强占比≥60% → 真我', () => {
  const r = fourSelfOf({ observations: [...obs(3, { tone: 'strong', abstraction: null }), ...obs(2, { tone: null, abstraction: 'concrete' })] });
  assert.equal(r.fourSelf.value, '真我');
  assert.equal(r.fourSelf.confidence, 'low');
});

test('≥minObs 且具体占比≥60% → 自我', () => {
  const r = fourSelfOf({ observations: [...obs(3, { tone: null, abstraction: 'concrete' }), ...obs(2, { tone: null, abstraction: 'abstract' })] });
  assert.equal(r.fourSelf.value, '自我');
});

test('≥minObs 但无主导模式 → null（不硬凑）', () => {
  const r = fourSelfOf({ observations: [...obs(2, { tone: null, abstraction: 'abstract' }), ...obs(3, { tone: null, abstraction: 'mixed' })] });
  assert.equal(r.fourSelf, null);
});

test('自述优先：selfStatedFourSelf 直接返回 self-stated，不看样本量', () => {
  const r = fourSelfOf({ observations: [], selfStatedFourSelf: '真我' });
  assert.deepEqual(r.fourSelf, { value: '真我', confidence: 'self-stated', basis: '用户自述（L1）' });
});

test('非法输入安全 + 不 mutate', () => {
  assert.equal(fourSelfOf({}).fourSelf, null);
  assert.equal(fourSelfOf({ observations: [null, {}, { signals: 'bad' }] }).sampleCount, 0);
  const input = { observations: obs(5, { tone: null, abstraction: 'abstract' }) };
  const frozen = JSON.stringify(input);
  fourSelfOf(input);
  assert.equal(JSON.stringify(input), frozen);
});

// —— 追加：fourSelf 接真模型（gateway 第 2 个 · 2026-11-30）——

test('fourSelfPrompt 输出要求：四我白名单 + scenes/evidence + 空兜底不编', () => {
  const p = fourSelfPrompt();
  assert.ok(p.includes('"selves"'), '含 selves 键');
  assert.ok(p.includes('"scenes"'), '含 scenes 键');
  assert.ok(p.includes('"evidence"'), '含 evidence 键');
  assert.ok(p.includes('{"selves":[]}'), '无依据空兜底');
  for (const v of FOUR_SELF_MODEL_VALUES) assert.ok(p.includes(v), '含白名单名 ' + v);
  assert.ok(p.includes('只输出 JSON'), '限定只输出 JSON');
});

test('validSelves 白名单校验：非法名过滤 + 字段清洗 + 去重 + 非数组安全', () => {
  assert.deepEqual(validSelves(null), []);
  assert.deepEqual(validSelves('x'), []);
  assert.deepEqual(
    validSelves([
      { name: '本体我', scenes: ['独处反思', '  ', '写作'], evidence: ['“我还是想做产品”'] },
      { name: '真我', scenes: ['x'], evidence: [] },          // 旧四我名 → 过滤
      { name: '社会我', scenes: 'not-array', evidence: ['每周给团队开会'] },
      { name: '本体我', scenes: ['重复出现'], evidence: ['again'] }, // 重复 → 去重
      'bad',
      null,
    ]),
    [
      { name: '本体我', scenes: ['独处反思', '写作'], evidence: ['“我还是想做产品”'] },
      { name: '社会我', scenes: [], evidence: ['每周给团队开会'] },
    ],
  );
});

test('fourSelfWithModel 空输入 → ok:false empty_input（不外呼）', async () => {
  const r = await fourSelfWithModel({ memories: [], text: '   ' });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'empty_input');
});

test('selfProfile 规则基线（FOUR_SELF_MODEL!=1）→ mode:rule + 空 selves + 不猜测', async () => {
  const r = await selfProfile({ memories: [{ content: '喜欢跑步' }], text: '今天聊了跑步', env: {} });
  assert.equal(r.ok, true);
  assert.equal(r.mode, 'rule');
  assert.equal(r.llmImplemented, false);
  assert.deepEqual(r.selves, []);
  assert.ok(r.rule.includes('样本不足为 null 不猜测'));
});
