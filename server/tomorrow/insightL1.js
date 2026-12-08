// 预判 L1 事实回溯（规则版，非 user_state）：把已保存成果任务与事实记忆按主题聚合，
// 同主题出现 ≥2 次才生成条目；只给 事实 + 出处 + 时间，不推断意图、不写建议、不输出置信度。
// 红线（预判四层）：本模块只做 L1 事实回溯；L2/L3 后置；L4「替他决策」永不做。
// 主题机制复用 feedbackShadow：topicTextOfTask（任务取成果事项，回退原文）+ topicKey（内部含 normalizeTopicText，
// 去掉时间词/联系方式/标点后归一，使「明天开会」「下周开会」归为同一主题）。

import { topicKey, topicTextOfTask } from './feedbackShadow.js';

function toMs(x, fallback) {
  const t = new Date(x).getTime();
  return Number.isFinite(t) ? t : fallback;
}

// 纯函数：{tasks, memories, now} → 条目数组（无副作用，不改输入）。
//   tasks   : store.tasks.list 形状的任务（含 result/description/id/createdAt）
//   memories: 事实记忆数组（{factId|id, text|fullContent|plainContent, createdAt|updatedAt}）
//   now     : 数值或 () => number，用于缺失/非法时间戳的兜底（不伪造来源时间，仅兜底展示）
// 输出条目：{ topic, count, sources:[{type:'task'|'memory', id, text, at}] }；
//   同一主题 <2 次不出现；条目按 count 降序、同 count 按最早来源时间升序。
export function buildFactRetrospective({ tasks = [], memories = [], now = Date.now } = {}) {
  const nowVal = typeof now === 'function' ? now() : now;
  const nowMs = Number.isFinite(nowVal) ? nowVal : Date.now();

  const groups = new Map(); // topicKey -> { topic, sources }
  const push = (key, topicText, source) => {
    if (!key) return;
    const g = groups.get(key) || { topic: topicText, sources: [] };
    g.sources.push(source);
    groups.set(key, g);
  };

  for (const t of Array.isArray(tasks) ? tasks : []) {
    if (!t || typeof t !== 'object') continue;
    const text = topicTextOfTask(t);
    const srcText = (typeof t.description === 'string' && t.description) || (typeof t.name === 'string' && t.name) || text;
    push(topicKey(text), text || srcText, {
      type: 'task',
      id: typeof t.id === 'string' ? t.id : '',
      text: srcText,
      at: new Date(toMs(t.createdAt ?? t.created_at ?? t.updatedAt ?? t.updated_at, nowMs)).toISOString(),
    });
  }

  for (const m of Array.isArray(memories) ? memories : []) {
    // Retrospectives cite individual records. A denial is never a source;
    // independently confirmed records and task evidence keep their provenance.
    if (!m || typeof m !== 'object' || ['denied', 'inferred'].includes(m.certainty)) continue;
    const text = (typeof m.text === 'string' && m.text)
      || (typeof m.fullContent === 'string' && m.fullContent)
      || (typeof m.plainContent === 'string' && m.plainContent)
      || '';
    if (!text.trim()) continue;
    push(topicKey(text), text, {
      type: 'memory',
      id: (typeof m.factId === 'string' && m.factId) || (typeof m.id === 'string' && m.id) || '',
      text,
      at: new Date(toMs(m.createdAt ?? m.updatedAt ?? m.updated_at, nowMs)).toISOString(),
    });
  }

  const items = [];
  for (const g of groups.values()) {
    if (g.sources.length < 2) continue; // 单次出现不生成条目（事实回溯只报「提过 N 次」）
    g.sources.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
    items.push({ topic: g.topic, count: g.sources.length, sources: g.sources });
  }
  items.sort((a, b) => (b.count - a.count) || (a.sources[0].at < b.sources[0].at ? -1 : 1));
  return items;
}
