import { requireAdmin, resetUserPassword } from '../../../../../../server/tomorrow/application/admin.js';
import { isSameOriginMutation } from '../../../../../../server/tomorrow/authn/index.js';
import { loginClientIp } from '../../../../../../server/tomorrow/authn/loginLimiter.js';
import { parseJsonObject } from '../../../../../../server/tomorrow/parseJsonObject.js';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const PRIVATE = { 'Cache-Control': 'private, no-store', 'Vary': 'Cookie' };
const MAX_JSON_BODY_BYTES = 64 * 1024; // 写 API 请求体上限：拒绝超大 JSON，防解析拖垮服务

function denied(result) {
  return Response.json({ ok: false, code: result.code, message: result.error }, { status: result.status, headers: PRIVATE });
}

export async function POST(request, { params }) {
  const admin = requireAdmin(request);
  if (!admin.ok) return denied(admin);
  // ④ 写 API 同源护栏：只接受带 fetch 标记的同源请求（跨站 POST 一律 403，参考 ownerRead）
  if (!isSameOriginMutation(request)) {
    return Response.json({ ok: false, code: 'authn.origin', message: '请求来源不受信任' }, { status: 403, headers: PRIVATE });
  }
  const { ownerId } = await params;
  const parsed = await parseJsonObject(request, { maxBytes: MAX_JSON_BODY_BYTES });
  if (!parsed.ok) return Response.json(parsed.error, { status: parsed.status, headers: PRIVATE });
  const result = await resetUserPassword({ ownerId, newPassword: parsed.body.newPassword }, { actor: admin.ownerId, ip: loginClientIp(request) });
  if (!result.ok) return denied(result);
  return Response.json(result, { headers: PRIVATE });
}
