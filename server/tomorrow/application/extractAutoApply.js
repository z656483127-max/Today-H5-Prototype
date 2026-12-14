// 自动记忆清扫（2026-12-14 用户拍板，对齐 Today：自动记、可改删、不点确认）
// 抽取候选默认在 extract-pending 队列等用户点「对」；开启 TOMORROW_EXTRACT_AUTO_APPLY=1 后，
// 由 custom server 后台定时清扫：直接走「确认入库」同一写入原语（saveSubmittedFact），不再等点击。
// 例外：禁忌（type=taboo）仍留待确认——自动把某件事变成「别再提」会静默改变提醒行为，安全闸保留。
import { listPending, listPendingActors, removePending } from '../extractStore.js';
import { saveSubmittedFact } from '../../store/memoryFacts.js';
import { createMemoryStore } from '../memory.js';
import { isQuestionLike, isGreetingOrAck, isRequestLike, isExplicitRemember } from '../memory/autoCommit.js';

export function extractAutoApplyEnabled(env = process.env) {
  return env.TOMORROW_EXTRACT_AUTO_APPLY === '1';
}

// 2026-12-14 lead 真机集成修复（P0-quality 生产闭环）：3803 开着 TOMORROW_EXTRACT_AUTO_APPLY=1，
// 问句/寒暄/纯请求虽然按契约留在 extract-pending 待确认，但后台 30s 清扫会把它们当普通候选直接落成 facts
// （实测「我是做什么工作的」pending → fact，source「待确认 · 自动记忆」），污染事故在 3803 复发。
// 这里复用 autoCommit 的同一套非陈述判定：问句/寒暄/纯请求（候选文本，或原话且未明说“记住”）不自动落库；
// 仍保留在 pending 里等用户自己确认/拒绝（不静默丢确认机会），陈述性自述与明说“记住”照常自动入库。
export function autoApplyHoldReason(candidate) {
  if (!candidate || typeof candidate !== 'object') return '';
  const text = String(candidate.text || '').trim();
  if (isQuestionLike(text) || isGreetingOrAck(text) || isRequestLike(text)) return 'non_statement_pending';
  const origin = String(candidate.originText || '').trim();
  if (origin && !isExplicitRemember(origin)
    && (isQuestionLike(origin) || isGreetingOrAck(origin) || isRequestLike(origin))) return 'non_statement_origin_pending';
  return '';
}

// 第五轮 P1-R2（2026-12-14，最小标记、不改行为）：GET /api/tomorrow/extract 读出时给候选加
// holdReason / nonStatement（与 auto-apply 同一守卫），让调用方/前端能区分「问句/请求候选（不自动应用）」
// 与普通待确认；只增字段、不改 pending 存储/不在读时丢候选；问句/请求保留用户确认机会。
export function annotatePendingHold(items) {
  return (Array.isArray(items) ? items : []).map((it) => {
    let hold = '';
    try { hold = autoApplyHoldReason(it) || ''; } catch { hold = ''; }
    return hold ? { ...it, holdReason: hold, nonStatement: true } : { ...it, holdReason: '', nonStatement: false };
  });
}

export function applyPendingCandidate(store, actor, candidate) {
  if (!candidate || !candidate.id || !String(candidate.text || '').trim()) return { applied: false, reason: 'empty' };
  if (candidate.type === 'taboo') return { applied: false, reason: 'taboo_pending' };
  const hold = autoApplyHoldReason(candidate);
  if (hold) return { applied: false, reason: hold };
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
  const out = { ok: true, actors: actors.length, applied: 0, duplicates: 0, keptTaboo: 0, keptNonStatement: 0, failed: 0, details: [] };
  for (const actor of actors) {
    let items;
    try { items = listPending(actor, { limit }); } catch { out.failed += 1; continue; }
    for (const candidate of items) {
      const r = applyPendingCandidate(store, actor, candidate);
      if (r.applied) { out.applied += 1; if (r.duplicate) out.duplicates += 1; }
      else if (r.reason === 'taboo_pending') out.keptTaboo += 1;
      else if (r.reason === 'non_statement_pending' || r.reason === 'non_statement_origin_pending') out.keptNonStatement += 1;
      else { out.failed += 1; if (out.details.length < 10) out.details.push({ id: candidate.id, reason: r.reason }); }
    }
  }
  return out;
}
