// 采集状态 API（前端"采集状态卡"消费）
// 契约：docs/plan/collect-h5-limit.md
import { NextResponse } from 'next/server';
import { verifyOwnerRequest, gateOwnerRequest } from '@/server/tomorrow/ownerRead';
import { listSources, snapshotSources } from '@/server/tomorrow/collect/collector';
import { businessDayKey } from '@/server/tomorrow/businessDay';

export const runtime = 'nodejs';

export async function GET(request) {
  const v = verifyOwnerRequest(request);
  const g = gateOwnerRequest(v);
  if (!g.ok) return NextResponse.json({ object: 'error', code: g.code || (g.status === 401 ? 'demo.unauthorized' : 'demo.forbidden'), message: g.error }, { status: g.status });
  const actor = v.actor;
  // 采集计数：H5 源探测（真实统计 task/calendar 今日条数；其余源计数待接读模型，诚实标 0）
  let probe = null;
  try { probe = (await import('@/server/tomorrow/collect/h5Sources')).probeH5Sources(actor); }
  catch (_) { probe = { dayKey: businessDayKey(), todayTotal: 0, sources: {} }; }
  const stats = {};
  for (const [id, p] of Object.entries(probe.sources || {})) {
    stats[id] = { itemCount: p.itemCountToday ?? 0, lastCollectedAt: p.lastCollectedAt ?? null };
  }
  const todayTotal = probe.todayTotal ?? 0;
  const sources = snapshotSources(stats);
  const active = sources.filter(s => s.status === 'active');
  return NextResponse.json({
    object: 'collect-status',
    dayKey: businessDayKey(),
    todayTotal,
    activeSources: active.length,
    reservedSources: sources.filter(s => s.status === 'reserved').length,
    distribution: active
      .map(s => ({ id: s.id, name: s.name, itemCount: s.itemCount, lastCollectedAt: s.lastCollectedAt }))
      .filter(s => s.itemCount > 0),
    sources,
  });
}
