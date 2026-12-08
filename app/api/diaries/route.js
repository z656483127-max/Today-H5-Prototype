import { NextResponse } from 'next/server';
import { store } from '@/server/tomorrow/application/persistence';
import { legacyGlobalUnavailable } from '@/server/tomorrow/ownerRead';

export const dynamic = 'force-dynamic';

// EVIDENCE: A -- 形状对齐实测 /v1/diaries：{object,data[],nextCursor,hasMore,total}
export async function GET(request) {
  // A1：diaries 表无 owner 列（fixture 来自逆向抓取的个人日记），账号模式下路由整体下线（404）。
  const gate = legacyGlobalUnavailable();
  if (gate) return gate;
  const url = new URL(request.url);
  const limit = Math.min(Number(url.searchParams.get('limit') || 50), 100);
  const data = store.diaries.list({ limit });
  return NextResponse.json({ object: 'list', data, nextCursor: null, hasMore: false, total: data.length });
}
