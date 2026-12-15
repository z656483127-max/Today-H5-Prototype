import { NextResponse } from 'next/server';
import { verifyOwnerRequest, gateOwnerRequest } from '@/server/tomorrow/ownerRead';
import { listTasks } from '@/server/tomorrow/application/tasks';
import { storeForOwner } from '@/server/tomorrow/application/persistence';
import { analyzeTasks, hygieneSummary } from '@/server/tomorrow/taskQuality';

export const dynamic = 'force-dynamic';

export async function GET(request) {
  const v = verifyOwnerRequest(request);
  const g = gateOwnerRequest(v);
  if (!g.ok) return NextResponse.json({ object: 'error', code: g.code || (g.status === 401 ? 'demo.unauthorized' : 'demo.forbidden'), message: g.error }, { status: g.status });
  // R7.1/B1：默认取 50 条（原 20 会把 33 条任务截成 20 张卡，brief 说 28 件待处置、任务页只看到 20 张）。
  // 与 brief/hygiene 的 pending 全量口径对齐；任务页还会用 hygiene.counts.pending 显示总待处置数。
  const limit = Math.max(1, Math.min(50, Number(new URL(request.url).searchParams.get('limit')) || 50));
  const items = listTasks(v.actor, limit);
  // A5/G5：任务质量报告（additive）——同题重复/不同截止冲突/测试任务/长期逾期 + 建议；
  // 只报告与提示，不自动合并/删除。按全量 plan 任务计算（不因列表截断漏组）。
  let hygiene = null;
  try { hygiene = hygieneSummary(analyzeTasks(storeForOwner(v.actor).tasks.list({ limit: -1 }))); } catch (_) { hygiene = null; }
  return NextResponse.json({ object: 'list', items, ...(hygiene ? { hygiene } : {}) });
}
