// 卡片反馈 → 任务处置（cc 2026-12-06）【应用服务 L4】。
// 今天卡是关于某件任务的（卡片 meta.taskId）时，用户在卡上的话要传到任务本身——任务页、对话、推送同一口径：
//   「已处理」= 把那件任务标完成（延后中的先恢复再完成，处置状态机只允许 待处置→完成）；
//   找回一张「已处理」的卡 = 把任务恢复到待处置；「不想看」不动任务（交给任务显著度冷却，见 taskSalience.js）。
// 此前卡上点了「已处理」，任务页还挂着、对话里还说没办、到点照推。同步失败不影响卡片反馈本身（逐条回报 ok）。
import { changeTaskDisposition } from './tasks.js';
import { storeForOwner } from '../authn/ownerStore.js';
import { isOpenTask } from '../taskOpen.js';
import { doneStatement } from '../intentRouter.js';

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

// 聊天里说「房租交了」→ 把那件任务标完成（cc 2026-12-06 全链审计·更新刀）：此前聊天没有这项能力，
// 只能叫人去任务页点；第二天早上的卡还写着「交房租 已过期 2 天」，像没听见。
// 只在未完成任务里按名字对：完全相同 > 一方包含另一方；对上唯一一件才动，对不上/多件都像 → 不动、把候选回给模型去问。
const norm = (x) => String(x || '').replace(/[\s，,。.！!？?、「」“”"'（）()]/gu, '').toLowerCase();
export async function completeTaskByName(actor, name, { list, change = changeTaskDisposition } = {}) {
  const q = norm(name);
  if (!q) return { ok: false, code: 'task.name_required', message: '没说是哪件事' };
  let tasks;
  try { tasks = (list ? list(actor) : storeForOwner(actor).tasks.list({ limit: 200 })) || []; } catch { return { ok: false, code: 'task.store_error', message: '任务存储读不到' }; }
  const open = tasks.filter((t) => t && typeof t.id === 'string' && isOpenTask(t))
    .map((t) => ({ t, n: norm(t.name || t.title) })).filter((x) => x.n);
  let hits = open.filter((x) => x.n === q);
  if (!hits.length) hits = open.filter((x) => x.n.includes(q) || q.includes(x.n));
  if (hits.length !== 1) {
    return { ok: false, code: hits.length ? 'task.ambiguous' : 'task.not_found',
      message: hits.length ? '有好几件都像：' + hits.slice(0, 5).map((x) => '「' + (x.t.name || x.t.title) + '」').join('、') + '，问他是哪件' : '未完成任务里没有「' + name + '」，别标，也别说已标',
      candidates: hits.slice(0, 5).map((x) => x.t.name || x.t.title) };
  }
  const task = hits[0].t;
  try {
    let res = await change(actor, task.id, 'complete');
    if (res?.status === 409) { await change(actor, task.id, 'restore'); res = await change(actor, task.id, 'complete'); }
    if (res?.status !== 200) return { ok: false, code: 'task.complete_failed', message: '没标成：' + (res?.body?.message || '状态不允许') };
    return { ok: true, taskId: task.id, name: task.name || task.title };
  } catch (e) {
    return { ok: false, code: 'task.complete_failed', message: '没标成：' + String((e && e.message) || e).slice(0, 120) };
  }
}

// 说了「药吃了 / 报告我已经交了」→ 不等模型想起来调工具，服务端先对一遍（真机：模型三次里有一次只嘴上说「标好了」）。
// 对法：任务名去掉通用动词/虚词剩下的「核心字」（交报告→报告，吃药→药），这句话里全都出现、且只有一件对得上 → 标完成；
// 否则交给模型的 task_complete（它能结合上下文问是哪件）。可撤回：任务页「恢复」。
const GENERIC = /[交去做吃买还付缴寄取开考面见打发看订约报签填改收洗修办弄搞写回接送带跟和与给把的了个一下趟次再先要]/gu;
export function spokenDoneMatch(text, tasks) {
  const said = String(text || '');
  const hits = (Array.isArray(tasks) ? tasks : []).filter((t) => t && typeof t.id === 'string' && isOpenTask(t)).filter((t) => {
    const core = String(t.name || t.title || '').replace(/[^\u4e00-\u9fffA-Za-z0-9]/gu, '').replace(GENERIC, '');
    return core.length > 0 && [...core].every((ch) => said.includes(ch));
  });
  return hits.length === 1 ? hits[0] : null;
}
export async function autoCompleteSpoken(actor, text, { list, change = changeTaskDisposition } = {}) {
  if (!doneStatement(text)) return null;
  let tasks;
  try { tasks = (list ? list(actor) : storeForOwner(actor).tasks.list({ limit: 200 })) || []; } catch { return null; }
  const task = spokenDoneMatch(text, tasks);
  if (!task) return null;
  const r = await completeTaskByName(actor, task.name || task.title, { list: () => [task], change });
  return r.ok ? { taskId: r.taskId, name: r.name } : null;
}
