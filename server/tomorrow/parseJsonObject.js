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

export async function parseJsonObject(request, { optional = false } = {}) {
  try {
    if (optional) {
      const bytes = await request.arrayBuffer();
      if (bytes.byteLength === 0) return { ok: true, body: {} };
      return parseJsonObjectText(new TextDecoder().decode(bytes));
    }
    return checkObject(await request.json());
  } catch {
    return invalidJson();
  }
}
