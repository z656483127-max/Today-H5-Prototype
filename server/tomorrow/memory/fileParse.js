// 文件读进记忆·附件解析（PDF / Word .docx / 纯文本 → 文本）【L3 适配层，cc C1 2026-12-10】
// 前端把附件读成 base64（含 mime）交给 POST /api/tomorrow/memory/files；本层只做「字节 → 文本」：
//   · 按内容嗅探格式（不信 mime/扩展名）：%PDF- / ZIP(word/document.xml) / CFB(加密 docx 或旧 .doc) / 文本；
//   · PDF 用 pdfjs-dist（Apache-2.0，纯 JS、无 native）、DOCX 用 mammoth（BSD-2-Clause，纯 JS、无 native）；
//   · 明确失败：加密 / 太大 / 坏文件 / 扫描件无字 / 解析出的字太长，都返回可显示的中文原因，绝不静默截断。
// 上限：原始文件 ≤ 5 MiB（与路由 8 MiB JSON 体上限配套），解析文本 ≤ 10 万字（与 memoryFiles 的 MAX_FILE_CHARS 一致）。
// 依赖评估见 docs/plan/MEMORY-FILES-附件解析-20261210.md：两个包都纯 JS、无编译、许可证宽松；PDF 侧固定
// isEvalSupported:false（CVE-2024-4367 的缓解项），只取文字、不渲染、不执行页面脚本。
import path from 'node:path';
import { createRequire } from 'node:module';

export const FILE_MAX_BYTES = 5 * 1024 * 1024;
export const PARSE_TIMEOUT_MS = 20 * 1000;

export const MIME = Object.freeze({
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  txt: 'text/plain',
});

const PDF_MIMES = new Set(['application/pdf', 'application/x-pdf']);
const DOCX_MIMES = new Set([
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/docx',
  'application/x-docx',
]);
const TEXT_MIMES = new Set(['text/plain', 'text/markdown', 'text/x-markdown', 'text/csv', 'application/json', 'application/x-ndjson']);
const GENERIC_MIMES = new Set(['', 'application/octet-stream', 'binary/octet-stream', 'application/unknown']);
const LEGACY_WORD_MIMES = new Set(['application/msword', 'application/vnd.ms-word']);
const OTHER_OFFICE_MIMES = new Set([
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/vnd.ms-excel',
  'application/vnd.ms-powerpoint',
  'application/zip',
  'application/x-zip-compressed',
]);

const ZIP_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
const ZIP_EMPTY_MAGIC = Buffer.from([0x50, 0x4b, 0x05, 0x06]);
const CFB_MAGIC = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);

const fail = (code, message) => ({ ok: false, code, message });

export function normalizeMime(value) {
  return String(value || '').split(';')[0].trim().toLowerCase();
}

function formatOfMime(mime) {
  const m = normalizeMime(mime);
  if (PDF_MIMES.has(m)) return 'pdf';
  if (DOCX_MIMES.has(m)) return 'docx';
  if (TEXT_MIMES.has(m)) return 'text';
  if (LEGACY_WORD_MIMES.has(m)) return 'legacy_word';
  if (OTHER_OFFICE_MIMES.has(m)) return 'other_office';
  if (GENERIC_MIMES.has(m)) return null;
  return 'unknown';
}

const cjk = (ch) => /[^\x00-\x7f]/.test(ch || '');

// PDF 的 textContent 是一段段 run：中文/中文标点之间不补空格，西文词之间补一个空格，行尾按 hasEOL 换行。
export function joinPdfItems(items) {
  let out = '';
  for (const item of Array.isArray(items) ? items : []) {
    const str = typeof item?.str === 'string' ? item.str : '';
    if (str) {
      const prev = out ? out[out.length - 1] : '';
      const next = str[0];
      if (prev && !/\s/.test(prev) && !/^\s/.test(str) && !(cjk(prev) && cjk(next))) out += ' ';
      out += str;
    }
    if (item?.hasEOL) out += '\n';
  }
  return out;
}

export function normalizeExtractedText(input) {
  let text = String(input ?? '').replace(/\r\n?/g, '\n').replace(/\u0000/g, '');
  text = text.split('\n').map((line) => line.replace(/[ \t\u00a0]+/g, ' ').trim()).join('\n');
  return text.replace(/\n{3,}/g, '\n\n').trim();
}

// base64 → Buffer：只接受规范 base64（允许缺少 padding、忽略空白），解码后回编码必须一致，拒绝垃圾字节。
// 注意：大文件（5 MiB 原文 ≈ 7 MiB base64）不能用带分组的正则校验（回溯会爆栈），逐字符检查是线性的。
const B64_CHARS = (() => {
  const table = new Uint8Array(128);
  for (const ch of 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/') table[ch.charCodeAt(0)] = 1;
  return table;
})();
function isBase64Body(s) {
  for (let i = 0; i < s.length; i += 1) {
    const code = s.charCodeAt(i);
    if (code > 127 || B64_CHARS[code] !== 1) return false;
  }
  return true;
}

export function decodeBase64(input) {
  const raw = typeof input === 'string' ? input.replace(/\s+/g, '') : '';
  if (!raw) return fail('invalid_base64', '文件内容为空');
  let s = raw;
  if (s.length % 4 === 2) s += '==';
  else if (s.length % 4 === 3) s += '=';
  else if (s.length % 4 === 1) return fail('invalid_base64', 'base64 内容不完整');
  const pad = s.endsWith('==') ? 2 : s.endsWith('=') ? 1 : 0;
  if (!isBase64Body(pad ? s.slice(0, -pad) : s)) return fail('invalid_base64', 'base64 含非法字符');
  const buffer = Buffer.from(s, 'base64');
  if (!buffer.length) return fail('invalid_base64', '文件内容为空');
  if (buffer.toString('base64').replace(/=+$/, '') !== s.replace(/=+$/, '')) return fail('invalid_base64', 'base64 编码不完整');
  if (buffer.length > FILE_MAX_BYTES) return tooLarge(buffer.length);
  return { ok: true, buffer };
}

function tooLarge(bytes) {
  const mb = (bytes / 1024 / 1024).toFixed(1);
  return fail('too_large', '文件太大（' + mb + ' MB，上限 5 MB），请压缩或拆分后再传');
}

function isZip(buffer) {
  return buffer.subarray(0, 4).equals(ZIP_MAGIC) || buffer.subarray(0, 4).equals(ZIP_EMPTY_MAGIC);
}

// zip 炸弹防线：只读中央目录里声明的解压后大小，不解压；DOCX 解压后 >20 MiB 直接拒。
const ZIP_MAX_UNCOMPRESSED = 20 * 1024 * 1024;
export function zipUncompressedSize(buffer) {
  let eocd = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 65557); i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) return null;
  const count = buffer.readUInt16LE(eocd + 10);
  let offset = buffer.readUInt32LE(eocd + 16);
  let total = 0;
  for (let i = 0; i < count; i += 1) {
    if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== 0x02014b50) return null;
    total += buffer.readUInt32LE(offset + 24);
    if (total > ZIP_MAX_UNCOMPRESSED) return total;
    offset += 46 + buffer.readUInt16LE(offset + 28) + buffer.readUInt16LE(offset + 30) + buffer.readUInt16LE(offset + 32);
  }
  return total;
}

function zipKind(buffer) {
  const names = buffer.toString('latin1');
  if (names.includes('word/document.xml')) return 'docx';
  if (names.includes('xl/workbook.xml')) return 'xlsx';
  if (names.includes('ppt/presentation.xml')) return 'pptx';
  return 'zip';
}

export function sniffFormat(buffer) {
  if (buffer.subarray(0, 1024).includes('%PDF-')) return 'pdf';
  if (isZip(buffer)) return zipKind(buffer);
  if (buffer.subarray(0, 8).equals(CFB_MAGIC)) return 'cfb';
  return 'binary';
}

function decodeUtf8(buffer) {
  try {
    return { ok: true, text: new TextDecoder('utf-8', { fatal: true }).decode(buffer) };
  } catch {
    return fail('invalid_encoding', '文本不是 UTF-8 编码，请另存为 UTF-8 后重试');
  }
}

function isProbablyText(buffer) {
  const head = buffer.subarray(0, Math.min(buffer.length, 8192));
  if (head.includes(0)) return false;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(buffer);
    return true;
  } catch {
    return false;
  }
}

function withTimeout(promise, ms, onTimeout) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      try { onTimeout?.(); } catch { /* destroy 失败也要按超时返回 */ }
      reject(Object.assign(new Error('parse timeout'), { code: 'parse_timeout' }));
    }, ms);
    Promise.resolve(promise).then(
      (value) => { clearTimeout(timer); resolve(value); },
      (error) => { clearTimeout(timer); reject(error); },
    );
  });
}

// 12-10 cc 交叉验（Next 打包后实测）：webpack 会接管 createRequire(import.meta.url)，require.resolve 返回模块编号（数字）
// 而不是路径 → path.dirname(数字) 抛 TypeError，/memory/files 与对话附件传 PDF 一律 500。打包环境下改用 Node 原生 require。
/* global __non_webpack_require__ */
const nodeRequire = () => (typeof __non_webpack_require__ === 'function' ? __non_webpack_require__ : createRequire(import.meta.url));

let pdfjsModule = null;
function loadPdfjs() {
  if (!pdfjsModule) {
    pdfjsModule = nodeRequire()('pdfjs-dist/legacy/build/pdf.js');
  }
  return pdfjsModule;
}

let mammothModule = null;
async function loadMammoth() {
  if (!mammothModule) {
    const mod = await import('mammoth');
    mammothModule = mod.default || mod;
  }
  return mammothModule;
}

function pdfFailure(error) {
  if (error?.code === 'parse_timeout') return fail('parse_timeout', 'PDF 解析超时，请换一个更小的文件或稍后再试');
  if (error?.name === 'PasswordException') return fail('encrypted', '这份 PDF 有密码保护，请先解除密码再上传');
  if (error?.name === 'InvalidPDFException' || error?.name === 'FormatError' || error?.name === 'XRefParseException') {
    return fail('parse_failed', 'PDF 文件解析失败（文件可能损坏或格式不标准）');
  }
  // 未知错误不透传内部细节，但也不静默：给可显示原因
  return fail('parse_failed', 'PDF 文件解析失败（文件可能损坏或格式不标准）');
}

async function parsePdf(buffer, maxChars) {
  const pdfjs = loadPdfjs();
  const root = path.dirname(nodeRequire().resolve('pdfjs-dist/package.json'));
  const task = pdfjs.getDocument({
    data: new Uint8Array(buffer),
    isEvalSupported: false, // CVE-2024-4367 缓解：字体/内容流不求值
    disableFontFace: true,
    useSystemFonts: false,
    disableAutoFetch: true,
    disableStream: true,
    cMapUrl: path.join(root, 'cmaps') + path.sep,
    cMapPacked: true,
    standardFontDataUrl: path.join(root, 'standard_fonts') + path.sep,
    verbosity: 0,
  });
  let doc;
  try {
    doc = await withTimeout(task.promise, PARSE_TIMEOUT_MS, () => task.destroy());
  } catch (error) {
    try { await task.destroy(); } catch { /* 已失败 */ }
    return pdfFailure(error);
  }
  try {
    let text = '';
    for (let i = 1; i <= doc.numPages; i += 1) {
      const page = await doc.getPage(i);
      const content = await page.getTextContent();
      text += joinPdfItems(content.items) + '\n';
      if (text.length > maxChars) break; // 已经超上限，不再读后面的页
    }
    return { ok: true, text: normalizeExtractedText(text), pages: doc.numPages };
  } catch (error) {
    return pdfFailure(error);
  } finally {
    try { await doc.destroy(); } catch { /* 释放失败不影响结果 */ }
  }
}

async function parseDocx(buffer, maxChars) {
  const mammoth = await loadMammoth();
  try {
    const result = await withTimeout(mammoth.extractRawText({ buffer }), PARSE_TIMEOUT_MS);
    return { ok: true, text: normalizeExtractedText(result?.value), warnings: Array.isArray(result?.messages) ? result.messages.length : 0 };
  } catch (error) {
    if (error?.code === 'parse_timeout') return fail('parse_timeout', 'Word 文档解析超时，请换一个更小的文件或稍后再试');
    return fail('parse_failed', 'Word 文档解析失败（文件可能损坏，或用了暂不支持的旧格式）');
  }
}

// 字节 + mime + 文件名 → 文本。mime 只做校验/提示，真正按内容嗅探；返回 format/mime 供记录展示。
export async function parseFileToText({ buffer, mime, name, maxChars = 100000 } = {}) {
  const bytes = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || []);
  if (!bytes.length) return fail('empty', '文件是空的');
  if (bytes.length > FILE_MAX_BYTES) return tooLarge(bytes.length);
  const declared = formatOfMime(mime);
  const found = sniffFormat(bytes);
  const lowerName = String(name || '').toLowerCase();

  if (found === 'pdf') {
    if (declared && declared !== 'pdf' && declared !== 'text') {
      return fail('invalid_input', '文件类型与内容不一致（声明为 ' + normalizeMime(mime) + '，实际是 PDF）');
    }
    // 解析器自身加载失败/同步抛错（依赖缺失、打包路径问题）也给可显示原因，不变成 500（12-10 cc 交叉验）
    const parsed = await parsePdf(bytes, maxChars).catch((e) => pdfFailure(e));
    if (!parsed.ok) return parsed;
    return finish({ parsed, format: 'pdf', mime: MIME.pdf, bytes, maxChars });
  }

  if (found === 'docx') {
    if (declared && declared !== 'docx' && declared !== 'text') {
      return fail('invalid_input', '文件类型与内容不一致（声明为 ' + normalizeMime(mime) + '，实际是 Word .docx）');
    }
    const inflated = zipUncompressedSize(bytes);
    if (inflated !== null && inflated > ZIP_MAX_UNCOMPRESSED) {
      return fail('too_large', 'Word 文档解压后超过 20 MB，请拆分后再上传');
    }
    const parsed = await parseDocx(bytes, maxChars).catch(() => fail('parse_failed', 'Word 文件解析失败（文件可能损坏或格式不标准）'));
    if (!parsed.ok) return parsed;
    return finish({ parsed, format: 'docx', mime: MIME.docx, bytes, maxChars });
  }

  if (found === 'cfb') {
    // .docx 正常是 ZIP；出现 CFB 容器 = Office 加密后的 OOXML（或旧版 .doc）。按声明/扩展名给出不同提示。
    if (declared === 'docx' || /\.docx$/.test(lowerName)) {
      return fail('encrypted', '这份 Word 文档有密码保护，请先解除密码再上传（或另存为未加密的 .docx）');
    }
    return fail('unsupported', '旧版 Word .doc 暂不支持，请在 Word/WPS 里另存为 .docx 再上传');
  }

  if (found === 'xlsx' || found === 'pptx') {
    return fail('unsupported', (found === 'xlsx' ? 'Excel' : 'PPT') + ' 暂不支持，目前可以读 PDF、Word .docx 和纯文本');
  }
  if (found === 'zip') {
    if (declared === 'docx') return fail('parse_failed', 'Word 文档解析失败（压缩包不完整，或不是有效的 .docx）');
    return fail('unsupported', '暂不支持这种压缩文档，目前可以读 PDF、Word .docx 和纯文本');
  }

  // 不是已知的二进制格式：声明/扩展名是 PDF/Word 但内容认不出 → 明确说文件坏了，而不是「不支持」
  if (declared === 'pdf' || /\.pdf$/.test(lowerName)) {
    return fail('parse_failed', '文件内容不是有效的 PDF（可能已损坏，或只是改了扩展名）');
  }
  if (declared === 'docx' || /\.docx$/.test(lowerName)) {
    return fail('parse_failed', '文件内容不是有效的 Word .docx（可能已损坏，或只是改了扩展名）');
  }
  if (declared === 'legacy_word' || /\.doc$/.test(lowerName)) {
    return fail('unsupported', '旧版 Word .doc 暂不支持，请在 Word/WPS 里另存为 .docx 再上传');
  }
  // 按文本处理（text/* 或能解码成 UTF-8 的均接受）
  if (declared && declared !== 'text' && declared !== null) {
    return fail('unsupported', '暂不支持这种文件（' + normalizeMime(mime) + '），目前可以读 PDF、Word .docx 和纯文本');
  }
  if (!isProbablyText(bytes)) return fail('unsupported', '认不出这种文件格式，目前可以读 PDF、Word .docx 和纯文本');
  const decoded = decodeUtf8(bytes);
  if (!decoded.ok) return decoded;
  const text = normalizeExtractedText(decoded.text.replace(/^\uFEFF/, ''));
  return finish({ parsed: { ok: true, text }, format: 'txt', mime: TEXT_MIMES.has(normalizeMime(mime)) ? normalizeMime(mime) : MIME.txt, bytes, maxChars });
}

function finish({ parsed, format, mime, bytes, maxChars }) {
  const text = String(parsed.text || '');
  if (!text) {
    return fail('no_text', '文件里没有可读文字（可能是扫描件/图片，或字体不支持提取）');
  }
  if (text.length > maxChars) {
    return fail('text_too_large', '解析出的文字 ' + text.length + ' 字，超过 ' + maxChars + ' 字上限；请拆分后再上传');
  }
  return { ok: true, text, format, mime, bytes: bytes.length, ...(parsed.pages ? { pages: parsed.pages } : {}), ...(parsed.warnings ? { warnings: parsed.warnings } : {}) };
}
