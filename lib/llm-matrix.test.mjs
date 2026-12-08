// 模型矩阵 + outputSchema 结构化契约测试（2026-12-05 全家桶接入）
// mock 为主；真路径用本地 HTTP stub 冒充供应商（同 chat-memory-injection 替身方式，绝不外呼）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const L = pathToFileURL(path.resolve('lib/llm.js')).href;

function clearModelEnv() {
  for (const k of ['DEEPSEEK_CHAT_MODEL', 'DEEPSEEK_REASONER_MODEL', 'DEEPSEEK_MODEL', 'REAL_MODEL_ENABLED', 'DEEPSEEK_API_KEY', 'DEEPSEEK_BASE_URL']) delete process.env[k];
}

test('模型矩阵默认值：chat/reasoner 缺省与 MODEL 兼容导出不变', async () => {
  clearModelEnv();
  const { MODEL, CHAT_MODEL, REASONER_MODEL, MODEL_MATRIX } = await import(L + '?m=default-' + Date.now());
  assert.equal(MODEL, 'deepseek-chat', '兼容导出 MODEL 保持 deepseek-chat');
  assert.equal(CHAT_MODEL, 'deepseek-chat');
  assert.equal(REASONER_MODEL, 'deepseek-reasoner');
  assert.deepEqual(MODEL_MATRIX, { chat: 'deepseek-chat', reasoner: 'deepseek-reasoner' });
  assert.equal(Object.isFrozen(MODEL_MATRIX), true, '矩阵冻结');
});

test('模型矩阵 env 覆盖：DEEPSEEK_CHAT_MODEL/DEEPSEEK_REASONER_MODEL 生效，MODEL 兼容导出不变', async () => {
  clearModelEnv();
  process.env.DEEPSEEK_CHAT_MODEL = 'chat-custom';
  process.env.DEEPSEEK_REASONER_MODEL = 'reasoner-custom';
  const { MODEL, CHAT_MODEL, REASONER_MODEL, MODEL_MATRIX } = await import(L + '?m=env-' + Date.now());
  assert.equal(MODEL, 'deepseek-chat', '旧 MODEL 导出不因矩阵 env 改变');
  assert.equal(CHAT_MODEL, 'chat-custom');
  assert.equal(REASONER_MODEL, 'reasoner-custom');
  assert.deepEqual(MODEL_MATRIX, { chat: 'chat-custom', reasoner: 'reasoner-custom' });
});

test('模型矩阵回落：旧 DEEPSEEK_MODEL 作为 chat 档回落（不破坏既有引用语义）', async () => {
  clearModelEnv();
  process.env.DEEPSEEK_MODEL = 'legacy-model';
  const { MODEL, CHAT_MODEL, REASONER_MODEL } = await import(L + '?m=legacy-' + Date.now());
  assert.equal(MODEL, 'legacy-model');
  assert.equal(CHAT_MODEL, 'legacy-model', 'chat 档回落旧 DEEPSEEK_MODEL');
  assert.equal(REASONER_MODEL, 'deepseek-reasoner');
});

test('真路径 wire：complete 默认 model 取 chat 档，reasoner 档显式传入生效（本地 stub 捕获）', async () => {
  const captured = [];
  const stub = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      try { captured.push(JSON.parse(raw || '{}')); } catch (_) { captured.push({}); }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: 'ok' } }], usage: {} }));
    });
  });
  await new Promise((r) => stub.listen(0, '127.0.0.1', r));
  try {
    clearModelEnv();
    process.env.DEEPSEEK_BASE_URL = 'http://127.0.0.1:' + stub.address().port;
    process.env.DEEPSEEK_API_KEY = 'sk-matrix-test';
    process.env.REAL_MODEL_ENABLED = '1';
    process.env.DEEPSEEK_CHAT_MODEL = 'chat-wire';
    const { complete, REASONER_MODEL } = await import(L + '?m=wire-' + Date.now());
    const a = await complete({ messages: [{ role: 'user', content: '你好' }] });
    assert.equal(a.mocked, false);
    assert.equal(a.ok, undefined, '成功回复不带 ok:false');
    assert.equal(captured.at(-1).model, 'chat-wire', '默认 model 必须是 chat 档（env 覆盖后）');
    captured.length = 0;
    await complete({ messages: [{ role: 'user', content: '旁路评估' }], model: REASONER_MODEL });
    assert.equal(captured.at(-1).model, 'deepseek-reasoner', 'reasoner 档显式传入生效');
  } finally {
    await new Promise((r) => stub.close(r));
  }
});

test('outputSchema 契约：真路径发 json_object + schema 拼进首条 system，不发未文档化顶层字段', async () => {
  const captured = [];
  const stub = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      try { captured.push(JSON.parse(raw || '{}')); } catch (_) { captured.push({}); }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: '{"memories":[]}' } }], usage: {} }));
    });
  });
  await new Promise((r) => stub.listen(0, '127.0.0.1', r));
  try {
    clearModelEnv();
    process.env.DEEPSEEK_BASE_URL = 'http://127.0.0.1:' + stub.address().port;
    process.env.DEEPSEEK_API_KEY = 'sk-schema-test';
    process.env.REAL_MODEL_ENABLED = '1';
    const { complete } = await import(L + '?m=schema-' + Date.now());
    const schema = { name: 'mem', schema: { type: 'object', required: ['memories'], properties: { memories: { type: 'array' } } } };
    const r = await complete({ messages: [{ role: 'system', content: '抽取提示' }, { role: 'user', content: '文本' }], json: true, outputSchema: schema });
    assert.equal(r.mocked, false);
    const body = captured.at(-1);
    assert.equal(body.response_format.type, 'json_object', '官方文档化字段 json_object');
    assert.equal(Object.prototype.hasOwnProperty.call(body, 'output_schema'), false, '不发未文档化顶层 output_schema 字段');
    assert.ok(body.messages[0].content.startsWith('抽取提示'), '原 system 内容保留');
    assert.ok(body.messages[0].content.includes('"memories"'), 'schema 拼进首条 system');
    // 无 system 消息 → 前置一条 system
    captured.length = 0;
    await complete({ messages: [{ role: 'user', content: 'x' }], json: true, outputSchema: schema });
    assert.equal(captured.at(-1).messages[0].role, 'system');
  } finally {
    await new Promise((r) => stub.close(r));
  }
});

test('outputSchema 非法 → 显式 invalid_output_schema，先于门禁、绝不静默 mock', async () => {
  clearModelEnv();
  const { complete } = await import(L + '?m=bad-' + Date.now());
  for (const bad of [{}, { name: 1, schema: {} }, { name: 'x', schema: [] }, { name: 'x', schema: null }, { name: 'no spaces allowed!', schema: {} }, { name: 'x', schema: 'y' }]) {
    const r = await complete({ messages: [{ role: 'user', content: 'x' }], outputSchema: bad });
    assert.equal(r.ok, false, '非法契约必须显式失败');
    assert.equal(r.code, 'invalid_output_schema');
    assert.equal(r.mocked, false, '绝不伪装成 mock 成功');
    assert.equal(r.content, '');
  }
});

test('mock 路径保留：gate 关闭时合法 outputSchema 请求仍走确定 mock（不报 schema 错误、不外呼）', async () => {
  clearModelEnv();
  const { complete } = await import(L + '?m=mock-' + Date.now());
  const r = await complete({ messages: [{ role: 'user', content: 'x' }], json: true, outputSchema: { name: 'ok', schema: { type: 'object' } } });
  assert.equal(r.mocked, true, '门禁关闭 → mock 回退保留');
  assert.equal(r.ok, undefined);
});

test('既有行为回归：REAL_MODEL_ENABLED=1 但上游失败 → 显式 provider_error 不回退 mock', async () => {
  clearModelEnv();
  process.env.REAL_MODEL_ENABLED = '1';
  process.env.DEEPSEEK_API_KEY = 'sk-test-placeholder';
  process.env.DEEPSEEK_BASE_URL = 'http://127.0.0.1:9';
  const { complete } = await import(L + '?m=err-' + Date.now());
  const r = await complete({ messages: [{ role: 'user', content: '你好' }] });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'provider_error');
  assert.equal(r.mocked, false);
});
