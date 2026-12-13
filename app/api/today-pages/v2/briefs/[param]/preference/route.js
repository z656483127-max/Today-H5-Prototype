import { legacyGlobalUnavailable } from '@/server/tomorrow/ownerRead';
import { NextResponse } from 'next/server';
import { store } from '@/server/tomorrow/application/persistence';
import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';

export const dynamic = 'force-dynamic';

// OWN 写契约：PUT briefs/{param}/preference · body {text:string}（≤20000）
export async function PUT(request, context) {
  // A1 路由自守卫（B7）：账号模式 404（遗留全局 fixture 无 owner）。
  const gate = legacyGlobalUnavailable();
  if (gate) return gate;
  const { param } = await context.params;
  const parsed = await parseJsonObject(request);
  if (!parsed.ok) return NextResponse.json(parsed.error, { status: parsed.status });
  const body = parsed.body;
  if (typeof body.text !== 'string' || body.text.length > 20000) {
    return NextResponse.json({ object: 'error', code: 'invalid_text', message: 'text must be string <= 20000', synthetic: true }, { status: 400 });
  }
  const opts = typeof body.version === 'string' ? { version: body.version } : {};
  const r = store.preferences.set(param, body.text, opts);
  if (!r.ok) return NextResponse.json({ object: 'error', code: 'brief.not_found', message: r.error, synthetic: true }, { status: 404 });
  return NextResponse.json({ object: 'brief_preference', data: { briefId: param, text: body.text }, synthetic: true, note: 'OWN 写契约：Today 响应未实测' });
}