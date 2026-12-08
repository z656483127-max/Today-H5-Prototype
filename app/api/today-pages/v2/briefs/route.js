import { NextResponse } from 'next/server';
import { store } from '@/server/tomorrow/application/persistence';

export const dynamic = 'force-dynamic';
export async function GET() {
  return NextResponse.json({ data: { items: store.briefs.list() } });
}
