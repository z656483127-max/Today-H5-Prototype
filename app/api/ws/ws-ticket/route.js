import { NextResponse } from 'next/server';
import { store } from '@/server/store';

export const dynamic = 'force-dynamic';
export async function POST() {
  const t = store.wsTicket.create();
  return NextResponse.json({ ticket: 'local.' + Buffer.from(JSON.stringify(t)).toString('base64url') + '.local' });
}
