import { NextResponse } from 'next/server';
import { ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { createMemoryStore } from '@/server/tomorrow/memory';
import { refresh } from '@/server/tomorrow/memoryRefresh';
import { normalizeMemoryError } from '@/server/tomorrow/errorEnvelope';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
// B2 #48 持续刷新端点：POST ownerWriteSession（限流）→ refresh（走既有 save CAS，version+1、lastRefreshedAt 更新、置信 note 追加）。
const STATUS = { invalid_input: 400, invalid_json: 400, not_found: 404, forbidden: 403, conflict: 409, storage_error: 503 };
export async function POST(request, { params }) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  const id = (await params).id;
  let body = null;
  try { body = await request.json(); } catch { body = null; }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return NextResponse.json({ object: 'error', code: 'demo.invalid_json', message: 'invalid json body' }, { status: 400 });
  }
  const r = refresh(createMemoryStore(), session.actor, id, Number(body.version), { evidence: body.evidence });
  if (!r.ok) {
    return NextResponse.json(
      normalizeMemoryError({ status: STATUS[r.code] || 500, json: { code: r.code, message: r.message } }).body,
      { status: STATUS[r.code] || 500 },
    );
  }
  return NextResponse.json(r, { status: 200 });
}
