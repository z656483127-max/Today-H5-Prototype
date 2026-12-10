// C 线 · 底座第三期：按步执行（DSH 2026-12-10）【L3 运行时】
// 口径（任务卡 C2/C3）：严格按计划的顺序（先做顺序执行，不做并行）逐步调用统一入口 invoke；
// 每步过 verifyStep；读操作不合格自动重试 1 次（写操作不重试，避免写两遍），仍不合格如实标失败。
// 依赖：step.dependsOn 里的步骤没做成 → 本步不开始（标 skipped，不假装做过）。
// 基座补全 #5（2026-12-11）：重试前退避（base·2^(k-1)，乘 0.5~1 抖动，不超过剩余时间预算，用户停即醒）；
//   重试资格另看能力登记的 idempotent（isIdempotent 注入）；能力说「无事可做」→ done + noop:true。
// 本模块不 import 执行器：invoke 由调用方注入（application/planRuns.js 注入 runtime/registry.js 的 invoke），保持纯编排。
import { verifyStep } from './verify.js';

function clip(value, limit) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  return text.length > limit ? text.slice(0, limit) + '…' : text;
}

/**
 * 顺序执行整个计划。
 * invoke(capability, args, { step }) -> Promise<capability result>（统一入口的返回形状）
 * options: { signal, maxAttempts, budgetMs, now, onStep, priorResults }
 *   priorResults：续跑时已做成的步骤（只复用 done；依赖判断也看它们），不重复执行。
 * 返回：results[]（与 plan.steps 同序）：
 *   { n, capability, status:'done'|'failed'|'skipped'|'stopped', attempt, ok, code, reason, evidence, ms, noop? }
 */
export const RETRY_BACKOFF_MS = 500;

export function backoffDelay(attempt, { baseMs = RETRY_BACKOFF_MS, random = Math.random, capMs = Infinity } = {}) {
  const raw = baseMs * Math.pow(2, Math.max(0, attempt - 1)) * (0.5 + 0.5 * random());
  return Math.max(0, Math.min(Math.round(raw), capMs));
}

function defaultSleep(ms, signal) {
  return new Promise((resolve) => {
    if (!(ms > 0) || (signal && signal.aborted)) return resolve();
    const timer = setTimeout(done, ms);
    function done() { clearTimeout(timer); if (signal) signal.removeEventListener?.('abort', done); resolve(); }
    if (signal && signal.addEventListener) signal.addEventListener('abort', done, { once: true });
  });
}

export async function executePlan({ plan, invoke, signal = null, maxAttempts = 2, budgetMs = 0, now = () => Date.now(), onStep = null, priorResults = [], isIdempotent = null, backoffMs = RETRY_BACKOFF_MS, sleep = defaultSleep, random = Math.random } = {}) {
  const steps = plan && Array.isArray(plan.steps) ? plan.steps : [];
  const results = (Array.isArray(priorResults) ? priorResults : []).filter((r) => r && r.status === 'done').slice();
  const startedAt = now();
  for (const step of steps) {
    if (results.some((r) => r.n === step.n && r.status === 'done')) continue; // 续跑：已经做成的步骤不再做
    const emit = (result) => { results.push(result); if (typeof onStep === 'function') { try { onStep(result, step); } catch { /* 观察失败不影响执行 */ } } };
    const deps = Array.isArray(step.dependsOn) ? step.dependsOn : [];
    const blocked = deps.some((n) => {
      const dep = results.find((r) => r.n === n);
      return !dep || dep.status !== 'done';
    });
    if (blocked) {
      emit({ n: step.n, capability: step.capability, status: 'skipped', attempt: 0, ok: false, code: 'plan.dependency_failed', reason: '前面的步骤没做成，这一步没有开始', evidence: null, ms: 0 });
      continue;
    }
    if (signal && signal.aborted) {
      emit({ n: step.n, capability: step.capability, status: 'stopped', attempt: 0, ok: false, code: 'plan.stopped', reason: '用户停了，这一步没有开始', evidence: null, ms: 0 });
      continue;
    }
    if (budgetMs > 0 && now() - startedAt > budgetMs) {
      emit({ n: step.n, capability: step.capability, status: 'stopped', attempt: 0, ok: false, code: 'plan.budget_exceeded', reason: '到了这轮的时间上限，这一步没有开始', evidence: null, ms: 0 });
      continue;
    }
    let attempt = 0;
    let verdict = null;
    let result = null;
    let lastMs = 0;
    while (attempt < maxAttempts) {
      attempt += 1;
      const t0 = now();
      try {
        result = await invoke(step.capability, step.args || {}, { step: step.n, attempt });
      } catch (error) {
        result = { ok: false, code: 'plan.invoke_threw', message: String((error && error.message) || error).slice(0, 160) };
      }
      lastMs = Math.max(0, now() - t0);
      let idempotent;
      try { idempotent = typeof isIdempotent === 'function' ? isIdempotent(step.capability) === true : undefined; } catch { idempotent = undefined; }
      verdict = verifyStep(step, result, { idempotent });
      if (verdict.ok) break;
      if (!verdict.retryable || attempt >= maxAttempts) break;
      if (signal && signal.aborted) break;
      const left = budgetMs > 0 ? budgetMs - (now() - startedAt) : Infinity;
      if (left <= 0) break;
      await sleep(backoffDelay(attempt, { baseMs: backoffMs, random, capMs: left }), signal);
      if (signal && signal.aborted) break;
    }
    const done = !!(verdict && verdict.ok);
    emit({
      n: step.n,
      capability: step.capability,
      status: done ? 'done' : 'failed',
      attempt,
      ok: done,
      code: done ? null : (verdict && verdict.code) || 'plan.failed',
      reason: done ? null : clip((verdict && verdict.reason) || '这一步没做成', 120),
      evidence: done ? clip((verdict && verdict.evidence) || (result && result.text) || '', 600) : null,
      ms: lastMs,
      ...(done && verdict.noop ? { noop: true } : {}),
    });
  }
  return results;
}
