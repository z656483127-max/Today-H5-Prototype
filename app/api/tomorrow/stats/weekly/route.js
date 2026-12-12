// 本周复盘 / 统计（P1 复盘与统计，2026-12-12）。
// GET /api/tomorrow/stats/weekly?now=  → 本周四指标（任务完成率/习惯打卡率/日程数/记忆新增）+ 7 天热力图
//                                      + 最近 8 周趋势 + 最近一份周报（带 stale 标记）。
// 会话与限流统一走 ownerRead（401/403/429）；信封 {object, ...} / {object:'error', code, message}。
// 口径：窗口按服务端业务时区（默认 Asia/Shanghai）算；now 只用于测试/复盘注入（同 proactive/ask 约定）。
import { ownerSession } from '@/server/tomorrow/ownerRead';
import { normalizeReviewNow, reviewStatsFor } from '@/server/tomorrow/review/service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function GET(request) {
  const session = ownerSession(request);
  if (!session.ok) return session.response;
  const params = new URL(request.url).searchParams;
  const now = normalizeReviewNow(params.get('now'));
  if (now === null) {
    return Response.json(
      { object: 'error', code: 'demo.invalid_input', message: 'now 必须是正的毫秒时间戳' },
      { status: 400, headers: session.headers },
    );
  }
  const result = reviewStatsFor(session.actor, { kind: 'week', now });
  return Response.json(result.body, { status: result.status, headers: session.headers });
}
