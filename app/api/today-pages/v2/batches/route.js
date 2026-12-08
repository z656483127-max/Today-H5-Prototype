import { NextResponse } from 'next/server';
import { store } from '@/server/tomorrow/application/persistence';
import { legacyGlobalUnavailable } from '@/server/tomorrow/ownerRead';

export const dynamic = 'force-dynamic';
export async function GET(request) {
  // A1：batches/widgets 为全局 fixture（无 owner），账号模式整路由 404。
  const gate = legacyGlobalUnavailable();
  if (gate) return gate;
  const url = new URL(request.url);
  const limit = Math.min(Number(url.searchParams.get('limit') || 20), 50);
  return NextResponse.json(store.batches.list({ limit }));
}
