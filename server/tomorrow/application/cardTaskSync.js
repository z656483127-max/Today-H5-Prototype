// 卡片反馈 → 任务处置（cc 2026-12-06）【应用服务 L4】。
// 今天卡是关于某件任务的（卡片 meta.taskId）时，用户在卡上的话要传到任务本身——任务页、对话、推送同一口径：
//   「已处理」= 把那件任务标完成（延后中的先恢复再完成，处置状态机只允许 待处置→完成）；
//   找回一张「已处理」的卡 = 把任务恢复到待处置；「不想看」不动任务（交给任务显著度冷却，见 taskSalience.js）。
// 此前卡上点了「已处理」，任务页还挂着、对话里还说没办、到点照推。同步失败不影响卡片反馈本身（逐条回报 ok）。
import { changeTaskDisposition } from './tasks.js';

export async function syncCardTask(actor, feedback, change = changeTaskDisposition) {
  const out = [];
  const ids = Array.isArray(feedback?.taskIds) ? feedback.taskIds : [];
  const step = feedback?.action === 'done' ? 'complete' : feedback?.action === 'restore' && feedback?.before === 'done' ? 'restore' : null;
  if (!step) return out;
  for (const taskId of ids) {
    try {
      let res = await change(actor, taskId, step);
      if (step === 'complete' && res?.status === 409) { await change(actor, taskId, 'restore'); res = await change(actor, taskId, 'complete'); }
      out.push({ taskId, ok: res?.status === 200, disposition: res?.body?.task?.disposition ?? null });
    } catch { out.push({ taskId, ok: false, disposition: null }); }
  }
  return out;
}
