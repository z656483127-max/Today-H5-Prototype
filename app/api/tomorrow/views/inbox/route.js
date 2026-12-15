// B1 · 通知收件箱只读视图（L5 HTTP 适配器）：GET /api/tomorrow/views/inbox?limit=50&since=ISO(optional)
// 与 /api/tomorrow/notifications 同一来源（collectDueDeliveries + notificationsForActor）；鉴权/响应头走 readForOwner。
import { readForOwner } from '@/server/tomorrow/ownerRead';
import { readInboxView } from '@/server/tomorrow/application/uiViews';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function GET(request) {
  return readForOwner(request, (actor) => {
    const params = new URL(request.url).searchParams;
    const result = readInboxView(actor, {
      limit: params.get('limit'),
      since: params.get('since'),
    });
    return result.status === 200 ? result.body : Response.json(result.body, { status: result.status });
  });
}
