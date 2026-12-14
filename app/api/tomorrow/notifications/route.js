import { NextResponse } from 'next/server';
import { verifyOwnerRequest, gateOwnerRequest, ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';
import { errorBody } from '@/server/tomorrow/errorEnvelope';
import { collectDueDeliveries, notificationsForActor, markSeenForActor } from '@/server/tomorrow/application/workDelivery';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

// 工作域到点投递（2026-12-14 第二轮 P0-3，additive）：owner 作用域读口。
// GET /api/tomorrow/notifications?since=<iso>&limit=50 → 先惰性补收（到点未记的提醒/例程；错过补发一次），再列通知。
// 返回 {object:'list', items:[{id,kind,refId,title,text,fireAt,seenAt,meta}], total, unread, serverNow}；不返回 owner 字段。
export async function GET(request) {
  const v = verifyOwnerRequest(request);
  const g = gateOwnerRequest(v);
  if (!g.ok) {
    return NextResponse.json(errorBody(g.code || (g.status === 401 ? 'demo.unauthorized' : 'demo.forbidden'), g.error), { status: g.status });
  }
  let collected = { ok: true, added: 0, skipped: 0 };
  try { collected = collectDueDeliveries(v.actor, { nowMs: Date.now() }); } catch { /* 收集失败不阻断读取 */ }
  const url = new URL(request.url);
  const limitRaw = Number(url.searchParams.get('limit'));
  const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(200, Math.floor(limitRaw))) : 50;
  const sinceRaw = url.searchParams.get('since');
  const sinceMs = sinceRaw && Number.isFinite(Date.parse(sinceRaw)) ? Date.parse(sinceRaw) : null;
  const listed = notificationsForActor(v.actor, { sinceMs, limit });
  return NextResponse.json({
    object: 'list', items: listed.items, total: listed.total, unread: listed.unread,
    serverNow: new Date().toISOString(), added: collected.added || 0,
  }, { headers: { 'Cache-Control': 'private, no-store' } });
}

// POST /api/tomorrow/notifications {ids?: string[]} → 标记已读（缺省=全部未读）；返回 {object:'notification-seen', changed}
export async function POST(request) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  const parsed = await parseJsonObject(request);
  if (!parsed.ok) return NextResponse.json(parsed.error, { status: parsed.status, headers: session.headers });
  const ids = Array.isArray(parsed.body && parsed.body.ids)
    ? parsed.body.ids.filter((x) => typeof x === 'string').slice(0, 200)
    : null;
  const r = markSeenForActor(session.actor, ids, { nowMs: Date.now() });
  if (!r.ok) return NextResponse.json({ object: 'error', ok: false, code: 'notification.mark_failed', message: r.message || '标记已读没成功' }, { status: 500, headers: session.headers });
  return NextResponse.json({ object: 'notification-seen', ok: true, changed: r.changed }, { status: 200, headers: session.headers });
}
