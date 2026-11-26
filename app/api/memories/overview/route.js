import { NextResponse } from 'next/server';
import { store } from '@/server/store';

export const dynamic = 'force-dynamic';

// EVIDENCE: A -- 形状对齐实测 /v1/memories/overview：{success,code,message,data:{enableHealth,items[]}}
export async function GET() {
  const items = store.memories.overview();
  return NextResponse.json({ success: true, code: 'common.ok', message: 'OK', data: { enableHealth: true, items } });
}
