// 记忆抽取结构化输出测试（2026-12-05 全家桶接入）：server/tomorrow/chat/admission.js 注入的
// structured request —— 抽取调用挂 outputSchema（判定调用不挂）、形状校验 fail closed、
// mock 显式 model_not_enabled（不伪造候选）、extractFacts 结果稳定 JSON、admission 端到端 mock 口径不变。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'admission-structured-'));
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.LEGACY_STORE_DIR = path.join(dir, 'legacy');
process.env.SCHEDULER_ENABLED = '0';
// mock 口径：REAL 门禁关闭（真实模型不启用、不外呼）
delete process.env.REAL_MODEL_ENABLED;
delete process.env.DEEPSEEK_API_KEY;

const { createStructuredExtractRequest, MEMORY_OUTPUT_SCHEMA, storeCompletedTurnMemory } = await import(pathToFileURL(path.join(ROOT, 'server/tomorrow/chat/admission.js')).href);
const { extractFacts } = await import(pathToFileURL(path.join(ROOT, 'server/tomorrow/memoryExtract.js')).href);

test.after(() => {
  try { globalThis.__todaySqlite?.close(); } catch (_) {}
  fs.rmSync(dir, { recursive: true, force: true });
});

test('structured request：抽取调用挂 outputSchema + json（不覆盖模型档），判定调用保持裸 json', async () => {
  const calls = [];
  const transport = async (args) => {
    calls.push(args);
    return { ok: true, mocked: false, content: JSON.stringify({ worth: true }), toolCalls: [], usage: {} };
  };
  const req = createStructuredExtractRequest({ transport });
  await req({ messages: [{ role: 'system', content: '只输出 JSON：{"memories":[{"content":"一句话"}]}' }, { role: 'user', content: 'x' }], temperature: 0.2 });
  await req({ messages: [{ role: 'system', content: '仅返回 JSON 对象 {"worth":boolean,"confidence":number,"reason":string}' }, { role: 'user', content: 'x' }], temperature: 0 });
  assert.equal(calls[0].outputSchema, MEMORY_OUTPUT_SCHEMA, '抽取调用必须挂 outputSchema');
  assert.equal(calls[0].json, true, '抽取调用保持 JSON 模式');
  assert.equal(calls[0].model, undefined, '不覆盖模型档（lib/llm 默认 chat 档）');
  assert.equal(calls[1].outputSchema, undefined, '判定调用不挂 outputSchema（不改变判定协议）');
  assert.equal(calls[1].json, true);
});

test('structured request：模型偏离形状 → bad_shape 显式失败；非 JSON → bad_json；合法形状透传', async () => {
  const ok = (content) => createStructuredExtractRequest({ transport: async () => ({ ok: true, mocked: false, content, toolCalls: [], usage: {} }) });
  const system = { role: 'system', content: '抽取提示：只输出 JSON {"memories":[]}' };
  const r1 = await ok(JSON.stringify({ nope: 1 }))({ messages: [system] });
  assert.equal(r1.ok, false);
  assert.equal(r1.code, 'bad_shape', '形状偏离必须显式失败（fail closed）');
  const r2 = await ok('not json')({ messages: [system] });
  assert.equal(r2.code, 'bad_json');
  const r3 = await ok(JSON.stringify({ memories: [{ content: 'f1' }] }))({ messages: [system] });
  assert.equal(r3.ok, true);
  assert.deepEqual(r3.value, { memories: [{ content: 'f1' }] });
});

test('structured request：mocked → model_not_enabled（显式，不伪造候选）；上游失败码透传', async () => {
  const req = createStructuredExtractRequest({ transport: async () => ({ ok: true, mocked: true, content: '{}', toolCalls: [], usage: {} }) });
  const r = await req({ messages: [{ role: 'system', content: '{"memories"' }], mockMessage: '记忆模型未启用' });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'model_not_enabled');
  assert.equal(r.message, '记忆模型未启用');
  const req2 = createStructuredExtractRequest({ transport: async () => ({ ok: false, code: 'upstream_500', message: 'x' }) });
  const r2 = await req2({ messages: [{ role: 'system', content: 'x' }] });
  assert.equal(r2.ok, false);
  assert.equal(r2.code, 'upstream_500', '真实失败码原样透传');
});

test('extractFacts 经 structured request：结果稳定 JSON（同输入两次一致），judge/抽取按内容路由挂 schema', async () => {
  const calls = [];
  const transport = async (args) => {
    calls.push(args);
    const system = String(args.messages?.[0]?.content || '');
    if (system.includes('"worth"')) {
      return { ok: true, mocked: false, content: JSON.stringify({ worth: true, confidence: 0.9, reason: 'explicit' }), toolCalls: [], usage: {} };
    }
    return {
      ok: true, mocked: false, toolCalls: [], usage: {},
      content: JSON.stringify({ memories: [{ content: '我在学钢琴', evidence: '我最近在学钢琴', domain: 'life', kind: 'fact', subject: 'self' }] }),
    };
  };
  const req = createStructuredExtractRequest({ transport });
  const env = { TOMORROW_EXTRACT_MODEL: '1', TOMORROW_EXTRACT_JUDGE: '1' }; // 先判定链路：判定裸 json、抽取挂 schema
  const a = await extractFacts({ actor: 'u1', text: '我最近在学钢琴', env }, req);
  const b = await extractFacts({ actor: 'u1', text: '我最近在学钢琴', env }, req);
  assert.equal(a.ok, true);
  assert.equal(a.mode, 'model');
  assert.equal(a.llmImplemented, true);
  assert.equal(a.facts.length, 1);
  assert.equal(a.facts[0].text, '我在学钢琴');
  assert.equal(a.facts[0].confirmed, false, '候选仍待确认，不自动落库');
  // 稳定性口径：抽取「结果」稳定（facts/模式/来源标注），judgment.stats 是内部计数（每次调用递增），不属结果契约。
  const stable = (r) => JSON.stringify({ ok: r.ok, mode: r.mode, llmImplemented: r.llmImplemented, anchorCount: r.anchorCount, rule: r.rule, facts: r.facts, note: r.note });
  assert.equal(stable(a), stable(b), 'extractFacts 结果稳定 JSON（同输入多次一致）');
  const judgeCall = calls.find((c) => String(c.messages?.[0]?.content || '').includes('"worth"'));
  const extractCall = calls.find((c) => String(c.messages?.[0]?.content || '').includes('"memories"'));
  assert.ok(judgeCall, '判定调用发生');
  assert.equal(judgeCall.outputSchema, undefined);
  assert.ok(extractCall, '抽取调用发生');
  assert.equal(extractCall.outputSchema, MEMORY_OUTPUT_SCHEMA, '抽取调用挂 schema（结构化）');
  // 默认单次抽取：不发判定，抽取结果同样稳定
  calls.length = 0;
  const c = await extractFacts({ actor: 'u1', text: '我最近在学钢琴', env: { TOMORROW_EXTRACT_MODEL: '1' } }, req);
  assert.equal(stable(c), stable(a), '单次抽取与先判定链路结果一致');
  assert.equal(calls.length, 1); assert.equal(calls[0].outputSchema, MEMORY_OUTPUT_SCHEMA);
});

test('extractFacts 经 structured request：抽取形状偏离 → 显式回落规则模板并标注（不伪装成功）', async () => {
  const transport = async (args) => {
    const system = String(args.messages?.[0]?.content || '');
    if (system.includes('"worth"')) return { ok: true, mocked: false, content: JSON.stringify({ worth: true, confidence: 0.9, reason: 'explicit' }) };
    return { ok: true, mocked: false, content: JSON.stringify({ wrong: [] }) }; // 偏离 memories 形状
  };
  const r = await extractFacts({ actor: 'u2', text: '我最近在学钢琴', env: { TOMORROW_EXTRACT_MODEL: '1' } }, createStructuredExtractRequest({ transport }));
  assert.equal(r.ok, true, '抽取失败必须显式回落（ok:true + rule-fallback），不伪装成功也不静默');
  assert.equal(r.mode, 'rule-fallback');
  assert.equal(r.fallbackCode, 'bad_shape');
  assert.equal(r.llmImplemented, true);
  assert.deepEqual(r.facts, [], '无模板句 → 回落规则基线为空');
});

test('storeCompletedTurnMemory（候选管线开启 + mock）：显式回落口径不变，无伪造候选、无外呼', async () => {
  const prev = process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED;
  process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED = '1';
  delete process.env.TOMORROW_EXTRACT_MODEL;
  try {
    const pending = storeCompletedTurnMemory({ actor: 'u3', text: '我最近在学钢琴', conversationId: 'c1', turnId: 't1', observedAt: '2026-12-05T00:00:00+08:00', signal: new AbortController().signal, replay: false });
    assert.ok(pending && typeof pending.then === 'function', '候选管线开启时必须返回 pending promise');
    const saved = await pending;
    assert.equal(saved.ok, false, 'judge 不可用必须显式失败（冻结口径）');
    assert.equal(saved.code, 'memory.judge_model_unavailable');
    assert.equal(saved.fallbackCode, 'model_not_enabled');
    assert.deepEqual(saved.facts, []);
  } finally {
    if (prev === undefined) delete process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED;
    else process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED = prev;
  }
});

test('storeCompletedTurnMemory（旧队列关闭）：保持返回 null（fire-and-forget 口径不变）', () => {
  delete process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED;
  delete process.env.TOMORROW_EXTRACT_MODEL;
  const r = storeCompletedTurnMemory({ actor: 'u4', text: '今天天气不错', conversationId: 'c1', turnId: 't2', observedAt: '2026-12-05T00:00:00+08:00', signal: undefined, replay: false });
  assert.equal(r, null);
});
