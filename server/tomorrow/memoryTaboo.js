// B1a #47 记忆三档删除（规则版，纯函数层，操作经 store 的 CAS 语义）：
//   不想再提 → tabooize（type→'taboo'，保留可恢复，永不衰减）
//   记错了   → correctFact（既有版本更正：CAS + 文本/来源更新，type 保持）
//   全部清空 → clearAll（显式真删，无版本门禁——路由层负责「mode:clear」防误删门禁）
// 附加：restoreFact（taboo → fact 可恢复）。
import {createMemoryStore} from './memory.js';

const fail = (code, message) => ({ ok: false, object: 'error', code, message });

function withCas(store, actor, id, version) {
  const cur = store.get(actor, id);
  if (!cur.ok) return cur;
  if (cur.fact.version !== version) return fail('conflict', 'fact changed; reload');
  return cur;
}

function patchFact(store, actor, id, version, changes) {
  const cur = withCas(store, actor, id, version);
  if (!cur.ok) return cur;
  const f = cur.fact;
  // R7.1 V2 动态复测：更正/置顶/禁忌等 patch 走 save 重建 fact，会丢掉写侧投影的 workRefs（R7.1 P0-1）。
  // 这些是工作对象对同一条 fact 的真实反向引用，不随正文更正而消失；save 后按原引用幂等补回（不造新引用）。
  const refs = Array.isArray(f.workRefs) ? f.workRefs : [];
  const res = store.save(actor, {
    factId: f.factId, version: f.version,
    text: f.text, scope: f.scope, theme: f.theme, taskId: f.taskId,
    source: f.source, expiresAt: f.expiresAt,
    type: f.type, lastRefreshedAt: f.lastRefreshedAt, decay: f.decay,
    ...changes,
  });
  if (res && res.ok && refs.length && typeof store.addWorkRefs === 'function') {
    for (const ref of refs) {
      if (!ref || (ref.type !== 'task' && ref.type !== 'artifact') || !ref.id) continue;
      try { store.addWorkRefs(actor, [f.factId], { type: ref.type, id: ref.id, ...(ref.basis ? { basis: ref.basis } : {}) }); } catch { /* 保留正文更正优先 */ }
    }
  }
  return res;
}

export function tabooize(store, actor, id, version) {
  const cur = withCas(store, actor, id, version);
  if (!cur.ok) return cur;
  const patched = patchFact(store, actor, id, version, { type: 'taboo' });
  // L2 关系时效（「别提X」= 转禁忌不删除）：事实不再注入的同时，关系边标 suppressed（不展示、1 跳不带出）。
  // 关系旁路失败不影响禁忌本身；恢复事实（restoreFact）目前不自动恢复关系（历史墓碑保留，重新提及会建新边）。
  if (patched.ok) {
    try { store.suppressRelationsByText?.(actor, cur.fact.text, { reason: 'taboo' }); } catch (_) { /* ignore */ }
  }
  return patched;
}

export function restoreFact(store, actor, id, version) {
  return patchFact(store, actor, id, version, { type: 'fact' });
}

// 置顶/取消置顶（P0-1 重要记忆，2026-12-13）：走同一套 CAS+save，版本 +1、历史可追溯；
// save 会按旧值补回 subject/certainty/topic 等字段，不再依赖 theme 兜底。
export function pinFact(store, actor, id, version, pinned) {
  return patchFact(store, actor, id, version, { pinned: pinned === true });
}

export function correctFact(store, actor, id, version, text, { source } = {}) {
  if (typeof text !== 'string' || !text.trim() || text.length > 1000) return fail('invalid_input', 'invalid text');
  const changes = { text: text.trim() };
  if (source !== undefined) changes.source = source;
  return patchFact(store, actor, id, version, changes);
}

export function clearAll(store, actor, ids) {
  if (!Array.isArray(ids) || ids.length === 0) return fail('invalid_input', 'ids required');
  const removed = [];
  for (const id of ids) {
    const r = store.removeForce(actor, id);
    if (!r.ok) return r; // fail closed：任何一条删不动则整体失败，不部分成功
    removed.push(id);
  }
  return { ok: true, removed };
}
