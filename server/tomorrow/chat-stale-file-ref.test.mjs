// P0（2026-12-17，生产 400）：DeepSeek 回 invalid_request_error
//   ".messages: the following file_ids do not exist or are not created under your account: file-api-…"
// 旧主对话里 24h 内发过的图片 file_id 被当成本轮 file part 重新带上，供应商侧已过期/删除 → 整轮 400；新会话正常。
// 守住：
//   ① 只有本轮附件变成 file part；之前发过的图片只留名字/说明（不发 file part）；历史消息里残留的 file part 发送前降成文本；
//   ② 本轮引用本身失效（400 file_ids do not exist）→ 去掉 file part、带本地文本/说明重试一次，回复成功（complete 与流式都覆盖）；
//   ③ 新会话、本轮正常附件不受影响；没要兜底的调用方（读文件本身就是目的）照旧如实失败；带 billing 预占不重试。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'stale-file-ref-'));
const captured = [];
const DEAD = new Set(['file-api-dead-1', 'file-api-dead-2']);
const fileIdsOf = (body) => (Array.isArray(body.messages) ? body.messages : [])
  .flatMap((m) => (Array.isArray(m && m.content) ? m.content : []))
  .filter((p) => p && p.type === 'file').map((p) => p.file_id);

// 本地假 provider：请求里带失效 file_id → 按生产原文回 400；否则 200（非流式 JSON / 流式 SSE）。
const stub = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => { raw += c; });
  req.on('end', () => {
    let body = {};
    try { body = JSON.parse(raw || '{}'); } catch { /* keep {} */ }
    captured.push({ url: req.url, body });
    const dead = fileIdsOf(body).filter((id) => DEAD.has(id));
    if (dead.length) {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: '.messages: the following file_ids do not exist or are not created under your account: ' + dead.join(', '), type: 'invalid_request_error', param: null, code: 'invalid_request_error' } }));
      return;
    }
    if (body.stream) {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: '好的，我看到了你的消息。' } }] }) + '\n\n');
      res.write('data: ' + JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 } }) + '\n\n');
      res.end('data: [DONE]\n\n');
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: '好的，我看到了你的消息。' }, finish_reason: 'stop' }], usage: {} }));
  });
});
await new Promise((resolve) => stub.listen(0, '127.0.0.1', resolve));
const PORT = stub.address().port;

Object.assign(process.env, {
  STORE_BACKEND: 'sqlite',
  STORE_DATA_DIR: path.join(DIR, 'store'),
  TOMORROW_MEMORY_PATH: path.join(DIR, 'memory.json'),
  TOMORROW_EXTRACT_PATH: path.join(DIR, 'extract-pending.json'),
  TOMORROW_MEMORY_FILES_PATH: path.join(DIR, 'memory-files.json'),
  TOMORROW_CHAT_FILES_PATH: path.join(DIR, 'chat-files.json'),
  SCHEDULER_ENABLED: '0',
  REAL_MODEL_ENABLED: '1',
  DEEPSEEK_API_KEY: 'sk-test-placeholder',
  DEEPSEEK_BASE_URL: 'http://127.0.0.1:' + PORT,
  DEEPSEEK_FILES_BASE_URL: 'http://127.0.0.1:' + PORT,
  LLM_RETRY_DELAYS_MS: '0,0,0',
});

const C = await import('./application/chatFiles.js');
const REPLY = await import('./chat/reply.js');
const LLM = await import('../../lib/llm.js');

test.after(() => {
  try { stub.close(); } catch { /* ignore */ }
  try { globalThis.__todaySqlite?.close(); } catch { /* ignore */ }
  try { fs.rmSync(DIR, { recursive: true, force: true }); } catch { /* ignore */ }
});

const env = { ...process.env, TOMORROW_DS_FILES: '1' };
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);
const T0 = Date.parse('2026-12-17T02:00:00Z');
const prepare = (history, ctx) => REPLY.prepareReply({ history, taskTurns: null, replay: null, memory: null, noTools: true, attachmentContext: ctx });
const silence = async (fn) => {
  const { warn, error } = console;
  console.warn = () => {}; console.error = () => {};
  try { return await fn(); } finally { console.warn = warn; console.error = error; }
};

async function addImage(actor, name, fileId, nowMs) {
  const added = await C.addChatFile(actor, { name, mime: 'image/png', base64: PNG.toString('base64') }, {
    env, nowMs, upload: async () => ({ ok: true, fileId, purpose: 'text_recognition' }),
  });
  assert.equal(added.ok, true, JSON.stringify(added));
  return added.file;
}

test('旧主对话：24h 内之前发过的图片（file_id 已失效）不再变成本轮 file part，只留名字说明；请求 200', async () => {
  const actor = 'stale-earlier-image';
  const img = await addImage(actor, 'IMG_1.png', 'file-api-dead-1', T0);
  const first = C.attachToTurn(actor, [img.fileId], 'main', { env, nowMs: T0 + 1000 });
  assert.equal(first.ok, true);

  // 一小时后同一对话纯文字追问：本轮没带附件
  const ctx = C.chatFilesContext(actor, 'main', [], { env, nowMs: T0 + 3600e3 });
  assert.equal(ctx.currentDocs, undefined, '之前发过的图片不进 currentDocs');
  assert.equal(ctx.earlierDocsCount, undefined);
  assert.match(ctx.earlierText, /图片「IMG_1\.png」：之前发过的图片，这一轮看不到画面/);

  const reply = prepare([
    { role: 'user', content: '看看这张图\n〔附件：IMG_1.png · 图片 · 72 B〕' },
    { role: 'assistant', content: '图里是一张白色的表格。' },
    { role: 'user', content: '表格第一行写的什么' },
  ], ctx);
  assert.equal(LLM.hasFileContentPart(reply.messages), false, '不发任何 file part');
  assert.equal(reply.fileFallback, undefined);
  const answer = await LLM.complete({ messages: reply.messages, fileFallback: reply.fileFallback });
  assert.notEqual(answer.ok, false, JSON.stringify(answer));
  const wire = captured.at(-1);
  assert.deepEqual(fileIdsOf(wire.body), []);
  assert.equal(wire.body.messages.some((m) => typeof m.content === 'string' && m.content.includes('IMG_1.png')), true, '图片名字仍在上下文里');
});

test('本轮带新附件 + 之前发过的失效图片：只发本轮这一个 file part，旧 file_id 不出现', async () => {
  const actor = 'stale-plus-current';
  const old = await addImage(actor, 'old.png', 'file-api-dead-2', T0);
  C.attachToTurn(actor, [old.fileId], 'main', { env, nowMs: T0 + 1000 });
  const fresh = await addImage(actor, 'new.png', 'file-api-live-1', T0 + 7200e3);
  const turn = C.attachToTurn(actor, [fresh.fileId], 'main', { env, nowMs: T0 + 7200e3 + 1000 });
  const ctx = C.chatFilesContext(actor, 'main', turn.files, { env, nowMs: T0 + 7200e3 + 1000 });
  assert.deepEqual(ctx.currentDocs, [{ fileId: 'file-api-live-1', name: 'new.png', format: 'image' }]);
  assert.equal(ctx.currentCount, 1);
  assert.match(ctx.earlierText, /图片「old\.png」/);

  const reply = prepare([{ role: 'user', content: '这张新的呢\n〔附件：new.png · 图片 · 72 B〕' }], ctx);
  const lastUser = [...reply.messages].reverse().find((m) => m.role === 'user');
  assert.deepEqual(lastUser.content.filter((p) => p.type === 'file'), [{ type: 'file', file_id: 'file-api-live-1' }]);
  assert.deepEqual(reply.fileFallback, { text: '' });
  const answer = await LLM.complete({ messages: reply.messages, fileFallback: reply.fileFallback });
  assert.notEqual(answer.ok, false, JSON.stringify(answer));
  assert.equal(answer.fileFallback, undefined, '正常附件不触发兜底');
  const wire = captured.at(-1);
  assert.deepEqual(fileIdsOf(wire.body), ['file-api-live-1']);
  assert.equal(wire.body.model, 'deepseek-flash', '带本轮附件仍自动用文件型号');
});

test('历史消息里残留的 file part（旧引用）发送前降成纯文本，文字保留；本轮附件不受影响', () => {
  const history = [
    { role: 'user', content: [{ type: 'text', text: '上次那份合同' }, { type: 'file', file_id: 'file-api-dead-1' }] },
    { role: 'assistant', content: '收到。' },
    { role: 'user', content: '再说一下要点' },
  ];
  const before = JSON.stringify(history);
  const reply = prepare(history, null);
  assert.equal(JSON.stringify(history), before, '不改落库历史');
  assert.equal(LLM.hasFileContentPart(reply.messages), false);
  assert.equal(reply.messages.some((m) => m.role === 'user' && m.content === '上次那份合同'), true, '文字保留、content 退回字符串');
});

test('新会话（旁聊）：没有附件 → 请求形状不变，没有 file part、没有兜底标记', async () => {
  const ctx = C.chatFilesContext('stale-earlier-image', 'side-1', [], { env, nowMs: T0 + 3600e3 });
  assert.equal(ctx.currentDocs, undefined);
  assert.equal(ctx.earlierText, '');
  const reply = prepare([{ role: 'user', content: '你好' }], ctx);
  assert.equal(LLM.hasFileContentPart(reply.messages), false);
  assert.equal(reply.fileFallback, undefined);
  const answer = await LLM.complete({ messages: reply.messages });
  assert.notEqual(answer.ok, false, JSON.stringify(answer));
});

const deadTurn = () => [
  { role: 'system', content: '你是助理。' },
  { role: 'user', content: [{ type: 'text', text: '帮我看看这份简历' }, { type: 'file', file_id: 'file-api-dead-1' }] },
];

test('本轮引用失效：complete 先 400，再去掉 file part、带本地文本重试一次 → 成功', async () => {
  const n = captured.length;
  const answer = await silence(() => LLM.complete({ messages: deadTurn(), fileFallback: { text: '【附件「简历.pdf」】张三，产品经理' } }));
  assert.notEqual(answer.ok, false, JSON.stringify(answer));
  assert.match(answer.content, /看到了/);
  assert.deepEqual(answer.fileFallback, { reason: 'file_missing', retried: true });
  const calls = captured.slice(n);
  assert.equal(calls.length, 2, '只重试一次');
  assert.deepEqual(fileIdsOf(calls[0].body), ['file-api-dead-1']);
  assert.deepEqual(fileIdsOf(calls[1].body), []);
  const retried = calls[1].body.messages[1].content;
  assert.equal(typeof retried, 'string');
  assert.match(retried, /帮我看看这份简历/);
  assert.match(retried, /张三，产品经理/, '回退本地文本');
  assert.match(retried, /附件引用已失效/, '如实说明看不到文件本身');
});

test('本轮引用失效：流式回答建连 400 → 去掉 file part 重试一次，正文只出一次', async () => {
  const n = captured.length;
  let text = '';
  await silence(async () => {
    for await (const delta of LLM.streamText({ messages: deadTurn(), fileFallback: { text: '' } })) text += delta;
  });
  assert.equal(text, '好的，我看到了你的消息。');
  const calls = captured.slice(n);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].body.stream, true);
  assert.deepEqual(fileIdsOf(calls[1].body), []);
});

test('边界：没要兜底的调用方照旧如实失败（400、不重试）；带 billing 预占不重试；其他 400 不重试', async () => {
  let n = captured.length;
  const plain = await silence(() => LLM.complete({ messages: deadTurn() }));
  assert.equal(plain.ok, false);
  assert.equal(plain.status, 400);
  assert.equal(captured.length - n, 1);

  n = captured.length;
  const dispatch = { beforeFetch() {}, confirmFetch() {}, hasDispatched: () => true, finish() {} };
  const billed = await silence(() => LLM.complete({ messages: deadTurn(), fileFallback: { text: '' }, dispatch }));
  assert.equal(billed.ok, false);
  assert.equal(captured.length - n, 1, '一次预占一次派发');

  n = captured.length;
  await assert.rejects(silence(async () => {
    for await (const _ of LLM.streamText({ messages: deadTurn() })) { /* drain */ }
  }), (e) => e.status === 400);
  assert.equal(captured.length - n, 1);

  assert.equal(LLM.isMissingFileError('DeepSeek 400: {"error":{"message":".messages: the following file_ids do not exist or are not created under your account: file-api-x"}}'), true);
  assert.equal(LLM.isMissingFileError('DeepSeek 400: {"error":{"message":"Invalid max_tokens value"}}'), false);
  assert.equal(LLM.isMissingFileError(''), false);
});

test('stripFileParts：只改带 file part 的消息，其余同一引用；无文字时只留说明', () => {
  const plain = { role: 'assistant', content: 'hi' };
  const out = LLM.stripFileParts([plain, { role: 'user', content: [{ type: 'file', file_id: 'x' }] }], { fallbackText: '' });
  assert.equal(out[0], plain);
  assert.equal(out[1].content, LLM.MISSING_FILE_NOTE);
  assert.equal(LLM.stripFileParts('nope'), 'nope');
});

test('端到端：generateReply 本轮附件引用失效 → 自动去掉 file part 重试，回复成功、不报 provider error', async () => {
  const reply = prepare([{ role: 'user', content: '帮我看看这份简历\n〔附件：简历.pdf · PDF · 9 B〕' }],
    { currentCount: 1, currentText: '', earlierText: '', currentDocs: [{ fileId: 'file-api-dead-1', name: '简历.pdf' }], currentDocsText: '【附件「简历.pdf」】张三，产品经理' });
  assert.deepEqual(reply.fileFallback, { text: '【附件「简历.pdf」】张三，产品经理' });
  const n = captured.length;
  const events = [];
  const out = await silence(() => REPLY.generateReply({ actor: 'stale-e2e', reply, signal: new AbortController().signal, dispatch: null, emit: (e, d) => events.push([e, d]), onUsage: () => {} }));
  const calls = captured.slice(n);
  assert.ok(calls.length >= 2, '先 400 再重试');
  assert.deepEqual(fileIdsOf(calls[0].body), ['file-api-dead-1']);
  assert.deepEqual(fileIdsOf(calls.at(-1).body), [], '重试不带失效引用');
  assert.equal(JSON.stringify(calls.at(-1).body).includes('张三，产品经理'), true, '重试带本地文本');
  assert.match(String(out && (out.content ?? out.text ?? JSON.stringify(out))), /看到了/);
});
