import { NextResponse } from 'next/server';
import { store } from '@/server/store';

export const dynamic = 'force-dynamic';
export async function GET() {
  return NextResponse.json({ data: { items: store.flags.list(), attributes: { appEnv: 'local', appRegion: 'cn', appStage: 'baseline', appLane: 'baseline' } } });
}
