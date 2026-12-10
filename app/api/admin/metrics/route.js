// GET /api/admin/metrics?from=YYYY-MM-DD&to=YYYY-MM-DD[&owner=ownerId] —— 内测看数（最小管理平台·B 线，cc 2026-12-10）：管理员只读。
// 鉴权同 /api/admin/users（requireAdmin：未登录 401、非管理员 403）；不新增存储，聚合读既有域；响应 private, no-store。
import { requireAdmin } from '../../../../server/tomorrow/application/admin.js';
import { adminMetrics } from '../../../../server/tomorrow/application/adminMetrics.js';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
const PRIVATE = { 'Cache-Control': 'private, no-store', 'Vary': 'Cookie' };

export function GET(request, context = {}, deps = {}) {
  const admin = (deps.requireAdmin ?? requireAdmin)(request);
  if (!admin.ok) return Response.json({ ok: false, code: admin.code, message: admin.error }, { status: admin.status, headers: PRIVATE });
  const q = new URL(request.url).searchParams;
  const r = (deps.adminMetrics ?? adminMetrics)({
    from: q.get('from') || null,
    to: q.get('to') || null,
    ownerId: q.get('owner') || null,
  });
  if (!r.ok) return Response.json({ ok: false, code: r.code, message: r.error }, { status: r.status || 503, headers: PRIVATE });
  return Response.json(r, { headers: PRIVATE });
}
