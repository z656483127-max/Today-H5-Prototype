// GET /api/tomorrow/tck/bundle/[hash] —— 取卡片包（任务卡⑨）。
// 开关 TCK_CARD 关 = 404 零读；开 = owner 会话 + 指纹寻址：本人 → zip 字节流；他人 → 403；不存在 → 404。
import { NextResponse } from 'next/server';
import { tckEnabled, defaultTckBundleStore } from '@/server/tck/feature.mjs';
import { ownerSession } from '@/server/tomorrow/ownerRead';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function GET(request, context) {
  return tckBundle(request, context);
}

export async function tckBundle(request, context, deps = {}) {
  const enabled = deps.tckEnabled ?? tckEnabled;
  if (!enabled()) {
    return NextResponse.json({ object: 'error', code: 'tck.disabled' }, { status: 404, headers: { 'Cache-Control': 'private, no-store' } });
  }
  const session = (deps.ownerSession ?? ownerSession)(request);
  if (!session.ok) return session.response;
  const params = context?.params && typeof context.params.then === 'function' ? await context.params : (context?.params ?? {});
  const hash = params.hash;
  if (typeof hash !== 'string' || !/^[A-Za-z0-9_-]{64}$/.test(hash)) {
    return NextResponse.json({ object: 'error', code: 'tck.not_found' }, { status: 404, headers: session.headers });
  }
  const store = (deps.store ?? defaultTckBundleStore)();
  let result;
  try {
    result = store.get({ hash, ownerId: session.actor });
  } catch {
    result = { ok: false, status: 503, code: 'tck.store_error' };
  }
  if (!result.ok) {
    return NextResponse.json({ object: 'error', code: result.code ?? 'tck.store_error' }, { status: result.status ?? 503, headers: session.headers });
  }
  return new NextResponse(new Uint8Array(result.zip), {
    status: 200,
    headers: { ...session.headers, 'Content-Type': 'application/zip', 'Content-Length': String(result.zip.length) },
  });
}
