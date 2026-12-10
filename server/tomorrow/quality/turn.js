// 每一轮的质检摘要（D 线 · 底座第四期）【L3】
// 目标：运行账里每轮多一条 step.name==='quality' 的摘要，能直接读出
//   「这一轮过了哪些检查、哪几项命中、命中属于编造/安全/版式哪一类」。
//
// 只登记，不改行为：本层**不做任何判定**，只消费 reply.js 已经发出的事件
//   chat.claim   —— 某一项核对命中并当场补了更正（reply.js 自己发的，权威）
//   chat.guard   —— G7 输出守卫摘了字
//   tool.result / task.completed / message.delta / turn.*  —— 只用来数次数、判前置条件
// 运行时开关 TOMORROW_QUALITY_V1 默认关：关时包装器原样返回传入的 emit（同一个函数对象），
// 事件序列、参数、返回全部逐字不变。
import { CHECKS, checkById, checkIdOfClaim, QUALITY_SCHEMA } from './checks.js';
import { createRunLedger } from '../runtime/runLedger.js';

export const QUALITY_TURN_SCHEMA = 'tomorrow-quality-turn.v1';
export const QUALITY_STEP_NAME = 'quality';
export const QUALITY_FLAG = 'TOMORROW_QUALITY_V1';
export function qualityV1Enabled(env = process.env) { return env && env[QUALITY_FLAG] === '1'; }

// 运行账 code 字段会被截到 64 字符（runtime/runLedger.js），命中的检查 id 拼起来留够余量
const CODE_LIMIT = 56;

/** 每一轮的质检收件箱：只收事件、只做计数与归类。 */
export function createQualityTurn({ actor = null, runId = null, surface = 'chat', now = () => Date.now() } = {}) {
  const startedAt = now();
  const fired = new Map(); // id -> detail
  // F1 质检前移：发出前拦下并重写的次数（重写成功时 reply.js 的 chat.claim 不会发出来，正文也没更正）
  const precheck = { hit: 0, rewritten: 0, fallback: 0, fired: new Set() };
  const evidence = { tools: 0, deltas: 0, chars: 0, claims: 0, guard: 0, spoken: false, failed: null, completed: false };
  let flushed = false;

  const turn = {
    actor, runId, surface,
    /** 收一条事件（任何异常都不该冒泡到聊天主链） */
    observe(event, data = {}) {
      if (event === 'message.delta') { evidence.deltas += 1; evidence.chars += String(data.delta || '').length; return; }
      if (event === 'tool.result') { evidence.tools += 1; return; }
      if (event === 'task.completed' && data && data.via === 'spoken') { evidence.spoken = true; return; }
      if (event === 'chat.guard') {
        if (data && data.filtered) {
          evidence.guard += 1;
          fired.set('output_guard', 'guards:' + (Array.isArray(data.guards) ? data.guards.join('+') : '?'));
        }
        return;
      }
      if (event === 'chat.claim') {
        const id = checkIdOfClaim(data && data.claim, data && data.kind);
        if (!id) return; // text_tool_call 之类不是核对项
        evidence.claims += 1;
        fired.set(id, String((data && data.claim) || '').slice(0, 40));
        return;
      }
      if (event === 'quality.precheck') {
        const action = data && data.action;
        if (action !== 'rewritten' && action !== 'fallback') return;
        precheck.hit += 1;
        if (action === 'rewritten') precheck.rewritten += 1;
        else precheck.fallback += 1;
        for (const id of Array.isArray(data.fired) ? data.fired : []) precheck.fired.add(id);
        return;
      }
      if (event === 'turn.completed') { evidence.completed = true; return; }
      if (event === 'turn.failed') { evidence.failed = String((data && data.code) || 'failed'); return; }
      if (event === 'turn.cancelled') { evidence.failed = 'cancelled'; }
    },
    /** 逐项状态：fired 有事件证据；skipped 是能由事件判定前置条件不成立；其余记 pass（本轮没为它补更正）。 */
    states() {
      const anyToolRan = evidence.tools > 0 || evidence.spoken;
      return CHECKS.filter((c) => c.surface === surface).map((c) => {
        if (fired.has(c.id)) return { id: c.id, state: 'fired', detail: fired.get(c.id) || null };
        if (c.id === 'unbacked_action' && anyToolRan) return { id: c.id, state: 'skipped', detail: 'skip' };
        return { id: c.id, state: 'pass', detail: null };
      });
    },
    summary() {
      const checks = turn.states();
      const per = { fabrication: 0, safety: 0, format: 0 };
      for (const s of checks) {
        if (s.state !== 'fired') continue;
        const c = checkById(s.id);
        if (c && per[c.cls] !== undefined) per[c.cls] += 1;
      }
      const firedIds = checks.filter((s) => s.state === 'fired').map((s) => s.id);
      return {
        schema: QUALITY_TURN_SCHEMA,
        catalogue: QUALITY_SCHEMA,
        actor, runId, surface,
        checks,
        fired: firedIds,
        corrected: firedIds.length > 0,
        counts: {
          checked: checks.length,
          pass: checks.filter((s) => s.state === 'pass').length,
          fired: firedIds.length,
          skipped: checks.filter((s) => s.state === 'skipped').length,
        },
        per,
        evidence: { ...evidence },
        // F1：发出前重写了多少、回退了多少、拦下的是哪几项（重写成功时 states 里不会出现 fired，故单列）
        precheck: {
          hit: precheck.hit,
          rewritten: precheck.rewritten,
          fallback: precheck.fallback,
          fired: [...precheck.fired],
        },
        ms: Math.max(0, now() - startedAt),
      };
    },
    /** 运行账一步的形状（name=quality）：ok 恒 true，成败结论放在 code 里，避免污染 run.ok/fail 口径。 */
    step() {
      const s = turn.summary();
      const verdict = s.evidence.failed ? 'aborted'
        : (precheck.rewritten > 0 ? 'rewritten'
          : (precheck.fallback > 0 ? 'fallback' : (s.corrected ? 'corrected' : 'ok')));
      const precheckFired = [...precheck.fired];
      const tail = verdict === 'rewritten' || verdict === 'fallback' ? ':' + precheckFired.join('+')
        : (verdict === 'corrected' ? ':' + s.fired.join('+')
          : (verdict === 'aborted' ? ':' + s.evidence.failed.slice(0, 24) : ''));
      return {
        name: QUALITY_STEP_NAME,
        ok: true,
        code: String('quality.' + verdict + tail).slice(0, CODE_LIMIT),
        ms: s.ms,
        units: 0,
        costYuan: 0,
      };
    },
    /** 落一条到运行账（每轮只落一次；重复调用返回 null）。 */
    flush(ledger = null) {
      if (flushed) return null;
      flushed = true;
      const summary = turn.summary();
      const step = turn.step();
      let persisted = false;
      if (ledger && typeof ledger.append === 'function' && actor && runId) {
        try { persisted = ledger.append({ actor, runId, surface, step }) !== false; } catch { persisted = false; }
      }
      return { ...summary, step, persisted };
    },
  };
  return turn;
}

/**
 * 包装 emit（与 application/chat.js 里 meter 同款写法：拿到下游 emit，返回一个包装过的）。
 * 开关关着时返回 (next) => next —— 调用方拿到的是**同一个函数对象**，行为逐字不变。
 */
export function qualityEmit({ actor = null, runId = null, surface = 'chat', env = process.env, ledger = null, now = () => Date.now() } = {}) {
  if (!qualityV1Enabled(env)) return (next) => next;
  return (next) => {
    if (typeof next !== 'function') return next;
    const turn = createQualityTurn({ actor, runId, surface, now });
    const target = ledger || createRunLedger({ env });
    return (event, data) => {
      try { turn.observe(event, data); } catch { /* 汇总失败不阻断聊天 */ }
      if (event === 'turn.completed' || event === 'turn.failed' || event === 'turn.cancelled') {
        try { turn.flush(target); } catch { /* 记账失败不阻断聊天 */ }
      }
      return next(event, data);
    };
  };
}

/** 反过来读：把运行账里的一条 quality step 解回可读形状（管理平台/评测对照用）。 */
export function decodeQualityStep(step) {
  const code = String((step && step.code) || '');
  const m = /^quality\.([a-z]+)(?::(.*))?$/.exec(code);
  if (!m) return { verdict: 'unknown', fired: [], code };
  return { verdict: m[1], fired: m[2] ? m[2].split('+') : [], code };
}
