// 照见发现引擎 v1（规则版，纯函数）：五条发现规则 → 候选
// 依据：批次2 设计（全权版）。数据源 = tomorrow_events（批次 1 产出）。
// 红线：候选是推断（certainty=inferred 语义），文案必须带推断口吻（「最近」「好久没」），
//       不得用确定语气；候选不自动写记忆；输出只有聚合事实与推断文案，无评分/焦虑指标。
import { repeatCandidatesOf, shouldEscalateToDeep } from './repeatCandidates.js';
import { hash16, eventGroupingKey } from '../events/identity.js';

const GAP_DAYS = 30; // R4：30 天无事件 = 空白

// 事件数组 + 记忆事实 → 候选列表（上限 10）
export function findCandidates({ events = [], facts = [], actor = '', now = Date.now() } = {}) {
  const out = [];
  const mk = (kind, category, text, basis) => ({
    candidateId: 'cand-' + hash16([actor, kind, text].join('|')),
    kind, category, text, basis,
  });

  // R1 重复：同主题 7 天 ≥3 次。聚合键 = identity_key 的人物段（「同一人反复提到」语义对），
  // 无人物段时退回整句主题（归一文本）。topicKey 是整句级，直接用会把「和王总开会」与「和王总确认」当不同主题。
  const r1Events = (events || []).map((e) => ({
    ...e,
    topicKey: eventGroupingKey(e),
  })).filter((e) => e.topicKey);
  for (const c of repeatCandidatesOf(r1Events, { now })) {
    out.push(mk('repeat', 'understand', '你最近反复提到「' + c.topicKey + '」', c.eventIds));
  }

  // R2 拉扯：taboo 事件 supersedes 某条 memory 事件（「记住 X」→「别再提 X」是同一件事的转折）
  const byId = new Map((events || []).map((e) => [e.event_id, e]));
  const taboos = (events || []).filter((e) => e.channel === 'taboo' && e.supersedes);
  for (const t of taboos) {
    const src = byId.get(t.supersedes);
    const label = src && src.text ? src.text.slice(0, 20) : '这件事';
    out.push(mk('tug', 'help', '你之前记过「' + label + '」，后来又说别再提——改主意了？', [t.supersedes, t.event_id].filter(Boolean)));
  }

  // R3 变化：同 identity_key 多条事件（版本链/细化链接产生的族）
  const byKey = new Map();
  for (const e of (events || [])) {
    if (!e.identity_key) continue;
    if (!byKey.has(e.identity_key)) byKey.set(e.identity_key, []);
    byKey.get(e.identity_key).push(e);
  }
  for (const [key, arr] of byKey) {
    if (arr.length < 2) continue;
    if (arr.some((e) => e.channel === 'taboo')) continue; // 拉扯已归 R2
    out.push(mk('change', 'understand', '你对「' + (String(key).split('|')[0] || '这件事') + '」的说法变过 ' + arr.length + ' 次', arr.map((e) => e.event_id)));
  }

  // R4 空白：记忆里有主题、30 天无事件
  const factTopics = new Set((facts || []).map((f) => (f && (f.theme || f.domain)) || '').filter(Boolean));
  const recentTopics = new Set(
    (events || [])
      .filter((e) => Number.isFinite(Date.parse(e.recorded_at)) && (now - Date.parse(e.recorded_at)) < GAP_DAYS * 86400000)
      .map((e) => String((e.identity_key || '').split('|')[0] || ''))
      .filter(Boolean)
  );
  for (const t of factTopics) {
    if (!recentTopics.has(t)) {
      out.push(mk('gap', 'continue', '好久没听你提「' + t + '」了', []));
    }
  }

  // R5 升档（惯性）：mid 档事件按人物段聚合，7 天内 ≥3 条 → 建议升 deep（照见「惯性」发现）。
  // 聚合键与 R1 同口径：identity_key 的人物段（第 2 段）；无人物段时退回第 1 段主题。
  // 阈值直接复用 shouldEscalateToDeep（count ≥ 3，即 repeatCandidates.js 的 REPEAT_MIN_COUNT）。
  // kind 复用 'change'：insight_candidates.kind 的 CHECK 枚举 ('repeat','tug','change','gap'，迁移 034)
  // 不含 'escalate'，且已应用迁移不可改；故升档候选以 kind='change' + category='achieve' 表示，与 R3 变化类区分。
  const ESCALATE_WINDOW_MS = 7 * 86400000;
  const byMid = new Map();
  for (const e of (events || [])) {
    if ((e.depth || '') !== 'mid') continue;
    const at = Date.parse(e.recorded_at || '');
    if (!Number.isFinite(at) || at < now - ESCALATE_WINDOW_MS || at > now) continue;
    const key = eventGroupingKey(e);
    if (!key) continue;
    if (!byMid.has(key)) byMid.set(key, []);
    byMid.get(key).push(e);
  }
  for (const [key, arr] of byMid) {
    if (!shouldEscalateToDeep({ depth: 'mid', topicStats: { count: arr.length } })) continue;
    out.push(mk('change', 'achieve', '「' + key + '」你最近常提——要我把它当成长期关心的吗？', arr.map((e) => e.event_id)));
  }

  // Preserve rule order inside each group. Legacy evidence with unknown freshness stays eligible.
  const stale = [], current = [];
  for (const candidate of out) {
    const expired = candidate.basis.length > 0 && candidate.basis.every(id => Date.parse(byId.get(id)?.freshUntil) <= now);
    (expired ? stale : current).push(candidate);
  }
  return [...current, ...stale].slice(0, 10);
}
