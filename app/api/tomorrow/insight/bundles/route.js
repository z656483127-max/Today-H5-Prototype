// 照见成捆端点（中回路 M13）：
//   GET → 读 actor 事件流（最近 500 条）→ bundlePlan 按人物/主题聚捆（同 identity_key ≥2 且最近一条 24h 内）→ 人话建议。
//   红线：纯读 + 纯函数计算，零模型调用、零 IO 写入；捆是「可以并起来」的候选，不做评分/百分比/置信度。
import { readForOwner } from '@/server/tomorrow/ownerRead';
import { listEventsFor } from '@/server/tomorrow/discovery/eventReader';
import { bundlePlan, bundleSuggest } from '@/server/tomorrow/midLoop';
import { insightNoiseOf, eventNoiseOf } from '@/server/tomorrow/insightQuality';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export function GET(request) {
  return readForOwner(request, (actor) => {
    // R7.1/D8：系统通道/记忆注入/问句/测试事件不参与成捆（「被检索的记忆…可以并成一条」元词不再出现）。
    const events = listEventsFor(actor, { limit: 500 }).filter((e) => eventNoiseOf(e) === null);
    const plan = bundlePlan({ events });
    // 第七轮 V2 after S1-2：成捆同样过滤低质主题（被检索的记忆/问句/寒暄/测试题），不把测试提问捆成「发现」。
    const bundles = (plan.bundles || []).filter((b) => insightNoiseOf([b && b.person, b && b.topic, b && b.key].filter(Boolean).join(' ')) === null
      && !(b && b.channels && b.channels.length === 1 && b.channels[0] === 'system'));
    return { object: 'insight-bundles', bundles, suggestions: bundleSuggest(bundles), note: plan.note };
  });
}
