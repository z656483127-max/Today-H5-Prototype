import { NextResponse } from 'next/server';
import { verifyOwnerRequest, gateOwnerRequest } from '@/server/tomorrow/ownerRead';
import { getTaskBoard } from '@/server/tomorrow/application/taskBoard';
import { storeForOwner } from '@/server/tomorrow/application/persistence';
import { analyzeTasks, hygieneSummary } from '@/server/tomorrow/taskQuality';

export const dynamic = 'force-dynamic';

// 看板读口：三列（待办/进行中/已完成）+ 项目筛选。列内按优先级→拖拽顺序→创建时间排序；
// 已完成列包含历史 disposition=done 的任务（旧任务没有 board_status 也不丢）。
export async function GET(request) {
  const v = verifyOwnerRequest(request);
  const g = gateOwnerRequest(v);
  if (!g.ok) {
    return NextResponse.json({ object: 'error', code: g.code || (g.status === 401 ? 'demo.unauthorized' : 'demo.forbidden'), message: g.error }, { status: g.status });
  }
  const projectId = new URL(request.url).searchParams.get('projectId');
  const result = getTaskBoard(v.actor, { projectId: projectId || null });
  // A5/G5：看板同带质量报告（additive；只提示，不自动合并/删除）。
  let hygiene = null;
  try { hygiene = hygieneSummary(analyzeTasks(storeForOwner(v.actor).tasks.list({ limit: -1 }))); } catch (_) { hygiene = null; }
  return NextResponse.json({ ...result.body, ...(hygiene ? { hygiene } : {}) }, { status: result.status, headers: { 'Cache-Control': 'private, no-store' } });
}
