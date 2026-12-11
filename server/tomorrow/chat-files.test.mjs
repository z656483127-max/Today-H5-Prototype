// 对话附件（12-10，对齐 Today「附件先上传拿 fileRef，再随消息发」+ Muse「发之前可撤回」）：
// 上传解析 → 存 7 天副本 → 发消息只带 fileId → 文件全文只进发给模型的副本，对话记录里只有「〔附件：…〕」一行；
// 同一对话 24 小时内接着问也能看到；别人的、过期的、超过 3 份的整轮拒；前端标记与服务端标记交叉验同一个格式。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import {
  addChatFile, attachToTurn, chatFilesContext, fileMarker, FILE_MARKER_RE, sizeLabel,
  CHAT_FILE_PROMPT_CHARS, CHAT_FILE_EARLIER_CHARS, CHAT_FILE_TTL_MS,
} from './application/chatFiles.js';
import { prepareReply } from './chat/reply.js';
import { POST as uploadRoute } from '../../app/api/tomorrow/conversations/files/route.js';
import { tomorrowPageSource } from '../../scripts/lib/page-source.mjs';

const envAt = () => ({ STORE_DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'chatfiles-')) });
const T0 = Date.parse('2026-12-10T02:00:00Z');
const fakeParse = (out) => async () => out;

test('上传：纯文本直接收；附件走解析（格式/字节如实）；解析的错误原样带回、不落记录；空文字 → no_text', async () => {
  const env = envAt();
  const a = await addChatFile('own-1', { name: '笔记.md', text: '周五交季度报告，十点前' }, { env, nowMs: T0 });
  assert.equal(a.ok, true); assert.equal(a.file.format, 'txt'); assert.match(a.file.fileId, /^cf-/);
  const b = await addChatFile('own-1', { name: '简历.pdf', mime: 'application/pdf', base64: Buffer.from('%PDF-x').toString('base64') },
    { env, nowMs: T0, parse: fakeParse({ ok: true, text: '陈默，产品经理，八年经验', format: 'pdf', mime: 'application/pdf', bytes: 120000 }) });
  assert.equal(b.ok, true); assert.equal(b.file.format, 'pdf'); assert.equal(b.file.bytes, 120000); assert.equal(b.file.text, undefined, '回给前端的摘要不带全文');
  const enc = await addChatFile('own-1', { name: '加密.pdf', base64: Buffer.from('%PDF').toString('base64') }, { env, nowMs: T0, parse: fakeParse({ ok: false, code: 'encrypted', message: '加密' }) });
  assert.deepEqual([enc.ok, enc.code], [false, 'encrypted']);
  const scan = await addChatFile('own-1', { name: '扫描.pdf', base64: Buffer.from('%PDF').toString('base64') }, { env, nowMs: T0, parse: fakeParse({ ok: true, text: ' ', format: 'pdf', bytes: 9 }) });
  assert.deepEqual([scan.ok, scan.code], [false, 'no_text']);
  assert.equal((await addChatFile('own-1', { name: 'a/b.txt', text: 'xx' }, { env })).code, 'invalid_input');
  assert.equal((await addChatFile('own-1', { name: 'a.txt', text: 'xx', base64: 'eHg=' }, { env })).code, 'invalid_input');
  assert.equal((await addChatFile('own-1', { name: 'a.txt', text: 'xx' }, { env: { ...env, TOMORROW_CHAT_FILES: '0' } })).code, 'disabled');
  const saved = JSON.parse(fs.readFileSync(path.join(env.STORE_DATA_DIR, 'chat-files.json'), 'utf8'));
  assert.equal(saved.files.length, 2, '失败的不落记录');
});

test('发消息：只认本人、没过期的 fileId；最多 3 份；标记一行进对话记录；别人的/过期的整轮拒', async () => {
  const env = envAt();
  const f = (await addChatFile('own-1', { name: '方案 v2.docx', base64: 'UEs=' }, { env, nowMs: T0, parse: fakeParse({ ok: true, text: '第一章 目标……', format: 'docx', bytes: 1288490 }) })).file;
  const r = attachToTurn('own-1', [f.fileId], 'main', { env, nowMs: T0 + 1000 });
  assert.equal(r.ok, true);
  assert.equal(r.markers, '〔附件：方案 v2.docx · Word · 1.2 MB〕');
  assert.match(r.markers, FILE_MARKER_RE);
  assert.equal(attachToTurn('own-2', [f.fileId], 'main', { env, nowMs: T0 }).code, 'not_found', '别人的 fileId 不认');
  assert.equal(attachToTurn('own-1', [f.fileId], 'main', { env, nowMs: T0 + CHAT_FILE_TTL_MS + 1 }).code, 'not_found', '过期');
  assert.equal(attachToTurn('own-1', ['x', 'y'], 'main', { env }).code, 'invalid_input');
  const ids = ['a', 'b', 'c', 'd'].map(() => 'cf-00000000-0000-4000-8000-000000000000');
  assert.equal(attachToTurn('own-1', ids, 'main', { env }).code, 'invalid_input', '超过 3 份');
  assert.deepEqual(attachToTurn('own-1', undefined, 'main', { env }), { ok: true, files: [], markers: '' }, '不带附件 = 原样');
  assert.equal(sizeLabel(900), '900 B'); assert.equal(sizeLabel(2048), '2 KB'); assert.equal(sizeLabel(5 * 1048576), '5 MB');
});

test('给模型看的：本轮文件全文（到上限）+ 同一对话 24 小时内发过的开头；别的对话、超过 24 小时的不带', async () => {
  const env = envAt();
  const long = '甲'.repeat(CHAT_FILE_PROMPT_CHARS + 500);
  const now = (await addChatFile('own-1', { name: '长文.txt', text: long }, { env, nowMs: T0 })).file;
  const before = (await addChatFile('own-1', { name: '昨天的.txt', text: '乙'.repeat(CHAT_FILE_EARLIER_CHARS + 10) }, { env, nowMs: T0 - 3600e3 })).file;
  const other = (await addChatFile('own-1', { name: '旁聊的.txt', text: '丙丙丙' }, { env, nowMs: T0 - 3600e3 })).file;
  const old = (await addChatFile('own-1', { name: '前天的.txt', text: '丁丁丁' }, { env, nowMs: T0 - 30 * 3600e3 })).file;
  attachToTurn('own-1', [before.fileId], 'main', { env, nowMs: T0 - 3600e3 });
  attachToTurn('own-1', [other.fileId], 'side-1', { env, nowMs: T0 - 3600e3 });
  attachToTurn('own-1', [old.fileId], 'main', { env, nowMs: T0 - 30 * 3600e3 });
  const cur = attachToTurn('own-1', [now.fileId], 'main', { env, nowMs: T0 });
  const ctx = chatFilesContext('own-1', 'main', cur.files, { env, nowMs: T0 });
  assert.match(ctx.currentText, /【附件「长文\.txt」（文本，20500 字，下面只是开头 20000 字）】/);
  assert.equal((ctx.currentText.match(/甲/g) || []).length, CHAT_FILE_PROMPT_CHARS);
  assert.match(ctx.earlierText, /昨天的\.txt/);
  assert.equal((ctx.earlierText.match(/乙/g) || []).length, CHAT_FILE_EARLIER_CHARS);
  assert.doesNotMatch(ctx.earlierText, /旁聊的|前天的|长文/, '别的对话、超 24 小时、本轮已带的都不重复给');
  const none = chatFilesContext('own-1', 'side-2', [], { env, nowMs: T0 });
  assert.deepEqual(none, { currentText: '', earlierText: '' });
});

test('prepareReply：本轮文件贴在最新一条用户消息后面（只进发给模型的副本）；之前发过的进本轮事实', () => {
  const history = [{ role: 'user', content: '昨天聊的' }, { role: 'assistant', content: '好' }, { role: 'user', content: '帮我看看这份文件\n〔附件：简历.pdf · PDF · 120 KB〕' }];
  const keep = JSON.stringify(history);
  const r = prepareReply({ history, taskTurns: null, replay: null, memory: null, noTools: true,
    attachmentContext: { currentText: '【附件「简历.pdf」（PDF，12 字）】\n陈默，产品经理\n【附件「简历.pdf」到此为止】', earlierText: '【本对话里他之前发过的文件】\n【附件「旧.txt」】乙' } });
  const users = r.messages.filter((m) => m.role === 'user');
  assert.match(users[users.length - 1].content, /〔附件：简历\.pdf · PDF · 120 KB〕\n\n【附件「简历\.pdf」/);
  assert.match(users[users.length - 1].content, /陈默，产品经理/);
  assert.doesNotMatch(users[0].content, /陈默/, '只贴最新一条');
  assert.match(r.messages[0].content, /本对话里他之前发过的文件/);
  assert.equal(JSON.stringify(history), keep, '不改原历史（落库的那份不变）');
  const plain = prepareReply({ history: [{ role: 'user', content: '你好' }], taskTurns: null, replay: null, memory: null, noTools: true });
  assert.doesNotMatch(JSON.stringify(plain.messages), /附件/, '没附件请求形状不变');
});

test('上传路由：200 chat_file；解析错误 → chat_files.<code> + 对应状态码', async () => {
  const req = (body) => new Request('http://x/api/tomorrow/conversations/files', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const session = () => ({ ok: true, actor: 'own-1', headers: {} });
  const ok = await uploadRoute(req({ name: 'a.txt', text: 'hi there' }), { ownerWriteSession: session, addChatFile: async () => ({ ok: true, file: { fileId: 'cf-1', name: 'a.txt', format: 'txt' } }) });
  assert.equal(ok.status, 200); assert.equal((await ok.json()).object, 'chat_file');
  const bad = await uploadRoute(req({ name: 'a.pdf', base64: 'x' }), { ownerWriteSession: session, addChatFile: async () => ({ ok: false, code: 'encrypted', message: '加密' }) });
  assert.equal(bad.status, 422); assert.equal((await bad.json()).code, 'chat_files.encrypted');
});

test('前端接线：输入框上方暂存可撤回、发送只带 fileId、历史标记画成小条（与服务端标记同一格式）；带附件这轮直接聊', async () => {
  const html = tomorrowPageSource();
  assert.match(html, /attachments: !voice && window\.__v4TakeAttach \? window\.__v4TakeAttach\(userWrap\) : undefined/);
  assert.match(html, /var v = window\.__v4ComposerText \? window\.__v4ComposerText\(composerInput\.value\.trim\(\)\)/);
  assert.match(html, /var mi = att \? null : memoryIntent\(text\)/);
  assert.match(html, /qaAnswer \|\| att \? Promise\.resolve\("chat"\)/);
  const v4 = fs.readFileSync(new URL('../../public/tomorrow-v4.js', import.meta.url), 'utf8');
  assert.match(v4, /api\('POST', 'conversations\/files', body\)/);
  assert.match(v4, /data-att-x=/, '可撤回');
  assert.match(v4, /api\('POST', 'memory\/files', body\)/, '读进记忆也收 PDF/Word（base64）');
  assert.doesNotMatch(v4, /现在只能读纯文本文件/);
  // 交叉验：服务端写进对话记录的标记，前端的正则能认出来并拆出 名字/格式/大小
  const reSrc = /var ATT_MARK_RE = (\/.*\/g);/.exec(v4)[1];
  const re = vm.runInNewContext(reSrc);
  const marker = fileMarker({ name: '方案 v2.docx', format: 'docx', bytes: 1288490 });
  const m = re.exec('帮我看看\n' + marker);
  assert.deepEqual([m[1], m[2], m[3]], ['方案 v2.docx', 'Word', '1.2 MB']);
  const route = fs.readFileSync(new URL('../../app/api/chat/route.js', import.meta.url), 'utf8');
  assert.match(route, /said\.trim\(\) \+ \(attached\.markers \? '\\n' \+ attached\.markers : ''\)/);
  const chat = fs.readFileSync(new URL('./application/chat.js', import.meta.url), 'utf8');
  assert.match(chat, /〔附件：\[\^〔〕\\n\]\{1,120\}〕/, '附件那一行不进自动记忆');
});

test('坏 PDF：不论解析器是真包还是加载失败，都回 parse_failed（不抛、不 500）', async () => {
  const { parseFileToText } = await import('./memory/fileParse.js');
  const r = await parseFileToText({ buffer: Buffer.from('%PDF-1.4 fake'), mime: 'application/pdf', name: '坏.pdf' });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'parse_failed');
});

test('卡片素材：带附件的用户消息接上文件开头（不然文件里的事只在助手回复里，会被当成助手的说法打回）', async () => {
  const { withFileExcerpt } = await import('../tck/sources/conversation.mjs');
  const fact = { id: 'conv:main:u1', text: '下周最要紧的是哪件？\n〔附件：周报.md · 文本 · 526 B〕', meta: { role: 'user' } };
  const out = withFileExcerpt(fact, 'own-1', 'main', (a, c, n) => (a === 'own-1' && c === 'main' && n === '周报.md' ? '12 月 12 日上午十点前交季度报告终稿' : null));
  assert.match(out.text, /（他发的文件「周报\.md」开头：12 月 12 日上午十点前交季度报告终稿）/);
  assert.equal(withFileExcerpt({ ...fact, meta: { role: 'assistant' } }, 'own-1', 'main', () => 'x').text, fact.text, '助手消息不接');
  assert.equal(withFileExcerpt(fact, 'own-1', 'main', () => null).text, fact.text, '副本过期了就保持原样');
});

test('合并口径（方案 A）：官方 Files API 收下的图片不再另付 OCR；官方失败才走本地/OCR 兜底', async () => {
  const env = { ...envAt(), DEEPSEEK_API_KEY: 'sk-test', TOMORROW_DS_FILES: '1' };
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
  let ocrCalls = 0;
  const ocr = async () => { ocrCalls++; return { ok: true, text: '便签：周五交报告', pageCount: 1, billing: { pages: 1 } }; };
  const ok = await addChatFile('own-1', { name: '便签.png', mime: 'image/png', base64: png.toString('base64') },
    { env, upload: async () => ({ ok: true, fileId: 'file-1', purpose: 'text_recognition' }), ocr });
  assert.equal(ok.ok, true); assert.equal(ok.file.fileRef, 'file-1'); assert.equal(ocrCalls, 0, '官方收下了，不重复 OCR');
  const fb = await addChatFile('own-1', { name: '便签2.png', mime: 'image/png', base64: png.toString('base64') },
    { env, upload: async () => ({ ok: false, code: 'unavailable' }), ocr });
  assert.equal(fb.ok, true); assert.equal(ocrCalls, 1, '官方失败 → OCR 兜底'); assert.equal(fb.file.ocr, true);
});

test('撤回附件：没发出的副本立即删（不留全文到 7 天）；已发出的不删（409）；别人的删不到；前端 × 与「读完前已撤」都调删除', async () => {
  const { removeChatFile } = await import('./application/chatFiles.js');
  const { DELETE } = await import('../../app/api/tomorrow/conversations/files/[id]/route.js');
  const env = envAt();
  const a = (await addChatFile('own-1', { name: 'a.txt', text: '草稿内容' }, { env, nowMs: T0 })).file;
  const b = (await addChatFile('own-1', { name: 'b.txt', text: '发出去的' }, { env, nowMs: T0 })).file;
  attachToTurn('own-1', [b.fileId], 'main', { env, nowMs: T0 });
  assert.deepEqual(removeChatFile('own-2', a.fileId, { env }), { ok: true, removed: false }, '别人的删不到');
  assert.deepEqual(removeChatFile('own-1', a.fileId, { env }), { ok: true, removed: true });
  assert.equal(removeChatFile('own-1', b.fileId, { env }).code, 'in_use');
  const left = JSON.parse(fs.readFileSync(path.join(env.STORE_DATA_DIR, 'chat-files.json'), 'utf8')).files.map((f) => f.name);
  assert.deepEqual(left, ['b.txt']);
  const res = await DELETE(new Request('http://x/api/tomorrow/conversations/files/x', { method: 'DELETE' }), { params: Promise.resolve({ id: 'cf-bad' }) },
    { ownerWriteSession: () => ({ ok: true, actor: 'own-1', headers: {} }) });
  assert.equal(res.status, 400);
  const v4 = fs.readFileSync(new URL('../../public/tomorrow-v4.js', import.meta.url), 'utf8');
  assert.match(v4, /api\('DELETE', 'conversations\/files\/' \+ encodeURIComponent\(a\.fileId\)\)/, '点 × 删服务端副本');
  assert.match(v4, /读的时候已经撤掉了：服务端刚存下的副本也删掉/);
});
