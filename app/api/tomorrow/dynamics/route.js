// GET /api/tomorrow/dynamics —— 系统动力学观测（回路状态 + 信号 + 事件计数）。
//   不是用户画像评分（红线），只是"回路有没有在转"的仪表盘。
import { NextResponse } from 'next/server';
import { readForOwner } from '@/server/tomorrow/ownerRead';
import { listLoops } from '@/server/tomorrow/application/dynamicsGateway';
import { registerCoreLoops } from '@/server/tomorrow/application/dynamicsGateway';
import { readDynamics } from '@/server/tomorrow/application/dynamicsGateway';
import { stats } from '@/server/tomorrow/application/dynamicsGateway';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request) {
  // 保证回路已注册（首次访问时注册；幂等）
  try { registerCoreLoops(); } catch (_) { /* 注册失败不阻断观测 */ }
  return readForOwner(request, (actor) => {
    const dyn = readDynamics(actor);
    return {
      object: 'dynamics',
      loops: listLoops(),
      subscriptions: stats(),
      signals: dyn.signals,
      summary: dyn.summary,
      events: dyn.events,
      rule: '系统动力学观测：三条回路（R1 信任复利 / R2 反馈学习 / B1 打扰刹车）的信号累积；不做用户评分',
    };
  });
}
