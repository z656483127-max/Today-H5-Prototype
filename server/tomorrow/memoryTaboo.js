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
  return store.save(actor, {
    factId: f.factId, version: f.version,
    text: f.text, scope: f.scope, theme: f.theme, taskId: f.taskId,
    source: f.source, expiresAt: f.expiresAt,
    type: f.type, lastRefreshedAt: f.lastRefreshedAt, decay: f.decay,
    ...changes,
  });
}

export function tabooize(store, actor, id, version) {
  return patchFact(store, actor, id, version, { type: 'taboo' });
}

export function restoreFact(store, actor, id, version) {
  return patchFact(store, actor, id, version, { type: 'fact' });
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
