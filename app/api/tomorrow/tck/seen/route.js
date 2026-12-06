// POST /api/tomorrow/tck/seen —— 今日卡曝光上报（呈现刀 → 管理刀）。
// 体：{ hashes: string[] }（≤20）。记首次 seenAt，供"简报暂停"判断（长期没看到 → 自动生成暂停）。
// 开关 TCK_CARD 关 = 404 零读；只标记本人记录，未知/他人 hash 静默忽略。
import { NextResponse } from 'next/server';
import { tckEnabled, defaultTckBundleStore } from '@/server/tck/feature.mjs';
import { ownerSession } from '@/server/tomorrow/ownerRead';
import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function POST(request) {
  return tckSeen(request);
}

export async function tckSeen(request, deps = {}) {
  const enabled = deps.tckEnabled ?? tckEnabled;
  if (!enabled()) return NextResponse.json({ object: 'error', code: 'tck.disabled' }, { status: 404, headers: { 'Cache-Control': 'private, no-store' } });
  const session = (deps.ownerSession ?? ownerSession)(request);
  if (!session.ok) return session.response;
  const parsed = await (deps.parseJsonObject ?? parseJsonObject)(request);
  if (!parsed.ok) return NextResponse.json(parsed.error, { status: parsed.status, headers: session.headers });
  let r;
  try { r = (deps.store ?? defaultTckBundleStore)().markSeen({ ownerId: session.actor, hashes: parsed.body.hashes }); }
  catch { r = { ok: false, status: 503, code: 'tck.store_error' }; }
  if (!r.ok) return NextResponse.json({ object: 'error', code: r.code }, { status: r.status ?? 503, headers: session.headers });
  return NextResponse.json({ object: 'tckSeen', marked: r.marked }, { status: 200, headers: session.headers });
}
