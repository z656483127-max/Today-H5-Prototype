// B1 · 任务列表只读视图（L5 HTTP 适配器）：GET /api/tomorrow/views/tasks
// 鉴权/响应头/错误信封统一走 readForOwner；分组/排序与读编排在 L4 application/uiViews。
import { readForOwner } from '@/server/tomorrow/ownerRead';
import { readTaskListView } from '@/server/tomorrow/application/uiViews';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function GET(request) {
  return readForOwner(request, (actor) => {
    const result = readTaskListView(actor);
    return result.status === 200 ? result.body : Response.json(result.body, { status: result.status });
  });
}
