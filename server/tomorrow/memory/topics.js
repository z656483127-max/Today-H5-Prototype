// 记忆主题分组 + 目标（记忆成熟度 #3，2026-12-11）【shared-contract，纯函数】。
// Today 依据：Living Memory 四类（日子 / 人 / 偏好 / 反复回来的目标）+ 记忆按主题分组成层级（旅行计划 / 健康 / 攀岩…），不是平铺。
// 我方原状：有 theme 作用域字段但抽取从不写，实数据全是 global 平铺；没有「目标」这一类。
// 做法：并进每轮记忆维护那一次调用——给还没归类（或正文改过）的条目打一个固定词表里的主题，并判是不是他长期在追的目标。
// 主题是标签（fact.topic），不是作用域：不改变可见性与注入口径。
import { MEMORY_THEMES, normalizeMemoryTheme, isMemoryTheme } from '../../../lib/memory-themes.js';
import { refineGoal } from './goal.js';
import { topicTask, topicSection } from '../prompts/maintenance.js';

export { topicSection };

export const TOPICS = MEMORY_THEMES; // 提示词与归类共用同一份词表（lib/memory-themes.js），避免两套口径
export const MAX_TOPICS_PER_CALL = 8;

// 提示词片段已集中到 prompts/maintenance.js（文本逐字未改）；词表仍由本模块的唯一口径传入。
export const TOPIC_TASK = topicTask(TOPICS);

/** 只认清单内编号与词表内主题；解析不了的留空（下次再归） */
export function parseTopics(value, facts) {
  const rows = value && Array.isArray(value.topics) ? value.topics : [];
  const out = new Map();
  for (const r of rows) {
    const m = r && typeof r.id === 'string' ? r.id.trim().match(/^t(\d{1,3})$/) : null;
    const f = m ? facts[Number(m[1]) - 1] : null;
    const topic = normalizeMemoryTheme(r && typeof r.topic === 'string' ? r.topic : '');
    if (f && topic && !out.has(f.factId)) {
      // 12-11 两线合并：维护时补归类也走抽取时同一套目标判定（模型判 + 规则兜底），两个入口口径一致
      const judged = refineGoal(r.goal === true, f.text);
      out.set(f.factId, { factId: f.factId, topic, goal: judged.goal, ...(judged.goal ? { reason: judged.reasons.join('·') || '目标词' } : {}) });
    }
  }
  return [...out.values()];
}

/** 还没归类（或正文改过）的条目，最近的优先 */
export function untopicedFacts(facts, { now = Date.now(), max = MAX_TOPICS_PER_CALL } = {}) {
  return (Array.isArray(facts) ? facts : []).filter((f) => f && (f.type === 'goal' || (f.type || 'fact') === 'fact') && f.scope === 'global' && f.certainty !== 'denied'
    && (f.expiresAt == null || f.expiresAt > now) && !(isMemoryTheme(f.topic) && f.topicText === f.text)).slice(-max);
}

/** 记忆页 / 导出用：按主题分组，目标单列在最前 */
export function groupByTopic(items) {
  const goals = []; const groups = new Map();
  for (const it of Array.isArray(items) ? items : []) {
    if (it && (it.goal === true || it.type === 'goal')) goals.push(it);
    const key = it && isMemoryTheme(it.topic) ? it.topic : '未归类';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(it);
  }
  const order = [...TOPICS, '未归类'];
  return { goals, groups: order.filter((k) => groups.has(k)).map((k) => ({ topic: k, items: groups.get(k) })) };
}
