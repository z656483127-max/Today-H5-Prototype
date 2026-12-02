import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';
import { ownerSession } from '@/server/tomorrow/ownerRead';
import { previewPlan } from '@/server/tomorrow/application/plans';

export const dynamic = 'force-dynamic';

export async function POST(request) {
  const session = ownerSession(request);
  if (!session.ok) return session.response;
  const parsed = await parseJsonObject(request);
  if (!parsed.ok) return Response.json(parsed.error, { status: parsed.status });
  const result = await previewPlan(session.actor, parsed.body, request.signal);
  return Response.json(result.body, { status: result.status, headers: result.status === 200 ? session.headers : undefined });
}
