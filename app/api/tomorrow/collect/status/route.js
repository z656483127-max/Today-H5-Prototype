// 采集状态 API（前端"采集状态卡"消费）
// 契约：docs/plan/collect-h5-limit.md
import { NextResponse } from 'next/server';
import { verifyOwnerRequest, gateOwnerRequest } from '@/server/tomorrow/ownerRead';
import { listSources, snapshotSources } from '@/server/tomorrow/collect/collector';

export const runtime = 'nodejs';

export async function GET(request) {
  const v = verifyOwnerRequest(request);
  const g = gateOwnerRequest(v);
  if (!g.ok) return NextResponse.json({ object: 'error', code: g.code || (g.status === 401 ? 'demo.unauthorized' : 'demo.forbidden'), message: g.error }, { status: g.status });
  const actor = v.actor;
  // 采集计数：H5 极限版先返回注册表与空分布（事件统计待接 eventJournal 只读查询）
  const stats = {};
  const todayTotal = 0;
  const sources = snapshotSources(stats);
  const active = sources.filter(s => s.status === 'active');
  return NextResponse.json({
    object: 'collect-status',
    dayKey: new Date().toISOString().slice(0, 10),
    todayTotal,
    activeSources: active.length,
    reservedSources: sources.filter(s => s.status === 'reserved').length,
    distribution: active
      .map(s => ({ id: s.id, name: s.name, itemCount: s.itemCount, lastCollectedAt: s.lastCollectedAt }))
      .filter(s => s.itemCount > 0),
    sources,
  });
}
