import {resolveManagedBriefs} from '@/server/tomorrow/application/managedBriefs';
import { readBriefBatch } from '@/server/tomorrow/application/taskBriefs';
import { readTodayBriefSnapshot } from '@/server/tomorrow/application/briefLive';
import { storeForOwner } from '@/server/tomorrow/application/persistence';
import { readForOwner } from '@/server/tomorrow/ownerRead';
import { briefDayFormatter, briefDayRange, composeBriefs } from '@/server/tomorrow/briefs';
import { readDayState } from '@/server/tomorrow/events/state';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// A3 三种简报读口（GET 只读，零写入）：
//   - 无 timeZone 参数：保持旧同步形状（object/morning/evening/health/generatedAt），兼容既有调用方；
//   - 显式 timeZone 参数（A5/G1 实时同源快照，additive）：加 businessDate/asOf/dataVersion/counts/liveText，
//     数字与文案同源（今日卡片数/首卡=今日批次；待处置=任务页同投影），每次读取按当前源重算。
//   - view=batch：今日批次（readBriefBatch，同源今日名单）。
//   - 新规范读口：GET /api/tomorrow/brief（见 ../brief/route.js）。
// 无数据时各简报为空字符串（不编内容）；每份由纯函数裁剪到 ≤200 字；无评分/焦虑指标词。
export function GET(request) {
  return readForOwner(request, (actor) => {
    const query = new URL(request.url).searchParams;
    const stateHeader = request.headers.get('x-tomorrow-state');
    // Explicit opt-in: default/legacy GET remains synchronous and unchanged.
    if (query.get('view') === 'batch') {
      return readBriefBatch(actor, stateHeader,
        { timeZone: query.get('timeZone') || 'Asia/Shanghai' })
        .then(result => Response.json(result.body, { status: result.status }));
    }
    const explicitZone = query.get('timeZone');
    if (explicitZone) {
      // 非法时区同步 400（旧契约：GET 在无 view 时同步返回；勿让调用方拿到 Promise）。
      try { briefDayFormatter(explicitZone); } catch (_) {
        return Response.json({ object: 'error', code: 'demo.invalid_time_zone', message: '无效时区' }, { status: 400 });
      }
      // 显式 timeZone → 规范化实时快照（additive；不改变无参数旧形状）。
      return readTodayBriefSnapshot(actor, stateHeader, {
        timeZone: explicitZone,
        trigger: query.get('trigger') === 'scheduled' ? 'scheduled' : 'manual',
      }).then(result => Response.json(result.body, { status: result.status }));
    }
    const now = new Date();
    const managed=resolveManagedBriefs(actor,{nowMs:now.getTime(),trigger:query.get('trigger')==='scheduled'?'scheduled':'manual'});
    if(managed.ok===false)return Response.json({object:'error',code:managed.code},{status:managed.status??503});
    const timeZone = undefined;
    let calendar;
    try { calendar = briefDayFormatter(timeZone); } catch {
      return Response.json({ object: 'error', code: 'demo.invalid_time_zone', message: '无效时区' }, { status: 400 });
    }
    // A task created long ago can still be completed or scheduled today.
    const tasks = storeForOwner(actor).tasks.list({ limit: -1 });
    const range = timeZone ? briefDayRange(now, calendar) : undefined;
    const ds = readDayState({ actor, fields: ['bodyState'], dayKey: calendar.format(now), range });
    const dayState = ds && ds.ok && ds.values ? ds.values : {};
    const { morning, evening, health } = composeBriefs({
      tasks,
      dayState,
      nowText: now.toISOString(),
      calendar,
      ...(managed.enabled===true?{enabled:managed.allowed}:{}),
    });
    return {
      object: 'briefs',
      morning,
      evening,
      health,
      generatedAt: now.toISOString(),
      ...(managed.enabled===true?{management:{version:managed.version,briefs:managed.briefs}}:{}),
    };
  });
}
