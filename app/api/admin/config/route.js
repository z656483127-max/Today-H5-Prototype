// 管理台配置中心 HTTP 入口（L5 · 2026-12-15 B3A）：
//   GET  /api/admin/config  → getAdminConfig() 的完整清单（含敏感键掩码，绝不返回值）
//   POST /api/admin/config  → { key, action?, value?, reason, expectedRevision }
//                             成功 { ok:true, object:'admin-config-result', key, effective, source, revision, changedAt }
// 鉴权与写护栏沿用既有 /api/admin/* 口径：requireAdmin（401/403/503）+ isSameOriginMutation（403 authn.origin）
// + parseJsonObject（仅 JSON、64 KiB 上限）；错误信封统一 {object:'error', code, message}，响应 private, no-store。
// 不改动任何既有 /api/admin/* 路由语义。
import { requireAdmin } from '../../../../server/tomorrow/application/admin.js';
import { getAdminConfig, updateAdminConfig } from '../../../../server/tomorrow/application/adminConfig.js';
import { adminFactor, isSameOriginMutation } from '../../../../server/tomorrow/authn/index.js';
import { loginClientIp } from '../../../../server/tomorrow/authn/loginLimiter.js';
import { parseJsonObject } from '../../../../server/tomorrow/parseJsonObject.js';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const PRIVATE = { 'Cache-Control': 'private, no-store', 'Vary': 'Cookie' };
const MAX_JSON_BODY_BYTES = 64 * 1024; // 写 API 请求体上限：拒绝超大 JSON，防解析拖垮服务

function errorResponse(status, code, message) {
  return Response.json({ object: 'error', code, message }, { status, headers: PRIVATE });
}

function deniedAdmin(result) {
  // requireAdmin 失败：{ ok:false, status, code, error }。
  return errorResponse(result.status, result.code, result.error);
}

export function GET(request) {
  const admin = requireAdmin(request);
  if (!admin.ok) return deniedAdmin(admin);
  const result = getAdminConfig();
  if (!result.ok) return errorResponse(result.status || 503, result.code || 'admin.config_unavailable', result.message || '配置暂不可用');
  return Response.json(result, { headers: PRIVATE });
}

export async function POST(request) {
  const admin = requireAdmin(request);
  if (!admin.ok) return deniedAdmin(admin);
  // 写 API 同源护栏：只接受带 fetch 标记的同源请求（跨站 POST 一律 403）。
  if (!isSameOriginMutation(request)) {
    return errorResponse(403, 'authn.origin', '请求来源不受信任');
  }
  // 仅 JSON 对象；非法 JSON / 非对象 400，超大 413（parseJsonObject 已返回统一错误信封）。
  const parsed = await parseJsonObject(request, { maxBytes: MAX_JSON_BODY_BYTES });
  if (!parsed.ok) return Response.json(parsed.error, { status: parsed.status, headers: PRIVATE });
  const body = parsed.body;
  const factor = await adminFactor(request,admin,body,{stepUp:true});
  if(!factor.ok) return errorResponse(factor.status,factor.code,factor.error);
  const result = updateAdminConfig({
    actor: admin.ownerId,
    actorName: admin.username,
    key: body.key,
    action: body.action,
    value: body.value,
    reason: body.reason,
    expectedRevision: body.expectedRevision,
    ip: loginClientIp(request),
  });
  if (!result.ok) return errorResponse(result.status || 503, result.code || 'admin.config_unavailable', result.message || '配置更新失败');
  return Response.json(result, { headers: PRIVATE });
}
