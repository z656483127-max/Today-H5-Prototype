import { NextResponse } from 'next/server';
import { readForOwner } from '@/server/tomorrow/ownerRead';
import { timingInfer } from '@/server/tomorrow/timingInfer';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
// B3 #50 时机快照端点：GET readForOwner（只读不写，不落 timing_log——台账写入留给调度泳道）。
// 入参：?scene=&hour=&taskDue=（ISO 或 epoch-ms）。三档：not_now / now / unknown（unknown 不猜）。
// B2C 契约映射（仅返回形状映射层，不动 timingInfer 纯函数）：
// Muse 批2 形状 {suitable:boolean|null, label}。FIX-B2C：not_now →「不合适」（安静/未到点都不打扰）；
// 「可延后」不出现（deferTo 未实现，延后时间留给判断合同与 deferLabel，本端点不编）。
const TIMING_LABEL_MUSE = { now: '合适', not_now: '不合适' };
export async function GET(request) {
  return readForOwner(request, (actor) => {
    const q = new URL(request.url).searchParams;
    const scene = q.get('scene') || undefined;
    const hourParam = q.get('hour');
    const hour = hourParam !== null && hourParam !== '' ? Number(hourParam) : undefined;
    const r = timingInfer({ scene, hour, taskDue: q.get('taskDue') || undefined });
    const suitable = r.decision === 'now' ? true : (r.decision === 'not_now' ? false : null);
    const label = TIMING_LABEL_MUSE[r.decision] || '待定';
    return {
      object: 'timing',
      actor,
      scene: scene || null,
      hour: Number.isFinite(hour) ? hour : null,
      decision: r.decision,
      suitable,
      label,
      reason: r.reason,
      keyline: r.keyline || null,
      rule: r.rule,
    };
  });
}
