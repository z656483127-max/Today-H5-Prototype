import { createUser, listUsers, requireAdmin } from '../../../../server/tomorrow/application/admin.js';
import { isSameOriginMutation } from '../../../../server/tomorrow/authn/index.js';
import { loginClientIp } from '../../../../server/tomorrow/authn/loginLimiter.js';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const PRIVATE = { 'Cache-Control': 'private, no-store', 'Vary': 'Cookie' };
const MAX_JSON_BODY_BYTES = 64 * 1024; // 写 API 请求体上限：拒绝超大 JSON，防解析拖垮服务
const BODY_TOO_LARGE = Symbol('admin.body_too_large');

function denied(result) {
  return Response.json({ ok: false, code: result.code, message: result.error }, { status: result.status, headers: PRIVATE });
}

function bodyTooLarge(request) {
  const declared = request.headers.get('content-length');
  if (declared === null || declared === '') return false;
  const n = Number(declared);
  return Number.isFinite(n) && n > MAX_JSON_BODY_BYTES;
}

// 读 JSON 请求体：content-length 超限直接拒；无 content-length 时边读边限量，超限即取消读取。
// 返回 对象 / BODY_TOO_LARGE / null（非法 JSON 或空体）。
async function readJson(request) {
  if (bodyTooLarge(request)) return BODY_TOO_LARGE;
  try {
    if (request.body) {
      const reader = request.body.getReader();
      const parts = [];
      let total = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > MAX_JSON_BODY_BYTES) {
          try { await reader.cancel(); } catch (_) { /* 取消读取，超限已判 */ }
          return BODY_TOO_LARGE;
        }
        parts.push(value);
      }
      const text = Buffer.concat(parts).toString('utf8');
      if (!text.trim()) return null;
      const parsed = JSON.parse(text);
      return typeof parsed === 'object' && parsed !== null ? parsed : null;
    }
    const body = await request.json();
    return typeof body === 'object' && body !== null ? body : null;
  } catch {
    return null;
  }
}

export function GET(request) {
  const admin = requireAdmin(request);
  if (!admin.ok) return denied(admin);
  const params = new URL(request.url).searchParams;
  const result = listUsers({
    search: params.get('search') || '',
    page: params.get('page') ?? undefined,
    pageSize: params.get('pageSize') ?? undefined,
  });
  if (!result.ok) return denied(result);
  return Response.json(result, { headers: PRIVATE });
}

export async function POST(request) {
  const admin = requireAdmin(request);
  if (!admin.ok) return denied(admin);
  // ④ 写 API 同源护栏：只接受带 fetch 标记的同源请求（跨站 POST 一律 403，参考 ownerRead）
  if (!isSameOriginMutation(request)) {
    return Response.json({ ok: false, code: 'authn.origin', message: '请求来源不受信任' }, { status: 403, headers: PRIVATE });
  }
  const body = await readJson(request);
  if (body === BODY_TOO_LARGE) {
    return Response.json({ ok: false, code: 'admin.invalid_input', message: '请求体过大' }, { status: 400, headers: PRIVATE });
  }
  if (!body) {
    return Response.json({ ok: false, code: 'admin.invalid_input', message: '请求体须为 JSON 对象' }, { status: 400, headers: PRIVATE });
  }
  const result = await createUser({
    username: body.username,
    password: body.password,
    displayName: body.displayName,
    role: body.role,
  }, { actor: admin.ownerId, ip: loginClientIp(request) });
  if (!result.ok) return denied(result);
  return Response.json(result, { headers: PRIVATE });
}
