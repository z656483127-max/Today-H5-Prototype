// GET /api/admin/runs?owner=<ownerId>&run=<runId>&limit=N —— 运行追踪（底座第二期，cc 2026-12-10）：管理员只读
import { requireAdmin } from '../../../../server/tomorrow/application/admin.js';
import { adminRuns } from '../../../../server/tomorrow/application/runTrace.js';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
const PRIVATE = { 'Cache-Control': 'private, no-store', 'Vary': 'Cookie' };

export function GET(request, context = {}, deps = {}) {
  const admin = (deps.requireAdmin ?? requireAdmin)(request);
  if (!admin.ok) return Response.json({ ok: false, code: admin.code, message: admin.error }, { status: admin.status, headers: PRIVATE });
  const q = new URL(request.url).searchParams;
  const r = (deps.adminRuns ?? adminRuns)({ ownerId: q.get('owner') || null, runId: q.get('run') || null, limit: Number(q.get('limit')) || 50 });
  if (!r.ok) return Response.json({ ok: false, code: r.code, message: r.error }, { status: r.status || 503, headers: PRIVATE });
  return Response.json(r, { headers: PRIVATE });
}
