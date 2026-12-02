import { storeForOwner } from '../authn/ownerStore.js';
import { defaultFeedbackStore, pickFeedbackAxes } from '../feedback.js';
import { topicKey, topicTextOfTask } from '../feedbackShadow.js';
import { recordFeedbackSaved } from '../../store/eventCommands.js';
import { retireFeedbackProjection } from '../../store/eventJournal.js';

const withdrawalErrors = {
  not_found: [404, 'demo.not_found'], forbidden: [403, 'demo.forbidden'],
  storage_error: [503, 'store.unavailable'], invalid_input: [400, 'demo.invalid_input'],
};

// Historical IDs remain withdrawable even if their length exceeds the current creation limit.
export function withdrawFeedback(actor, id, wantReceipt) {
  if (typeof id !== 'string' || !id) {
    return { status: 400, body: { object: 'error', code: 'demo.invalid_input', message: '缺少反馈 ID' } };
  }
  const result = defaultFeedbackStore().revokeFeedback({ feedbackId: id, actor },
    { retire: retireFeedbackProjection, wantReceipt });
  if (!result.ok) {
    const [status, code] = withdrawalErrors[result.code] || withdrawalErrors.storage_error;
    return { status, body: { ok: false, object: 'error', code, message: result.message } };
  }
  return { status: 200, body: { object: 'feedback', removed: true, feedback: result.feedback,
    ...(result.reconciled ? { feedbackId: result.feedbackId, reconciled: true } : {}),
    ...(result.replayed ? { feedbackId: result.feedbackId, replayed: true } : {}) } };
}

export function saveFeedback(actor, body, feedbackId) {
  let theme = typeof body.theme === 'string' && body.theme ? body.theme : null;
  let qualityTopic = null;
  if (body.taskId) {
    const task = storeForOwner(actor).tasks.get(body.taskId);
    if (!task) return { status: 404, body: { object: 'error', code: 'demo.not_found', message: '任务不存在' } };
    // A task supplies the canonical topic for both judgments and quality votes.
    qualityTopic = topicKey(topicTextOfTask(task));
    theme = body.kind === 'not_interested' ? qualityTopic : null;
  }
  const fb = defaultFeedbackStore();
  const r = fb.recordFeedback({
    feedbackId, taskId: body.taskId || null, theme, kind: body.kind, reasonCode: body.reasonCode, actor,
    msgId: typeof body.msgId === 'string' ? body.msgId : null,
    target: typeof body.target === 'string' ? body.target : null, rating: body.rating, reasons: body.reasons,
    qualityTags: body.qualityTags, qualityTopic, emoji: body.emoji, reactionCode: body.reactionCode,
    conversationId: body.conversationId, by: body.by, comment: body.comment, ...pickFeedbackAxes(body),
  }, { project: recordFeedbackSaved, quality: body.quality });
  if (!r.ok) {
    const status = r.code === 'conflict' ? 409 : r.code === 'storage_error' ? 503 : 400;
    const code = status === 409 ? 'demo.conflict' : status === 503 ? 'store.unavailable' : 'demo.invalid_input';
    return { status, body: { ok: false, object: 'error', code, message: r.message, ...(r.feedbackId ? { feedbackId: r.feedbackId } : {}) } };
  }
  const qc = fb.qualityCounts({ actor });
  return { status: 200, body: { object: 'feedback', feedback: r.feedback, created: r.created, qualityCounts: qc.ok ? qc.counts : null } };
}
