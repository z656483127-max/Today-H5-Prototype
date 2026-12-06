import { readForOwner } from '@/server/tomorrow/ownerRead';
import { tckEnabled, readTckToday } from '@/server/tomorrow/application/tckCards';

export const dynamic = 'force-dynamic';

// 开关 TCK_CARD 关 = 404，且不做任何读取。
export function GET(request) {
  if (!tckEnabled()) return new Response(null, { status: 404 });
  return readForOwner(request, (actor) => {
    const r = readTckToday(actor);
    return Response.json(r.body, { status: r.status });
  });
}
