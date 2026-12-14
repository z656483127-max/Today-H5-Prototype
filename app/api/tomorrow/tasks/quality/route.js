// A5 · 任务质量报告读口（GET 只读；G5）：同题重复 / 不同截止冲突 / 测试seed / 长期逾期 + 建议。
// 只报告与建议，不自动合并、不删除、不改任务；owner 隔离（readForOwner）。
// 同时：/api/tomorrow/tasks、/tasks/board、/tasks/:id、/briefs?view=batch、/brief 均 additive 带 hygiene 提示。
import { readForOwner } from '@/server/tomorrow/ownerRead';
import { storeForOwner } from '@/server/tomorrow/application/persistence';
import { analyzeTasks } from '@/server/tomorrow/taskQuality';
import { LIVE_BRIEF_TIMEZONE } from '@/server/tomorrow/application/briefLive';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function GET(request) {
  return readForOwner(request, (actor) => {
    let timeZone = LIVE_BRIEF_TIMEZONE;
    try {
      const raw = new URL(request.url).searchParams.get('timeZone');
      if (raw) { new Intl.DateTimeFormat('en-CA', { timeZone: raw }); timeZone = raw; }
    } catch (_) { /* 非法时区回退 Asia/Shanghai（任务质量不因时区参数失败） */ }
    const tasks = storeForOwner(actor).tasks.list({ limit: -1 });
    return analyzeTasks(tasks, { now: Date.now(), timeZone });
  });
}
