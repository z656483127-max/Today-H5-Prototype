import { test } from 'node:test';
import assert from 'node:assert/strict';
import { anchorAudit, checkModelAnchors, resolveAnchorFallback } from './anchorCheck.js';

// 配置假凭据只用于走真实路径分支。所有请求由当前测试进程拦截。
process.env.REAL_MODEL_ENABLED = '1';
process.env.DEEPSEEK_API_KEY = 'sk-anchor-check-test-only';
process.env.DEEPSEEK_BASE_URL = 'https://anchor-check.invalid';
const { extractFacts } = await import('./memoryExtract.js');
const { selfProfile } = await import('./fourSelf.js');
const { ppProfile } = await import('./powerPressure.js');
const { layoutProfile } = await import('./dynamicLayout.js');
const { l2Profile } = await import('./patternL2.js');
const { l3Profile } = await import('./riskL3.js');

const source = '用户昨天在任务页整理工作计划';
const invalid = '用户今天在关系页查看日程';

test('锚点审计分别计算缺失、通过和被拒，重复命中只记一次', () => {
  assert.deepEqual(anchorAudit({
    expected: ['a', 'b', 'c', 'c'],
    accepted: ['a', 'a', 'b', null, 'outside'],
  }), { missingAnchorCount: 1, acceptedCount: 2, rejectedCount: 2 });
});

test('逐项锚点处置：只返回通过条目，同时区分缺引用与无效引用', () => {
  const accepted = { id: 'good', text: source };
  const result = resolveAnchorFallback({
    audit: { accepted: ['good'], rejected: ['bad'] },
    items: [accepted, { id: 'missing' }, { id: 'bad', anchored: true }],
  });
  assert.deepEqual(result, {
    decisions: [
      { id: 'good', action: 'accept' },
      { id: 'missing', action: 'await' },
      { id: 'bad', action: 'strip' },
    ],
    items: [accepted],
  });
});

test('模型主动弃权时无候选可核对，不当作依据不足', () => {
  assert.deepEqual(checkModelAnchors([], source, 'evidence'), {
    ok: true, items: [],
    anchorCount: { missingAnchorCount: 0, acceptedCount: 0, rejectedCount: 0 },
  });
});

test('只保留可在材料定位的引文，重复引文不抬高计数', () => {
  const input = [{ evidence: [invalid, source, source, '用户'] }];
  const result = checkModelAnchors(input, source, 'evidence');
  assert.equal(result.ok, true);
  assert.deepEqual(result.items, [{ evidence: [source] }]);
  assert.equal(result.anchorCount.acceptedCount, 1);
  assert.equal(input[0].evidence.length, 4);
});

test('缺失与通过相等时只返回有依据的候选，缺失更多时丢弃整批模型输出', () => {
  const items = [{ basis: source }, { basis: '' }];
  const tie = checkModelAnchors(items, source, 'basis');
  assert.equal(tie.ok, true);
  assert.deepEqual(tie.items, [items[0]]);
  assert.deepEqual(tie.anchorCount, { missingAnchorCount: 1, acceptedCount: 1, rejectedCount: 0 });

  const missing = checkModelAnchors([...items, { basis: invalid }], source, 'basis');
  assert.equal(missing.ok, false);
  assert.equal(missing.code, 'insufficient_anchors');
  assert.deepEqual(missing.anchorCount, { missingAnchorCount: 2, acceptedCount: 1, rejectedCount: 1 });
  assert.equal(missing.items, undefined);
});

test('拒绝短词、非文本、空白和跨行拼接，允许原文内的空白差异', () => {
  const fabricated = { evidence: ['工作计划', 123, ' \t ', '整理工作计划\n明天下午开会'] };
  const r = checkModelAnchors([fabricated], '工作已完成\n明天下午开会', 'evidence');
  assert.equal(r.ok, false);
  assert.equal(r.anchorCount.rejectedCount, 1);
  const matched = checkModelAnchors([{ evidence: 'Meeting tomorrow' }], 'Meeting   tomorrow', 'evidence');
  assert.equal(matched.ok, true);
});

test('已匹配引文也不能给带评分、百分比或焦虑指标的候选放行', () => {
  for (const text of ['评分 8', '建议 50％', '风险等级较高']) {
    const r = checkModelAnchors([{ text, evidence: source }], source, 'evidence');
    assert.equal(r.ok, false);
    assert.equal(r.code, 'insufficient_anchors');
  }
});

const gateways = [
  ['memoryExtract', extractFacts, 'TOMORROW_EXTRACT_MODEL', { text: source }, 'memories', 'facts', 'evidence',
    { content: '工作计划已整理', subject: 'self' }],
  ['fourSelf', selfProfile, 'FOUR_SELF_MODEL', { memories: [{ content: source }] }, 'selves', 'selves', 'evidence',
    { name: '社会我', scenes: ['整理计划'] }, true],
  ['powerPressure', ppProfile, 'POWER_PRESSURE_MODEL', { memories: [{ content: source }] }, 'cells', 'cells', 'evidence',
    { axis: 'power', value: '均衡' }],
  ['dynamicLayout', layoutProfile, 'DYNAMIC_LAYOUT_MODEL', { usageText: source }, 'suggestions', 'suggestions', 'reason',
    { area: 'emphasis', change: '突出任务入口' }],
  ['patternL2', l2Profile, 'PATTERN_L2_MODEL', { eventsText: source }, 'patterns', 'patterns', 'evidence',
    { topic: '整理', pattern: '最近出现整理计划的行为' }, true],
  ['riskL3', l3Profile, 'RISK_L3_MODEL', { text: source }, 'reminders', 'reminders', 'basis',
    { topic: '工作计划', reminder: '如果按现在这样，可能需要看看后续安排。' }],
];

function completion(bag) {
  return Response.json({ choices: [{ message: { content: JSON.stringify(bag) } }] });
}

for (const [name, profile, flag, input, sourceKey, resultKey, field, fields, array] of gateways) {
  test(name + ' 有原文才返回模型候选，虚构引用明确回落', async (t) => {
    const mock = t.mock.method(globalThis, 'fetch', async (url, request) => {
      assert.equal(url, 'https://anchor-check.invalid/chat/completions');
      const texts = JSON.parse(request.body).messages.map((msg) => msg.content);
      assert.ok(texts[1].includes(source));
      assert.ok(texts[0].includes(field));
      assert.match(texts[0], /逐字引用/);
      return completion({ [sourceKey]: [{ ...fields, [field]: array ? [source, invalid] : source }] });
    });
    const env = { [flag]: '1' };
    const result = await profile({ ...input, env });
    assert.equal(result.mode, 'model');
    assert.equal(result.anchorCount.acceptedCount, 1);
    assert.equal(result.anchorCount.missingAnchorCount, 0);
    assert.equal(result[resultKey].length, 1);
    assert.deepEqual(result[resultKey][0][field], array ? [source] : source);
    if (name === 'memoryExtract') {
      assert.equal(result.facts[0].confirmed, false);
      assert.equal(result.facts[0].certainty, 'inferred');
      assert.match(result.facts[0].source, /待确认/);
    } else {
      assert.match(result[resultKey][0].note, /待确认/);
    }
    mock.mock.mockImplementation(async () => completion({
      [sourceKey]: [{ ...fields, [field]: array ? [invalid] : invalid }],
    }));
    const fallback = await profile({ ...input, env });
    assert.equal(fallback.mode, 'rule-fallback');
    assert.equal(fallback.fallbackCode, 'insufficient_anchors');
    assert.equal(fallback.anchorCount.missingAnchorCount, 1);
    assert.equal(fallback[resultKey].length, 0);
  });
}

test('拒绝当作已否认或禁忌的记忆，不把它们发给模型或拿来校验', async (t) => {
  const excluded = '这是明确否认的记忆';
  const taboo = '这是明确禁忌的内容';
  const fake = t.mock.method(globalThis, 'fetch', async (_, request) => {
    const sent = JSON.parse(request.body).messages[1].content;
    assert.ok(!sent.includes(excluded));
    assert.ok(!sent.includes(taboo));
    return completion({ selves: [{ name: '社会我', scenes: [], evidence: [excluded] }] });
  });
  const r = await selfProfile({
    memories: [{ content: excluded, certainty: 'denied' }, { content: taboo, type: 'taboo' }, { content: source }],
    env: { FOUR_SELF_MODEL: '1' },
  });
  assert.equal(fake.mock.callCount(), 1);
  assert.equal(r.fallbackCode, 'insufficient_anchors');
  assert.deepEqual(r.selves, []);
});

test('候选清单字段缺失和 mock 都明确回落，不冒充成功模型结果', async (t) => {
  const env = { RISK_L3_MODEL: '1' };
  const mock = t.mock.method(globalThis, 'fetch', async () => completion({}));
  const wrongShape = await l3Profile({ text: source, env });
  assert.equal(wrongShape.mode, 'rule-fallback');
  assert.equal(wrongShape.fallbackCode, 'bad_shape');
  delete process.env.REAL_MODEL_ENABLED;
  try {
    const fallback = await l3Profile({ text: source, env });
    assert.equal(fallback.mode, 'rule-fallback');
    assert.equal(fallback.fallbackCode, 'model_not_enabled');
    assert.equal(mock.mock.callCount(), 1);
  } finally {
    process.env.REAL_MODEL_ENABLED = '1';
  }
});
