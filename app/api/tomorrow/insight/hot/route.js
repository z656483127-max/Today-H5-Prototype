// 照见热度端点（M05 三计数接线）：
//   GET → readForOwner 读 actor 事件流（最近 500 条）→ hotOf 按 identity_key 人物段聚合 7 天内次数
//        （observation_count 存在则用观察计数，否则每条事件计 1）→ 取 top5 →
//        文案「最近 7 天出现 N 次」→ { object:'insight-hot', items:[{key,text,count}] }。
//   红线：纯读 + 纯函数计算，零模型调用、零 IO 写入；只输出聚合事实（人物段 + 次数），无评分/百分比/置信度。
// 注：本文件被 server/tomorrow/hot.test.mjs 直接 import（hotOf 纯函数可测），
//     故服务端依赖用相对路径（等效于 '@/server/...' 别名），保证 node --test 可直接加载本模块。
import { readForOwner } from '../../../../../server/tomorrow/ownerRead.js';
import { listEventsFor, eventGroupingKey } from '../../../../../server/tomorrow/application/hot.js';
import { insightNoiseOf, eventNoiseOf } from '../../../../../server/tomorrow/insightQuality.js';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const HOT_WINDOW_MS = 7 * 86400000;

// 事件数组 → 人物段 7 天热度 top5（纯函数；now 可注入以便测试）。
// 人物段口径与 finder/midLoop 一致：identity_key 第 2 段（人物）；无人物段时退回第 1 段（主题）。
// 次数反映实际观察；同组跨事件的来源取并集。过期只降低展示顺序，历史未标记有效期的事件保持原排序。
export function hotOf(events, { now = Date.now(), limit = 5, filterNoise = false } = {}) {
  const byKey = new Map();
  for (const e of Array.isArray(events) ? events : []) {
    if (!e || typeof e !== 'object' || !e.identity_key) continue;
    const at = Date.parse(e.occurred_at || e.recorded_at || '');
    if (!Number.isFinite(at) || at > now || at < now - HOT_WINDOW_MS) continue;
    const key = eventGroupingKey(e);
    if (!key) continue;
    // 第七轮 V2 after S1-2：照见热度同样走质量闸——问句/寒暄/测试/meta/系统主题（被检索的记忆、你好…）不进入 hot。
    if (filterNoise && insightNoiseOf(key)) continue;
    const count = Number.isSafeInteger(e.observation_count) && e.observation_count >= 0 ? e.observation_count : 1;
    if (!byKey.has(key)) byKey.set(key, { key, count: 0, entries: 0, sources: new Set(), stale: true });
    const group = byKey.get(key);
    group.count += count;
    group.entries += e.evidence_count ?? 0;
    for (const fingerprint of e.sourceFingerprints ?? []) group.sources.add(fingerprint);
    if (e.freshUntil == null || Date.parse(e.freshUntil) > now) group.stale = false;
  }
  const n = Math.max(1, Math.min(Number(limit) || 5, 100));
  const items = [...byKey.values()]
    .sort((a, b) => Number(a.stale) - Number(b.stale) || b.count - a.count)
    .slice(0, n)
    .map(({ key, count, entries, sources }) => ({
      key, text: '最近 7 天出现 ' + count + ' 次', count,
      observationCount: count, evidenceEntryCount: entries, uniqueEvidenceCount: sources.size,
    }));
  return { object: 'insight-hot', items };
}

export function GET(request) {
  return readForOwner(request, (actor) => {
    // R7.1/D8：照见「最近常被提到」要带主题名（topic = 聚合主题/人物），不再只有次数；
    // 旧 text 字段保持「最近 7 天出现 N 次」兼容既有调用/测试；同时先排掉系统通道/问句/测试事件。
    // 展示层（照见页）只在 count>=2 时出「常被提到」并显示 topic。
    const events = listEventsFor(actor, { limit: 500 }).filter((e) => eventNoiseOf(e) === null);
    const r = hotOf(events, { filterNoise: true });
    return presentInsightHot(r);
  });
}

// R7.1/D8 展示映射（纯函数，可单测）：为每条热度项补主题名 topic/label；text 仍保留兼容文案。
export function presentInsightHot(result) {
  const r = result && typeof result === 'object' ? result : {};
  return {
    ...r,
    items: (Array.isArray(r.items) ? r.items : []).map((it) => ({
      ...it,
      topic: it.key,
      label: '「' + it.key + '」',
    })),
  };
}
