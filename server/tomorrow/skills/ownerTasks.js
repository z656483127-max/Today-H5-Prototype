// 技能写待办（L3 存储层）：把技能拆出的步骤写进 owner 的任务域。
//
// 为什么单独一层：执行器在 L2，不能 import L4 应用服务；任务存储属 L3（ownerStore），
// L2→L3 是相邻单级依赖。写入口只做“建任务”一件事，失败显式返回，不假装成功。
//
// 说明（真实边界）：聊天入口注入的 ctx.createTask 目前存在字段不匹配（sqlite tasks.name
// 是 NOT NULL，旧实现只传 title/id 缺失）导致写入失败；这里作为技能侧的可靠写入口，
// 由 engine 先试 ctx.createTask、失败再回落本模块，保证“加进待办”对用户是真的。
import { randomUUID } from 'node:crypto';
import { storeForOwner } from '../authn/ownerStore.js';

const MAX_TITLE = 120;
const ACTOR_MAX = 200;

export function createOwnerTask(actor, input = {}) {
  if (typeof actor !== 'string' || !actor.trim() || actor.length > ACTOR_MAX) {
    return { ok: false, code: 'skill.invalid_actor', message: '缺少有效的账号上下文（actor）' };
  }
  const title = String(input.title || '').replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE);
  if (!title) return { ok: false, code: 'skill.invalid_task', message: '任务标题为空' };
  let store;
  try {
    store = storeForOwner(actor);
  } catch (error) {
    return { ok: false, code: 'skill.storage_unavailable', message: String((error && error.message) || error).slice(0, 160) };
  }
  if (!store || !store.tasks || typeof store.tasks.create !== 'function') {
    return { ok: false, code: 'skill.storage_unavailable', message: '当前存储后端不支持写任务' };
  }
  const id = 'task-' + randomUUID();
  let created;
  try {
    created = store.tasks.create({
      id,
      name: title,
      description: '',
      status: 'queued',
      taskType: 'plan',
      labels: ['skill'],
      createdAt: new Date().toISOString(),
    });
  } catch (error) {
    return { ok: false, code: 'skill.write_failed', message: String((error && error.message) || error).slice(0, 160) };
  }
  if (!created || created.ok === false) {
    return { ok: false, code: 'skill.write_failed', message: String((created && (created.error || created.message)) || '任务写入失败').slice(0, 160) };
  }
  // dueAt 是有限 epoch ms 才写；text 形式的截止时间（如“这周五”）不硬掰成时间。
  if (Number.isFinite(input.dueAt) && typeof store.tasks.update === 'function') {
    try { store.tasks.update(id, { dueAt: input.dueAt }); } catch { /* 截止时间写失败不影响任务本体 */ }
  }
  return { ok: true, task: { id, title, status: 'queued' } };
}
