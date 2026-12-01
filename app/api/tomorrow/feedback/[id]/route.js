import { NextResponse } from 'next/server';
import { ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { defaultFeedbackStore } from '@/server/tomorrow/feedback';

import { retireFeedbackProjection } from '@/server/tomorrow/events/record';

export const dynamic = 'force-dynamic';

// 批次B：撤回显式反馈（删除该 feedbackId，其他任务/主题不受影响）。
// W3-A：DELETE 写端点接每 actor 每端点限流（401/403/429 由 ownerWriteSession 统一返回）。
export async function DELETE(request, { params }) {
  const { id } = await params;
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  const fb = defaultFeedbackStore();
  const wantReceipt = request.headers.get('x-tomorrow-withdrawal-receipt') === '1';
  const r = fb.revokeFeedback({ feedbackId: String(id || ''), actor: session.actor }, { retire: retireFeedbackProjection, wantReceipt });
  if (!r.ok) {
    const errors = {
      not_found: [404, 'demo.not_found'], forbidden: [403, 'demo.forbidden'],
      storage_error: [503, 'store.unavailable'], invalid_input: [400, 'demo.invalid_input'],
    };
    const [status, code] = errors[r.code] || errors.storage_error;
    return NextResponse.json({ ok: false, object: 'error', code, message: r.message }, { status });
  }
  return NextResponse.json({ object: 'feedback', removed: true, feedback: r.feedback,
    ...(r.reconciled ? { feedbackId: r.feedbackId, reconciled: true } : {}),
    ...(r.replayed ? { feedbackId: r.feedbackId, replayed: true } : {}) }, { headers: session.headers });
}
