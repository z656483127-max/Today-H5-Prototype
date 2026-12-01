import { readForOwner } from '@/server/tomorrow/ownerRead';
import { storeForOwner } from '@/server/tomorrow/authn/ownerStore';
import { buildFactRetrospective } from '@/server/tomorrow/insightL1';
import { applyInsightGuards } from '@/server/tomorrow/riskGuards';
import fs from 'node:fs';
import path from 'node:path';

export const dynamic = 'force-dynamic';

// 预判 L1 事实回溯（规则版，非 user_state）：只给 事实+出处+时间，不给结论（L4 永不做）。
// 数据源：已保存成果的 plan 任务（store，含 result）+ 事实记忆（memory store，actor 作用域，带真实时间戳）。
// 记忆枚举：memory store 的 list 需要显式 scope（global/theme/task）——本路由聚合 global 全部
//  + 每个已知 plan 任务的 task 作用域事实（theme 作用域因需枚举 theme 值而暂不纳入，见 memory.js:25 契约）。
// K5 请求级读快照：memory.json 全量读一次（旧实现 global 1 次 + 每任务 1 次 = N+1），
//   过滤语义与 memory.list 一致（actor+scope+active；task 只纳已知任务）；顺序保持旧口径（global 先、按任务序）。
//   损坏/IO 错：与旧行为一致返回空列表（list 失败即忽略，见旧路由 try 语义），不抛错打断主路径。
function loadMemoryFactsOnce({ actor, taskIds }) {
  try {
    const filePath = process.env.TOMORROW_MEMORY_PATH || path.join(process.env.STORE_DATA_DIR || path.join(process.cwd(), 'data'), 'memory.json');
    if (!fs.existsSync(filePath)) return [];
    const x = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (x.version !== 1 || !Array.isArray(x.facts) || x.facts.some((f) => !f || typeof f.factId !== 'string' || typeof f.actor !== 'string' || !Number.isInteger(f.version))) {
      return [];
    }
    const nowMs = Date.now();
    const active = (f) => f.expiresAt === null || f.expiresAt > nowMs;
    const globals = [];
    const byTask = new Map();
    for (const f of x.facts) {
      if (f.actor !== actor || !active(f)) continue;
      if (f.scope === 'global') globals.push(f);
      else if (f.scope === 'task' && taskIds.has(f.taskId)) {
        if (!byTask.has(f.taskId)) byTask.set(f.taskId, []);
        byTask.get(f.taskId).push(f);
      }
    }
    return [...globals, ...[...taskIds].flatMap((id) => byTask.get(id) || [])];
  } catch (_) {
    return []; // 与旧行为一致：记忆域读失败不打断 insights 主路径
  }
}

export async function GET(request) {
  return readForOwner(request, (actor) => {
    const tasks = storeForOwner(actor).tasks.list({ limit: 200 }).filter((t) => t && t.taskType === 'plan' && t.result);
    const memories = loadMemoryFactsOnce({ actor, taskIds: new Set(tasks.map((t) => t.id)) });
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
