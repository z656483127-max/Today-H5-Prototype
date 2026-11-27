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
