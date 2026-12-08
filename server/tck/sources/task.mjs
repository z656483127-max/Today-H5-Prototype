// TCK 信息源：task —— 对话转成的任务（store.tasks.list 投影）【L4 采集刀】。
// authn 开（TOMORROW_AUTHN_ENABLED=1）时按 actor 过滤 owner_id；demo 单 owner 模式读 owner_id IS NULL 全集。
// 默认读取器走 server/store（sqlite 惰性打开）；测试注入 stores.tasks 即可，无需 sqlite。
// 读失败抛错：注册表统一捕获 → 记 sourceRuns（ok:false），不拖垮整体采集。
export const TASK_SOURCE = 'task';
export const FACT_TEXT_MAX = 2000;

async function defaultTaskReader() {
  const { store } = await import('../../store/index.js');
  return { list: ({ ownerId, limit }) => store.tasks.list({ ownerId, limit }) };
}

function textOf(task) {
  const parts = [String(task.name ?? '').trim(), String(task.description ?? '').trim()].filter(Boolean);
  return (parts.join('：') || String(task.name ?? '')).slice(0, FACT_TEXT_MAX);
}

function occurredAtOf(task, now) {
  if (typeof task.createdAt === 'string' && Number.isFinite(Date.parse(task.createdAt))) return task.createdAt;
  if (typeof task.updatedAt === 'string' && Number.isFinite(Date.parse(task.updatedAt))) return task.updatedAt;
  return now instanceof Date ? now.toISOString() : new Date().toISOString();
}

export default {
  name: TASK_SOURCE,
  enabled: () => true,
  async collect({ actor, now, limit = 50, env = process.env, stores } = {}) {
    const target = Number.isSafeInteger(limit) && limit > 0 ? limit : 50;
    const tasks = stores?.tasks ?? await defaultTaskReader();
    const ownerId = env.TOMORROW_AUTHN_ENABLED === '1' ? actor : null;
    const rows = tasks.list({ ownerId, limit: target });
    if (!Array.isArray(rows)) throw new Error('任务存储不可读');
    return rows.slice(0, target).map((task) => ({
      id: 'task:' + task.id,
      source: TASK_SOURCE,
      kind: 'task',
      text: textOf(task),
      occurredAt: occurredAtOf(task, now),
      ref: { taskId: task.id },
      meta: {
        status: task.status ?? null,
        taskType: task.taskType ?? null,
        conversationId: task.conversationId ?? null,
        // 截止时间（cc 2026-12-06）：此前没带，规则标签 urgency 永远算不出、选题看不到"明天截止"
        ...(Number.isFinite(task.dueAt) ? { dueAt: new Date(task.dueAt).toISOString() } : {}),
        ...(task.completedAt ? { completedAt: task.completedAt } : {}),
        // 显著度要用（cc 2026-12-06）：延后了多久（disposition + updatedAt）、建了多久没动静（createdAt）
        ...(task.disposition ? { disposition: task.disposition } : {}),
        ...(typeof task.createdAt === 'string' ? { createdAt: task.createdAt } : {}),
        ...(typeof task.updatedAt === 'string' ? { updatedAt: task.updatedAt } : {}),
      },
    }));
  },
};
