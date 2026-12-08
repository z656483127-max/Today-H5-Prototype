// 数据源注册表 API（前端"数据源管理"页消费）
// 契约：docs/plan/collect-h5-limit.md
import { NextResponse } from 'next/server';
import { verifyOwnerRequest, gateOwnerRequest } from '@/server/tomorrow/ownerRead';
import { snapshotSources } from '@/server/tomorrow/collect/collector';

export const runtime = 'nodejs';

export async function GET(request) {
  const v = verifyOwnerRequest(request);
  const g = gateOwnerRequest(v);
  if (!g.ok) return NextResponse.json({ object: 'error', code: g.code || (g.status === 401 ? 'demo.unauthorized' : 'demo.forbidden'), message: g.error }, { status: g.status });
  const actor = v.actor;
  const { searchParams } = new URL(request.url);
  const kind = searchParams.get('kind') || undefined;
  const status = searchParams.get('status') || undefined;
  const sources = snapshotSources().filter(s =>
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
