// TEST SCOPE: unit-level re-host with injected ports; not evidence of CSRF/session/rate-limit enforcement. See audit-entry-security.test.mjs.
// error-envelope.test.mjs —— W2-B 错误信封统一测试。
// 覆盖：errorBody/demoError/ERROR_CODE 纯函数 + normalizeMemoryError 全分支 +
//       端点错误体断言（route handler 直调模式：直接调 memoryRequest，因为 route 文件含 '@/' 别名，
//       其信封逻辑与 route 包装层共用 normalizeMemoryError，行为一致）。
// 隔离：TOMMORROW_MEMORY_PATH 指向临时文件；会话用一次性 secret 签发，不打印 token。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { register } from 'node:module';

// route handler 直调模式：memoryHttp 依赖 'next/server'（Next 包导出在裸 node 下不解析），
// 用进程内 resolve 钩子把 'next/server' 映射到仓库 node_modules 内的 next/server.js（仅本测试进程生效）。
const HERE = path.dirname(fileURLToPath(import.meta.url));
const NEXT_SERVER = pathToFileURL(path.join(HERE, '..', '..', 'node_modules', 'next', 'server.js')).href;
register('data:text/javascript,' + encodeURIComponent(
  `export async function resolve(specifier, context, nextResolve) {\n` +
  `  if (specifier === 'next/server') return { url: ${JSON.stringify(NEXT_SERVER)}, shortCircuit: true };\n` +
  `  return nextResolve(specifier, context);\n` +
  `}\n`
), { parentURL: pathToFileURL(HERE + path.sep).href });

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'errenv-'));
process.env.STORE_DATA_DIR = dir;
process.env.TOMORROW_MEMORY_PATH = path.join(dir, 'memory.json');
process.env.P5_SESSION_SECRET = 'test-secret-' + Math.random().toString(36).slice(2);

const { errorBody, demoError, ERROR_CODE, normalizeMemoryError } = await import('./errorEnvelope.js');
const { issueSession } = await import('../p5/auth.js');
const { memoryRequest } = await import('./memoryHttp.js');

function req(method, url, { token, body } = {}) {
  const headers = {};
  if (token) headers['x-p5-session'] = token;
  let b;
  if (body !== undefined) { headers['content-type'] = 'application/json'; b = typeof body === 'string' ? body : JSON.stringify(body); }
  return new Request(url, { method, headers, body: b });
}

// ---------- 纯函数 ----------

test('errorBody 输出 {object:error, code, message}', () => {
  assert.deepEqual(errorBody('demo.not_found', '任务不存在'), { object: 'error', code: 'demo.not_found', message: '任务不存在' });
});

test('demoError 输出 {status, body}', () => {
  assert.deepEqual(demoError(404, 'demo.not_found', '任务不存在'), { status: 404, body: { object: 'error', code: 'demo.not_found', message: '任务不存在' } });
});

test('ERROR_CODE 枚举与规则一致', () => {
  assert.equal(ERROR_CODE.UNAUTHORIZED, 'demo.unauthorized');
  assert.equal(ERROR_CODE.FORBIDDEN, 'demo.forbidden');
  assert.equal(ERROR_CODE.NOT_FOUND, 'demo.not_found');
  assert.equal(ERROR_CODE.CONFLICT, 'demo.conflict');
  assert.equal(ERROR_CODE.INVALID_INPUT, 'demo.invalid_input');
  assert.equal(ERROR_CODE.INVALID_JSON, 'demo.invalid_json');
  assert.equal(ERROR_CODE.INVALID_ACTION, 'demo.invalid_action');
  assert.equal(ERROR_CODE.RATE_LIMITED, 'rate.limited');
});

test('normalizeMemoryError：401 缺 code → demo.unauthorized 补 message', () => {
  const e = normalizeMemoryError({ status: 401, json: { object: 'error', message: 'missing session' } });
  assert.deepEqual(e, { status: 401, body: { object: 'error', code: 'demo.unauthorized', message: 'missing session' } });
});

test('normalizeMemoryError：403 缺 code → demo.forbidden 补 message', () => {
  const e = normalizeMemoryError({ status: 403, json: { object: 'error', message: '非预期操作者（单 owner 边界）' } });
  assert.equal(e.body.code, 'demo.forbidden');
  assert.equal(e.body.message, '非预期操作者（单 owner 边界）');
});

test('normalizeMemoryError：无效 JSON 历史形状（invalid_input 且无 message）→ demo.invalid_json', () => {
  const e = normalizeMemoryError({ status: 400, json: { object: 'error', code: 'invalid_input' } });
  assert.deepEqual(e, { status: 400, body: { object: 'error', code: 'demo.invalid_json', message: '无效 JSON' } });
});

test('normalizeMemoryError：裸码映射 demo.*（not_found/conflict/invalid_input/forbidden/storage_error）', () => {
  assert.equal(normalizeMemoryError({ status: 404, json: { ok: false, object: 'error', code: 'not_found', message: 'fact not found' } }).body.code, 'demo.not_found');
  assert.equal(normalizeMemoryError({ status: 409, json: { ok: false, object: 'error', code: 'conflict', message: 'fact changed; reload' } }).body.code, 'demo.conflict');
  assert.equal(normalizeMemoryError({ status: 400, json: { ok: false, object: 'error', code: 'invalid_input', message: 'invalid fact' } }).body.code, 'demo.invalid_input');
  assert.equal(normalizeMemoryError({ status: 503, json: { ok: false, object: 'error', code: 'storage_error', message: 'io' } }).body.code, 'demo.storage_error');
});

test('normalizeMemoryError：未知 code 原样透传（具体语义保留）', () => {
  const e = normalizeMemoryError({ status: 409, json: { object: 'error', code: 'custom_reason', message: 'x' } });
  assert.equal(e.body.code, 'custom_reason');
});

test('normalizeMemoryError：无 code 且非 401/403 → 按状态默认（404 demo.not_found / 400 demo.invalid_input）', () => {
  assert.equal(normalizeMemoryError({ status: 404, json: {} }).body.code, 'demo.not_found');
  assert.equal(normalizeMemoryError({ status: 400, json: {} }).body.code, 'demo.invalid_input');
});

// ---------- 端点错误体断言（memoryRequest 直调 + normalizeMemoryError，与 route 包装层同路径） ----------

test('端点：GET memory 无会话 → 401 {object,code,message} 且 code=demo.unauthorized', async () => {
  const res = await memoryRequest(req('GET', 'http://local/api/tomorrow/memory?scope=global'), 'GET');
  const json = await res.json();
  const e = normalizeMemoryError({ status: res.status, json });
  assert.equal(res.status, 401);
  assert.deepEqual(e.body, { object: 'error', code: 'demo.unauthorized', message: 'missing session' });
});

test('端点：GET memory 异 actor → 403 code=demo.forbidden', async () => {
  const token = issueSession('intruder-actor');
  assert.ok(token, 'secret 配置后应能签发');
  const res = await memoryRequest(req('GET', 'http://local/api/tomorrow/memory?scope=global', { token }), 'GET');
  const json = await res.json();
  const e = normalizeMemoryError({ status: res.status, json });
  assert.equal(res.status, 403);
  assert.equal(e.body.code, 'demo.forbidden');
  assert.equal(e.body.object, 'error');
});

test('端点：POST memory 无效 JSON → 400 code=demo.invalid_json + message', async () => {
  const token = issueSession('demo-operator');
  const res = await memoryRequest(req('POST', 'http://local/api/tomorrow/memory', { token, body: '{broken' }), 'POST');
  const json = await res.json();
  const e = normalizeMemoryError({ status: res.status, json });
  assert.equal(res.status, 400);
  assert.deepEqual(e.body, { object: 'error', code: 'demo.invalid_json', message: '无效 JSON' });
});

test('端点：GET memory/[id] 未知 fact → 404 code=demo.not_found', async () => {
  const token = issueSession('demo-operator');
  const res = await memoryRequest(req('GET', 'http://local/api/tomorrow/memory/fact-nope', { token }), 'GET', 'fact-nope');
  const json = await res.json();
  const e = normalizeMemoryError({ status: res.status, json });
  assert.equal(res.status, 404);
  assert.equal(e.body.code, 'demo.not_found');
  assert.equal(typeof e.body.message, 'string');
});

test('端点：PATCH memory 版本冲突 → 409 code=demo.conflict（信封无 ok:false）', async () => {
  const token = issueSession('demo-operator');
  const create = await memoryRequest(req('POST', 'http://local/api/tomorrow/memory', { token, body: { text: '审计记忆', scope: 'global' } }), 'POST');
  const created = await create.json();
  assert.equal(created.ok, true);
  const res = await memoryRequest(req('PATCH', 'http://local/api/tomorrow/memory/' + created.fact.factId, { token, body: { text: '修订内容', scope: 'global', version: 99 } }), 'PATCH', created.fact.factId);
  const json = await res.json();
  const e = normalizeMemoryError({ status: res.status, json });
  assert.equal(res.status, 409);
  assert.deepEqual(e.body, { object: 'error', code: 'demo.conflict', message: 'fact changed; reload' });
});
