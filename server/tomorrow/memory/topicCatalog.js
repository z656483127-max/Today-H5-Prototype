// 记忆主题目录（2026-12-14，shared-contract，纯函数）：把「有哪些主题、各多少条」做成紧凑目录注入 + 给 list_memory_topics 工具用。
// 对齐 XAgent 的 catalog：目录只告诉模型有哪些主题（不是命中保证）；需要内容时再按主题读（memory_search 的 topic 参数）。
// 只统计 active 的普通事实/目标、且不是系统完成记录（污染）、不带敏感/禁忌；主题名即 fact.topic。
import { isPollutionFact } from './conceptLexicon.js';

const THEME_ORDER = ['工作', '日程安排', '健康运动', '饮食', '居住生活', '家人朋友', '学习成长', '出行旅行', '钱和消费', '兴趣爱好', '其他'];

function activeForCatalog(f, now) {
  if (!f || !f.factId) return false;
  if (!['fact', 'goal', undefined, null].includes(f.type)) return false;
  if (f.certainty === 'denied') return false;
  if (f.expiresAt != null && f.expiresAt <= now) return false;
  if (isPollutionFact(f)) return false;
  return true;
}

// 主题计数：按 owner 的真实 active 事实计数（含 global/theme/task 所有作用域），降序；同数按固定主题顺序。
export function topicCounts(facts, { now = Date.now() } = {}) {
  const map = new Map();
  for (const f of Array.isArray(facts) ? facts : []) {
    if (!activeForCatalog(f, now)) continue;
    const topic = typeof f.topic === 'string' && f.topic.trim() ? f.topic.trim() : '';
    if (!topic) continue;
    map.set(topic, (map.get(topic) || 0) + 1);
  }
  const orderOf = (t) => { const i = THEME_ORDER.indexOf(t); return i === -1 ? THEME_ORDER.length : i; };
  const topics = [...map.entries()].map(([topic, count]) => ({ topic, count }))
    .sort((a, b) => b.count - a.count || orderOf(a.topic) - orderOf(b.topic) || a.topic.localeCompare(b.topic));
  return topics;
}

// 未分类（无 topic）的 active 事实数（只给工具/观测，不进目录标题，避免把「没主题」当主题）。
export function untopicedCount(facts, { now = Date.now() } = {}) {
  let n = 0;
  for (const f of Array.isArray(facts) ? facts : []) {
    if (!activeForCatalog(f, now)) continue;
    if (!(typeof f.topic === 'string' && f.topic.trim())) n += 1;
  }
  return n;
}

// 紧凑目录文本：≤ maxChars（默认 480，硬上限 600）；含「目录不是命中保证 + 怎么按主题读」提示。
export function buildTopicCatalog(facts, { now = Date.now(), maxChars = 480, toolAvailable = true } = {}) {
  const topics = topicCounts(facts, { now });
  if (!topics.length) return '';
  const total = topics.reduce((s, x) => s + x.count, 0);
  const head = '【记忆主题目录】共 ' + total + ' 条主题记忆（' + topics.length + ' 个主题）：';
  const tail = toolAvailable
    ? '（目录只列主题，不是命中保证；要读某个主题时用 memory_search 的 topic 参数，或先 list_memory_topics 看全。）'
    : '（目录只列主题，不是命中保证。）';
  const cap = Math.max(160, Math.min(600, Number(maxChars) || 480));
  const fixed = head.length + tail.length;
  let line = ''; let shown = 0;
  for (const t of topics) {
    const piece = (shown ? ' ' : '') + t.topic + '(' + t.count + ')';
    if (fixed + line.length + piece.length > cap - 24 && shown > 0) break;
    line += piece; shown += 1;
  }
  const rest = topics.length - shown;
  const more = rest > 0 ? ' …等' + rest + '个' : '';
  let text = head + line + more + tail;
  if (text.length > cap) text = text.slice(0, cap - 1) + '…';
  return text;
}

export function listTopicsForTool(facts, { now = Date.now() } = {}) {
  const topics = topicCounts(facts, { now });
  return { topics, total: topics.reduce((s, x) => s + x.count, 0), untopiced: untopicedCount(facts, { now }) };
}
