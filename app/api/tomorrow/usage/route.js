import { NextResponse } from 'next/server';
import { readForOwner } from '@/server/tomorrow/ownerRead';
import { billingEnabled, billingRemaining, usageSummary } from '@/server/tomorrow/usageLedger';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// P7 成本账读口（只读）：GET /api/tomorrow/usage → 按账号的用量与成本汇总
// 红线：只报用量与成本（元），不做用户评分；mock/fake 调用未记账（写入侧已过滤）。
export function GET(request) {
  return readForOwner(request, (actor) => {
    const s = usageSummary({ actor });
    if (!s.ok) {
      return NextResponse.json({ object: 'error', code: 'demo.storage_error', message: '用量读取失败：' + s.error }, { status: 503 });
    }
    const billing = billingEnabled() ? billingRemaining({ actor }) : null;
    if (billing && !billing.ok) {
      return NextResponse.json({
        ok: false,
        object: 'error',
        code: billing.code,
        message: billing.error,
      }, { status: billing.status });
    }
    return {
      object: 'usage',
      totalCost: s.totalCost,
      events: s.events,
      byKind: s.byKind,
      note: '只统计真实调用（mock 不计）；成本按官方峰时价估算，仅作成本归因参考',
      ...(billing ? { billing: { dimensions: billing.dimensions } } : {}),
    };
  });
}
