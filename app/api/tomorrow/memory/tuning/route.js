// 动态调配只读快照（2026-12-13，对齐总纲「动态调配」/批次 B 遗留）：
// GET /api/tomorrow/memory/tuning → 当前生效的注入阈值（值/默认/边界/来源/是否被夹）。
// 会话保护：ownerSession（配置面只给本人看）；写侧仍走 env（TOMORROW_MEMORY_TUNING），
// 变更审计落 runtime 日志（配置来自进程启动，无需写事件流——不伪造"动态改"的假象）。
import { ownerSession } from '@/server/tomorrow/ownerRead';
import { tuningSnapshot } from '@/server/tomorrow/memory/tuning.js';

export const dynamic = 'force-dynamic';

export function GET(request) {
  const session = ownerSession(request);
  if (!session.ok) return session.response;
  return Response.json(tuningSnapshot(process.env), {
    headers: { ...session.headers, 'Cache-Control': 'private, no-store' },
  });
}
