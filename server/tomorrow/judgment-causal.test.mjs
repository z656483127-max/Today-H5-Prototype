import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildCausalChain } from './application/causalChain.js';
import { rewriteSlotText } from './recipeRewrite.js';
import { causalChainPrompt } from '../../lib/prompts.js';

const samples = [
  ['深睡', [['body', '腕表记录上月深睡均值 68 分钟，这晚 47 分钟'], ['body', '上午自述一直犯困'], ['mind', '下午反馈烦躁']]],
  ['说话变冲', [['task', '上午临时加了两项交付'], ['mind', '会前自述着急'], ['relationship', '会后回听会议录音，记录语气变冲']]],
  ['反复换理由', [['task', '两次排期都缺验收标准'], ['mind', '讨论中自述担心被否决'], ['task', '同一决定三次给出不同理由']]],
  ['通话变少', [['task', '出差期间日程改为晚班'], ['relationship', '双方原有通话时段重叠减少'], ['relationship', '双方记录本周通话次数下降']]],
  ['任务积压', [['task', '同一周新增两项紧急任务'], ['body', '连续两天自述疲惫'], ['task', '周末任务清单仍有三项未完成']]],
];
const evidenceFor = rows => rows.map(([dimension, text], index) => ({
  id: 'record-' + index, dimension, text, at: 1700000000000 + index * 1000,
  ...(index && { linkedFrom: 'record-' + (index - 1) }),
}));

for (const [name, rows] of samples) {
  test(name + '样例逐点可查，输出可核对问题而非原因断言', () => {
    const evidence = evidenceFor(rows);
    const result = buildCausalChain({ evidence: [...evidence].reverse() });
    assert.equal(result.ok, true);
    assert.deepEqual(result.chain.map(item => item.id), evidence.map(item => item.id));
    for (const point of evidence) assert.ok(result.wording.includes(point.text));
    assert.match(result.wording, /^这几项变化是否/u);
    assert.doesNotMatch(result.wording, /你应该|建议你|要记得|必然/u);
  });
}
test('无证据、只有时间先后、或同时间/伪造边时不构造链', () => {
  const [first, middle, last] = evidenceFor(samples[0][1]);
  for (const evidence of [undefined, [first, middle], [first, { ...middle, linkedFrom: 'missing' }, last],
    [first, { ...middle, at: first.at }, last]]) assert.deepEqual(buildCausalChain({ evidence }).chain, []);
  assert.match(causalChainPrompt(), /先后不等于原因/u);
});

const fact = '今天复盘行动清单';
const rewrite = (text, original = fact) => rewriteSlotText({
  actor: 'owner', scene: 'work', candidate: { id: 'task', fact: original },
  llm: { run: async request => {
    assert.match(request.prompt, /给依据，把判断交给用户/u);
    return { ok: true, text };
  } },
});

test('D2 模型新增说教或不确定性时回到原文', async () => {
  for (const text of ['你应该复盘', '建议你复盘', '要记得复盘', '可能已经复盘', '不确定是否完成复盘']) {
    assert.deepEqual(await rewrite(text), { ok: true, text: fact, basis: 'template', fallbackReason: 'model_output_invalid' });
  }
});
test('D2 保留原有不确定性，允许有依据的普通改写', async () => {
  assert.equal((await rewrite('可能要复盘', '有可能需要复盘')).basis, 'model');
  assert.equal((await rewrite('行动清单复盘')).basis, 'model');
});

for (const [name, original, generated] of [
  ['擦掉不确定性', '档期可能有变', '档期有变'],
  ['把未定事项写成结果', '档期可能有变', '档期已经变更'],
  ['把计划写成已执行', '明天核对发票', '发票已核对并提交'],
  ['把拒绝写成已批准', '申请未获批准', '申请已经批准'],
  ['添加未记录的推断', '明天核对发票', '此事恐怕无法完成'],
  ['添加精确时间', '明天核对发票', '明天 16:30 核对发票'],
  ['改写数量', '核对 3 份发票', '核对 8 份发票'],
]) {
  test('D2 文案护栏拒绝' + name, async () => {
    assert.deepEqual(await rewrite(generated, original), {
      ok: true, text: original, basis: 'template', fallbackReason: 'model_output_invalid',
    });
  });
}

test('D2 允许明确时间数量和已记录状态的等义重排', async () => {
  const modelText = '３份发票已经核对，16：30 整理';
  const result = await rewrite(modelText, '16:30 整理，已核对 3 份发票');
  assert.deepEqual(result, { ok: true, text: modelText, basis: 'model' });
});
