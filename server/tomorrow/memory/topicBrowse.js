// 按主题浏览记忆（2026-12-14，L3 记忆服务，只读）：list_memory_topics + memory_search(topic) 的底层读取。
// 口径：只读本人已存事实（owner 隔离）；active 普通事实/目标（非 denied/taboo/过期/系统完成记录）；不含他人、不含已失效。
// 预算：单次 ≤10 条 / ≤4000B（UTF-8）；单轮跨多次调用的上限 8000B 由调用方（chat/context 的 searchMemory 闭包）累计控制。
import { createMemoryStore } from '../memory.js';
import { isPollutionFact } from './conceptLexicon.js';
import { listTopicsForTool } from './topicCatalog.js';

export const TOPIC_READ_LIMIT = 10;
export const TOPIC_READ_MAX_BYTES = 4000;
export const TOPIC_ROUND_MAX_BYTES = 8000;

const one = (t, n) => String(t == null ? '' : t).replace(/\s+/g, ' ').trim().slice(0, n);

function loadFacts(actor, { store = null } = {}) {
  const st = store || createMemoryStore();
  try {
    const snap = st.profileSnapshot(actor);
    if (snap && snap.ok === true && snap.state && Array.isArray(snap.state.facts)) return snap.state.facts;
  } catch { /* 退回 list */ }
  try {
    const listed = st.list({ actor, scope: 'global' });
    if (listed && listed.ok === true && Array.isArray(listed.items)) return listed.items;
  } catch { /* ignore */ }
  return [];
}

function activeOf(facts, now) {
  return (Array.isArray(facts) ? facts : []).filter((f) => f && f.factId
    && ['fact', 'goal', undefined, null].includes(f.type)
    && f.certainty !== 'denied'
    && (f.expiresAt == null || f.expiresAt > now)
    && !isPollutionFact(f));
}

// 主题目录（给 list_memory_topics 工具）：{ok, count(主题数), total(条数), untopiced, topics:[{topic,count}], text}
export function listMemoryTopics(actor, { store = null, now = Date.now() } = {}) {
  if (typeof actor !== 'string' || !actor.trim()) return { ok: false, code: 'memory.invalid_actor' };
  const nowMs = Number.isFinite(Number(now)) ? Number(now) : Date.now();
  const facts = activeOf(loadFacts(actor, { store }), nowMs);
  const info = listTopicsForTool(facts, { now: nowMs });
  if (!info.topics.length) {
    return { ok: true, count: 0, total: 0, untopiced: info.untopiced, topics: [], text: '目前还没有按主题归类的记忆。可以先用 memory_search 按关键词查。' };
  }
  const text = '记忆主题（共 ' + info.total + ' 条主题记忆，' + info.topics.length + ' 个主题）：'
    + info.topics.map((t) => t.topic + '(' + t.count + ')').join(' ')
    + (info.untopiced ? '\n另有 ' + info.untopiced + ' 条未分类记忆（memory_search 按关键词可查）。' : '')
    + '\n要读某个主题，调用 memory_search 并带上 topic（如 topic="居住生活"；query 可留空）。目录只告诉你有什么，不是内容摘要。';
  return { ok: true, count: info.topics.length, total: info.total, untopiced: info.untopiced, topics: info.topics, text };
}

// 按主题读（memory_search 的 topic 模式）：{ok, topic, count, total, text, bytes, factIds, truncated}
export function readMemoryTopic(actor, { topic, limit = TOPIC_READ_LIMIT, maxBytes = TOPIC_READ_MAX_BYTES, store = null, now = Date.now() } = {}) {
  if (typeof actor !== 'string' || !actor.trim()) return { ok: false, code: 'memory.invalid_actor' };
  const want = one(topic, 40);
  if (!want) return { ok: false, code: 'memory.topic_required', message: '要给 topic（可先调 list_memory_topics 看有哪些主题）' };
  const nowMs = Number.isFinite(Number(now)) ? Number(now) : Date.now();
  const lim = Math.max(1, Math.min(TOPIC_READ_LIMIT, Number.isFinite(Number(limit)) ? Math.floor(Number(limit)) : TOPIC_READ_LIMIT));
  const cap = Math.max(300, Math.min(TOPIC_READ_MAX_BYTES, Number.isFinite(Number(maxBytes)) ? Math.floor(Number(maxBytes)) : TOPIC_READ_MAX_BYTES));
  const all = activeOf(loadFacts(actor, { store }), nowMs).filter((f) => one(f.topic, 40) === want);
  if (!all.length) {
    const info = listTopicsForTool(activeOf(loadFacts(actor, { store }), nowMs), { now: nowMs });
    const avail = info.topics.slice(0, 12).map((t) => t.topic).join('、');
    return { ok: true, topic: want, count: 0, total: 0, bytes: 0, factIds: [], truncated: false, text: '主题「' + want + '」下没有可读的记忆。' + (avail ? '现有主题：' + avail + '（可先调 list_memory_topics）' : '') };
  }
  all.sort((a, b) => (Number(b.pinned) ? 1 : 0) - (Number(a.pinned) ? 1 : 0)
    || (Number(b.importance) || 0) - (Number(a.importance) || 0)
    || (Date.parse(b.updatedAt || b.createdAt || '') || 0) - (Date.parse(a.updatedAt || a.createdAt || '') || 0));
  const head = '主题「' + want + '」下 ' + all.length + ' 条（按重要度/最近更新排；只读，本人记忆）：\n';
  let text = head; const factIds = []; let truncated = false;
  for (const f of all) {
    if (factIds.length >= lim) { truncated = true; break; }
    const prefix = '- [记忆·' + want + (f.key ? '·' + one(f.key, 20) : '') + '] ';
    const suffix = '（编号 ' + f.factId + (Number(f.importance) ? ' · 重要度 ' + f.importance : '') + '）';
    const line = prefix + one(f.text, 240) + suffix;
    if (Buffer.byteLength(text + (text.endsWith('\n') ? '' : '\n') + line, 'utf8') > cap) { truncated = true; break; }
    text += (text.endsWith('\n') ? '' : '\n') + line;
    factIds.push(f.factId);
  }
  if (truncated) text += '\n（还有更多没列完；可减小范围或改用关键词 memory_search。）';
  return { ok: true, topic: want, count: factIds.length, total: all.length, bytes: Buffer.byteLength(text, 'utf8'), factIds, truncated, text };
}

export default { listMemoryTopics, readMemoryTopic, TOPIC_READ_LIMIT, TOPIC_READ_MAX_BYTES, TOPIC_ROUND_MAX_BYTES };
