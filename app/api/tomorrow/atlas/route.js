import { NextResponse } from 'next/server';
import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';
import { readForOwner, ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { getAtlas, updateAtlas } from '@/server/tomorrow/application/profile';

export const dynamic = 'force-dynamic';

export async function GET(request) {
  return readForOwner(request, getAtlas);
}

export async function POST(request) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  const parsed = await parseJsonObject(request);
  if (!parsed.ok) return NextResponse.json(parsed.error, { status: parsed.status });
  const result = updateAtlas(session.actor, parsed.body);
  return NextResponse.json(result.body, {
    status: result.status,
    headers: result.status === 400 ? undefined : session.headers,
  });
}
