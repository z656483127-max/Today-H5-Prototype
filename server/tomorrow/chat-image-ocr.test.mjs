// 图片/扫描件 OCR（DeepSeek 官方 POST /v1/tools/ocr，2026-12-10）：
// 图片消息 → OCR 提取文字 → 拼进给模型的附件上下文（对话附件 / 读进记忆）；
// 正例：文件头嗅探、multipart 顺序、按页文字、多页标注、计费页数；
// 负例：没文字/空白图复读、坏文件、HEIC、超大、429/413/402、超时、未配置密钥；
// 边界：PDF 本地无文字才 OCR 兜底；parse_failed 不浪费 OCR；用户消息只留附件标记、不落全文。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import {
  OCR_ENDPOINT_PATH, OCR_MAX_BYTES, cleanOcrText, isNoiseText, ocrEnabled, ocrFile,
  sniffImage, sniffUnsupportedImage,
} from './memory/ocr.js';
import { parseUpload } from './application/uploadParse.js';
import { addChatFile, attachToTurn, chatFilesContext, fileMarker, FILE_MARKER_RE } from './application/chatFiles.js';
import { addMemoryFileBinary } from './application/memoryFiles.js';
import { POST as uploadRoute } from '../../app/api/tomorrow/conversations/files/route.js';
import { tomorrowPageSource } from '../../scripts/lib/page-source.mjs';

const T0 = Date.parse('2026-12-10T02:00:00Z');
const KEY_ENV = { DEEPSEEK_API_KEY: 'sk-test' };
const envAt = () => ({ STORE_DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'ocr-')), DEEPSEEK_API_KEY: 'sk-test' });

// 只需文件头：OCR 由测试替身返回，不会真的解码图片。
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(32, 1)]);
const GIF = Buffer.from('GIF89a' + 'x'.repeat(20));
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.from([0x20, 0, 0, 0]), Buffer.from('WEBPVP8 '), Buffer.alloc(16, 1)]);
const BMP = Buffer.concat([Buffer.from('BM'), Buffer.from([0x40, 0, 0, 0, 0, 0, 0, 0]), Buffer.alloc(40, 1)]);
const TIFF = Buffer.concat([Buffer.from([0x49, 0x49, 0x2a, 0x00]), Buffer.alloc(16, 1)]);
const HEIC = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypheic'), Buffer.alloc(24, 1)]);

const ocrOk = (text, extra = {}) => ({
  ok: true, id: 'ocr-test', purpose: 'text_recognition', pageCount: 1,
  pages: [{ index: 0, text, finishReason: 'stop' }], text,
  usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
  truncatedPages: [], emptyPages: [],
  billing: { pages: 1, cnyPerKPage: 1.5, estimatedCny: 0.0015 }, ...extra,
});

const fakeFetch = (handler) => {
  const calls = [];
  const fn = async (url, init) => { calls.push({ url, init }); return handler(url, init); };
  fn.calls = calls;
  return fn;
};

test('嗅探：支持 PNG/JPEG/GIF/WebP/BMP/TIFF；HEIC 另识别；文本/PDF 不算图片', () => {
  assert.deepEqual(sniffImage(PNG), { format: 'png', mime: 'image/png' });
  assert.equal(sniffImage(JPEG).mime, 'image/jpeg');
  assert.equal(sniffImage(GIF).mime, 'image/gif');
  assert.equal(sniffImage(WEBP).mime, 'image/webp');
  assert.equal(sniffImage(BMP).mime, 'image/bmp');
  assert.equal(sniffImage(TIFF).mime, 'image/tiff');
  assert.equal(sniffImage(Buffer.from('%PDF-1.4')), null);
  assert.equal(sniffImage(Buffer.from('hello')), null);
  assert.equal(sniffUnsupportedImage(HEIC), 'heic');
  assert.equal(sniffUnsupportedImage(PNG), null);
});

test('OCR 文字清洗：ref/box 标记去掉、保留正文；空白图复读字判为噪声，正常短句不误杀', () => {
  assert.equal(cleanOcrText('<｜ref｜>标题<｜/ref｜><｜box｜>[[52, 40, 948, 96]]<｜/box｜>\n正文'), '标题\n正文');
  assert.equal(cleanOcrText('第一行\n\n\n\n第二行 '), '第一行\n\n第二行');
  assert.equal(isNoiseText('丼\n'.repeat(200)), true);
  assert.equal(isNoiseText('明天下午三点开会 Meeting 3PM'), false);
  assert.equal(isNoiseText('OK'), false, '短文本不判噪声');
});

test('未配置密钥/关闭开关：明确 ocr_unavailable / ocr_disabled，且不发请求', async () => {
  const fetchImpl = fakeFetch(() => new Response('{}'));
  const a = await ocrFile({ buffer: PNG, name: 'a.png', mime: 'image/png', env: {}, fetchImpl });
  assert.deepEqual([a.ok, a.code], [false, 'ocr_unavailable']);
  const b = await ocrFile({ buffer: PNG, name: 'a.png', mime: 'image/png', env: { ...KEY_ENV, TOMORROW_OCR_ENABLED: '0' }, fetchImpl });
  assert.deepEqual([b.ok, b.code], [false, 'ocr_disabled']);
  assert.equal(fetchImpl.calls.length, 0);
  assert.equal(ocrEnabled({ DEEPSEEK_API_KEY: 'k' }), true);
  assert.equal(ocrEnabled({ DEEPSEEK_API_KEY: 'k', TOMORROW_OCR_ENABLED: '0' }), false);
  assert.equal(ocrEnabled({}), false);
});

test('请求形状：POST /v1/tools/ocr、Bearer、multipart 顺序 purpose→file；响应前导换行也按 JSON 解析', async () => {
  const fetchImpl = fakeFetch(() => new Response('\n\n' + JSON.stringify({
    id: 'ocr-1', object: 'ocr.result', purpose: 'text_recognition', page_count: 1,
    pages: [{ index: 0, text: '明天下午三点开会', finish_reason: 'stop' }],
    usage: { input_tokens: 119, output_tokens: 10, total_tokens: 129 },
  }), { status: 200 }));
  const r = await ocrFile({ buffer: PNG, name: '照片.png', mime: 'image/png', env: KEY_ENV, fetchImpl });
  assert.equal(r.ok, true);
  assert.equal(r.text, '明天下午三点开会');
  assert.equal(r.pageCount, 1);
  assert.equal(r.billing.pages, 1);
  assert.equal(r.billing.cnyPerKPage, 1.5);
  assert.equal(fetchImpl.calls.length, 1);
  const { url, init } = fetchImpl.calls[0];
  assert.equal(url, 'https://api.deepseek.com' + OCR_ENDPOINT_PATH);
  assert.equal(init.method, 'POST');
  assert.equal(init.headers.Authorization, 'Bearer sk-test');
  assert.deepEqual([...init.body.keys()], ['purpose', 'file'], 'purpose 必须在 file 前');
  assert.equal(init.body.get('purpose'), 'text_recognition');
  assert.equal(init.body.get('file').name, '照片.png');
  assert.equal(init.body.get('file').type, 'image/png');
  assert.equal(init.body.get('file').size, PNG.length);
});

test('多页：按页标注、length 页标不完整、空白/复读页丢弃但仍按 page_count 计费', async () => {
  const fetchImpl = fakeFetch(() => Response.json({
    id: 'ocr-2', page_count: 3,
    pages: [
      { index: 0, text: '第一页正文', finish_reason: 'stop' },
      { index: 1, text: '', finish_reason: 'stop' },
      { index: 2, text: '第三页正文', finish_reason: 'length' },
    ],
    usage: { total_tokens: 99 },
  }));
  const r = await ocrFile({ buffer: PNG, name: 'a.png', mime: 'image/png', env: KEY_ENV, fetchImpl });
  assert.equal(r.ok, true);
  assert.match(r.text, /第 1 页\n第一页正文/);
  assert.match(r.text, /第 3 页\n第三页正文\n（本页识别达到输出上限，文字可能不完整）/);
  assert.deepEqual(r.emptyPages, [1]);
  assert.deepEqual(r.truncatedPages, [2]);
  assert.equal(r.billing.pages, 3);
});

test('负例：200 + body.error（坏图/密码）按消息分类；HTTP 429/413/402 按状态码分类', async () => {
  const bad = await ocrFile({
    buffer: Buffer.from('not-an-image'), name: 'bad.png', env: KEY_ENV,
    fetchImpl: fakeFetch(() => Response.json({ error: { message: 'Failed to recognize the file: the file format is not supported' } })),
  });
  assert.deepEqual([bad.ok, bad.code], [false, 'ocr_unsupported']);
  const enc = await ocrFile({
    buffer: Buffer.from('%PDF-1.4'), name: 'x.pdf', env: KEY_ENV,
    fetchImpl: fakeFetch(() => Response.json({ error: { message: 'The file is password-protected and cannot be processed.' } })),
  });
  assert.equal(enc.code, 'ocr_encrypted');

  for (const [status, code] of [[429, 'ocr_busy'], [413, 'ocr_too_large'], [402, 'ocr_balance'], [503, 'ocr_busy'], [504, 'ocr_timeout']]) {
    const r = await ocrFile({ buffer: PNG, name: 'a.png', env: KEY_ENV, fetchImpl: fakeFetch(() => new Response('', { status })) });
    assert.deepEqual([r.ok, r.code], [false, code], 'HTTP ' + status);
  }
});

test('负例：没文字/整页复读 → ocr_no_text；超时 → ocr_timeout；非 JSON → ocr_failed', async () => {
  const blank = await ocrFile({
    buffer: PNG, name: 'blank.png', env: KEY_ENV,
    fetchImpl: fakeFetch(() => Response.json({ page_count: 1, pages: [{ index: 0, text: '丼\n'.repeat(200), finish_reason: 'stop' }] })),
  });
  assert.deepEqual([blank.ok, blank.code], [false, 'ocr_no_text']);

  const timeoutFetch = (url, init) => new Promise((resolve, reject) => {
    init.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
  });
  // AbortSignal.timeout 的计时器不占事件循环（unref）：假 fetch 永不返回时 Linux 上进程会先空转退出 → 留一个占位计时器（cc 合并时 Linux 抓到）
  const keepAlive = setTimeout(() => {}, 5000);
  const timeout = await ocrFile({ buffer: PNG, name: 'a.png', env: KEY_ENV, fetchImpl: timeoutFetch, timeoutMs: 20 });
  clearTimeout(keepAlive);
  assert.deepEqual([timeout.ok, timeout.code], [false, 'ocr_timeout']);

  const broken = await ocrFile({ buffer: PNG, name: 'a.png', env: KEY_ENV, fetchImpl: fakeFetch(() => new Response('<html>502</html>', { status: 200 })) });
  assert.deepEqual([broken.ok, broken.code], [false, 'ocr_failed']);
});

test('上传解析：图片走 OCR（format=image、带页数/计费）；OCR 没字/未配置按原错误返回', async () => {
  const calls = [];
  const ocr = async (input) => { calls.push(input); return ocrOk('明天下午三点开会'); };
  const up = await parseUpload({ buffer: PNG, name: 'photo.png', mime: 'image/png' }, { env: KEY_ENV, ocr });
  assert.equal(up.ok, true);
  assert.equal(up.format, 'image');
  assert.equal(up.mime, 'image/png');
  assert.equal(up.text, '明天下午三点开会');
  assert.equal(up.pages, 1);
  assert.equal(up.ocr, true);
  assert.equal(up.billingPages, 1);
  assert.equal(calls[0].purpose, 'text_recognition');

  const noText = await parseUpload({ buffer: PNG, name: 'blank.png' }, { env: KEY_ENV, ocr: async () => ({ ok: false, code: 'ocr_no_text', message: '没字' }) });
  assert.deepEqual([noText.ok, noText.code], [false, 'ocr_no_text']);
  const unavailable = await parseUpload({ buffer: PNG, name: 'a.png' }, { env: {} });
  assert.deepEqual([unavailable.ok, unavailable.code], [false, 'ocr_unavailable']);
});

test('上传解析：HEIC 明确不支持；PDF 只有 no_text 才 OCR 兜底，parse_failed 不浪费识别', async () => {
  let called = 0;
  const ocr = async () => { called += 1; return ocrOk('扫描件里的字'); };
  const heic = await parseUpload({ buffer: HEIC, name: 'IMG_0001.HEIC' }, { env: KEY_ENV, ocr });
  assert.deepEqual([heic.ok, heic.code], [false, 'ocr_unsupported']);
  assert.match(heic.message, /HEIC/);
  assert.equal(called, 0);

  const pdf = Buffer.from('%PDF-1.4 fake');
  const fallback = await parseUpload({ buffer: pdf, name: 'scan.pdf', mime: 'application/pdf' }, {
    env: KEY_ENV, parse: async () => ({ ok: false, code: 'no_text', message: 'PDF 没字' }), ocr,
  });
  assert.equal(fallback.ok, true);
  assert.equal(fallback.format, 'pdf');
  assert.equal(fallback.ocr, true);
  assert.equal(fallback.text, '扫描件里的字');
  assert.equal(called, 1);

  const failed = await parseUpload({ buffer: pdf, name: 'bad.pdf' }, {
    env: KEY_ENV, parse: async () => ({ ok: false, code: 'parse_failed', message: '坏' }), ocr,
  });
  assert.deepEqual([failed.ok, failed.code], [false, 'parse_failed']);
  assert.equal(called, 1, 'parse_failed 不调 OCR');

  const disabled = await parseUpload({ buffer: pdf, name: 'scan.pdf' }, {
    env: {}, parse: async () => ({ ok: false, code: 'no_text', message: 'PDF 没字' }), ocr,
  });
  assert.deepEqual([disabled.ok, disabled.code], [false, 'no_text'], '未配置 OCR 时保留原 no_text');
  assert.equal(called, 1);
});

test('对话附件：图片上传存 OCR 文字与页数、标记为「图片」、上下文带「图片 OCR」；错误原样上抛', async () => {
  const env = envAt();
  const TEXT = '明天下午三点开会\nMeeting 3PM';
  const ocr = async () => ocrOk(TEXT);
  const a = await addChatFile('own-1', { name: 'photo.png', mime: 'image/png', base64: PNG.toString('base64') }, { env, nowMs: T0, ocr });
  assert.equal(a.ok, true);
  assert.equal(a.file.format, 'image');
  assert.equal(a.file.pages, 1);
  assert.equal(a.file.ocr, true);
  assert.equal(a.file.chars, TEXT.length);
  assert.equal(a.file.text, undefined, '回前端的摘要不带全文');
  const marker = fileMarker({ name: 'photo.png', format: 'image', bytes: PNG.length });
  assert.match(marker, /^〔附件：photo\.png · 图片 · [0-9.]+ B〕$/);
  const m = FILE_MARKER_RE.exec(marker);
  assert.deepEqual([m[1], m[2], m[3]], ['photo.png', '图片', PNG.length + ' B']);

  const turn = attachToTurn('own-1', [a.file.fileId], 'main', { env, nowMs: T0 + 1000 });
  assert.equal(turn.ok, true);
  assert.match(turn.markers, FILE_MARKER_RE);
  const ctx = chatFilesContext('own-1', 'main', turn.files, { env, nowMs: T0 + 1000 });
  assert.match(ctx.currentText, new RegExp('【附件「photo\\.png」（图片 OCR，' + TEXT.length + ' 字）】'));
  assert.match(ctx.currentText, /明天下午三点开会/);

  const saved = JSON.parse(fs.readFileSync(path.join(env.STORE_DATA_DIR, 'chat-files.json'), 'utf8')).files[0];
  assert.equal(saved.text, TEXT);
  assert.equal(saved.billingPages, 1);

  const busy = await addChatFile('own-1', { name: 'p.png', base64: PNG.toString('base64') }, {
    env, nowMs: T0, ocr: async () => ({ ok: false, code: 'ocr_busy', message: 'OCR 忙' }),
  });
  assert.deepEqual([busy.ok, busy.code], [false, 'ocr_busy']);
});

test('对话附件：图片超过 5 MiB 在解码处就拒绝，不会进 OCR', async () => {
  const env = envAt();
  let called = 0;
  const big = Buffer.alloc(5 * 1024 * 1024 + 1, 1);
  const r = await addChatFile('own-1', { name: 'big.png', base64: big.toString('base64') }, { env, nowMs: T0, ocr: async () => { called += 1; return ocrOk('x'); } });
  assert.deepEqual([r.ok, r.code], [false, 'too_large']);
  assert.equal(called, 0);
  assert.equal(OCR_MAX_BYTES >= 5 * 1024 * 1024, true);
});

test('读进记忆：图片同样经 OCR 落成文件记录（format=image），错误不落记录', async () => {
  const env = { STORE_DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'ocr-mf-')), DEEPSEEK_API_KEY: 'sk-test' };
  const store = { list: () => ({ items: [] }), save: () => ({ ok: true, fact: { factId: 'f-1' } }) };
  const request = async () => ({ ok: false, code: 'model_down' });
  const r = await addMemoryFileBinary('mf-1', { name: 'note.png', mime: 'image/png', base64: PNG.toString('base64') }, {
    env, store, request, ocr: async () => ocrOk('简历：八年产品经理'),
  });
  assert.equal(r.ok, true);
  assert.equal(r.file.format, 'image');
  assert.equal(r.file.chars, '简历：八年产品经理'.length);
  assert.equal(r.file.status, 'reading');

  const bad = await addMemoryFileBinary('mf-1', { name: 'blank.png', mime: 'image/png', base64: PNG.toString('base64') }, {
    env, store, request, ocr: async () => ({ ok: false, code: 'ocr_no_text', message: '没字' }),
  });
  assert.deepEqual([bad.ok, bad.code], [false, 'ocr_no_text']);
});

test('上传路由：OCR 错误按类映射状态码（429/504/413/503），不落成 500', async () => {
  const req = (body) => new Request('http://x/api/tomorrow/conversations/files', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const session = () => ({ ok: true, actor: 'own-1', headers: {} });
  for (const [code, status] of [['ocr_busy', 429], ['ocr_timeout', 504], ['ocr_too_large', 413], ['ocr_unavailable', 503], ['ocr_no_text', 422]]) {
    const res = await uploadRoute(req({ name: 'a.png', base64: 'iVBORw0KGgo=' }), {
      ownerWriteSession: session, addChatFile: async () => ({ ok: false, code, message: 'x' }),
    });
    assert.equal(res.status, status, code);
    assert.equal((await res.json()).code, 'chat_files.' + code);
  }
});

test('前端接线：拍照接受图片、图片标签/历史标记/错误文案；HEIC 与「读进记忆」都提示清楚', () => {
  const v4 = fs.readFileSync(new URL('../../public/tomorrow-v4.js', import.meta.url), 'utf8');
  assert.ok(v4.includes('/\\.(png|jpe?g|webp|gif|bmp|tiff?)$/i'), '图片扩展名识别');
  assert.match(v4, /image: '图片'/);
  assert.match(v4, /ocr_no_text:/);
  assert.match(v4, /ocr_busy:/);
  assert.match(v4, /HEIC\/HEIF/);
  assert.match(v4, /\.png,\.jpg,\.jpeg,\.webp/);
  const reSrc = /var ATT_MARK_RE = (\/.*\/g);/.exec(v4)[1];
  const re = vm.runInNewContext(reSrc);
  const m = re.exec('帮我看看\n' + fileMarker({ name: 'photo.png', format: 'image', bytes: 2048 }));
  assert.deepEqual([m[1], m[2], m[3]], ['photo.png', '图片', '2 KB']);
  const html = tomorrowPageSource();
  assert.match(html, /attachInput\.capture = kind === "拍照" \? "environment" : ""/);
  assert.match(html, /attachInput\.accept = kind === "拍照" \? "image\/\*" : ""/);
});
