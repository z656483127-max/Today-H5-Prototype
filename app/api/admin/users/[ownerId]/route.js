// DELETE /api/admin/users/[ownerId] —— 删除用户（软删除：status='deleted' + 撤销会话 + 审计）
// 只允许管理员；不能删除自己；不能删除最后一个管理员。
import { deleteUser, requireAdmin } from '../../../../../server/tomorrow/application/admin.js';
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
  const params = await context?.params;
  const ownerId = params?.ownerId;
  const result = deleteUser({ actor: admin.ownerId, ownerId, ip: loginClientIp(request) });
  if (!result.ok) return denied(result);
  return Response.json(result, { headers: PRIVATE });
}
