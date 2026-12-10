// 文件读进记忆（cc 2026-12-09，对齐 Today「添加与你有关的文件 / 正在分析文件…」）：
// GET 列出他上传的文件（状态 reading/done/failed、记下几条）；
// POST 两种上传方式（二选一，不能同时传）：
//   · {name, text}                    纯文本（txt/md/csv 由前端读成文字再传，兼容旧前端）；
//   · {name, mime, base64}            附件字节（PDF / Word .docx / 纯文本），服务端解析成文本再进记忆。
// 解析失败/加密/超大/没有文字 → 明确错误（memory_files.<code>），不落记录、不静默。
import { ownerSession, ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { listMemoryFiles, addMemoryFile, addMemoryFileBinary } from '@/server/tomorrow/application/memoryFiles';
import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';
import { errorBody } from '@/server/tomorrow/errorEnvelope';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 180; // OCR 官方总时长上限 180s（图片/扫描 PDF 走 OCR 时）

// 5 MiB 文件按 base64 放大 4/3 ≈ 6.99 MiB，再留 JSON 字段余量，请求体上限取 8 MiB。
const MEMORY_FILE_BODY_MAX = 8 * 1024 * 1024;

const statusOf = (code) => ({
  invalid_input: 400,
  invalid_base64: 400,
  invalid_encoding: 400,
  empty: 400,
  disabled: 403,
  limit: 409,
  not_found: 404,
  too_large: 413,
  text_too_large: 413,
  unsupported: 415,
  encrypted: 422,
  parse_failed: 422,
  no_text: 422,
  parse_timeout: 422,
  // DeepSeek OCR（图片 / 扫描 PDF）：错误逐类映射，不落成 500，也不静默当「没文字」
  ocr_no_text: 422, ocr_encrypted: 422, ocr_unsupported: 415, ocr_too_large: 413, ocr_busy: 429,
  ocr_timeout: 504, ocr_cancelled: 408, ocr_balance: 402, ocr_unavailable: 503, ocr_disabled: 403, ocr_failed: 502,
})[code] || 503;

export function GET(request) {
  const session = ownerSession(request);
  if (!session.ok) return session.response;
  const r = listMemoryFiles(session.actor);
  if (!r.ok) return Response.json(errorBody('memory_files.' + r.code, r.message || r.code), { status: statusOf(r.code), headers: session.headers });
  return Response.json({ ok: true, object: 'list', items: r.items }, { headers: session.headers });
}

export async function POST(request) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  const parsed = await parseJsonObject(request, { maxBytes: MEMORY_FILE_BODY_MAX });
  if (!parsed.ok) return Response.json(parsed.error, { status: parsed.status, headers: session.headers });
  const body = parsed.body;
  if (body.base64 !== undefined && body.text !== undefined) {
    return Response.json(errorBody('memory_files.invalid_input', 'text 和 base64 只能传一个'), { status: 400, headers: session.headers });
  }
  const r = body.base64 !== undefined
    ? await addMemoryFileBinary(session.actor, { name: body.name, mime: body.mime, base64: body.base64 })
    : addMemoryFile(session.actor, { name: body.name, text: body.text });
  if (!r.ok) return Response.json(errorBody('memory_files.' + r.code, r.message || r.code), { status: statusOf(r.code), headers: session.headers });
  return Response.json({ ok: true, object: 'memory_file', file: r.file }, { status: 202, headers: session.headers });
}
