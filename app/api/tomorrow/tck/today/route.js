// GET /api/tomorrow/tck/today —— 今天页 TCK 卡列表（任务卡⑨）。
// 开关 TCK_CARD 关 = 404 零读（不碰会话/认证/存储）；开 = owner 会话 + 当日生成清单（读）。
import { NextResponse } from 'next/server';
import { tckEnabled, defaultTckBundleStore } from '@/server/tck/feature.mjs';
import { readForOwner } from '@/server/tomorrow/ownerRead';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function GET(request) {
  return tckToday(request);
}

export function tckToday(request, deps = {}) {
  const enabled = deps.tckEnabled ?? tckEnabled;
  if (!enabled()) {
    return NextResponse.json({ object: 'error', code: 'tck.disabled' }, { status: 404, headers: { 'Cache-Control': 'private, no-store' } });
  }
  const read = deps.readForOwner ?? readForOwner;
  return read(request, (actor) => {
    const store = (deps.store ?? defaultTckBundleStore)();
    // ?view=runs：本人最近生成运行留痕（选题依据、各卡成败、信息源情况），供内测排查
    if (new URL(request.url).searchParams.get('view') === 'runs') {
      const runs = store.runs({ ownerId: actor });
      return runs.ok ? { object: 'tckRuns', items: runs.items } : NextResponse.json({ object: 'error', code: runs.code ?? 'tck.store_error' }, { status: runs.status ?? 503 });
    }
    const result = store.list({ ownerId: actor });
    if (!result.ok) {
      return NextResponse.json({ object: 'error', code: result.code ?? 'tck.store_error' }, { status: result.status ?? 503 });
    }
    return { object: 'tckCards', dayKey: result.dayKey, items: result.items };
  });
}
