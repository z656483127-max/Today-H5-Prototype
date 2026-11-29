import { readForOwner } from '@/server/tomorrow/ownerRead';
import { store } from '@/server/store';
import { createMemoryStore } from '@/server/tomorrow/memory';
import { buildFactRetrospective } from '@/server/tomorrow/insightL1';
import { applyInsightGuards } from '@/server/tomorrow/riskGuards';

export const dynamic = 'force-dynamic';

// 预判 L1 事实回溯（规则版，非 user_state）：只给 事实+出处+时间，不给结论（L4 永不做）。
// 数据源：已保存成果的 plan 任务（store，含 result）+ 事实记忆（memory store，actor 作用域，带真实时间戳）。
// 记忆枚举：memory store 的 list 需要显式 scope（global/theme/task）——本路由聚合 global 全部
//  + 每个已知 plan 任务的 task 作用域事实（theme 作用域因需枚举 theme 值而暂不纳入，见 memory.js:25 契约）。
// 聚合规则见 server/tomorrow/insightL1.js；空态 items:[]。
export async function GET(request) {
  return readForOwner(request, (actor) => {
    const tasks = store.tasks.list({ limit: 200 }).filter((t) => t && t.taskType === 'plan' && t.result);
    const memStore = createMemoryStore();
    const memories = [];
    const globalList = memStore.list({ actor, scope: 'global' });
    if (globalList && globalList.ok && Array.isArray(globalList.items)) memories.push(...globalList.items);
    for (const t of tasks) {
      const taskList = memStore.list({ actor, scope: 'task', taskId: t.id });
      if (taskList && taskList.ok && Array.isArray(taskList.items)) memories.push(...taskList.items);
    }
    // #65 G5 窥视感后置校验：无出处的来源剔除；有效来源<2 整条不输出；附可撤回入口
    const guarded = applyInsightGuards(buildFactRetrospective({ tasks, memories }));
    return {
      object: 'list',
      items: guarded.items,
      guards: guarded.summary,
      rule: '事实回溯（规则版）· 仅事实与出处，不做预测',
    };
  });
}
