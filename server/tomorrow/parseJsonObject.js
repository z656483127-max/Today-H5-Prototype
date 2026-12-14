import { ERROR_CODE, errorBody } from './errorEnvelope.js';

function checkObject(body) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, status: 400, error: errorBody(ERROR_CODE.INVALID_INPUT, '请求必须为 JSON 对象') };
  }
  return { ok: true, body };
}

function invalidJson() {
  return { ok: false, status: 400, error: errorBody(ERROR_CODE.INVALID_JSON, '无效 JSON') };
}

// Used after an endpoint has enforced its own byte limit while reading a stream.
export function parseJsonObjectText(text) {
  try {
    return checkObject(JSON.parse(text));
  } catch {
    return invalidJson();
  }
}

// 请求体上限（cc 2026-12-06，DSH 代码审计 ③）：此前 request.json() 整包读入内存，认证后可用超大请求体撑爆进程。
// 统一在这里按字节流式计数，超限即停读并返回 413——用本函数的 47 个写端点一次性受保护。
// 默认 1 MiB（最大的正常 JSON 是长对话/文档请求，远小于此）；个别端点可用 maxBytes 收紧或放宽。
export const DEFAULT_MAX_JSON_BYTES = 1024 * 1024;

function tooLarge(maxBytes) {
  return { ok: false, status: 413, error: errorBody(ERROR_CODE.PAYLOAD_TOO_LARGE, '请求体过大（上限 ' + Math.round(maxBytes / 1024) + ' KB）') };
}

async function readCapped(request, maxBytes) {
  const declared = Number(request.headers?.get?.('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) return { over: true };
  if (!request.body || typeof request.body.getReader !== 'function') {
    const buf = new Uint8Array(await request.arrayBuffer());
    return buf.byteLength > maxBytes ? { over: true } : { bytes: buf };
  }
  const reader = request.body.getReader();
  const chunks = []; let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) { try { await reader.cancel(); } catch { /* ignore */ } return { over: true }; }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size); let at = 0;
  for (const c of chunks) { bytes.set(c, at); at += c.byteLength; }
  return { bytes };
}

export async function parseJsonObject(request, { optional = false, maxBytes = DEFAULT_MAX_JSON_BYTES } = {}) {
  try {
    // 只有 json() 的请求替身（单测夹具）：无字节可计，按旧路径解析；真实 Request 一律走字节上限
    if (!request?.body && typeof request?.arrayBuffer !== 'function' && typeof request?.json === 'function') {
      return checkObject(await request.json());
    }
    const read = await readCapped(request, maxBytes);
    if (read.over) return tooLarge(maxBytes);
    if (read.bytes.byteLength === 0) return optional ? { ok: true, body: {} } : invalidJson();
    return parseJsonObjectText(new TextDecoder().decode(read.bytes));
  } catch {
    return invalidJson();
  }
}
