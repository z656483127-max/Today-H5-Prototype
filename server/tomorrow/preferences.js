// 批次B：显式偏好（持久化查看/修改/删除）。owner 由服务端 context 提供，body 不得授予。
import { randomUUID } from 'node:crypto';

export function listPrefs(taskStore, actor) {
  return taskStore.explicitPrefs.listByOwner(actor);
}

export function upsertPref(taskStore, { id, text, actor }) {
  if (!actor) return { ok: false, error: 'actor required' };
  if (!text || !String(text).trim()) return { ok: false, error: 'text required' };
  const body = String(text).trim().slice(0, 500);
  if (id) {
    const cur = taskStore.explicitPrefs.get(id);
    if (!cur || cur.ownerId !== actor) return { ok: false, error: 'preference not found', status: 404 };
    const r = taskStore.explicitPrefs.updateText({ id, ownerId: actor, text: body });
    if (!r.ok) return { ok: false, error: 'update failed', status: 500 };
    return { ok: true, preference: taskStore.explicitPrefs.get(id), modified: true };
  }
  const pid = 'pref-' + randomUUID().slice(0, 12);
  const r = taskStore.explicitPrefs.create({ id: pid, ownerId: actor, text: body });
  if (!r.ok) return { ok: false, error: 'create failed', status: 500 };
  return { ok: true, preference: taskStore.explicitPrefs.get(pid), created: true };
}

export function deletePref(taskStore, { id, actor }) {
  if (!actor || !id) return { ok: false, error: 'id/actor required', status: 400 };
  const r = taskStore.explicitPrefs.remove({ id, ownerId: actor });
  if (!r.removed) return { ok: false, error: 'preference not found', status: 404 };
  return { ok: true, removed: true };
}

// OWN 规则：偏好对后续呈现生效的机制（纯函数）。当前唯一规则：偏好文本含「简洁」→ give_now 降级为 give_brief。
export function applyPrefsToDecision(decision, prefs) {
  if (decision !== 'give_now') return { decision };
  const concise = (prefs || []).some((p) => String(p.text || '').includes('简洁'));
  if (!concise) return { decision };
  return { decision: 'give_brief', reasonSuffix: '（按偏好：默认简洁）' };
}

// ============ 批次B 新增：任务呈现状态判定（OWN 规则版，非 Today user_state 算法） ============
// 冻结字段：TaskStateRecord { taskId, actor, state: 'pending'|'deferred'|'muted', deferredUntil: epoch-ms|null }
//   deferred：有期限，默认 DEFER_TTL_MS(24h) 后自动恢复 pending；
//   muted：持久直到手动恢复（restoreTaskState），期间 feed 不出现该任务；
//   pending：默认态，feed 正常出现。
// 存储由 server/tomorrow/feedback.js 的反馈域承载（taskStates 落库），本模块只提供判定（纯函数，可控 now 注入）。

export const TASK_STATES = ['pending', 'deferred', 'muted'];
export const DEFER_TTL_MS = 24 * 60 * 60 * 1000; // 冻结：deferred 默认 24h 自动恢复

// 有效状态（纯判定）：deferred 到期自动恢复为 pending；无记录/未知状态一律视为 pending。
export function effectiveTaskState(stateRecord, now) {
  if (!stateRecord) return 'pending';
  const s = stateRecord.state;
  if (s === 'deferred') {
    const until = stateRecord.deferredUntil;
    if (Number.isFinite(until) && now >= until) return 'pending';
    return 'deferred';
  }
  return TASK_STATES.includes(s) ? s : 'pending';
}

// feed 判定（纯判定）：muted 不出现；deferred 未到期不出现；pending/到期/无记录 出现。
export function taskVisibleInFeed(stateRecord, now) {
  const s = effectiveTaskState(stateRecord, now);
  return s !== 'muted' && s !== 'deferred';
}
