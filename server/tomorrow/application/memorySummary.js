// M3 画像「我对你的了解」应用层门面（cc 2026-12-08）：HTTP 适配器经这里取画像；实现见 memory/summaryService.js（L3，经 modelAccess 调模型）。
// B4（对齐 Today：画像他能改）：记忆页「哪里不对」→ 他的原话记成一条「他说的」事实 → 旧说法走对账失效 → 画像立刻重写。
// 画像本身不能直接手改：它只能由事实写出来（每段有依据），改画像 = 改事实，删改记忆页的条目时画像同样跟着作废重写。
import { createMemoryStore } from '../memory.js';
import { reconcileStatement } from '../chat/admission.js';
import { rewriteSummaryNow, isSensitiveMemory } from '../memory/summaryService.js';
import { runJob } from '../kernel/scheduler.js';

export { ensureSummary, readSummary } from '../memory/summaryService.js';

const SOURCE = '记忆页 · 你改的画像';

export function correctSummary(actor, text, { store = createMemoryStore(), env = process.env, transport } = {}) {
  const body = String(text || '').replace(/\s+/g, ' ').trim();
  if (body.length < 2 || body.length > 300) return { ok: false, code: 'invalid_input', message: '说一句哪里不对（2–300 字）' };
  const saved = store.save(actor, { text: body, scope: 'global', certainty: 'stated', source: SOURCE });
  if (!saved || !saved.ok || !saved.fact) return saved && saved.ok === false ? saved : { ok: false, code: 'store_unavailable' };
  const opts = transport ? { transport } : {};
  // 对账经内核 memory.reconcile 作业（同人记忆车道串行，开关 TOMORROW_MEMORY_SUPERSEDE 由内核统一判）
  const at = Date.now();
  const before = runJob('memory.reconcile', { actor, trigger: 'correct', env, timeoutMs: 15000 },
    (signal) => reconcileStatement({ actor, text: body, at, env, store, signal, ...opts })).catch(() => null);
  const job = rewriteSummaryNow(actor, { before, store, env, ...opts });
  const sensitive = isSensitiveMemory(saved.fact);
  return { ok: true, fact: { factId: saved.fact.factId, text: saved.fact.text, version: saved.fact.version }, duplicate: !!saved.duplicate,
    updating: !!job, sensitive, job };
}
