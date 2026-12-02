import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, mock, test } from 'node:test';

// Both clients select their configuration at import time.
const dir = await mkdtemp(path.join(os.tmpdir(), 'model-boundaries-'));
const env = mock.property(process, 'env', {
  ...process.env, STORE_DATA_DIR: dir, TOMORROW_MEMORY_PATH: path.join(dir, 'memory.json'),
  P5_STORE_PATH: path.join(dir, 'p5.sqlite'), TOMORROW_PLANNER_MODE: 'fake',
  REAL_MODEL_ENABLED: '0', DEEPSEEK_API_KEY: 'sk-test-fixture', DEEPSEEK_BASE_URL: 'https://model.invalid',
});
after(async () => {
  env.mock.restore();
  await rm(dir, { recursive: true, force: true });
});

const { requestModelJson } = await import('./structuredModel.js');
const { getFakePlannerGateway } = await import('./planning.js');
const { acceptConfiguredRun, runIdOf, payloadHashOf } = await import('../tomorrow/runService.js');
const { preview, recoverPlan } = await import('../tomorrow/planService.js');
const { jsonStore } = await import('../store/json.js');
const { layoutProfile } = await import('../tomorrow/dynamicLayout.js');
const { selfProfile } = await import('../tomorrow/fourSelf.js');
const { extractFacts } = await import('../tomorrow/memoryExtract.js');
const { l2Profile } = await import('../tomorrow/patternL2.js');
const { ppProfile } = await import('../tomorrow/powerPressure.js');
const { l3Profile } = await import('../tomorrow/riskL3.js');

test('structured port preserves the complete() request and legacy failure rules', async () => {
  const messages = [{ role: 'user', content: 'sample' }];
  const signal = new AbortController().signal;
  const options = { messages, temperature: 0.2, signal, mockMessage: 'mock disabled' };
  const read = (reply) => requestModelJson(options, (request) => {
    assert.deepEqual(request, { messages, json: true, temperature: 0.2, signal });
    return reply;
  });
  const failure = { ok: false, code: 'provider_error', message: 'model failed' };
  for (const reply of [undefined, null, false, 0, '', { ok: false }]) {
    assert.deepEqual(await read(reply), failure);
  }
  assert.deepEqual(await read({ ok: false, mocked: true, code: 'cancelled', message: 'cancelled' }),
    { ok: false, code: 'cancelled', message: 'cancelled' });
  assert.deepEqual(await read({ mocked: true, content: '{' }),
    { ok: false, code: 'model_not_enabled', message: 'mock disabled' });
  assert.deepEqual(await read({ content: '{' }), { ok: false, code: 'bad_json', message: '模型输出不是合法 JSON' });
  assert.deepEqual(await read({ content: '' }), { ok: true, value: {} });
  assert.deepEqual(await read({ content: 'null' }), { ok: true, value: null });
  assert.deepEqual(await read({ content: '{"answer":0}' }), { ok: true, value: { answer: 0 } });
  const thrown = new Error('transport rejected');
  await assert.rejects(requestModelJson(options, async () => { throw thrown; }), (error) => error === thrown);
});

const quote = '明天上午整理方案';
const profiles = [
  { call: layoutProfile, flag: 'DYNAMIC_LAYOUT_MODEL', mocked: '布局建议', input: { usageText: quote },
    key: 'suggestions', item: { area: 'emphasis', change: '强调常用入口', reason: quote } },
  { call: selfProfile, flag: 'FOUR_SELF_MODEL', mocked: '四我推断', input: { text: quote },
    key: 'selves', item: { name: '本体我', scenes: [], evidence: [quote] } },
  { call: extractFacts, flag: 'TOMORROW_EXTRACT_MODEL', mocked: '记忆候选', input: { text: quote },
    key: 'memories', resultKey: 'facts', item: { content: '整理方案', evidence: quote } },
  { call: l2Profile, flag: 'PATTERN_L2_MODEL', mocked: '模式识别', input: { eventsText: quote },
    key: 'patterns', item: { topic: '方案', pattern: '整理材料', evidence: [quote] } },
  { call: ppProfile, flag: 'POWER_PRESSURE_MODEL', mocked: '八格推断', input: { text: quote },
    key: 'cells', item: { axis: 'power', value: '均衡', evidence: quote } },
  { call: l3Profile, flag: 'RISK_L3_MODEL', mocked: ' L3 提醒', input: { text: quote },
    key: 'reminders', item: { topic: '方案', reminder: '核对材料', basis: quote } },
];

for (const { call, flag, mocked, input, key, resultKey = key, item } of profiles) {
  test(flag + ' preserves model, rule and fallback through the original public entry point', async (t) => {
    let content = JSON.stringify({ [key]: [item] });
    const requests = [];
    t.mock.method(globalThis, 'fetch', async (url, options) => {
      assert.equal(url, 'https://model.invalid/chat/completions');
      requests.push(JSON.parse(options.body));
      return Response.json({ choices: [{ message: { content } }] });
    });
    // The domain flag and the underlying capability independently gate the request.
    const enabled = () => call({ ...input, env: { [flag]: '1' } });
    process.env.REAL_MODEL_ENABLED = '0';
    const disabled = await enabled();
    assert.equal(disabled.mode, 'rule-fallback');
    assert.equal(disabled.fallbackCode, 'model_not_enabled');
    assert.equal(disabled.fallbackReason, '真实模型未启用（mock 结果不作为' + mocked + '）');
    process.env.REAL_MODEL_ENABLED = '1';
    const rule = await call({ ...input, env: {} });
    assert.equal(rule.mode, 'rule');
    assert.equal(rule.llmImplemented, false);
    assert.equal(requests.length, 0);
    const injected = await call({ ...input, env: { [flag]: '1' } },
      async () => ({ ok: false, code: 'cancelled', message: 'request cancelled' }));
    assert.equal(injected.fallbackCode, 'cancelled');
    assert.equal(requests.length, 0);

    const result = await enabled();
    assert.equal(result.mode, 'model', JSON.stringify(result));
    assert.equal(result[resultKey].length, 1);
    assert.deepEqual(result.anchorCount, { missingAnchorCount: 0, acceptedCount: 1, rejectedCount: 0 });
    assert.equal(requests.length, 1);
    assert.deepEqual(requests[0].response_format, { type: 'json_object' });
    assert.equal(requests[0].temperature, call === extractFacts ? 0.2 : 0.3);
    assert.deepEqual(requests[0].messages.map((message) => message.role), ['system', 'user']);
    assert.equal(requests[0].messages[1].content, quote);

    content = content.replace(quote, '原文没有这句话');
    const ungrounded = await enabled();
    assert.equal(ungrounded.fallbackCode, 'insufficient_anchors');
    assert.equal(ungrounded.anchorCount.rejectedCount, 1);
    content = 'null';
    assert.equal((await enabled()).fallbackCode, 'bad_shape');
    content = '{';
    assert.equal((await enabled()).fallbackCode, 'bad_json');
  });
}

test('configured planning retains offline draft, replay, rule and disabled real modes', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', () => assert.fail('unexpected network call'));
  const args = { actor: 'planning-test', operationId: 'offline', text: quote };
  const gateway = getFakePlannerGateway();
  const run = await acceptConfiguredRun(jsonStore, args);
  assert.equal(run.ok, true, JSON.stringify(run));
  assert.equal(run.draft.mode, 'fake-model');
  assert.equal(run.draft.evidence.sourceText, quote);
  const replay = await acceptConfiguredRun(jsonStore, args);
  assert.equal(replay.duplicate, true);
  assert.deepEqual(replay.draft, run.draft);
  assert.equal(getFakePlannerGateway(), gateway);
  assert.equal(gateway.stats(args.actor).attempts, 1);

  const rule = await acceptConfiguredRun(jsonStore, { ...args, operationId: 'rule', mode: 'rule' });
  assert.equal(rule.draft.mode, 'rule');
  const real = await acceptConfiguredRun(jsonStore, { ...args, operationId: 'real', mode: 'real' });
  assert.equal(real.status, 503);
  assert.equal(jsonStore.runs.getByOperation('real'), null);
  assert.equal(gateway.stats(args.actor).attempts, 1);
  assert.equal(fetch.mock.callCount(), 0);
});

test('legacy Run freeze uses migration time while queued Plan recovery retains the original evidence lifetime', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2025-04-01T12:00:00.000Z') });
  const createdAt = '2020-03-02T23:59:00.000Z';
  const freshUntil = '2020-03-03T23:59:00.000Z';
  const args = { actor: 'legacy-owner', operationId: 'old-run', text: quote, mode: 'rule' };
  jsonStore.runs.create({ ...args, id: runIdOf(args.operationId), payloadHash: payloadHashOf(quote),
    status: 'previewing', createdAt });
  const recovered = await acceptConfiguredRun(jsonStore, args);
  assert.equal(recovered.duplicate, true);
  assert.equal(recovered.draftVersion, 1);
  assert.equal(recovered.draft.evidence.occurredAt, '2025-04-01T12:00:00.000Z');
  assert.equal(recovered.draft.evidence.freshUntil, '2025-04-02T12:00:00.000Z');
  assert.deepEqual(jsonStore.runs.getByOperation(args.operationId).draft.evidence, recovered.draft.evidence);

  const taskId = 'old-plan';
  jsonStore.tasks.create({ id: taskId, description: quote, status: 'queued', taskType: 'plan', createdAt });
  const plan = await recoverPlan({ taskId, taskStore: jsonStore, actor: args.actor });
  assert.equal(plan.executed, true, JSON.stringify(plan));
  assert.equal(plan.result.evidence.occurredAt, createdAt);
  assert.equal(plan.result.freshUntil, freshUntil);

  // Standalone task previews historically allow more items than the versioned Run snapshot.
  const many = Array.from({ length: 21 }, (_, n) => '整理事项' + n).join('。');
  assert.equal(preview(many).draft.items.length, 21);
  const rejected = await acceptConfiguredRun(jsonStore, { ...args, text: many, operationId: 'too-long-for-run' });
  assert.equal(rejected.status, 422);
  assert.equal(jsonStore.runs.getByOperation('too-long-for-run'), null);
});
