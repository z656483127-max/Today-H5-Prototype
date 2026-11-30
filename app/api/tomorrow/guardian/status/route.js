import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

// GET /api/tomorrow/guardian/status：与 ../route.js 同一诚实状态（无真守护进程）。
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
