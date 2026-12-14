// B2 #48 持续刷新（记忆置信更新）：新证据 → 既有 fact 的 lastRefreshedAt 刷新 + 置信 note 追加（写进 source 字段）。
// 与 memory.js CAS 兼容：走既有 store.save（factId+version 乐观锁）——version 由 save 递增、陈旧版本返回 conflict；
// 不改 memory.js、不改既有 CAS 语义。
import { createMemoryStore } from './memory.js';

const fail = (code, message) => ({ ok: false, object: 'error', code, message });

// refresh(store, actor, id, version, {evidence, now}) → {ok, fact}（version+1、lastRefreshedAt=now、source 追加 [刷新] note）
export function refresh(store, actor, id, version, { evidence, now = Date.now } = {}) {
  if (typeof id !== 'string' || !id.trim()) return fail('invalid_input', 'id required');
  const v = Number(version);
  if (!Number.isInteger(v) || v < 1) return fail('invalid_input', 'version required (CAS)');
  const cur = store.get(actor, id);
  if (!cur.ok) return cur;
  if (cur.fact.version !== v) return fail('conflict', 'fact changed; reload');
  const note = evidence ? ('[刷新] ' + String(evidence).slice(0, 200)) : '[刷新] 无新证据（仅重置信）';
  const source = [cur.fact.source, note].filter(Boolean).join('；').slice(0, 2000);
  const ts = typeof now === 'function' ? now() : now;
  return store.saveAs('steward', actor, {
    factId: id,
    version: v,
    text: cur.fact.text,
    scope: cur.fact.scope,
    theme: cur.fact.theme,
    taskId: cur.fact.taskId,
    subject: cur.fact.subject, certainty: cur.fact.certainty, // 刷新不改变主体/置信：显式带上，两道权限闸同一口径（否则 other/inferred 被误拒）
    source,
    expiresAt: cur.fact.expiresAt,
    type: cur.fact.type,
    decay: cur.fact.decay,
    lastRefreshedAt: Number.isFinite(ts) ? ts : Date.now(),
  });
}
