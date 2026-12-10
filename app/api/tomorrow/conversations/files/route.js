// 对话附件上传（cc 2026-12-10，对齐 Today「附件先上传拿 fileRef，再随消息发」）：
// 注：本文件被 server/tomorrow/chat-files.test.mjs 直接 import（deps 注入可测），故用相对路径。
// POST {name, mime, base64} 或 {name, text} → 服务端解析成文字、存一份 7 天的副本 → 200 {object:'chat_file', file:{fileId,name,format,mime,bytes,chars,truncated}}；
// 发消息时 /api/chat 带 attachments:[fileId]。解析失败（加密/超大/坏文件/扫描件没文字）→ 明确错误 chat_files.<code>，不静默。
import { ownerWriteSession } from '../../../../../server/tomorrow/ownerRead.js';
import { addChatFile } from '../../../../../server/tomorrow/application/chatFiles.js';
import { parseJsonObject } from '../../../../../server/tomorrow/parseJsonObject.js';
import { errorBody } from '../../../../../server/tomorrow/errorEnvelope.js';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 180; // OCR 官方总时长上限 180s（图片/扫描 PDF 走 OCR 时）

const BODY_MAX = 8 * 1024 * 1024; // 5 MiB 文件 base64 后约 6.7 MiB + 余量（与 memory/files 同口径）
const statusOf = (code) => ({
  invalid_input: 400, invalid_base64: 400, invalid_encoding: 400, empty: 400, disabled: 403,
  too_large: 413, text_too_large: 413, unsupported: 415, encrypted: 422, parse_failed: 422, no_text: 422, parse_timeout: 422,
  // DeepSeek OCR（图片 / 扫描 PDF）：错误逐类映射，不落成 500，也不静默当「没文字」
  ocr_no_text: 422, ocr_encrypted: 422, ocr_unsupported: 415, ocr_too_large: 413, ocr_busy: 429,
  ocr_timeout: 504, ocr_cancelled: 408, ocr_balance: 402, ocr_unavailable: 503, ocr_disabled: 403, ocr_failed: 502,
})[code] || 503;

export async function POST(request, deps = {}) {
  const session = (deps.ownerWriteSession ?? ownerWriteSession)(request);
  if (!session.ok) return session.response;
  const parsed = await parseJsonObject(request, { maxBytes: BODY_MAX });
  if (!parsed.ok) return Response.json(parsed.error, { status: parsed.status, headers: session.headers });
  const b = parsed.body;
  const r = await (deps.addChatFile ?? addChatFile)(session.actor, { name: b.name, mime: b.mime, base64: b.base64, text: b.text });
  if (!r.ok) return Response.json(errorBody('chat_files.' + r.code, r.message || r.code), { status: statusOf(r.code), headers: session.headers });
  return Response.json({ ok: true, object: 'chat_file', file: r.file }, { headers: session.headers });
}
