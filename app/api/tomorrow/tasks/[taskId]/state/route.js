import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';
import { NextResponse } from 'next/server';
import { ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { changeTaskState } from '@/server/tomorrow/application/tasks';

export const dynamic = 'force-dynamic';

export async function POST(request, { params }) {
  const { taskId } = await params;
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  const parsed = await parseJsonObject(request);
  if (!parsed.ok) return Response.json(parsed.error, { status: parsed.status, headers: session.headers });
  const result = changeTaskState(session.actor, String(taskId || ''), String(parsed.body.state || '').trim());
  return NextResponse.json(result.body, { status: result.status });
}
