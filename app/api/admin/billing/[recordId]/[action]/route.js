import { reconcileBillingRecord, requireAdmin } from '../../../../../../server/tomorrow/application/admin.js';
import { isSameOriginMutation } from '../../../../../../server/tomorrow/authn/index.js';
import { parseJsonObject } from '../../../../../../server/tomorrow/parseJsonObject.js';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const PRIVATE = { 'Cache-Control': 'private, no-store', Vary: 'Cookie' };

export async function POST(request, context) {
  const admin = requireAdmin(request);
  if (!admin.ok) return Response.json(admin, { status: admin.status, headers: PRIVATE });
  if (!isSameOriginMutation(request)) {
    return Response.json({ ok: false, code: 'authn.origin' }, { status: 403, headers: PRIVATE });
  }
  const { recordId, action } = await context.params;
  if (action !== 'settle' && action !== 'release') {
    return Response.json({ ok: false, code: 'billing.action_not_found' }, { status: 404, headers: PRIVATE });
  }
  const parsed = await parseJsonObject(request);
  if (!parsed.ok) return Response.json(parsed.error, { status: parsed.status, headers: PRIVATE });
  const { body } = parsed;
  const result = reconcileBillingRecord({
    recordId, owner: body.owner, decision: action, reason: body.reason, operator: admin.ownerId,
  });
  return Response.json(result, { status: result.status ?? 200, headers: PRIVATE });
}
