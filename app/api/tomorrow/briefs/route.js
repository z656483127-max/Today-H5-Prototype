import {resolveManagedBriefs} from '@/server/tomorrow/application/managedBriefs';
import { readBriefBatch } from '@/server/tomorrow/application/taskBriefs';
import { storeForOwner } from '@/server/tomorrow/application/persistence';
import { readForOwner } from '@/server/tomorrow/ownerRead';
import { briefDayFormatter, briefDayRange, composeBriefs } from '@/server/tomorrow/briefs';
import { readDayState } from '@/server/tomorrow/events/state';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// A3 三种简报读口（GET 只读，零写入）：
//   按请求的 timeZone（缺省为系统本地）读取当天计划、实际完成与身体状态。
//   → composeBriefs 规则模板 → {object:'briefs', morning, evening, health, generatedAt}
//   无数据时各简报为空字符串（不编内容）；每份由纯函数裁剪到 ≤200 字；无评分/焦虑指标词。
export function GET(request) {
  return readForOwner(request, (actor) => {
    // Explicit opt-in: default/legacy GET remains synchronous and unchanged.
    const query = new URL(request.url).searchParams;
    if (query.get('view') === 'batch') {
      return readBriefBatch(actor, request.headers.get('x-tomorrow-state'),
        { timeZone: query.get('timeZone') || 'Asia/Shanghai' })
        .then(result => Response.json(result.body, { status: result.status }));
    }
    const now = new Date();
    const managed=resolveManagedBriefs(actor,{nowMs:now.getTime(),trigger:query.get('trigger')==='scheduled'?'scheduled':'manual'});
    if(managed.ok===false)return Response.json({object:'error',code:managed.code},{status:managed.status??503});
    const timeZone = new URL(request.url).searchParams.get('timeZone') || undefined;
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
