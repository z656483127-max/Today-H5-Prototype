import { NextResponse } from 'next/server';
import { dryRunPayload } from '@/server/p5/api';
export const dynamic = 'force-dynamic';

export async function GET() {
  return NextResponse.json(dryRunPayload());
}