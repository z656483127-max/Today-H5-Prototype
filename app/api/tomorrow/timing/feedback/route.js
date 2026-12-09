// 提醒时机反馈（cc 2026-12-09，对齐 Today wasTimingRight「发送时机合适吗？」）：
// POST {targetKind:'push'|'task'|'card'|'proactive'|'brief', targetId, verdict:'well'|'poor', reason?:'too_early'|'too_late'|'bad_moment', deliveredAt?}
//   → 记下；同一时段攒够「不合适」，推送判断就先不在这个时段主动推（到点的提醒不受影响）。
// GET → 学到了什么：要避开的时段、各时段合适/不合适次数、提前量建议。
import { ownerSession, ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { recordTimingFeedback, learnedTiming } from '@/server/tomorrow/application/timingFeedback';
import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';
import { errorBody } from '@/server/tomorrow/errorEnvelope';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function GET(request) {
  const session = ownerSession(request);
  if (!session.ok) return session.response;
  try { return Response.json(learnedTiming(session.actor), { headers: session.headers }); }
  catch { return Response.json(errorBody('timing.storage_error', '时机反馈暂时读不了'), { status: 503, headers: session.headers }); }
}

export async function POST(request) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  const parsed = await parseJsonObject(request);
  if (!parsed.ok) return Response.json(parsed.error, { status: parsed.status, headers: session.headers });
  const r = recordTimingFeedback(session.actor, parsed.body);
  if (!r.ok) return Response.json(errorBody('timing.' + r.code, r.message || r.code), { status: r.code === 'invalid_input' ? 400 : 503, headers: session.headers });
  return Response.json({ ok: true, object: 'timing.feedback', item: r.item, learned: r.learned }, { headers: session.headers });
}
