// 上传解析门面（2026-12-10，DS 全家桶 OCR 接线）：字节 → 文字。
//
// 分工：
//   图片（PNG/JPEG/WebP/GIF/BMP/TIFF）→ DeepSeek OCR（text_recognition），按页文字进对话/记忆；
//   PDF / Word / 纯文本 → 本地解析（memory/fileParse.js，零 API 成本）；
//   PDF 本地解析成功但没有文字（扫描件）→ OCR 兜底（按页计费）；
//   旧 .doc、.pptx 等本地不支持、OCR 也不在本轮路由的格式 → 原样返回明确错误，不静默。
//
// 上传路径只依赖 L3 适配层（fileParse + ocr），不 import 任何 L4/L5；归 L4 应用层。
import { parseFileToText, sniffFormat } from '../memory/fileParse.js';
import { ocrFile, ocrEnabled, sniffImage, sniffUnsupportedImage } from '../memory/ocr.js';

const fail = (code, message) => ({ ok: false, code, message });

const HEIC_MESSAGE = '这是 iPhone 的 HEIC/HEIF（或 AVIF）照片，OCR 读不了；请在相册里导出/另存为 JPEG 或 PNG 再传。';

function ocrUpload(result, format, mime, bytes) {
  return {
    ok: true,
    text: result.text,
    format,
    mime,
    bytes,
    pages: result.pageCount,
    ocr: true,
    ocrId: result.id,
    ocrUsage: result.usage,
    billingPages: result.billing ? result.billing.pages : result.pageCount,
    ...(result.truncatedPages && result.truncatedPages.length ? { ocrTruncatedPages: result.truncatedPages } : {}),
  };
}

/**
 * 解析一次上传。
 * @param {{buffer:Buffer|Uint8Array, name:string, mime?:string, maxChars?:number}} input
 * @param {{env?:object, parse?:Function, ocr?:Function}} deps 测试注入用；生产默认走本地解析 + DeepSeek OCR
 */
export async function parseUpload({ buffer, name, mime, maxChars = 100000 } = {}, {
  env = process.env, parse = parseFileToText, ocr = ocrFile,
} = {}) {
  const bytes = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || []);
  if (!bytes.length) return fail('empty', '文件是空的');

  const image = sniffImage(bytes);
  if (image) {
    const result = await ocr({ buffer: bytes, name, mime: image.mime, purpose: 'text_recognition', env });
    if (!result.ok) return result;
    return ocrUpload(result, 'image', image.mime, bytes.length);
  }

  const unsupportedImage = sniffUnsupportedImage(bytes);
  if (unsupportedImage) return fail('ocr_unsupported', HEIC_MESSAGE);

  const parsed = await parse({ buffer: bytes, mime, name, maxChars });
  if (parsed.ok) return parsed;

  // 扫描版 PDF：本地抽不出文字才走 OCR（先便宜后付费，且只对确定没字的 PDF 兜底）。
  if (parsed.code === 'no_text' && sniffFormat(bytes) === 'pdf' && ocrEnabled(env)) {
    const result = await ocr({ buffer: bytes, name, mime: 'application/pdf', purpose: 'text_recognition', env });
    if (result.ok) return ocrUpload(result, 'pdf', 'application/pdf', bytes.length);
    if (result.code === 'ocr_no_text') return parsed; // PDF 里确实没字：保留原来的 no_text 口径
    return result;
  }
  return parsed;
}
