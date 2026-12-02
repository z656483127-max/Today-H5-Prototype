import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';
import { ownerSession } from '@/server/tomorrow/ownerRead';
import { decidePlan } from '@/server/tomorrow/application/plans';

export const dynamic = 'force-dynamic';

export async function POST(request) {
  const session = ownerSession(request);
  if (!session.ok) return session.response;
  const parsed = await parseJsonObject(request);
  if (!parsed.ok) return Response.json(parsed.error, { status: parsed.status });
  if (!['approved', 'rejected'].includes(parsed.body.decision)) {
    return Response.json({ object: 'error', code: 'demo.invalid_input', message: 'decision仅approved/rejected' }, { status: 400 });
  }
  const result = await decidePlan(session.actor, parsed.body);
  return Response.json(result.body, { status: result.status, headers: result.status === 200 ? session.headers : undefined });
}
