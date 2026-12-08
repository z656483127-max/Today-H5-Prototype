import { ownerSession } from '@/server/tomorrow/ownerRead';
import { getLayout } from '@/server/tomorrow/application/briefViews';

export const dynamic = 'force-dynamic';

export async function GET(request) {
  const session = ownerSession(request);
  if (!session.ok) return session.response;
  return Response.json(await getLayout(session.actor), { headers: session.headers });
}
