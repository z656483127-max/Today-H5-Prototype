// 夜间记忆重建端点（只读计划，不自动改记忆）
//   POST /api/tomorrow/nightly/rebuild → 遍历所有 actor 各出一份夜间重建计划（需 x-guardian-token，fail-closed）
// 调度不在本端点（Next 路由不宜自持 setInterval）：由 custom server（demo-acceptance/server.js）每凌晨 3 点 fetch rebuild。
// 红线：本端点不修改任何记忆（refresh 只是计划中的标记，待后续显式确认；真删仅显式入口）。
import { listActors } from '@/server/tomorrow/pushGuardian';
import { createMemoryStore } from '@/server/tomorrow/memory';
import { nightlyRebuildPlan, rebuildSummary } from '@/server/tomorrow/nightlyRebuild';
import { errorBody } from '@/server/tomorrow/errorEnvelope';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const NOTE = '只读计划，不自动改记忆（真删仅显式入口）';

export async function POST(request) {
  // 内部调度认证（fail-closed）：配了 token 必须匹配；未配 token 直接拒绝（无法证明调度方身份）。
  const token = request.headers.get('x-guardian-token') || '';
  const expected = process.env.GUARDIAN_TOKEN || '';
  if (!expected) {
    return Response.json({ ...errorBody('demo.forbidden', '需配 GUARDIAN_TOKEN'), note: '需配 GUARDIAN_TOKEN' }, { status: 403 });
  }
  if (token !== expected) {
    return Response.json(errorBody('demo.forbidden', 'guardian token mismatch'), { status: 403 });
  }

  const actors = listActors(process.env, { scope: 'nightly' });
  const results = [];
  for (const actor of actors) {
    try {
      // 只读：createMemoryStore().list 仅读盘；nightlyRebuildPlan / rebuildSummary 均为纯计算，不落任何写。
      const listed = createMemoryStore().list({ actor, scope: 'global' });
      const facts = listed.ok ? (listed.items || []) : [];
      const plan = nightlyRebuildPlan({ facts });
      const item = { actor, counts: plan.counts, summary: rebuildSummary(plan), note: NOTE };
      if (!listed.ok) item.error = listed.message;
      results.push(item);
    } catch (e) {
      results.push({ actor, ok: false, error: String((e && e.message) || e) });
    }
  }
  return Response.json({ object: 'nightly-rebuild', actors: actors.length, results });
}
