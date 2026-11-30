// 订阅表（声明式）：各功能声明自己关心什么 → 判断层统一匹配（施工任务书 §1.4）
// 匹配语义：channel/depth/tags 之间是「与」，数组内是「或」，'*' = 该标签非空即命中。
// state.counters 订阅全部三档——宪法「没有独立信道」在代码里的显式体现（任何信息至少影响一个消费者）。
export const SUBSCRIPTIONS = [
  { id: 'judge.feed', wants: { channel: ['plan', 'calendar', 'feedback'], depth: ['deep', 'mid'] }, why: '判断要知道有新任务/日程/你的反馈' },
  { id: 'memory.index', wants: { depth: ['deep'], tags: { life: ['long', 'never'] } }, why: '只有长期记忆进索引' },
  { id: 'relation.recent', wants: { tags: { persons: '*' } }, why: '任何提到人的事件都更新关系近况' },
  { id: 'insight.candidates', wants: { depth: ['deep', 'mid'], repeat: { within: '7d', atLeast: 3 } }, why: '反复出现的才成为照见候选' },
  { id: 'state.counters', wants: { depth: ['deep', 'mid', 'shallow'] }, why: '所有事件都进计数——宪法：无零影响' },
];

// 订阅表里的语义键名 → 事件标签字段的映射（任务书 §1.4 用语义名 life/persons）
const TAG_KEY_MAP = { life: 'T7', persons: 'T2', intent: 'T5', sens: 'T9', topic: 'T1' };

function wantsHit(wants, { channel, depth, tags }) {
  const m = wants || {};
  const keys = Object.keys(m);
  if (!keys.length) return false;
  for (const k of keys) {
    if (k === 'repeat') continue; // repeat 是跨事件聚合条件，单条匹配不算
    if (k === 'channel') {
      const arr = Array.isArray(m.channel) ? m.channel : [m.channel];
      if (!arr.length || arr.includes(channel)) continue;
      return false;
    }
    if (k === 'depth') {
      const arr = Array.isArray(m.depth) ? m.depth : [m.depth];
      if (!arr.length || arr.includes(depth)) continue;
      return false;
    }
    if (k === 'tags') {
      const t = m.tags || {};
      let tagOk = true;
      for (const tagKey of Object.keys(t)) {
        const fieldKey = TAG_KEY_MAP[tagKey] || tagKey;
        const want = t[tagKey];
        if (want === '*') {
          const v = tags && tags[fieldKey] && tags[fieldKey].value;
          const nonEmpty = Array.isArray(v) ? v.length > 0 : (v !== null && v !== undefined && v !== '');
          if (!nonEmpty) { tagOk = false; break; }
          continue;
        }
        const arr = Array.isArray(want) ? want : [want];
        const v = tags && tags[fieldKey] && tags[fieldKey].value;
        if (!arr.length || (arr.includes(v))) continue;
        // 数组内 OR：v 是数组时任一命中
        if (Array.isArray(v) && v.some((x) => arr.includes(x))) continue;
        tagOk = false;
        break;
      }
      if (!tagOk) return false;
      continue;
    }
    return false; // 未知键：不匹配
  }
  return true;
}

// 单条匹配：事件 → 命中的订阅 id 列表
export function matchSubscriptions({ channel = '', depth = 'shallow', tags = {} }, subs = SUBSCRIPTIONS) {
  const hits = [];
  for (const s of subs) {
    if (wantsHit(s.wants, { channel, depth, tags })) hits.push(s.id);
  }
  return hits;
}

// 跨事件聚合（repeat）：insight.candidates 的「7 天 3 次」
// events：同 identityKey 族（或同 topic）的事件数组 [{recorded_at}]
export function repeatHit(wants, events) {
  const r = wants && wants.repeat;
  if (!r) return false;
  const withinMs = 7 * 86400000; // repeat.within 当前仅 '7d'（自查简化：两分支同值冗余）
  const atLeast = Number(r.atLeast) || 3;
  const now = Date.now();
  const recent = (events || []).filter((e) => {
    const at = Date.parse(e.recorded_at || '');
    return Number.isFinite(at) && (now - at) <= withinMs;
  });
  return recent.length >= atLeast;
}
