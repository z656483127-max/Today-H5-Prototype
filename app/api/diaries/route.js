import { NextResponse } from 'next/server';
import { store } from '@/server/tomorrow/application/persistence';

export const dynamic = 'force-dynamic';

// EVIDENCE: A -- 形状对齐实测 /v1/diaries：{object,data[],nextCursor,hasMore,total}
export async function GET(request) {
  const url = new URL(request.url);
  const limit = Math.min(Number(url.searchParams.get('limit') || 50), 100);
  const data = store.diaries.list({ limit });
  return NextResponse.json({ object: 'list', data, nextCursor: null, hasMore: false, total: data.length });
}
