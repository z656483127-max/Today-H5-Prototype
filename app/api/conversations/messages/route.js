import { NextResponse } from 'next/server';
import fs from 'node:fs';
import path from 'node:path';

export const dynamic = 'force-dynamic';

// EVIDENCE: A -- 实测 /v1/conversations/messages?isMainChat=true&limit=100
// 返回 {success,code,message,data:{items[],paging}}；items 含 role/body/createdAt 等 15 字段
export async function GET(request) {
  const url = new URL(request.url);
  const limit = Math.min(Number(url.searchParams.get('limit') || 50), 100);
  const j = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'server', 'fixtures', 'conversations-messages.json'), 'utf8'));
  const items = ((j.data && j.data.items) || []).slice(0, limit);
  return NextResponse.json({ ...j, data: { ...(j.data || {}), items, paging: { ...((j.data && j.data.paging) || {}), returned: items.length } } });
}
