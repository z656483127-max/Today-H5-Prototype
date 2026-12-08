import { readForOwner, ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';
import { listCalendar, listDerivationSources, scheduleEntry, removeEntry } from '@/server/tomorrow/application/calendar';

export const dynamic = 'force-dynamic';

export function GET(request) {
  return readForOwner(request, new URL(request.url).searchParams.get('view') === 'derive-sources' ? listDerivationSources : listCalendar);
}

export async function POST(request) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  const parsed = await parseJsonObject(request);
  if (!parsed.ok) return Response.json(parsed.error, { status: parsed.status });
  const result = scheduleEntry(session.actor, parsed.body);
  return Response.json(result.body, { status: result.status, headers: result.status === 200 ? session.headers : undefined });
}

export function DELETE(request) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  const id = new URL(request.url).searchParams.get('id') || '';
  const result = removeEntry(session.actor, id);
  return Response.json(result.body, { status: result.status, headers: result.status === 200 ? session.headers : undefined });
}
