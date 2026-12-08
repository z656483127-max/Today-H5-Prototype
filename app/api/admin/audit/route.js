import { listAudit, requireAdmin } from '../../../../server/tomorrow/application/admin.js';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const PRIVATE = { 'Cache-Control': 'private, no-store', 'Vary': 'Cookie' };

function denied(result) {
  return Response.json({ ok: false, code: result.code, message: result.error }, { status: result.status, headers: PRIVATE });
}

export function GET(request) {
  const admin = requireAdmin(request);
  if (!admin.ok) return denied(admin);
  const params = new URL(request.url).searchParams;
  const action = params.get('action');
  const result = listAudit({
    action: action && action !== 'all' ? action : undefined,
    actorOwnerId: params.get('actor') || undefined,
    page: params.get('page') ?? undefined,
    pageSize: params.get('pageSize') ?? undefined,
  });
  if (!result.ok) return denied(result);
  return Response.json(result, { headers: PRIVATE });
}
