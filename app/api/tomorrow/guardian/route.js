import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

// N4 guardian-status：云端守护状态面（B4 24h guardian）。
// 诚实：本仓没有真正的云端守护进程，也没有心跳生产者 —— running 恒 false、lastHeartbeat null、log 空；
// 不伪造在线/心跳/后台活动。scope 是设计声明的守护范围（判断 / 简报 / 记忆守护），不是已运行证据。
// 公开只读：不涉及用户数据；前端在 guardian 页读它，失败则显式回落「未接入守护」。
const GUARDIAN_SCOPE = ['判断', '简报', '记忆守护'];

export function GET() {
  return NextResponse.json({
    object: 'guardian-status',
    running: false,
    lastHeartbeat: null,
    scope: GUARDIAN_SCOPE,
    log: [],
    checkedAt: new Date().toISOString(),
    rule: '规则版状态面：无真守护进程、无心跳生产者；running=false 为如实状态，不假装在线',
  }, {
    status: 200,
    headers: { 'cache-control': 'no-store' },
  });
}
