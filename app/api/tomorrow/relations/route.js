import { NextResponse } from 'next/server';
import { readForOwner, ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { createRelationStore } from '@/server/tomorrow/relationGraph';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
// B1b #44 关系库端点：GET 按 depth 分组返回（readForOwner，读不限流）；
// POST 建/升边（ownerWriteSession，每 actor 每端点限流；mode:'decay' 仅衰减 dynamic 边）；DELETE 撤边（可逆，重建即恢复）。
const STATUS = { invalid_input: 400, not_found: 404, forbidden: 403, storage_error: 503 };

function envelope(result, status) {
  return NextResponse.json({ ...result }, { status });
}

export async function GET(request) {
  return readForOwner(request, (actor) => {
    const r = createRelationStore().grouped(actor);
    if (!r.ok) return envelope({ object: 'error', code: 'demo.' + r.code, message: r.message }, STATUS[r.code] || 500);
    return {
      object: 'list',
      rule: '关系规则版（事实/意图/动态 × 核心/周边/陌生）· 仅事实计数，不做预测',
      groups: r.groups,
      counts: r.counts,
      total: r.total,
    };
  });
}

export async function POST(request) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  let body = null;
  try { body = await request.json(); } catch { body = null; }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return NextResponse.json({ object: 'error', code: 'demo.invalid_input', message: 'invalid json body' }, { status: 400 });
  }
  const store = createRelationStore();
  let r;
  if (body.mode === 'decay') {
    r = store.decay(session.actor, { from: body.from, to: body.to, kind: body.kind, depth: body.depth, factor: body.factor });
  } else {
    r = store.upsert(session.actor, { from: body.from, to: body.to, kind: body.kind, depth: body.depth, strength: body.strength });
  }
  if (!r.ok) return NextResponse.json({ object: 'error', code: 'demo.' + r.code, message: r.message }, { status: STATUS[r.code] || 500 });
  return NextResponse.json(r, { status: 200 });
}

export async function DELETE(request) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  let body = null;
  try { body = await request.json(); } catch { body = null; }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return NextResponse.json({ object: 'error', code: 'demo.invalid_input', message: 'invalid json body' }, { status: 400 });
  }
  const r = createRelationStore().revoke(session.actor, { from: body.from, to: body.to, kind: body.kind, depth: body.depth });
  if (!r.ok) return NextResponse.json({ object: 'error', code: 'demo.' + r.code, message: r.message }, { status: STATUS[r.code] || 500 });
  return NextResponse.json(r, { status: 200 });
}
