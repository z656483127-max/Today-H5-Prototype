// 采集状态 API（前端"采集状态卡"消费）
// 契约：docs/plan/collect-h5-limit.md
import { NextResponse } from 'next/server';
import { verifyOwnerRequest, gateOwnerRequest } from '@/server/tomorrow/ownerRead';
import { listSources, snapshotSources } from '@/server/tomorrow/collect/collector';
import { businessDayKey } from '@/server/tomorrow/businessDay';
import { admissionVisibilityEnabled } from '@/server/tomorrow/pipelineFlags';

export const runtime = 'nodejs';

export async function GET(request) {
  const v = verifyOwnerRequest(request);
  const g = gateOwnerRequest(v);
  if (!g.ok) return NextResponse.json({ object: 'error', code: g.code || (g.status === 401 ? 'demo.unauthorized' : 'demo.forbidden'), message: g.error }, { status: g.status });
  const actor = v.actor;
  // 采集计数：H5 源探测（真实统计 task/calendar 今日条数；其余源计数待接读模型，诚实标 0）
  let probe = null;
  let sourceRuns = null;
  try {
    const mod = await import('@/server/tomorrow/collect/h5Sources');
    probe = mod.probeH5Sources(actor);
    // G3 链路① P0-2：最近采集运行台账（开关 TOMORROW_SOURCE_RUNS=1 才有；失败不影响状态卡）。
    sourceRuns = mod.recentSourceRuns(actor);
  }
  catch (_) { probe = { dayKey: businessDayKey(), todayTotal: 0, sources: {} }; }
  const stats = {};
  for (const [id, p] of Object.entries(probe.sources || {})) {
    stats[id] = { itemCount: p.itemCountToday ?? 0, lastCollectedAt: p.lastCollectedAt ?? null };
  }
  const todayTotal = probe.todayTotal ?? 0;
  // A5/G7：active 只给真 probe 成功且有真实证据（计数>0 或 30 天内最近采集）的源；device/MCP 不假 active。
  const sources = snapshotSources(stats, probe.sources || {});
  const active = sources.filter(s => s.status === 'active');
  const body = {
    object: 'collect-status',
    dayKey: businessDayKey(),
    todayTotal,
    activeSources: active.length,
    reservedSources: sources.filter(s => s.status === 'reserved').length,
    distribution: active
      .map(s => ({ id: s.id, name: s.name, itemCount: s.itemCount, lastCollectedAt: s.lastCollectedAt }))
      .filter(s => s.itemCount > 0),
    sources,
  };
  // G3 链路① P1-3：显式区分「未启用」与「确实 0 条」，并给出 limitation（开关默认关，响应形状不变）。
  if (admissionVisibilityEnabled()) {
    const collectEnabled = probe && probe.enabled !== false;
    body.admission = {
      pipeline: 'h5_user_sources',
      enabled: collectEnabled,
      limitation: collectEnabled ? null : 'COLLECT_TYPES=0：采集计数未启用，todayTotal=0 不代表确实没有数据',
    };
    if (Array.isArray(sourceRuns)) body.sourceRuns = sourceRuns;
  }
  return NextResponse.json(body);
}
