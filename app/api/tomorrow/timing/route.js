import { NextResponse } from 'next/server';
import { readForOwner } from '@/server/tomorrow/ownerRead';
import { timingInfer } from '@/server/tomorrow/timingInfer';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
// B3 #50 时机快照端点：GET readForOwner（只读不写，不落 timing_log——台账写入留给调度泳道）。
// 入参：?scene=&hour=&taskDue=（ISO 或 epoch-ms）。三档：not_now / now / unknown（unknown 不猜）。
export async function GET(request) {
  return readForOwner(request, (actor) => {
    const q = new URL(request.url).searchParams;
    const scene = q.get('scene') || undefined;
    const hourParam = q.get('hour');
    const hour = hourParam !== null && hourParam !== '' ? Number(hourParam) : undefined;
    const r = timingInfer({ scene, hour, taskDue: q.get('taskDue') || undefined });
    return {
      object: 'timing',
      actor,
      scene: scene || null,
      hour: Number.isFinite(hour) ? hour : null,
      decision: r.decision,
      reason: r.reason,
      keyline: r.keyline || null,
      rule: r.rule,
    };
  });
}
