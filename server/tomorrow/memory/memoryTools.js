// 模型侧记忆写工具（2026-12-13，对齐总纲批次 C / xagent update/forget 工具口径）【L2 记忆服务】：
// 模型可以在需要时自己修正/删除记忆，但**必须逐字引用原文**（quote 必须在目标条目正文里逐字出现）——
// 防「模型顺手把记忆改成它以为的意思」（xagent 写工具同口径）。所有写路径复用既有 save/removeForce：
// 版本 CAS（版本不符即 conflict）、删除指纹、权限矩阵（chat 写入方）、审计事件照旧。
// 只允许动「他说的/他确认的」普通事实（stated/confirmed、subject=self|other、type=fact|goal）；
// 推断/否定/禁忌一律不动（refuse），让他自己确认。
import { createMemoryStore } from '../memory.js';

const QUOTE_MIN = 4;

function findFact(store, actor, factId) {
  // 与 memory_search 同口径：全局 + 主题 + 任务的生效条目都能被改/删。
  // 2026-12-13 逻辑排查抓到：此前只查 scope=global，模型能搜到主题记忆、却改不动（not_found 自相矛盾）。
  try {
    const snap = store.profileSnapshot(actor);
    if (snap && snap.ok === true && Array.isArray(snap.state && snap.state.facts)) {
      return snap.state.facts.find((f) => f && f.factId === factId) || null;
    }
  } catch { /* 退回旧口径 */ }
  const listed = store.list({ actor, scope: 'global' });
  if (!listed || listed.ok !== true || !Array.isArray(listed.items)) return null;
  return listed.items.find((f) => f && f.factId === factId) || null;
}

function quoteOk(quote, fact) {
  const q = String(quote || '').replace(/\s+/g, ' ').trim();
  if (q.length < QUOTE_MIN) return false;
  const hay = [fact.text, fact.originText, fact.evidence].filter((s) => typeof s === 'string').join('\n');
  return hay.replace(/\s+/g, ' ').includes(q);
}

function immutableReason(fact) {
  if (!fact) return 'memory.not_found';
  if (fact.certainty === 'denied') return 'memory.immutable_denied';
  if (fact.certainty === 'inferred') return 'memory.immutable_inferred';
  if (fact.type === 'taboo') return 'memory.immutable_taboo';
  if (!['fact', 'goal', undefined, null].includes(fact.type)) return 'memory.immutable_type';
  if (!['self', 'other', undefined, null].includes(fact.subject)) return 'memory.immutable_subject';
  return null;
}

/**
 * 模型修正一条记忆：quote 逐字、版本 CAS、只改正文。
 * @returns {{ok:true, fact:object, previous:string, version:number}|{ok:false, code:string}}
 */
export function updateMemoryByTool({ actor, factId, quote, text, version } = {}, { store = null } = {}) {
  if (typeof actor !== 'string' || !actor.trim()) return { ok: false, code: 'memory.invalid_actor' };
  if (typeof factId !== 'string' || !factId.trim()) return { ok: false, code: 'memory.invalid_input' };
  const next = String(text || '').replace(/\s+/g, ' ').trim();
  if (!next || next.length > 300) return { ok: false, code: 'memory.invalid_input' };
  let mem;
  try { mem = store || createMemoryStore(); } catch { return { ok: false, code: 'memory.storage_error' }; }
  const fact = findFact(mem, actor, factId);
  const blocked = immutableReason(fact);
  if (blocked) return { ok: false, code: blocked };
  if (!quoteOk(quote, fact)) return { ok: false, code: 'memory.quote_mismatch' };
  if (version !== undefined && Number(version) !== Number(fact.version)) return { ok: false, code: 'memory.version_conflict', version: fact.version };
  try {
    const saved = mem.saveAs('chat', actor, {
      factId: fact.factId,
      version: fact.version,
      text: next,
      scope: fact.scope || 'global',
      ...(fact.theme ? { theme: fact.theme } : {}),
      ...(fact.topic ? { topic: fact.topic } : {}),
      subject: fact.subject,
      certainty: fact.certainty,
      type: fact.type,
    });
    if (!saved || saved.ok === false) return { ok: false, code: (saved && saved.code) || 'memory.save_failed' };
    return { ok: true, fact: saved.fact, previous: fact.text, version: saved.fact ? saved.fact.version : undefined };
  } catch (e) {
    return { ok: false, code: 'memory.storage_error', message: String((e && e.message) || e).slice(0, 120) };
  }
}

/**
 * 模型遗忘一条记忆：quote 逐字、复用 removeForce（删除指纹保留，事故可查）。
 * @returns {{ok:true, factId:string, text:string}|{ok:false, code:string}}
 */
export function forgetMemoryByTool({ actor, factId, quote } = {}, { store = null } = {}) {
  if (typeof actor !== 'string' || !actor.trim()) return { ok: false, code: 'memory.invalid_actor' };
  if (typeof factId !== 'string' || !factId.trim()) return { ok: false, code: 'memory.invalid_input' };
  let mem;
  try { mem = store || createMemoryStore(); } catch { return { ok: false, code: 'memory.storage_error' }; }
  const fact = findFact(mem, actor, factId);
  const blocked = immutableReason(fact);
  if (blocked) return { ok: false, code: blocked };
  if (!quoteOk(quote, fact)) return { ok: false, code: 'memory.quote_mismatch' };
  try {
    const removed = mem.removeForce(actor, fact.factId);
    if (!removed || removed.ok === false) return { ok: false, code: (removed && removed.code) || 'memory.forget_failed' };
    return { ok: true, factId: fact.factId, text: fact.text };
  } catch (e) {
    return { ok: false, code: 'memory.storage_error', message: String((e && e.message) || e).slice(0, 120) };
  }
}
