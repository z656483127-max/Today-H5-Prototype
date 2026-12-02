import { NextResponse } from 'next/server';
import { store } from '@/server/tomorrow/application/persistence';

export const dynamic = 'force-dynamic';
export async function POST(request, ctx) {
  const { widgetId } = await ctx.params;
  const body = await request.json().catch(() => ({}));
  return NextResponse.json(store.feedback.add(widgetId, body.kind || 'useful', body.payload));
}
