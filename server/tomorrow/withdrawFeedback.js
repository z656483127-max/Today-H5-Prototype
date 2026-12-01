import { defaultFeedbackStore } from './feedback.js';
import { retireFeedbackProjection } from './events/record.js';

const errors = {
  not_found: [404, 'demo.not_found'], forbidden: [403, 'demo.forbidden'],
  storage_error: [503, 'store.unavailable'], invalid_input: [400, 'demo.invalid_input'],
};

// The creation limit does not apply to withdrawal of previously stored IDs.
export function withdrawFeedback(request, session, id) {
  if (typeof id !== 'string' || !id) {
    return Response.json({ object: 'error', code: 'demo.invalid_input', message: '缺少反馈 ID' },
      { status: 400, headers: session.headers });
  }
  const wantReceipt = request.headers.get('x-tomorrow-withdrawal-receipt') === '1';
  const r = defaultFeedbackStore().revokeFeedback({ feedbackId: id, actor: session.actor },
    { retire: retireFeedbackProjection, wantReceipt });
  if (!r.ok) {
    const [status, code] = errors[r.code] || errors.storage_error;
    return Response.json({ ok: false, object: 'error', code, message: r.message }, { status, headers: session.headers });
  }
  return Response.json({ object: 'feedback', removed: true, feedback: r.feedback,
    ...(r.reconciled ? { feedbackId: r.feedbackId, reconciled: true } : {}),
    ...(r.replayed ? { feedbackId: r.feedbackId, replayed: true } : {}) }, { headers: session.headers });
}
