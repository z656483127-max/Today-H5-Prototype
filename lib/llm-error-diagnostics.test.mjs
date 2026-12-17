// lib/llm-error-diagnostics.test.mjs —— 2026-12-17 P0：生产聊天连续 400，服务日志只有「provider error: 400」无法定位。
// 契约：complete / streamText 的供应商失败日志带「供应商错误摘要 + 请求形状」，不带消息正文、工具参数、密钥；
// 返回值/抛错语义与重试、熔断口径不变。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const L = pathToFileURL(path.resolve('lib/llm.js')).href;
const ERR = JSON.stringify({ error: { message: 'The reasoning_content in the thinking mode must be passed back to the API.', type: 'invalid_request_error', param: null, code: 'invalid_request_error' } });
const SECRET_TEXT = '我的身份证号是110101199001011234';

function server400() {
  const seen = [];
  const s = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => { seen.push(raw); res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(ERR); });
  });
  return new Promise((resolve) => s.listen(0, '127.0.0.1', () => resolve({ s, port: s.address().port, seen })));
}

async function importFresh(port) {
  for (const k of Object.keys(process.env)) if (k.startsWith('LLM_') || k.startsWith('DEEPSEEK_') || k === 'REAL_MODEL_ENABLED' || k === 'TOMORROW_MODEL_FALLBACK') delete process.env[k];
  Object.assign(process.env, { REAL_MODEL_ENABLED: '1', DEEPSEEK_API_KEY: 'sk-diag-test-key', DEEPSEEK_BASE_URL: 'http://127.0.0.1:' + port, LLM_RETRY_DELAYS_MS: '0,0,0' });
  return import(L + '?t=' + Date.now() + '-' + Math.random().toString(36).slice(2));
}

function captureErrors() {
  const lines = [];
  const orig = console.error;
  console.error = (...a) => { lines.push(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')); };
  return { lines, restore: () => { console.error = orig; } };
}

const messages = [
  { role: 'system', content: '系统提示' },
  { role: 'user', content: SECRET_TEXT },
  { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'ask_user', arguments: '{"question":"' + SECRET_TEXT + '"}' } }] },
  { role: 'tool', tool_call_id: 'c1', content: SECRET_TEXT },
];
const tools = [{ type: 'function', function: { name: 'ask_user', parameters: { type: 'object', properties: {} } } }];

test('complete 400：日志带 DeepSeek 错误摘要与请求形状；不带正文/工具参数/密钥；返回语义不变', async () => {
  const { s, port } = await server400();
  const llm = await importFresh(port);
  const cap = captureErrors();
  let r;
  try { r = await llm.complete({ messages, tools, toolChoice: 'auto', model: 'deepseek-flash', thinking: true }); } finally { cap.restore(); s.close(); }
  assert.equal(r.ok, false);
  assert.equal(r.code, 'provider_error');
  assert.equal(r.status, 400);
  const line = cap.lines.find((l) => l.startsWith('[llm] provider error: 400'));
  assert.ok(line, cap.lines.join('\n'));
  assert.match(line, /reasoning_content in the thinking mode must be passed back/);
  assert.match(line, /"type":"invalid_request_error"/);
  assert.match(line, /"model":"deepseek-flash"/);
  assert.match(line, /"thinking":"enabled"/);
  assert.match(line, /"toolNames":\["ask_user"\]/);
  assert.match(line, /"roles":"s,u,a\+tc\+rc\+empty,t"/);
  assert.ok(!line.includes(SECRET_TEXT), '不记消息正文/工具参数');
  assert.ok(!line.includes('sk-diag-test-key'), '不记密钥');
  assert.ok(!line.includes('系统提示'));
});

test('streamText 400：此前流式建连失败不落日志，现在同样带摘要与形状；仍抛 provider 错', async () => {
  const { s, port } = await server400();
  const llm = await importFresh(port);
  const cap = captureErrors();
  let err = null;
  try {
    for await (const _ of llm.streamText({ messages: messages.slice(0, 2), model: 'deepseek-flash', thinking: true })) { /* */ }
  } catch (e) { err = e; } finally { cap.restore(); s.close(); }
  assert.ok(err, '仍然抛错');
  assert.equal(err.status, 400);
  const line = cap.lines.find((l) => l.startsWith('[llm] stream provider error: 400'));
  assert.ok(line, cap.lines.join('\n'));
  assert.match(line, /"stream":true/);
  assert.match(line, /must be passed back/);
  assert.ok(!line.includes(SECRET_TEXT));
});

test('摘要函数：非 JSON 错误体只截前 160 字；形状函数对坏输入不抛', async () => {
  const llm = await import(L);
  assert.deepEqual(llm.providerErrorForLog('DeepSeek 502: <html>' + 'x'.repeat(500)), { raw: '<html>' + 'x'.repeat(154) });
  assert.equal(llm.providerErrorForLog('DeepSeek 400: {"error":{"message":"bad"}}').message, 'bad');
  assert.equal(llm.requestShapeForLog(null).messages, 0);
  assert.equal(llm.requestShapeForLog({ messages: [null, { role: 'user', content: [{ type: 'file', file_id: 'f' }, { type: 'text', text: 'ab' }] }] }).roles, '?,u+f');
});
