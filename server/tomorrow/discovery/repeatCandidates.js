// 批次 2 工程地基：照见候选聚合（7 天 3 次重复 → 候选）与升档判据（纯函数）
// 依据：定稿 §3.8 订阅表 insight.candidates（repeat 7d×3）+ 施工任务书 §五（7 天 3 次升档→批次 2）。
// 设计归 Claude（发现规则/候选类别/毕业闭环）；本模块只做事件扫描与聚合的纯函数骨架，
// 输出契约：{ topicKey, count, firstAt, lastAt, eventIds[], channels[] }——发现规则产出候选后填内容。
// 红线：候选不自动写记忆；只输出聚合事实（重复几次、什么渠道），不下「这是你的习惯」结论（那是发现引擎的推断，需标注 inferred）。

const REPEAT_WINDOW_MS = 7 * 86400000;
const REPEAT_MIN_COUNT = 3;

// 事件数组 → 按 topic 聚合的重复候选（7 天窗口内 ≥3 次）
export function repeatCandidatesOf(events = [], { now = Date.now(), windowMs = REPEAT_WINDOW_MS, minCount = REPEAT_MIN_COUNT } = {}) {
  const byTopic = new Map();
  for (const e of events) {
    const at = Date.parse(e.recorded_at || '');
    if (!Number.isFinite(at)) continue;
    if (at < now - windowMs || at > now) continue; // 窗口外
    const t = String((e.topicKey) || (e.identity_key ? String(e.identity_key).split('|')[0] : '') || '').trim();
    if (!t) continue;
    if (!byTopic.has(t)) byTopic.set(t, []);
    byTopic.get(t).push(e);
  }
  const out = [];
  for (const [topic, arr] of byTopic) {
    if (arr.length < minCount) continue;
    const sorted = arr.sort((a, b) => Date.parse(a.recorded_at) - Date.parse(b.recorded_at));
    out.push({
      topicKey: topic,
      count: arr.length,
      firstAt: sorted[0].recorded_at,
      lastAt: sorted[sorted.length - 1].recorded_at,
      eventIds: sorted.map((x) => x.event_id).filter(Boolean),
      channels: [...new Set(sorted.map((x) => x.channel).filter(Boolean))],
    });
  }
  return out.sort((a, b) => b.count - a.count);
}

// 升档判据：mid 事件的主题若在 7 天内重复 ≥3 次 → 建议升 deep（照见「惯性」类发现的数据源）
export function shouldEscalateToDeep({ depth = 'mid', topicStats = {} } = {}) {
  if (depth !== 'mid') return false;
  return Number(topicStats.count) >= REPEAT_MIN_COUNT;
}
