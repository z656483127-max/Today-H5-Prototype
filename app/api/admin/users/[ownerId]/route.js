// DELETE /api/admin/users/[ownerId] —— 删除用户（软删除：status='deleted' + 撤销会话 + 审计）
// DELETE /api/admin/users/[ownerId]?purge=1 —— 删除账号并清除业务数据（purge）：
//   软删默认行为保留，另按 owner 逐域清除 app.sqlite owner_id 行与 JSON 域分区，审计 action='purge'。
// 只允许管理员；不能删除自己；不能删除最后一个管理员。
import { deleteUser, purgeUser, requireAdmin } from '../../../../../server/tomorrow/application/admin.js';
import { isSameOriginMutation } from '../../../../../server/tomorrow/authn/index.js';
import { loginClientIp } from '../../../../../server/tomorrow/authn/loginLimiter.js';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const PRIVATE = { 'Cache-Control': 'private, no-store', Vary: 'Cookie' };

function denied(result) {
  return Response.json({ ok: false, code: result.code, message: result.error }, { status: result.status, headers: PRIVATE });
}

export async function DELETE(request, context) {
  const admin = requireAdmin(request);
  if (!admin.ok) return denied(admin);
  // ④ 写 API 同源护栏：只接受带 fetch 标记的同源请求（与 users 创建/password/status 路由一致）
  if (!isSameOriginMutation(request)) {
    return Response.json({ ok: false, code: 'authn.origin', message: '请求来源不受信任' }, { status: 403, headers: PRIVATE });
  }
  const params = await context?.params;
  const ownerId = params?.ownerId;
  const query = new URL(request.url).searchParams;
  const purgeValue = query.get('purge');
  const purge = purgeValue === '1' || purgeValue === 'true';
  const result = purge
    ? purgeUser({ actor: admin.ownerId, ownerId, ip: loginClientIp(request) })
    : deleteUser({ actor: admin.ownerId, ownerId, ip: loginClientIp(request) });
  if (!result.ok) return denied(result);
  return Response.json(result, { headers: PRIVATE });
}
