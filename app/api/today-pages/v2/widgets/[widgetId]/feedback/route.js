import { legacyGlobalUnavailable } from '@/server/tomorrow/ownerRead';
import { NextResponse } from 'next/server';
import { store } from '@/server/tomorrow/application/persistence';
import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';

export const dynamic = 'force-dynamic';
export async function POST(request, ctx) {
  // A1 路由自守卫（B7）：账号模式 404（遗留全局 fixture 无 owner）。
  const gate = legacyGlobalUnavailable();
  if (gate) return gate;
  const { widgetId } = await ctx.params;
  const parsed = await parseJsonObject(request, { optional: true });
  if (!parsed.ok) return NextResponse.json(parsed.error, { status: parsed.status });
  const body = parsed.body;
  return NextResponse.json(store.feedback.add(widgetId, body.kind || 'useful', body.payload));
}
