// midLoop.js —— 中回路（批量打捆纯函数，M13）。
// 快回路 = judge/decide.js（单请求）；中回路 = 把 pending 事件按主题/人物聚成「捆」建议。
// 红线：零模型调用、零 IO、无评分/百分比/置信度；本模块只读输入、只算输出。
//
// 数据源：tomorrow_events（identity_key / channel / depth）。identity_key 形如 `主题|人物|…`，
// 分段解析复用 events/identity.js（宪法审核 F-c03：不手写分段，形状变化时随契约一起更新）。
import { identityTopic, eventPersonKey } from './events/identity.js';

export const MAX_BUNDLES = 8;
export const BUNDLE_WINDOW_MS = 24 * 60 * 60 * 1000;

const topicOf = identityTopic;

// 只有能向用户点明的人物/主题才算关联依据；退化占位及内部机器键不解释成真实关系。
function readableBasis(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text || /^(?:misc|nodate|null|undefined|unknown)$/i.test(text)) return '';
  if (!/\p{L}/u.test(text)) return '';
  if (/^[a-f0-9]{16,}$/i.test(text) || /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(text)) return '';
  if (/^(?:feedback|evt|event|task|run|cand|plan|memory|source|job|bundle):[a-z0-9_-]+$/i.test(text)) return '';
  if (/^(?:fb|evt|event|task|run|cand|plan|memory|source|job|bundle)[_-][a-f0-9]{8,}$/i.test(text)) return '';
  return text;
}

// recorded_at 兼容 ISO 字符串与 epoch 毫秒；解析失败按 0 处理（必然落在 24h 外，不进候选）。
function atOf(e) {
  const v = e && e.recorded_at;
  if (v == null) return 0;
  const t = typeof v === 'number' ? new Date(v).getTime() : new Date(String(v)).getTime();
  return Number.isFinite(t) ? t : 0;
}

// 输入事件数组（每条至少 { identity_key, channel, recorded_at }）→ 候选捆。
// 规则：同 identity_key 的事件 ≥2 条且最近一条在 24h 内 → 成捆候选；
//       按 person 段（identity_key 第 2 段，若无 person 用第 1 段主题）聚合；
//       按 count 降序，最多 MAX_BUNDLES 捆。纯函数，无评分。
// withEventIds（G1 2026-12-11，加性开关）：true 时每捆多带 eventIds（该捆覆盖的事件 id），
// 供分钟级打捆回路落库「pending 事件已被建议覆盖」；默认 false，读时接口输出逐字不变。
export function bundlePlan({ events = [], now = Date.now(), withEventIds = false } = {}) {
  const list = Array.isArray(events) ? events : []; // 审核修正（E-4）：非数组守卫，与 nightlyRebuild 口径一致
  const cutoff = now - BUNDLE_WINDOW_MS;
  const groups = new Map();
  for (const e of list) {
    if (!e || !e.identity_key) continue;
    const k = String(e.identity_key);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(e);
  }
  const candidates = [];
  for (const [key, list] of groups) {
    if (list.length < 2) continue;
    const lastAt = Math.max(...list.map(atOf));
    if (lastAt < cutoff) continue; // 最近一条超出 24h → 不算
    candidates.push({ key, list, lastAt });
  }
  // 按 person 聚合（person 为空 → 用主题段兜底）
  const byPerson = new Map();
  for (const c of candidates) {
    const firstPerson = readableBasis(eventPersonKey(c.list[0]));
    const person = c.list.every((e) => readableBasis(eventPersonKey(e)) === firstPerson) ? firstPerson : '';
    const topic = readableBasis(topicOf(c.key));
    if (!person && !topic) continue; // 无依据，不产出无法解释的 bundle。
    const aggKey = person || topic;
    // 人名与主题恰好同文时也不能误并，否则共同人物原因并不适用于主题组。
    const mapKey = (person ? 'person:' : 'topic:') + aggKey;
    if (!byPerson.has(mapKey)) byPerson.set(mapKey, { key: aggKey, person, groups: [] });
    byPerson.get(mapKey).groups.push(c);
  }
  const bundles = [];
  for (const { key, person, groups } of byPerson.values()) {
    const all = groups.flatMap((g) => g.list);
    const lastAt = Math.max(...all.map(atOf));
    const channels = [...new Set(all.map((e) => String(e.channel || '')))].sort();
    // 捆主题：条数最多的事件族主题；平局取最近一条
    const dominant = groups.slice().sort((a, b) => b.list.length - a.list.length || b.lastAt - a.lastAt)[0];
    const topic = readableBasis(topicOf(dominant.key)) || key;
    const relationReason = person
      ? '这些记录都涉及「' + person + '」，可按共同人物一起查看'
      : '这些记录都围绕「' + topic + '」，可按共同主题一起查看';
    const eventIds = withEventIds
      ? [...new Set(all.map((e) => (e && e.event_id != null ? String(e.event_id) : '')).filter(Boolean))].sort()
      : undefined;
    bundles.push({ key, person, topic, count: all.length, lastAt, channels, relationReason, ...(eventIds ? { eventIds } : {}) });
  }
  bundles.sort((a, b) => b.count - a.count || b.lastAt - a.lastAt);
  const truncated = bundles.length > MAX_BUNDLES;
  const capped = bundles.slice(0, MAX_BUNDLES);
  const note = capped.length === 0
    ? '暂无满足条件的成捆候选'
    : '近 24h 内 ' + capped.length + ' 个候选捆，按人物/主题聚合' + (truncated ? '（超出上限，截断至 ' + MAX_BUNDLES + ' 捆）' : '');
  return { bundles: capped, note };
}

// 每人话建议（如「王总 3 件事可以并成一条看看」），按捆顺序返回字符串数组；无评分。
export function bundleSuggest(bundles) {
  return (bundles || []).map((b) => {
    const who = b.person ? b.person + ' ' : '「' + b.topic + '」';
    return who + b.count + ' 件事可以并成一条看看';
  });
}
