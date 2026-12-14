// 数据源注册表 API（前端"数据源管理"页消费）
// 契约：docs/plan/collect-h5-limit.md
import { NextResponse } from 'next/server';
import { verifyOwnerRequest, gateOwnerRequest } from '@/server/tomorrow/ownerRead';
import { snapshotSources } from '@/server/tomorrow/collect/collector';
import { probeH5Sources } from '@/server/tomorrow/collect/h5Sources';

export const runtime = 'nodejs';

export async function GET(request) {
  const v = verifyOwnerRequest(request);
  const g = gateOwnerRequest(v);
  if (!g.ok) return NextResponse.json({ object: 'error', code: g.code || (g.status === 401 ? 'demo.unauthorized' : 'demo.forbidden'), message: g.error }, { status: g.status });
  const actor = v.actor;
  const { searchParams } = new URL(request.url);
  const kind = searchParams.get('kind') || undefined;
  const status = searchParams.get('status') || undefined;
  // A5/G7：先做真 probe（同 /collect/status），active 只给有真实证据的源；device/MCP 未接不标 active。
  let probe = { sources: {} };
  try { probe = probeH5Sources(actor); } catch (_) { probe = { sources: {} }; }
  const stats = {};
  for (const [id, p] of Object.entries(probe.sources || {})) {
    stats[id] = { itemCount: p.itemCountToday ?? 0, lastCollectedAt: p.lastCollectedAt ?? null };
  }
  const sources = snapshotSources(stats, probe.sources || {}).filter(s =>
    (!kind || s.kind === kind) && (!status || s.status === status)
  );
  return NextResponse.json({
    object: 'collect-sources',
    total: sources.length,
    h5: sources.filter(s => s.kind === 'h5').length,
    mock: sources.filter(s => s.kind === 'mock').length,
    reserved: sources.filter(s => s.status === 'reserved').length,
    sources,
  });
}
