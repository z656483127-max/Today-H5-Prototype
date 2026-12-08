import { NextResponse } from 'next/server';
import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';
import { readForOwner, ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { getProfile, updateProfile } from '@/server/tomorrow/application/profile';

export const dynamic = 'force-dynamic';

export async function GET(request) {
  return readForOwner(request, getProfile);
}

export async function POST(request) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  const parsed = await parseJsonObject(request);
  if (!parsed.ok) return NextResponse.json(parsed.error, { status: parsed.status });
  const result = updateProfile(session.actor, parsed.body);
  return NextResponse.json(result.body, {
    status: result.status,
    headers: result.status === 200 ? session.headers : undefined,
  });
}
