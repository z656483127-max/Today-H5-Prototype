import { listBillingRecords, requireAdmin } from '../../../../server/tomorrow/application/admin.js';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const PRIVATE = { 'Cache-Control': 'private, no-store', Vary: 'Cookie' };

export async function GET(request) {
  const admin = requireAdmin(request);
  if (!admin.ok) return Response.json(admin, { status: admin.status, headers: PRIVATE });
  const query = new URL(request.url).searchParams;
  const result = listBillingRecords({
    owner: query.get('owner') || undefined,
    requestId: query.get('requestId') || undefined,
    state: query.get('state') ?? undefined,
  });
  return Response.json(result, { status: result.status ?? 200, headers: PRIVATE });
}
