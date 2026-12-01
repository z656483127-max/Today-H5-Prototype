import { ownerSession } from '@/server/tomorrow/ownerRead';
import { readCandidateReceipts } from '@/server/tomorrow/candidatePipeline';

export const dynamic = 'force-dynamic';
export async function GET(request) {
  const session = ownerSession(request);
  if (!session.ok) return session.response;
  const raw = new URL(request.url).searchParams.get('limit');
  const result = readCandidateReceipts({ actor:session.actor, limit:raw === null ? 100 : Number(raw) });
  return Response.json(result, { status:result.ok ? 200 : result.status || 503, headers:session.headers });
}
