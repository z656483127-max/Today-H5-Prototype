// B1 · 今日只读视图（L5 HTTP 适配器）：GET /api/tomorrow/views/today?date=YYYY-MM-DD(optional)
// 鉴权/响应头/错误信封统一走 readForOwner；读编排与纯 builder 在 L4 application/uiViews。
import { readForOwner } from '@/server/tomorrow/ownerRead';
import { readTodayView } from '@/server/tomorrow/application/uiViews';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function GET(request) {
  return readForOwner(request, async (actor) => {
    const params = new URL(request.url).searchParams;
    const result = await readTodayView(actor, {
      date: params.get('date'),
      stateHeader: request.headers.get('x-tomorrow-state'),
    });
    return result.status === 200 ? result.body : Response.json(result.body, { status: result.status });
  });
}
