// 分类标签生产者测试（旁路 · 2026-12-05 全家桶接入）：默认关、显式调用才跑、
// 四轴标签 + confidence + unknown 允许、mock 显式 model_not_enabled（绝不伪造标签）、失败码显式。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const LP = pathToFileURL(path.join(ROOT, 'server/tomorrow/judge/classify/labelProducer.js')).href;
const { produceLabels, labelProducerPrompt, LABEL_PRODUCER_SCHEMA, FEW_SHOT_EXAMPLES } = await import(LP);

const ON = { LABEL_PRODUCER_ENABLED: '1' };
const canned = (content) => ({ ok: true, mocked: false, content, toolCalls: [], usage: {} });

test('旁路默认关：未显式开启 → enabled:false，不调用 transport、不读文本', async () => {
  let called = 0;
  const r = await produceLabels({ text: '明天开会', env: {}, transport: async () => { called++; return canned('{}'); } });
  assert.deepEqual(r, { enabled: false });
  assert.equal(called, 0, '默认关时不触发模型');
});

test('显式调用 + 开启：四轴标签解析、confidence 透传、unknownFlags/sources 齐备，请求契约正确', async () => {
  const calls = [];
  const transport = async (args) => {
    calls.push(args);
    return canned(JSON.stringify({ labels: { domain: 'work', kind: 'task', intent: 'act', urgency: 'now' }, confidence: 0.9 }));
  };
  const r = await produceLabels({ text: '明天上午十点给王总回电话', env: ON, transport });
  assert.equal(r.enabled, true);
  assert.equal(r.ok, true);
  assert.deepEqual(r.labels, { domain: 'work', kind: 'task', intent: 'act', urgency: 'now' });
  assert.equal(r.confidence, 0.9);
  assert.deepEqual(r.unknownFlags, []);
  for (const axis of ['domain', 'kind', 'intent', 'urgency']) {
    assert.equal(r.sources[axis].source, 'llm_few_shot');
    assert.equal(r.sources[axis].basis, 'inferred_label');
  }
  const call = calls[0];
  assert.equal(call.model, 'deepseek-chat', '标签生产者走 chat 档');
  assert.equal(call.json, true);
  assert.equal(call.outputSchema, LABEL_PRODUCER_SCHEMA, '挂 outputSchema 结构化契约');
  assert.equal(call.messages[0].role, 'system');
  assert.ok(call.messages[0].content.includes('domain'), '少样本 prompt 含四轴定义');
  assert.ok(call.messages[0].content.includes('unknown'));
  assert.equal(call.messages[1].content, '明天上午十点给王总回电话');
});

test('unknown 允许：非法轴值/缺失轴 → unknown + unknownFlags；confidence 非法 → null', async () => {
  const transport = async () => canned(JSON.stringify({ labels: { domain: 'planets', kind: 'memory', intent: 'unknown', urgency: 'now' }, confidence: 'high' }));
  const r = await produceLabels({ text: '随便', env: ON, transport });
  assert.equal(r.ok, true, 'unknown 是合法结果，不失败');
  assert.equal(r.labels.domain, 'unknown', '非法枚举 → unknown');
  assert.equal(r.labels.intent, 'unknown', '模型输出 unknown 允许');
  assert.equal(r.labels.kind, 'memory');
  assert.deepEqual(r.unknownFlags.sort(), ['domain', 'intent']);
  assert.equal(r.confidence, null, '非数值置信度 → null（不编造）');
  const r2 = await produceLabels({ text: 'x', env: ON, transport: async () => canned(JSON.stringify({ labels: { domain: 'work' } })) });
  assert.equal(r2.ok, true);
  assert.equal(r2.labels.domain, 'work');
  assert.deepEqual(r2.labels.kind, 'unknown');
  assert.equal(r2.unknownFlags.includes('kind'), true);
  assert.equal(r2.confidence, null);
});

test('mock 门禁：REAL 未启用（mocked）→ 显式 model_not_enabled，绝不伪造标签', async () => {
  const r = await produceLabels({ text: '明天开会', env: ON, transport: async () => ({ ok: true, mocked: true, content: '{}', toolCalls: [], usage: {} }) });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'model_not_enabled');
  assert.ok(String(r.message).includes('mock'), 'mock 结果不作为分类标签');
  assert.equal(r.labels, undefined, '不产出伪造标签');
});

test('显式失败：非 JSON → bad_json；缺 labels → bad_shape；空文本 → empty_input；上游失败透传', async () => {
  assert.equal((await produceLabels({ text: 'x', env: ON, transport: async () => canned('oops') })).code, 'bad_json');
  assert.equal((await produceLabels({ text: 'x', env: ON, transport: async () => canned(JSON.stringify({ noLabels: 1 })) })).code, 'bad_shape');
  assert.equal((await produceLabels({ text: '   ', env: ON, transport: async () => canned('{}') })).code, 'empty_input');
  assert.equal((await produceLabels({ text: 'x', env: ON, transport: async () => ({ ok: false, code: 'upstream_500', message: 'm' }) })).code, 'upstream_500');
  assert.equal((await produceLabels({ text: 'x', env: ON, transport: async () => { throw new Error('boom'); } })).code, 'provider_error');
});

test('确定性：同输入同 transport 输出 JSON 一致；少样本 prompt 含四轴枚举与示例', async () => {
  const transport = async () => canned(JSON.stringify({ labels: { domain: 'life', kind: 'weather', intent: 'inform', urgency: 'today' }, confidence: 0.8 }));
  const a = await produceLabels({ text: '今天多云', env: ON, transport });
  const b = await produceLabels({ text: '今天多云', env: ON, transport });
  assert.equal(JSON.stringify(a), JSON.stringify(b), '同输入输出稳定');
  const prompt = labelProducerPrompt();
  for (const word of ['work', 'weather', 'inform', 'act', 'decide', 'record', 'now', 'today', 'week', 'later', 'unknown', '输入：']) {
    assert.ok(prompt.includes(word), 'prompt 应含 ' + word);
  }
  assert.ok(FEW_SHOT_EXAMPLES.length >= 3, '少样本至少 3 例');
  assert.ok(FEW_SHOT_EXAMPLES.some((e) => Object.values(e.labels).every((v) => v === 'unknown')), '少样本含无依据全 unknown 例');
});

test('schema 契约：四轴枚举含 unknown、labels 必填、confidence 允许 null', () => {
  assert.equal(LABEL_PRODUCER_SCHEMA.name, 'tomorrow_classification_labels');
  const props = LABEL_PRODUCER_SCHEMA.schema.properties.labels.properties;
  for (const axis of ['domain', 'kind', 'intent', 'urgency']) {
    assert.ok(Array.isArray(props[axis].enum), axis + ' 有枚举');
    assert.ok(props[axis].enum.includes('unknown'), axis + ' 允许 unknown');
    assert.ok(props[axis].enum.length >= 3);
  }
  assert.deepEqual(LABEL_PRODUCER_SCHEMA.schema.properties.labels.required, ['domain', 'kind', 'intent', 'urgency']);
});

test('用量回传（2026-12-09 ccmeth 成本可观测）：真实调用把 provider usage 归一成 input/output token；解析失败也回传；mock 不回传', async () => {
  const labels = { domain: 'work', kind: 'task', intent: 'act', urgency: 'now' };
  const usage = { prompt_tokens: 1500, completion_tokens: 100, total_tokens: 1600 };
  const ok = await produceLabels({ text: 'x', env: ON, transport: async () => ({ ...canned(JSON.stringify({ labels, confidence: 0.9 })), usage }) });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.usage, { inputTokens: 1500, outputTokens: 100 }, '账目口径 = prompt/completion tokens');
  assert.equal(ok.model, 'deepseek-chat', '回传模型名用于成本归因');
  // 解析失败但已拿到回执：token 已产生（成本真实发生），必须回传给编排层记账
  const badJson = await produceLabels({ text: 'x', env: ON, transport: async () => ({ ...canned('oops'), usage: { prompt_tokens: 10, completion_tokens: 3 } }) });
  assert.equal(badJson.code, 'bad_json');
  assert.deepEqual(badJson.usage, { inputTokens: 10, outputTokens: 3 });
  const badShape = await produceLabels({ text: 'x', env: ON, transport: async () => ({ ...canned('{}'), usage: { prompt_tokens: 7, completion_tokens: 0 } }) });
  assert.equal(badShape.code, 'bad_shape');
  assert.deepEqual(badShape.usage, { inputTokens: 7, outputTokens: 0 });
  // mock 不计费：不回传 usage（编排层据此不写账）
  const mock = await produceLabels({ text: 'x', env: ON, transport: async () => ({ ok: true, mocked: true, content: '{}', toolCalls: [], usage: { prompt_tokens: 99, completion_tokens: 99 } }) });
  assert.equal(mock.code, 'model_not_enabled');
  assert.equal(mock.usage, undefined, 'mock 不是真实调用，不产生成本账');
});
