import { NextResponse } from 'next/server';
import { store } from '@/server/tomorrow/application/persistence';

export const dynamic = 'force-dynamic';

// OWN 写契约：PUT briefs/{param}/schedule · body {schedule:object}
export async function PUT(request, context) {
  const { param } = await context.params;
  let body = {};
  try { body = await request.json(); } catch (e) { return NextResponse.json({ object: 'error', code: 'invalid_json', synthetic: true }, { status: 400 }); }
  if (!body.schedule || typeof body.schedule !== 'object' || Array.isArray(body.schedule)) {
    return NextResponse.json({ object: 'error', code: 'invalid_schedule', message: 'schedule must be object', synthetic: true }, { status: 400 });
  }
  const r = store.briefs.setSchedule(param, body.schedule);
  if (!r.ok) return NextResponse.json({ object: 'error', code: 'brief.not_found', message: r.error, synthetic: true }, { status: 404 });
  return NextResponse.json({ object: 'brief', data: { id: param, schedule: body.schedule }, synthetic: true, note: 'OWN 写契约：Today 响应未实测' });
}