// P0 全信息源关联（2026-12-14 第七轮，additive）：GET /api/tomorrow/work/overview
// 账号级工作记忆图只读总览：owner 隔离（ownerSession 鉴权），返回全量对象/来源/覆盖统计；不返回消息原文/fact 原文/excerpt。
// 扫描逻辑与 scripts/today-align/coverage-scan.mjs 共用 server/tomorrow/application/workOverview.js：coverage 与 overview 同源同边。
import { ownerSession } from '@/server/tomorrow/ownerRead';
import { getWorkOverview } from '@/server/tomorrow/application/workOverview';
import { errorBody } from '@/server/tomorrow/errorEnvelope';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(request) {
  const session = ownerSession(request);
  if (!session.ok) return session.response;
  try {
    const result = getWorkOverview(session.actor);
    return Response.json(result.body, { status: result.status, headers: session.headers });
  } catch {
    return Response.json(errorBody('work.storage_error', '工作记忆总览暂时读不了，请重试'), { status: 503, headers: session.headers });
  }
}
