import { NextResponse } from 'next/server';
import { store } from '@/server/tomorrow/application/persistence';

export const dynamic = 'force-dynamic';

// OWN 写契约：PUT briefs/{param}/enabled · body {enabled:boolean}（目标 payload/响应未实测）
export async function PUT(request, context) {
  const { param } = await context.params;
  let body = {};
  try { body = await request.json(); } catch (e) { return NextResponse.json({ object: 'error', code: 'invalid_json', synthetic: true }, { status: 400 }); }
  if (typeof body.enabled !== 'boolean') {
    return NextResponse.json({ object: 'error', code: 'invalid_enabled', message: 'enabled must be boolean', synthetic: true }, { status: 400 });
  }
  const r = store.briefs.setEnabled(param, body.enabled);
  if (!r.ok) return NextResponse.json({ object: 'error', code: 'brief.not_found', message: r.error, synthetic: true }, { status: 404 });
  return NextResponse.json({ object: 'brief', data: { id: param, enabled: body.enabled }, synthetic: true, note: 'OWN 写契约：Today 响应未实测' });
}