import { legacyGlobalUnavailable } from '@/server/tomorrow/ownerRead';
import { NextResponse } from 'next/server';
import { store } from '@/server/tomorrow/application/persistence';
import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';
import { buildBatch } from '@/server/pipeline/generate';
import { buildJudgedBatch } from '@/server/pipeline/judge';

export const dynamic = 'force-dynamic';

// POST /api/today-pages/v2/briefs/generate
// EVIDENCE: A —— 端点实测存在；参数形态 B 级兼容 {kind} / {briefId}
export async function POST(request) {
  // A1 路由自守卫（B7）：遗留全局 fixture 写路由在账号模式一律 404（与同组读路由一致，middleware 之外第二道）。
  const gate = legacyGlobalUnavailable();
  if (gate) return gate;
  const parsed = await parseJsonObject(request, { optional: true });
  if (!parsed.ok) return NextResponse.json(parsed.error, { status: parsed.status });
  const body = parsed.body;
  const raw = body.kind || body.briefId || 'morning_brief';
  const kind = raw === 'evening' || raw === 'evening_brief' ? 'evening_brief' : 'morning_brief';
  // EVIDENCE: A —— 实机 briefs[].enabled 字段存在；enabled=false 时不生成
  const brief = store.briefs.list().find((b) => b.kind === kind);
  if (brief && brief.enabled === false) {
    return NextResponse.json({ error: 'brief_disabled', kind, disabledReason: brief.disabledReason || null }, { status: 409 });
  }
  // B 级规则层：仅在 FITTED_PIPELINE=1 时启用（默认关闭，关闭时行为与之前一致）
  const judged = process.env.FITTED_PIPELINE === '1';
  const batch = judged ? (buildJudgedBatch({ kind, seed: Date.now() % 100000 }) || buildBatch({ kind })) : buildBatch({ kind });
  store.batchesWrite.create(batch);
  return NextResponse.json({ data: { batchId: batch.id, kind, widgetCount: batch.widgets.length, batch } });
}
