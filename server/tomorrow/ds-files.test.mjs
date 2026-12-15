// 官方文件解析（DeepSeek Files API，2026-12-10）：
//   正例：POST /files（purpose 在前、file 在后）→ file_id → 对话 content 里 {"type":"file","file_id"} → 模型能据此回答；
//   memory/files：base64 → 官方 file_id（purpose 按类型选）→ memory.file 作业按引用读；本地解析只作回退/展示；
//   负例：超限 / 加密 / 格式不支持 / 鉴权 / 限流 / 超时 / 坏回执都回显式 code，不落记录、不静默；
//   回退：官方不可用 → mammoth/pdfjs 本地解析（基线不变），官方成功但本地装不上包也能读。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-files-'));
const captured = [];

// 本地假 provider：只收 wire，不出网。真实模型路径（prepareReply→complete）也打到这里。
const stub = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => { raw += c; });
  req.on('end', () => {
    try { captured.push({ url: req.url, body: JSON.parse(raw || '{}') }); } catch { captured.push({ url: req.url, body: {} }); }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: '简历里写的是：张三，产品经理，现在在网易工作。' }, finish_reason: 'stop' }], usage: {} }));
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
});

const DS = await import('./memory/dsFiles.js');
const M = await import('./application/memoryFiles.js');
const C = await import('./application/chatFiles.js');
const REPLY = await import('./chat/reply.js');
const LLM = await import('../../lib/llm.js');
const { createMemoryStore } = await import('./memory.js');
const { listPending } = await import('./extractStore.js');

test.after(() => {
  try { stub.close(); } catch { /* ignore */ }
  try { globalThis.__todaySqlite?.close(); } catch { /* ignore */ }
  try { fs.rmSync(DIR, { recursive: true, force: true }); } catch { /* ignore */ }
});

const officialEnv = (extra = {}) => ({ ...process.env, DEEPSEEK_API_KEY: 'sk-test-placeholder', TOMORROW_DS_FILES: '1', ...extra });
const RESUMÉ = '张三，产品经理，现在在网易工作。\n\n喜欢跑步，每周跑三次。对花生过敏。';

test('purpose 按文件类型选：纯文本/表格/电子书 → user_data；PDF/Word/PPT/图片 → text_recognition；带图需求 → rich_layout_recognition', () => {
  for (const [name, mime] of [['a.txt', 'text/plain'], ['a.csv', 'text/csv'], ['a.json', 'application/json'], ['书.epub', 'application/epub+zip']]) {
    assert.equal(DS.purposeForFile({ name, mime }), 'user_data', name);
  }
  for (const [name, mime] of [['简历.pdf', 'application/pdf'], ['简历.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'], ['汇报.pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation'], ['图.png', 'image/png']]) {
    assert.equal(DS.purposeForFile({ name, mime }), 'text_recognition', name);
  }
  assert.equal(DS.purposeForFile({ name: '简历.pdf', rich: true }), 'rich_layout_recognition');
  // 2026-12-15：对话图片 vision=true → user_data 走图像理解（deepseek-flash 直接看图）；默认仍 text_recognition（OCR 文本流）
  assert.equal(DS.purposeForFile({ name: '照片.jpg', mime: 'image/jpeg', vision: true }), 'user_data', '对话图片走视觉理解');
  assert.equal(DS.purposeForFile({ name: '照片.jpg', mime: 'image/jpeg' }), 'text_recognition', '默认提字用途保持');
  assert.equal(DS.purposeForFile({ name: '未知.bin' }), 'text_recognition', '未知类型交官方判断');
  assert.equal(DS.fileKind({ mime: 'application/pdf' }), 'pdf');
  assert.equal(DS.fileKind({ format: 'docx' }), 'word');
});

test('文件引用：Chat Completions 用扁平 file 块；空 id 不产生引用；文本+引用拼成 content 数组', () => {
  assert.deepEqual(DS.documentPart('file-1'), { type: 'file', file_id: 'file-1' });
  assert.equal(DS.documentPart(''), null);
  assert.equal(DS.userContentWithDocuments('看看这份', []), '看看这份', '没有引用时形状不变');
  assert.deepEqual(DS.userContentWithDocuments('看看这份', ['file-1']), [
    { type: 'text', text: '看看这份' },
    { type: 'file', file_id: 'file-1' },
  ]);
});

test('multipart 顺序：purpose 在前、file 在后（官方要求）；文件名/mime 如实', () => {
  const form = DS.buildUploadForm({ buffer: Buffer.from('%PDF-1.4'), name: '简历.pdf', mime: 'application/pdf', purpose: 'text_recognition' });
  const entries = [...form.entries()];
  assert.deepEqual(entries.map(([k]) => k), ['purpose', 'file']);
  assert.equal(entries[0][1], 'text_recognition');
  assert.equal(entries[1][1].name, '简历.pdf');
  assert.equal(entries[1][1].type, 'application/pdf');
});

test('上传正例：POST {base}/files、Bearer 鉴权、回 file_id/purpose/bytes', async () => {
  let seen = null;
  const fetchImpl = async (url, opts) => {
    seen = { url, opts };
    return new Response(JSON.stringify({ id: 'file_abc', object: 'file', bytes: 8, filename: '简历.pdf', purpose: 'text_recognition' }), { status: 200 });
  };
  const r = await DS.uploadFile({ buffer: Buffer.from('%PDF-1.4'), name: '简历.pdf', mime: 'application/pdf', purpose: 'text_recognition', env: officialEnv(), fetchImpl });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.fileId, 'file_abc');
  assert.equal(r.purpose, 'text_recognition');
  assert.equal(r.bytes, 8);
  assert.equal(seen.url, 'http://127.0.0.1:' + PORT + '/files');
  assert.equal(seen.opts.method, 'POST');
  assert.equal(seen.opts.headers.Authorization, 'Bearer sk-test-placeholder');
  const keys = [...seen.opts.body.entries()].map(([k]) => k);
  assert.deepEqual(keys, ['purpose', 'file']);
});

test('上传负例：鉴权/超限/加密/限流/5xx/网络/超时/坏回执都回显式 code，不抛', async () => {
  const buf = Buffer.from('%PDF');
  const base = { buffer: buf, name: 'a.pdf', mime: 'application/pdf', purpose: 'text_recognition', env: officialEnv() };
  const withRes = (status, body) => async () => new Response(body, { status });
  assert.equal((await DS.uploadFile({ ...base, fetchImpl: withRes(401, '{"error":{"message":"bad key"}}') })).code, 'auth_error');
  assert.equal((await DS.uploadFile({ ...base, fetchImpl: withRes(413, '{"error":{"message":"too large"}}') })).code, 'too_large');
  assert.equal((await DS.uploadFile({ ...base, fetchImpl: withRes(400, '{"error":{"message":"file is encrypted, password required"}}') })).code, 'encrypted');
  assert.equal((await DS.uploadFile({ ...base, fetchImpl: withRes(400, '{"error":{"message":"unsupported file format"}}') })).code, 'unsupported');
  assert.equal((await DS.uploadFile({ ...base, fetchImpl: withRes(429, '{"error":{"message":"rate limit"}}') })).code, 'rate_limited');
  assert.equal((await DS.uploadFile({ ...base, fetchImpl: withRes(500, 'oops') })).code, 'unavailable');
  assert.equal((await DS.uploadFile({ ...base, fetchImpl: async () => { throw new Error('fetch failed'); } })).code, 'unavailable');
  assert.equal((await DS.uploadFile({ ...base, fetchImpl: async () => { const e = new Error('aborted'); e.name = 'AbortError'; throw e; } })).code, 'timeout');
  assert.equal((await DS.uploadFile({ ...base, fetchImpl: withRes(200, '<html>not json</html>') })).code, 'bad_response');
  assert.equal((await DS.uploadFile({ ...base, purpose: 'nope' })).code, 'invalid_input');
  assert.equal((await DS.uploadFile({ ...base, buffer: Buffer.alloc(0) })).code, 'empty');
  assert.equal(DS.DS_FILES_MAX_BYTES, 100 * 1024 * 1024, '官方上限 100 MiB');
});

test('开关：无 sk- 密钥或 TOMORROW_DS_FILES=0 → 不上官方（自动本地）；有密钥默认开', () => {
  assert.equal(DS.filesEnabled({ DEEPSEEK_API_KEY: '' }), false);
  assert.equal(DS.filesEnabled({ DEEPSEEK_API_KEY: 'x' }), false);
  assert.equal(DS.filesEnabled({ DEEPSEEK_API_KEY: 'sk-1', TOMORROW_DS_FILES: '0' }), false);
  assert.equal(DS.filesEnabled({ DEEPSEEK_API_KEY: 'sk-1' }), true);
});

test('memory/files 正例：官方 file_id + 对话引用抽取（一次调用、不再分段）；写明直写、推断待确认', async () => {
  const actor = 'ds-mf-ok';
  const calls = [];
  const request = async ({ messages }) => {
    const last = messages[messages.length - 1];
    calls.push(last.content);
    return { ok: true, value: { memories: [
      { content: '用户在网易工作', subject: 'self', basis: 'said', evidence: '现在在网易工作' },
      { content: '用户很注重健康', subject: 'self', basis: 'guess', evidence: '喜欢跑步' },
    ] } };
  };
  let uploaded = null;
  const upload = async (args) => { uploaded = args; return { ok: true, fileId: 'file-mem-1', purpose: args.purpose }; };
  const r = await M.addMemoryFileBinary(actor, { name: '简历.pdf', mime: 'application/pdf', base64: Buffer.from('%PDF-1.4 x').toString('base64') },
    { env: officialEnv(), request, upload, parse: async () => ({ ok: true, text: RESUMÉ, format: 'pdf', mime: 'application/pdf', bytes: 9 }) });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(uploaded.purpose, 'text_recognition', 'PDF → text_recognition');
  assert.equal(r.file.fileRef, 'file-mem-1');
  const done = await M.memoryFileJob(r.file.fileId);
  assert.equal(done.ok, true, JSON.stringify(done));
  assert.equal(calls.length, 1, '官方引用一次读整份，不分 800 字段');
  const content = calls[0];
  assert.ok(Array.isArray(content), 'user content 是数组');
  assert.deepEqual(content[1], { type: 'file', file_id: 'file-mem-1' });
  assert.match(content[0].text, /简历\.pdf/);
  const facts = createMemoryStore().list({ actor, scope: 'global' }).items;
  assert.deepEqual(facts.map((f) => [f.text, f.source]), [['用户在网易工作', '文件 · 简历.pdf']]);
  assert.ok(listPending(actor).some((p) => p.text === '用户很注重健康'), '推断进待确认');
  const one = M.getMemoryFile(actor, r.file.fileId);
  assert.equal(one.text, RESUMÉ, '本地解析成功时正文仍可看（只作展示/回退）');
  assert.equal(one.fileRef, 'file-mem-1');
});

test('memory/files 回退：官方失败（401）→ 本地解析照旧，记录如实标 via=local + fallback', async () => {  const actor = 'ds-mf-fallback';
  const calls = [];
  const request = async ({ messages }) => {
    calls.push(messages[messages.length - 1].content);
    return { ok: true, value: { memories: [{ content: '用户对花生过敏', subject: 'self', basis: 'said', evidence: '对花生过敏' }] } };
  };
  const r = await M.addMemoryFileBinary(actor, { name: '简历.txt', mime: 'text/plain', base64: Buffer.from(RESUMÉ).toString('base64') },
    { env: officialEnv(), request, upload: async () => ({ ok: false, code: 'auth_error', message: 'bad key' }) });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.file.via, 'local');
  assert.equal(r.file.fallback, 'auth_error');
  assert.equal(r.file.fileRef, undefined);
  await M.memoryFileJob(r.file.fileId);
  assert.equal(calls.length, 1);
  assert.equal(typeof calls[0], 'string', '回退本地文本路径，content 仍是字符串');
  assert.match(calls[0], /网易/);
});

test('memory/files 官方成功、本地装不上解析器：不落文字也能读（file_id 引用）', async () => {
  const actor = 'ds-mf-nodeps';
  const request = async ({ messages }) => {
    const content = messages[messages.length - 1].content;
    assert.ok(Array.isArray(content) && content[1].type === 'file');
    return { ok: true, value: { memories: [{ content: '用户是产品经理', subject: 'self', basis: 'said', evidence: '产品经理' }] } };
  };
  const r = await M.addMemoryFileBinary(actor, { name: '简历.docx', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', base64: Buffer.from('PK').toString('base64') },
    { env: officialEnv(), request, upload: async () => ({ ok: true, fileId: 'file-mem-2', purpose: 'text_recognition' }), parse: async () => ({ ok: false, code: 'parse_failed', message: '解析器不可用' }) });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.file.chars, 0);
  const done = await M.memoryFileJob(r.file.fileId);
  assert.equal(done.ok, true, JSON.stringify(done));
  assert.equal(createMemoryStore().list({ actor, scope: 'global' }).items[0].text, '用户是产品经理');
  assert.equal(M.listMemoryFiles(actor).items[0].via, 'deepseek');
});

test('memory/files 负例：官方与本地都失败 → 原错误码、不落记录；超 5 MiB 不触发上传', async () => {
  const actor = 'ds-mf-neg';
  let uploads = 0;
  const both = await M.addMemoryFileBinary(actor, { name: '加密.pdf', mime: 'application/pdf', base64: Buffer.from('%PDF-1.4 x').toString('base64') },
    { env: officialEnv(), upload: async () => { uploads++; return { ok: false, code: 'auth_error' }; }, parse: async () => ({ ok: false, code: 'encrypted', message: '这份 PDF 有密码保护' }) });
  assert.equal(both.code, 'encrypted');
  assert.equal(uploads, 1, '官方先试过');
  const big = await M.addMemoryFileBinary(actor, { name: 'big.pdf', mime: 'application/pdf', base64: Buffer.alloc(5 * 1024 * 1024 + 1, 0x41).toString('base64') },
    { env: officialEnv(), upload: async () => { uploads++; return { ok: true, fileId: 'nope' }; } });
  assert.equal(big.code, 'too_large');
  assert.equal(uploads, 1, '入口上限先拒，不烧官方解析');
  const unsupported = await M.addMemoryFileBinary(actor, { name: '表.xlsx', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', base64: Buffer.from('PK').toString('base64') },
    { env: { ...process.env, DEEPSEEK_API_KEY: '' }, parse: async () => ({ ok: false, code: 'unsupported', message: 'Excel 暂不支持' }) });
  assert.equal(unsupported.code, 'unsupported');
  assert.equal(M.listMemoryFiles(actor).items.length, 0, '失败不落记录');
});

test('对话附件正例：上传官方成功（本地解析失败也行）→ 对话引用 file part → 自动用 deepseek-flash 回答', async () => {
  const actor = 'ds-chat-ok';
  const env = officialEnv();
  const added = await C.addChatFile(actor, { name: '简历.pdf', mime: 'application/pdf', base64: Buffer.from('%PDF-1.4 x').toString('base64') }, {
    env, nowMs: Date.parse('2026-12-10T02:00:00Z'),
    upload: async () => ({ ok: true, fileId: 'file-chat-1', purpose: 'text_recognition' }),
    parse: async () => ({ ok: false, code: 'parse_failed', message: '本地解析器不可用' }),
  });
  assert.equal(added.ok, true, JSON.stringify(added));
  assert.equal(added.file.fileRef, 'file-chat-1');
  const attached = C.attachToTurn(actor, [added.file.fileId], 'main', { env, nowMs: Date.parse('2026-12-10T02:00:01Z') });
  assert.equal(attached.ok, true);
  const ctx = C.chatFilesContext(actor, 'main', attached.files, { env, nowMs: Date.parse('2026-12-10T02:00:01Z') });
  assert.deepEqual(ctx.currentDocs, [{ fileId: 'file-chat-1', name: '简历.pdf' }]);
  assert.equal(ctx.currentText, '', '官方引用不再重复贴正文');

  const history = [{ role: 'user', content: '帮我看看这份简历\n〔附件：简历.pdf · PDF · 9 B〕' }];
  const before = JSON.stringify(history);
  const reply = REPLY.prepareReply({ history, taskTurns: null, replay: null, memory: null, noTools: true, attachmentContext: ctx });
  assert.equal(JSON.stringify(history), before, '不改落库历史');
  const lastUser = [...reply.messages].reverse().find((m) => m.role === 'user');
  assert.ok(Array.isArray(lastUser.content), '真实模型路径 content 变成数组');
  assert.deepEqual(lastUser.content.find((p) => p.type === 'file'), { type: 'file', file_id: 'file-chat-1' });

  const answer = await LLM.complete({ messages: reply.messages });
  assert.equal(answer.ok === false ? answer.code : 'ok', 'ok', JSON.stringify(answer));
  const wire = captured.at(-1);
  assert.equal(wire.url, '/chat/completions');
  assert.equal(wire.body.model, 'deepseek-flash', '带 file part 的请求自动用支持文件引用的 deepseek-flash（chat 模型会 422）');
  const wireLast = wire.body.messages[wire.body.messages.length - 1];
  assert.ok(Array.isArray(wireLast.content));
  assert.deepEqual(wireLast.content[1], { type: 'file', file_id: 'file-chat-1' });
  assert.match(answer.content, /张三，产品经理/);
  assert.equal(REPLY.messageText(lastUser.content).includes('帮我看看这份简历'), true);
});

test('对话附件回退：官方失败 + 本地成功 → 仍贴文本；两路都失败 → 原错误码', async () => {
  const actor = 'ds-chat-fallback';
  const env = officialEnv();
  const ok = await C.addChatFile(actor, { name: '笔记.md', mime: 'text/plain', base64: Buffer.from('周五交季度报告').toString('base64') }, {
    env, upload: async () => ({ ok: false, code: 'timeout', message: '超时' }),
    parse: async () => ({ ok: true, text: '周五交季度报告', format: 'txt', mime: 'text/plain', bytes: 24 }),
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.file.via, 'local');
  assert.equal(ok.file.fallback, 'timeout');
  const attached = C.attachToTurn(actor, [ok.file.fileId], 'main', { env });
  const ctx = C.chatFilesContext(actor, 'main', attached.files, { env });
  assert.equal(ctx.currentDocs, undefined);
  assert.match(ctx.currentText, /周五交季度报告/);

  const bad = await C.addChatFile(actor, { name: '坏.pdf', mime: 'application/pdf', base64: Buffer.from('%PDF').toString('base64') }, {
    env, upload: async () => ({ ok: false, code: 'unsupported' }), parse: async () => ({ ok: false, code: 'parse_failed', message: '坏了' }),
  });
  assert.equal(bad.code, 'parse_failed');
});

test('memory/files 上传的文件可在后续对话里引用：mf- id → file part，不重新上传/不重新解析', async () => {
  const actor = 'ds-mf-chat-ref';
  const request = async () => ({ ok: true, value: { memories: [{ content: '用户在网易工作', subject: 'self', basis: 'said', evidence: '现在在网易工作' }] } });
  let uploads = 0;
  const r = await M.addMemoryFileBinary(actor, { name: '简历.pdf', mime: 'application/pdf', base64: Buffer.from('%PDF-1.4 x').toString('base64') }, {
    env: officialEnv(), request,
    upload: async () => { uploads++; return { ok: true, fileId: 'file-mem-chat', purpose: 'text_recognition' }; },
    parse: async () => ({ ok: false, code: 'parse_failed', message: '本地解析器不可用' }),
  });
  assert.equal(r.ok, true);
  await M.memoryFileJob(r.file.fileId);
  assert.equal(uploads, 1, '上传时只调一次官方');

  const env = officialEnv();
  const attached = C.attachToTurn(actor, [r.file.fileId], 'main', { env });
  assert.equal(attached.ok, true, JSON.stringify(attached));
  assert.equal(attached.files[0].dsFileId, 'file-mem-chat');
  assert.match(attached.markers, /〔附件：简历\.pdf/);
  const ctx = C.chatFilesContext(actor, 'main', attached.files, { env });
  assert.deepEqual(ctx.currentDocs, [{ fileId: 'file-mem-chat', name: '简历.pdf' }]);
  const reply = REPLY.prepareReply({ history: [{ role: 'user', content: '按我上传的简历说说我的经历' }], taskTurns: null, replay: null, memory: null, noTools: true, attachmentContext: ctx });
  const lastUser = [...reply.messages].reverse().find((m) => m.role === 'user');
  assert.deepEqual(lastUser.content.find((p) => p.type === 'file'), { type: 'file', file_id: 'file-mem-chat' });
  assert.equal(uploads, 1, '后续对话引用不重复上传');
  assert.equal(C.attachToTurn('other-actor', [r.file.fileId], 'main', { env }).code, 'not_found', '别人的文件不认');
});
