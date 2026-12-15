// 记忆主题分组 + 目标对他可见（记忆成熟度 #3，2026-12-11；补强：抽取即写主题/目标类）【L4】：
// 记忆页顶上「你一直在追的」+ 按主题筛/分组。
import { createMemoryStore } from '../memory.js';
import { groupByTopic } from '../memory/topics.js';

export function memoryTopicsFor(actor, { store = createMemoryStore() } = {}) {
  const l = store.list({ actor, scope: 'global' });
  if (!l || !l.ok) return { goals: [], groups: [], byFact: {} };
  const rows = l.items
    .filter((f) => ['fact', 'goal', undefined, null].includes(f.type) && f.type !== 'taboo')
    .map((f) => ({
      factId: f.factId,
      text: f.text,
      type: f.type === 'goal' || f.goal === true ? 'goal' : 'fact',
      topic: typeof f.topic === 'string' ? f.topic : null,
      theme: typeof f.topic === 'string' ? f.topic : null, // 主题的对外叫法（theme 是标签，不占 scope.theme）
      goal: f.type === 'goal' || f.goal === true,
      goalReason: typeof f.goalReason === 'string' ? f.goalReason : null,
    }));
  const g = groupByTopic(rows);
  const byFact = {};
  // 接口形状保持 #3 既有契约（byFact: {topic, goal}；groups: {topic, count}），只给 goals 增加 reason（可选字段）。
  for (const r of rows) if (r.topic || r.goal) byFact[r.factId] = { topic: r.topic, goal: r.goal };
  return {
    goals: g.goals.map((x) => ({ factId: x.factId, text: x.text, topic: x.topic, ...(x.goalReason ? { reason: x.goalReason } : {}) })),
    /* R10.5：主题瓷砖计数只算「记着的事」里的事实（与事实列表的组标题/总数、点分类看到的条数一致）。
       目标是单列在「你一直在追的」，不进事实列表，所以不再重复计入主题 count（之前工作 21 vs 20、合计 46 vs 45）。 */
    groups: g.groups
      .map((x) => ({ topic: x.topic, count: x.items.filter((it) => !(it && (it.goal === true || it.type === 'goal'))).length }))
      .filter((x) => x.count > 0),
    byFact,
  };
}

// E3 记忆完整变更记录（对齐 Today fullChangeLog，2026-12-11）：记忆页「变更记录」
export function memoryChangeLogFor(actor, { store = createMemoryStore(), limit = 100 } = {}) {
  const r = store.changeLog(actor, { limit });
  return r && r.ok ? r.items : [];
}
