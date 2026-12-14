// 自动记忆清扫（2026-12-14 用户拍板，对齐 Today：自动记、可改删、不点确认）
// 抽取候选默认在 extract-pending 队列等用户点「对」；开启 TOMORROW_EXTRACT_AUTO_APPLY=1 后，
// 由 custom server 后台定时清扫：直接走「确认入库」同一写入原语（saveSubmittedFact），不再等点击。
// 例外：禁忌（type=taboo）仍留待确认——自动把某件事变成「别再提」会静默改变提醒行为，安全闸保留。
import { listPending, listPendingActors, removePending } from '../extractStore.js';
import { saveSubmittedFact } from '../../store/memoryFacts.js';
import { createMemoryStore } from '../memory.js';

export function extractAutoApplyEnabled(env = process.env) {
  return env.TOMORROW_EXTRACT_AUTO_APPLY === '1';
}

export function applyPendingCandidate(store, actor, candidate) {
  if (!candidate || !candidate.id || !String(candidate.text || '').trim()) return { applied: false, reason: 'empty' };
  if (candidate.type === 'taboo') return { applied: false, reason: 'taboo_pending' };
  const source = candidate.source
    ? String(candidate.source).replace(/[（(]待确认[)）]/g, '').trim() + ' · 自动记忆'
    : '自动记忆';
  const body = {
    text: String(candidate.text).trim(),
    scope: candidate.scope || 'global',
    ...(candidate.subject ? { subject: candidate.subject } : {}),
    ...(candidate.type ? { type: candidate.type } : {}),
    ...(candidate.certainty ? { certainty: candidate.certainty } : {}),
    source,
    ...(candidate.domain ? { domain: candidate.domain } : {}),
    ...(candidate.topic ? { topic: candidate.topic } : {}),
    ...(candidate.goalReason ? { goalReason: candidate.goalReason } : {}),
    ...(candidate.timeContext ? { timeContext: candidate.timeContext } : {}),
  };
  const saved = saveSubmittedFact(store, actor, body, { project: true });
  if (!saved || !saved.ok) return { applied: false, reason: (saved && (saved.code || saved.error)) || 'save_failed' };
  removePending(actor, candidate.id);
  return { applied: true, duplicate: !!saved.duplicate, factId: saved.fact ? saved.fact.factId : null };
}

export function sweepPendingExtractions({ limit = 200, env = process.env } = {}) {
  if (!extractAutoApplyEnabled(env)) return { ok: true, skipped: true };
  let actors;
  try { actors = listPendingActors(); } catch { return { ok: false, code: 'extract.storage_error' }; }
  const store = createMemoryStore();
  const out = { ok: true, actors: actors.length, applied: 0, duplicates: 0, keptTaboo: 0, failed: 0, details: [] };
  for (const actor of actors) {
    let items;
    try { items = listPending(actor, { limit }); } catch { out.failed += 1; continue; }
    for (const candidate of items) {
      const r = applyPendingCandidate(store, actor, candidate);
      if (r.applied) { out.applied += 1; if (r.duplicate) out.duplicates += 1; }
      else if (r.reason === 'taboo_pending') out.keptTaboo += 1;
      else { out.failed += 1; if (out.details.length < 10) out.details.push({ id: candidate.id, reason: r.reason }); }
    }
  }
  return out;
}
