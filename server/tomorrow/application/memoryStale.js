// 记忆时效对他可见（cc 2026-12-10）【L4】：列出可能已经变了的条目；他答「还在」刷新时间、「不做了」失效不删除（可撤回）
import { createMemoryStore } from '../memory.js';
import { staleness } from '../memory/freshness.js';

export function staleMemoryFor(actor, { store = createMemoryStore(), now = Date.now() } = {}) {
  const l = store.list({ actor, scope: 'global' });
  if (!l || !l.ok) return [];
  return l.items.map((f) => ({ f, s: staleness(f, now) })).filter((x) => x.s)
    .map(({ f, s }) => ({ factId: f.factId, text: f.text, reason: s.reason, weeks: s.weeks, mark: s.mark }));
}
export function answerStale(actor, factId, still, { store = createMemoryStore(), now = Date.now() } = {}) {
  if (still) return store.touchEvidence(actor, factId, { at: now });
  const r = store.supersedeByStatement(actor, [{ factId, reason: '你说这事不做了 / 已经过去了' }], { text: '（在记忆页点了「不做了」）', at: now });
  return r.ok && r.superseded.length ? { ok: true } : { ok: false, code: 'not_found', message: '这条已经不在了' };
}
