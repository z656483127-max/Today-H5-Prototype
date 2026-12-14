// POST /api/tomorrow/asks/[askId]/answer —— QA 卡 v2 结构化答案回传（QA-ANSWER-PROTOCOL-20261206 第四节）。
// 开关 QA_CARD_V2 关 = 404 零读；开 = ownerWriteSession（写限流）→ 服务端对照存储校验（不信前端）。
// 状态映射：not_found 404（不泄露存在性）· invalid_answer 400 · already_answered 409 · storage 503。
import { NextResponse } from 'next/server';
import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';
import { ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { answerAsk, qaCardV2Enabled } from '@/server/tomorrow/application/asks';
import { errorBody, ERROR_CODE } from '@/server/tomorrow/errorEnvelope';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request, context) {
  return submitAnswer(request, context);
}

export async function submitAnswer(request, context, deps = {}) {
  const enabled = deps.qaCardV2Enabled ?? qaCardV2Enabled;
  if (!enabled()) {
    return NextResponse.json(errorBody(ERROR_CODE.FEATURE_DISABLED, '该接口未启用'), { status: 404, headers: { 'Cache-Control': 'private, no-store' } });
  }
  const session = (deps.ownerWriteSession ?? ownerWriteSession)(request);
  if (!session.ok) return session.response;
  const askId = (context && context.params && context.params.askId) || '';
  const parsed = deps.parseJsonObject ? await deps.parseJsonObject(request) : await parseJsonObject(request);
  if (!parsed.ok) return NextResponse.json(parsed.error, { status: parsed.status });
  const make = deps.answerAsk ?? answerAsk;
  const r = make({ actor: session.actor, askId, body: parsed.body });
  if (!r.ok) {
    const status = r.code === 'ask.not_found' ? 404 : r.code === 'ask.already_answered' ? 409 : r.code === 'storage_error' ? 503 : 400;
    const code = r.code === 'storage_error' ? 'demo.storage_error' : r.code;
    return NextResponse.json({ object: 'error', code, message: r.message || r.error || '答案提交失败' }, { status, headers: session.headers });
  }
  return NextResponse.json({ ok: true, status: r.status, changed: r.changed !== false }, { status: 200, headers: session.headers });
}
