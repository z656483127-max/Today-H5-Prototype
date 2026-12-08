import { NextResponse } from 'next/server';
import { verifyOwnerRequest, gateOwnerRequest } from '@/server/tomorrow/ownerRead';
import { readTodayFeed } from '@/server/tomorrow/application/feed';

export const dynamic = 'force-dynamic';

// 语义开关（只读、additive）：
//   默认（无参数）= 推送语义（时机窗判定，give_now/give_brief 才是「此刻该给」）；
//   ?view=today 或 ?all=1（?mode=today/all 同义）= 今日浏览视图：用户主动看今日页，
//   返回今天相关的全部任务（含判定为 later/skip 的，decision 照常保留），供主动浏览。
function feedViewOptions(request) {
  let params;
  try {
    params = new URL(request.url).searchParams;
  } catch {
    return {};
  }
  const view = params.get('view');
  const all = params.get('all');
  const mode = params.get('mode');
  if (view === 'today' || all === '1' || all === 'true' || mode === 'today' || mode === 'all') return { view: 'today' };
  return {};
}

export async function GET(request) {
  const v = verifyOwnerRequest(request);
  const g = gateOwnerRequest(v);
  if (!g.ok) return NextResponse.json({ object: 'error', code: g.code || (g.status === 401 ? 'demo.unauthorized' : 'demo.forbidden'), message: g.error }, { status: g.status });
  const stateHeader = request.headers.get('x-tomorrow-state');
  const result = await readTodayFeed(v.actor, stateHeader, feedViewOptions(request));
  return NextResponse.json(result.body, { status: result.status });
}
