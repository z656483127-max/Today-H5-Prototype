import { ownerSession } from '@/server/tomorrow/ownerRead';
import { rangeFor } from '@/server/tomorrow/application/scheduleEvents';

export const dynamic = 'force-dynamic';

// 区间展开：/api/tomorrow/events/range?from=2026-12-12&to=2026-12-19
// from/to 支持纯日期（东八区；to 含当天）或 ISO 时间；为空默认今天起 7 天。
// 返回 events（按发生展开）/ conflicts（时间冲突）/ reminders（提醒触发时刻）。
export function GET(request) {
  const session = ownerSession(request);
  if (!session.ok) return session.response;
  const params = new URL(request.url).searchParams;
  const result = rangeFor(session.actor, { from: params.get('from'), to: params.get('to') });
  return Response.json(result.body, { status: result.status, headers: session.headers });
}
