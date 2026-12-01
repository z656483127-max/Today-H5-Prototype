import { storeForOwner } from '@/server/tomorrow/authn/ownerStore';
import { readForOwner } from '@/server/tomorrow/ownerRead';
import { composeBriefs } from '@/server/tomorrow/briefs';
import { createMemoryStore } from '@/server/tomorrow/memory';
import { readDayState } from '@/server/tomorrow/events/state';
import { listEventsFor } from '@/server/tomorrow/discovery/eventReader';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// A3 三种简报读口（GET 只读，零写入）：
//   读 tasks（store.tasks.list）+ 记忆（global 事实列表）+ 当天身体状态（readDayState.bodyState）+ 事件（listEventsFor）
//   → composeBriefs 规则模板 → {object:'briefs', morning, evening, health, generatedAt}
//   无数据时各简报为空字符串（不编内容）；每份由纯函数裁剪到 ≤200 字；无评分/焦虑指标词。
export function GET(request) {
  return readForOwner(request, (actor) => {
    storeForOwner(actor).tasks.list({ limit: 0 }); // 触发 sqlite 初始化（迁移随之执行；GET 零写入承诺不变）
    const tasks = storeForOwner(actor).tasks.list({ limit: 500 });
    const mem = createMemoryStore().list({ actor, scope: 'global' });
    const facts = mem && mem.ok ? mem.items : [];
    const ds = readDayState({ actor, fields: ['bodyState'] });
    const dayState = ds && ds.ok && ds.values ? ds.values : {};
    const events = listEventsFor(actor, { limit: 200 });
    const { morning, evening, health } = composeBriefs({
      tasks,
      facts,
      dayState,
      events,
      nowText: new Date().toISOString(),
    });
    return {
      object: 'briefs',
      morning,
      evening,
      health,
      generatedAt: new Date().toISOString(),
    };
  });
}
