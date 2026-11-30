// 订阅表（声明式）：各功能声明自己关心什么 → 判断层统一匹配
// 依据：定稿《宪法与架构定稿》§3.8（判断机制是"配"出来的）+ 推演长图 §7。
// 本期（期零）：只定格式 + 匹配纯函数；不落库（各功能静态声明在代码里）。
// 订阅表达式：{ intent?, topic?, person?, channel?, depth?, globalState? }——命中任一即匹配（OR）。
// 一个功能可声明多条；命中的功能由价值排序决定谁先。

export const SUBSCRIPTIONS = [
  { id: 'page-today', label: '今日页', match: { globalState: true } },          // 所有个人域事件 + 全局状态
  { id: 'tasks', label: '任务域', match: { intent: 'task' } },
  { id: 'health', label: '健康域', match: { topic: 'health' } },
  { id: 'relations', label: '关系域', match: { channel: 'relation' } },
  { id: 'calendar', label: '日历域', match: { channel: 'calendar' } },
  { id: 'memory', label: '记忆域', match: { channel: 'memory' } },
  { id: 'taboo', label: '禁忌域', match: { channel: 'taboo' } },
  { id: 'insight', label: '照见（背景）', match: { channel: 'insight', depth: 'deep' } },
  { id: 'system', label: '云端（背景）', match: { globalState: true } },
];

// 匹配纯函数：事件标签 → 命中的订阅 id 列表
// 同一订阅的多个 match 字段是 AND（都要满足）；不同订阅之间是 OR。
export function matchSubscriptions({ tags = {}, channel = '', depth = 'shallow' }, subs = SUBSCRIPTIONS) {
  const hits = [];
  for (const s of subs) {
    const m = s.match || {};
    const keys = Object.keys(m);
    if (!keys.length) continue;
    let ok = true;
    for (const k of keys) {
      if (k === 'globalState') continue; // 全局订阅恒真
      if (k === 'channel' && m.channel === channel) continue;
      if (k === 'intent' && tags.T5 && tags.T5.value === m.intent) continue;
      if (k === 'topic' && tags.T1 && tags.T1.value === m.topic) continue;
      if (k === 'person' && tags.T2 && Array.isArray(tags.T2.value) && tags.T2.value.includes(m.person)) continue;
      if (k === 'depth' && m.depth === depth) continue;
      ok = false;
      break;
    }
    if (ok) hits.push(s.id);
  }
  return hits;
}
