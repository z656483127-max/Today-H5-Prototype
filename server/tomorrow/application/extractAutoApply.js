// 自动记忆清扫（2026-12-14 用户拍板，对齐 Today：自动记、可改删、不点确认）
// 抽取候选默认在 extract-pending 队列等用户点「对」；开启 TOMORROW_EXTRACT_AUTO_APPLY=1 后，
// 由 custom server 后台定时清扫：直接走「确认入库」同一写入原语（saveSubmittedFact），不再等点击。
// 例外：禁忌（type=taboo）仍留待确认——自动把某件事变成「别再提」会静默改变提醒行为，安全闸保留。
import { listPending, listPendingActors, listAllPending, removePending } from '../extractStore.js';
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
  // R6 P1-1 R2：禁忌是独立安全闸（applyPendingCandidate 先判 taboo_pending，永不自动落 facts），不归入「非陈述 hold」：
  // 即使禁忌文本形似问句也不打 hold 标记、不进 hold TTL/上限清理，仍按既有口径留 pending 等用户确认。
  if (candidate.type === 'taboo') return '';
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
// R6 P1-1 R2（2026-12-15）：保留期治理——hold 项再增只读 expiresAt（createdAt/at/ts + hold TTL；无可解析时间戳=null）；
// 普通候选形状/语义不变（不加 expiresAt）；本函数仍不写存储、不落 facts、不删候选。
export function annotatePendingHold(items, { env = process.env } = {}) {
  const { ttlMs } = holdGovernanceConfig(env);
  return (Array.isArray(items) ? items : []).map((it) => {
    let hold = '';
    try { hold = autoApplyHoldReason(it) || ''; } catch { hold = ''; }
    if (!hold) return { ...it, holdReason: '', nonStatement: false };
    const createdMs = candidateCreatedMs(it);
    const expiresMs = createdMs === null ? NaN : createdMs + ttlMs;
    return {
      ...it, holdReason: hold, nonStatement: true,
      expiresAt: Number.isFinite(expiresMs) && Math.abs(expiresMs) <= EXTRACT_HOLD_MAX_DATE_MS
        ? new Date(expiresMs).toISOString() : null,
    };
  });
}

export function applyPendingCandidate(store, actor, candidate) {
  if (!candidate || !candidate.id || !String(candidate.text || '').trim()) return { applied: false, reason: 'empty' };
  if (candidate.type === 'taboo') return { applied: false, reason: 'taboo_pending' };
  if (candidate.requiresConfirmation) return {applied:false, reason:'user_confirmation_pending'};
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
    // P0-1 写侧来源（R7.1，additive）：抽取来源 = 真实 origin 类型；候选带真实会话/消息/轮次上下文才落对应字段。
    origin: 'extract', sourceKind: 'extract',
    ...(typeof candidate.conversationId === 'string' && candidate.conversationId.trim() ? { conversationId: candidate.conversationId.trim().slice(0, 100) } : {}),
    ...(typeof candidate.messageId === 'string' && candidate.messageId.trim() ? { messageId: candidate.messageId.trim().slice(0, 120) } : {}),
    ...(typeof candidate.turnId === 'string' && candidate.turnId.trim() ? { turnId: candidate.turnId.trim().slice(0, 100) } : {}),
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
  // R6 P1-1 R2：additive 计数——expiredNonStatement(TTL 清掉) / droppedNonStatement(超 per-actor hold 上限丢掉) /
  // heldCount(清理后仍保留的 hold 数)；既有 applied/duplicates/keptTaboo/keptNonStatement/failed/details 语义不变。
  const out = { ok: true, actors: actors.length, applied: 0, duplicates: 0, keptTaboo: 0, keptNonStatement: 0, failed: 0, details: [],
    expiredNonStatement: 0, droppedNonStatement: 0, heldCount: 0 };
  for (const actor of actors) {
    // 先只清该 actor 的过期 / 超上限最旧 hold 候选（普通待确认/陈述/禁忌候选不动、不落 facts），再走既有自动应用。
    const pruned = pruneHeldCandidates(actor, { env });
    if (!pruned || pruned.ok !== true) { out.failed += 1; continue; }
    out.expiredNonStatement += pruned.expiredNonStatement || 0;
    out.droppedNonStatement += pruned.droppedNonStatement || 0;
    out.heldCount += pruned.heldCount || 0;
    let items;
    try { items = listPending(actor, { limit }); } catch { out.failed += 1; continue; }
    for (const candidate of items) {
      const r = applyPendingCandidate(store, actor, candidate);
      if (r.applied) { out.applied += 1; if (r.duplicate) out.duplicates += 1; }
      else if (r.reason === 'user_confirmation_pending') out.awaitingConfirmation=(out.awaitingConfirmation||0)+1;
      else if (r.reason === 'taboo_pending') out.keptTaboo += 1;
      else if (r.reason === 'non_statement_pending' || r.reason === 'non_statement_origin_pending') out.keptNonStatement += 1;
      else { out.failed += 1; if (out.details.length < 10) out.details.push({ id: candidate.id, reason: r.reason }); }
    }
  }
  return out;
}

// ── R6 P1-1 R2（2026-12-15）：pending hold 候选保留期治理（TTL / 每 actor 上限 / 只清非陈述 hold）────────────
// 只清 autoApplyHoldReason 非空的候选（问句/寒暄/纯请求，或原话非陈述且未明说「记住/记一下」；禁忌 type=taboo 除外）：
//   · TTL：默认 7 天，TOMORROW_EXTRACT_HOLD_TTL_DAYS（正数天，可小数；<=0/非法/未设回落 7）；
//     候选时间取 createdAt → at → ts（ISO 字符串或 epoch ms）。无任何可解析时间戳的旧 hold 不按 TTL 误删。
//   · 每 actor hold 上限：默认 50，TOMORROW_EXTRACT_HOLD_MAX（>=1 的整数，向下取整；<=0/非法/未设回落 50）；
//     超限只丢最旧的 hold（无时间戳视为最旧；同刻按文件先后）。
//   · 普通待确认候选（holdReason===''，含陈述/明说记住/禁忌）完全不参与 TTL/上限清理；extractStore 原有
//     100/actor CAP 不变。hold 候选在 TTL/上限内照常留在 pending，保留用户确认机会。
//   · 清理只调 removePending（带 actor 过滤与候选管线撤回），绝不调用 applyPendingCandidate、不写 facts。
//   · 触发：GET /api/tomorrow/extract（每次读前惰性清理，始终生效）；sweepPendingExtractions（每 actor 清扫前，
//     仅 TOMORROW_EXTRACT_AUTO_APPLY=1 时运行）。两者均不改变普通候选的清理/自动应用节奏。
const EXTRACT_HOLD_TTL_DAYS_DEFAULT = 7;
const EXTRACT_HOLD_MAX_DEFAULT = 50;
const EXTRACT_HOLD_DAY_MS = 24 * 60 * 60 * 1000;
const EXTRACT_HOLD_MAX_DATE_MS = 8.64e15; // ECMAScript Date 可表示上限；超出视为不可解析/不可格式化，不抛

export function holdGovernanceConfig(env = process.env) {
  const ttlRaw = Number(env.TOMORROW_EXTRACT_HOLD_TTL_DAYS);
  const maxRaw = Number(env.TOMORROW_EXTRACT_HOLD_MAX);
  const ttlDays = Number.isFinite(ttlRaw) && ttlRaw > 0 ? ttlRaw : EXTRACT_HOLD_TTL_DAYS_DEFAULT;
  const maxHeld = Number.isFinite(maxRaw) && maxRaw >= 1 ? Math.floor(maxRaw) : EXTRACT_HOLD_MAX_DEFAULT;
  return { ttlDays, maxHeld, ttlMs: ttlDays * EXTRACT_HOLD_DAY_MS };
}

// 候选创建时间（ms）：createdAt 优先，旧数据回落 at / ts；数字（epoch ms）或可解析字符串；无 => null。
function candidateCreatedMs(candidate) {
  if (!candidate || typeof candidate !== 'object') return null;
  for (const key of ['createdAt', 'at', 'ts']) {
    const value = candidate[key];
    if (typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= EXTRACT_HOLD_MAX_DATE_MS) return value;
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (!trimmed) continue;
      if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
        const numeric = Number(trimmed);
        if (Number.isFinite(numeric) && Math.abs(numeric) <= EXTRACT_HOLD_MAX_DATE_MS) return numeric;
      }
      const parsed = Date.parse(trimmed);
      if (Number.isFinite(parsed) && Math.abs(parsed) <= EXTRACT_HOLD_MAX_DATE_MS) return parsed;
    }
  }
  return null;
}

// 只清一个 actor 的 hold 候选；返回 additive 计数（不抛：读失败 -> {ok:false, code:'extract.storage_error'}；
// 单条 remove 失败不改 ok，记 removeFailed 且该条仍计入 heldCount）。
export function pruneHeldCandidates(actor, { now = Date.now(), env = process.env, listAllPendingFn, removePendingFn } = {}) {
  const config = holdGovernanceConfig(env);
  const empty = { ok: true, expiredNonStatement: 0, droppedNonStatement: 0, keptNonStatement: 0, heldCount: 0,
    removeFailed: 0, ttlDays: config.ttlDays, maxHeld: config.maxHeld };
  if (!actor || typeof actor !== 'string') return empty;
  const listAll = typeof listAllPendingFn === 'function' ? listAllPendingFn : listAllPending;
  const remove = typeof removePendingFn === 'function' ? removePendingFn : removePending;
  let rows;
  try { rows = listAll(actor); } catch { return { ...empty, ok: false, code: 'extract.storage_error' }; }
  if (!Array.isArray(rows)) rows = [];
  const nowMs = Number.isFinite(Number(now)) ? Number(now) : Date.now();
  const held = [];
  rows.forEach((candidate, index) => {
    let hold = '';
    try { hold = autoApplyHoldReason(candidate) || ''; } catch { hold = ''; }
    if (!hold) return; // 非 hold（普通候选/陈述/明说记住/禁忌）绝不参与 hold 清理
    held.push({ candidate, index, ts: candidateCreatedMs(candidate) });
  });
  const survivors = [];
  const toRemove = [];
  for (const item of held) {
    if (item.ts !== null && nowMs - item.ts > config.ttlMs) toRemove.push({ ...item, reason: 'expired' });
    else survivors.push(item);
  }
  if (survivors.length > config.maxHeld) {
    const oldestFirst = [...survivors].sort((a, b) => ((a.ts ?? 0) - (b.ts ?? 0)) || (a.index - b.index));
    const dropCount = survivors.length - config.maxHeld;
    const dropIndexes = new Set();
    for (const item of oldestFirst.slice(0, dropCount)) {
      dropIndexes.add(item.index);
      toRemove.push({ ...item, reason: 'dropped' });
    }
    for (let i = survivors.length - 1; i >= 0; i -= 1) if (dropIndexes.has(survivors[i].index)) survivors.splice(i, 1);
  }
  let expiredNonStatement = 0;
  let droppedNonStatement = 0;
  let removeFailed = 0;
  for (const item of toRemove) {
    let result;
    try { result = remove(actor, item.candidate.id); } catch { result = { ok: false }; }
    if (result && result.ok) {
      // removed:false = 已被并发确认/拒绝/清理掉，不算本次删除，也不重复计数
      if (result.removed) {
        if (item.reason === 'expired') expiredNonStatement += 1;
        else droppedNonStatement += 1;
      }
    } else {
      removeFailed += 1;
    }
  }
  const heldCount = survivors.length + removeFailed;
  return { ok: true, expiredNonStatement, droppedNonStatement, keptNonStatement: heldCount, heldCount,
    removeFailed, ttlDays: config.ttlDays, maxHeld: config.maxHeld };
}
