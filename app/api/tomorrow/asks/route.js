// GET /api/tomorrow/asks?conversationId=… —— QA 卡 v2 提问记录列表（QA-ANSWER-PROTOCOL-20261206 第四节）。
// 开关 QA_CARD_V2 关 = 404 零读（不碰会话/认证/存储）；开 = readForOwner → 该会话最近 20 条
// （前端刷新后恢复卡片状态：已答显示"已回答"，pending 仍可答；过期读时计算）。
import { NextResponse } from 'next/server';
import { readForOwner } from '@/server/tomorrow/ownerRead';
import { listAsks, qaCardV2Enabled } from '@/server/tomorrow/application/asks';
import { errorBody, ERROR_CODE } from '@/server/tomorrow/errorEnvelope';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function GET(request) {
  return listAskRecords(request);
}

export async function listAskRecords(request, deps = {}) {
  const enabled = deps.qaCardV2Enabled ?? qaCardV2Enabled;
  if (!enabled()) {
    return NextResponse.json(errorBody(ERROR_CODE.FEATURE_DISABLED, '该接口未启用'), { status: 404, headers: { 'Cache-Control': 'private, no-store' } });
  }
  const read = deps.readForOwner ?? readForOwner;
  const list = deps.listAsks ?? listAsks;
  return read(request, (actor) => {
    const conversationId = new URL(request.url).searchParams.get('conversationId') || '';
    if (!conversationId) {
      return NextResponse.json({ object: 'error', code: 'demo.invalid_input', message: 'conversationId 必填' }, { status: 400 });
    }
    const r = list({ actor, conversationId });
    if (!r.ok) throw new Error(r.message); // 读损坏 → 503 store.unavailable（fail-closed，不静默空列表）
    return {
      object: 'asks',
      items: r.items.map((x) => ({
        askId: x.askId, conversationId: x.conversationId, ask: x.ask, status: x.status,
        createdAt: x.createdAt, answeredAt: x.answeredAt, messageId: x.messageId, answers: x.answers,
      })),
    };
  });
}
