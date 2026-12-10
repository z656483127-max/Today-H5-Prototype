// 记忆主题分组 + 目标对他可见（记忆成熟度 #3，2026-12-11）【L4】：记忆页顶上「你一直在追的」+ 按主题筛。
import { createMemoryStore } from '../memory.js';
import { groupByTopic } from '../memory/topics.js';

export function memoryTopicsFor(actor, { store = createMemoryStore() } = {}) {
  const l = store.list({ actor, scope: 'global' });
  if (!l || !l.ok) return { goals: [], groups: [], byFact: {} };
  const rows = l.items.filter((f) => (f.type || 'fact') === 'fact').map((f) => ({ factId: f.factId, text: f.text, topic: typeof f.topic === 'string' ? f.topic : null, goal: f.goal === true }));
  const g = groupByTopic(rows);
  const byFact = {};
  for (const r of rows) if (r.topic || r.goal) byFact[r.factId] = { topic: r.topic, goal: r.goal };
  return {
    goals: g.goals.map((x) => ({ factId: x.factId, text: x.text })),
    groups: g.groups.map((x) => ({ topic: x.topic, count: x.items.length })),
    byFact,
  };
}
