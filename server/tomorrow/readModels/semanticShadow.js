// 语义判断·影子期（任务卡 20261217-02 · P1）【L3：经 L2 judge/semanticJudgement 调模型 + 影子日志存储】
// 开关 TOMORROW_SEMANTIC_JUDGE=shadow（默认关 = 不调模型、不写日志、零开销）。
// 只记录、不生效：规则 ResponsePlan 照常决定工具/追问/记忆/回复；本模块不改 reply 对象、不发 SSE、不进计费账。
// 影子期超时 3 秒（roleModel chat.judge），只为看清真实延迟分布；报告按 1.2 秒预算算「超预算比例」。
// 时序：判断在本轮上下文组装开始时就发出（与记忆检索/上下文组装并行），回复准备好后在后台比对落盘——
//   主回复不等它；日志里同时记 judgeMs 与 prepMs，用来实测「若生效，首字要多等 max(0, judgeMs − prepMs)」（设计 §3.4）。
// 隐私口径（§6-3 未拍板前取最严）：不存用户原文、不存模型 evidence/question 原文、不存未知词本身；
//   模型的 reason 也不存（实测会转述原话内容，如「要一份三亚五天行程攻略」）；
//   只存 turnId/conversationId 引用（原话仍在消息库，删号/删消息按原链路清除）、原文哈希与长度、两边维度、模型各字段的枚举/布尔值与置信度。
// 不跑的情况：重放、「这次聊天不记」、无 Key（mock）、熔断非 closed、超过每人每日上限（TOMORROW_SEMANTIC_SHADOW_DAILY_RUNS，默认 200）。
// 存储：STORE_DATA_DIR/semantic-shadow.json（TOMORROW_SEMANTIC_SHADOW_PATH 可覆盖），每人最多 500 条；注销时 ownerPurge 按 actor 剥除。
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { persistStateAtomic } from '../../../lib/atomicJson.js';
import { withFileLock } from '../fileLock.js';
import { judgeSemantic, semanticInputOf, semanticDims, ruleDims, diffDims, SEMANTIC_JUDGEMENT_VERSION } from '../judge/semanticJudgement.js';

export const SEMANTIC_SHADOW_MAX_PER_ACTOR = 500;
export const DEFAULT_SEMANTIC_SHADOW_DAILY_RUNS = 200;

export const semanticShadowEnabled = (env = process.env) => env.TOMORROW_SEMANTIC_JUDGE === 'shadow';

export function semanticShadowPath(env = process.env) {
  return env.TOMORROW_SEMANTIC_SHADOW_PATH || path.join(env.STORE_DATA_DIR || path.join(process.cwd(), 'data'), 'semantic-shadow.json');
}

export function semanticShadowDailyRuns(env = process.env) {
  const n = Number.parseInt(String(env.TOMORROW_SEMANTIC_SHADOW_DAILY_RUNS ?? ''), 10);
  return Number.isInteger(n) && n >= 0 ? n : DEFAULT_SEMANTIC_SHADOW_DAILY_RUNS;
}

// 进程内每人每日计数（上海业务日）：软上限，防止单人刷爆影子成本；重启清零可接受（影子不影响用户）
const SH_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' });
const runsToday = new Map(); // actor → { day, n }
export function takeShadowRun(actor, { env = process.env, now = Date.now(), counter = runsToday } = {}) {
  const cap = semanticShadowDailyRuns(env);
  const day = SH_DAY.format(new Date(now));
  const cur = counter.get(actor);
  const n = cur && cur.day === day ? cur.n : 0;
  if (n >= cap) return false;
  counter.set(actor, { day, n: n + 1 });
  if (counter.size > 10000) { for (const [k, v] of counter) if (v.day !== day) counter.delete(k); }
  return true;
}

const textHash = (s) => createHash('sha256').update('semantic-shadow|' + String(s || '')).digest('hex').slice(0, 16);

export function appendSemanticShadow(entry, { filePath = semanticShadowPath() } = {}) {
  try {
    return withFileLock(filePath, () => {
      let state = { version: 1, rows: [] };
      try { const s = JSON.parse(fs.readFileSync(filePath, 'utf8')); if (s && s.version === 1 && Array.isArray(s.rows)) state = s; } catch { /* 新文件 */ }
      state.rows.push(entry);
      const mine = state.rows.filter((x) => x.actor === entry.actor);
      if (mine.length > SEMANTIC_SHADOW_MAX_PER_ACTOR) {
        const drop = new Set(mine.slice(0, mine.length - SEMANTIC_SHADOW_MAX_PER_ACTOR));
        state.rows = state.rows.filter((x) => !drop.has(x));
      }
      return persistStateAtomic(filePath, state);
    }, { waitMs: 2000 });
  } catch { return { ok: false }; }
}

export function readSemanticShadow({ actor = null, filePath = semanticShadowPath() } = {}) {
  try { const s = JSON.parse(fs.readFileSync(filePath, 'utf8')); return (s.rows || []).filter((x) => !actor || x.actor === actor); } catch { return []; }
}

/** 一条影子记录（纯函数，便于测试）：不含用户原文 / evidence / question / 未知词本身 */
export function shadowEntry({ actor, turnId, conversationId, text, reply, judged, prepMs, now = Date.now() }) {
  const plan = reply && reply.responsePlan ? reply.responsePlan : null;
  const intent = reply && reply.intent ? reply.intent : null;
  const rule = ruleDims(plan, intent);
  const j = judged && judged.ok ? judged.judgement : null;
  const sem = j ? semanticDims(j, { text, rulePlan: plan, nowMs: now }) : null;
  return {
    v: SEMANTIC_JUDGEMENT_VERSION,
    actor, at: new Date(now).toISOString(), turnId: turnId || null, conversationId: conversationId || null,
    textHash: textHash(text), textLen: String(text || '').length,
    path: rule.path,
    rule, semantic: sem,
    diff: diffDims(rule, sem),
    model: j ? {
      act: j.act, done: j.is_completion_statement, question: j.is_question, schedule: j.is_schedule_request,
      unknown: !!j.unknown_term, memory: j.memory_value, clarify: j.needs_clarification, confidence: j.confidence,
    } : null,
    error: judged && !judged.ok ? judged.code : null,
    judgeMs: judged ? judged.ms : null,
    prepMs: Number.isFinite(prepMs) ? prepMs : null,
    extraWaitMs: judged && Number.isFinite(prepMs) && Number.isFinite(judged.ms) ? Math.max(0, judged.ms - prepMs) : null,
    tokens: judged && judged.tokens ? judged.tokens : null,
  };
}

/**
 * 聊天回合接线点（application/chat.js 在上下文组装前调用）：
 *   const shadow = startSemanticShadow({...});  …组装回复…  shadow && shadow.settle(reply);
 * 关闭/不该跑时返回 null；settle 不返回 Promise 给调用方等待，任何异常都吞掉（只少一条影子日志）。
 */
export function startSemanticShadow({ actor, turnId, conversationId, text, history, replay = null, noMemory = false }, { env = process.env, deps = {} } = {}) {
  try {
    if (!semanticShadowEnabled(env) || replay || noMemory || !actor) return null;
    const now = deps.now || Date.now;
    if (!takeShadowRun(actor, { env, now: now(), counter: deps.counter })) return null;
    const list = Array.isArray(history) ? history : [];
    // turn.history 末尾是本句；判断输入只要本句之前的消息
    const prior = list.length && list[list.length - 1] && list[list.length - 1].role === 'user' ? list.slice(0, -1) : list;
    const t0 = now();
    const pending = judgeSemantic(semanticInputOf({ text, history: prior }), { env, complete: deps.complete })
      .catch(() => ({ ok: false, code: 'model_error', ms: now() - t0 }));
    let settled = false;
    return {
      pending,
      settle(reply) {
        if (settled) return null;
        settled = true;
        const prepMs = now() - t0;
        const done = pending.then((judged) => {
          if (judged && judged.code === 'mocked') return { ok: true, skipped: 'mocked' };
          if (reply && reply.model && reply.model.requestMode === 'mock') return { ok: true, skipped: 'mock_mode' };
          const entry = shadowEntry({ actor, turnId, conversationId, text, reply, judged, prepMs, now: now() });
          appendSemanticShadow(entry, deps.filePath ? { filePath: deps.filePath } : { filePath: semanticShadowPath(env) });
          return { ok: true, entry };
        }).catch(() => ({ ok: false }));
        return done;
      },
    };
  } catch { return null; }
}

/**
 * 影子期汇总（P1 → P2 的门槛数据，设计 §5）：按维度的不一致率、失败/超时率、判断耗时与「若生效要多等」的分位数、平均 token。
 * 只读、纯函数；人工抽检用 diff 非空的 turnId 回到消息库看原话（日志本身不存原文）。
 */
export const ENFORCE_WAIT_BUDGET_MS = 1200; // 设计 §3.4：生效期的判断等待预算
export function summarizeSemanticShadow(rows, { budgetMs = ENFORCE_WAIT_BUDGET_MS } = {}) {
  const list = Array.isArray(rows) ? rows : [];
  const judged = list.filter((r) => r && r.semantic);
  const q = (arr, p) => { const a = arr.filter(Number.isFinite).sort((x, y) => x - y); return a.length ? a[Math.min(a.length - 1, Math.floor(p * a.length))] : null; };
  const dims = {};
  for (const k of ['action', 'artifact', 'ask', 'unknown', 'memory', 'schedule']) {
    const comparable = judged.filter((r) => r.rule && k in r.rule && k in r.semantic);
    const differ = comparable.filter((r) => Array.isArray(r.diff) && r.diff.includes(k));
    const pairs = {};
    for (const r of differ) { const key = String(r.rule[k]) + '→' + String(r.semantic[k]); pairs[key] = (pairs[key] || 0) + 1; }
    dims[k] = { compared: comparable.length, differ: differ.length, rate: comparable.length ? differ.length / comparable.length : null, pairs };
  }
  const errors = {};
  for (const r of list) if (r && r.error) errors[r.error] = (errors[r.error] || 0) + 1;
  const timeouts = errors.timeout || 0;
  const tok = list.filter((r) => r && r.tokens);
  const avg = (k) => (tok.length ? Math.round(tok.reduce((s, r) => s + (Number(r.tokens[k]) || 0), 0) / tok.length) : null);
  return {
    rows: list.length, judged: judged.length,
    errorRate: list.length ? (list.length - judged.length) / list.length : null,
    timeoutRate: list.length ? timeouts / list.length : null,
    errors,
    paths: { plan: list.filter((r) => r && r.path === 'plan').length, fast: list.filter((r) => r && r.path === 'fast').length },
    judgeMs: { p50: q(list.map((r) => r && r.judgeMs), 0.5), p90: q(list.map((r) => r && r.judgeMs), 0.9) },
    // 若生效（超时 = budgetMs）会有多少轮回退规则：判断耗时超预算或本就失败
    overBudgetRate: list.length ? list.filter((r) => r && (!r.semantic || !(Number(r.judgeMs) <= budgetMs))).length / list.length : null,
    budgetMs,
    extraWaitMs: { p50: q(list.map((r) => r && r.extraWaitMs), 0.5), p90: q(list.map((r) => r && r.extraWaitMs), 0.9) },
    tokens: { input: avg('input'), output: avg('output') },
    dims,
    anyDiff: judged.filter((r) => Array.isArray(r.diff) && r.diff.length).length,
  };
}
