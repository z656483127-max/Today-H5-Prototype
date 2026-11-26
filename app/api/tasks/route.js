import { NextResponse } from 'next/server';
import { store } from '@/server/store';

export const dynamic = 'force-dynamic';

// EVIDENCE: A -- 形状对齐实测 /v1/tasks：{object,data[],nextCursor,hasMore}
export async function GET(request) {
  const url = new URL(request.url);
  const limit = Math.min(Number(url.searchParams.get('limit') || 50), 100);
  const data = store.tasks.list({ limit });
  return NextResponse.json({ object: 'list', data, nextCursor: null, hasMore: false });
}
