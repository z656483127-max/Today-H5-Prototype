// A5 · Today 简报实时同源读口（GET 只读；G1/G8）
// 返回一个 owner × 一个业务日（默认 Asia/Shanghai）× 一个数据版本的完整快照：
//   {object:'briefs', timeZone, businessDate, asOf, generatedAt, dataVersion,
//    counts:{cards, firstCard:{id,title}|null, pendingTasks}, liveText, morning, evening, health}
// 每次读取按当前 store/feed 重算（无缓存）；卡片数/首卡 = 今日批次（readBriefBatch 今日名单），
// 待处置 = 任务页同一投影（taskType=plan, disposition pending/空, status≠canceled）。
import { readForOwner } from '@/server/tomorrow/ownerRead';
import { readTodayBriefSnapshot, LIVE_BRIEF_TIMEZONE } from '@/server/tomorrow/application/briefLive';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function GET(request) {
  return readForOwner(request, (actor) => {
    const query = new URL(request.url).searchParams;
    const timeZone = query.get('timeZone') || LIVE_BRIEF_TIMEZONE;
    return readTodayBriefSnapshot(actor, request.headers.get('x-tomorrow-state'), {
      timeZone,
      trigger: query.get('trigger') === 'scheduled' ? 'scheduled' : 'manual',
    }).then((result) => result.status === 200
      ? result.body
      : Response.json(result.body, { status: result.status }));
  });
}
