// chatGate.js —— 聊天入口成本闸（2026-12-10 稳定性线）
// 背景：/api/chat 此前只有「同会话在途 409」，没有 per-actor 频控、也没有每日 token 预算，
// 脚本/多开可以无限烧 DeepSeek。本模块在路由入口做两道闸，均为 429 + 可读文案：
//   ① 频控：同一 actor 每 60s 最多 TOMORROW_CHAT_RATE_MAX 轮（默认 20；0 = 关闭，测试/运维用）。
//      复用 lib/rateLimit.js 的 actor×endpoint 滑动窗口（单进程内存，多实例一致性 UNKNOWN）。
//   ② 每日 token 预算：复用 usageLedger 的 usage.json（与 billing 同一份用量账本）——
//      统计业务日（Asia/Shanghai）内该 actor 的 chat 用量 input+output，
//      达到 TOMORROW_CHAT_DAILY_TOKEN_BUDGET（默认 5,000,000）即拒绝，次日 0 点自动恢复。
//      billing 的 chat_runs 额度仍由 runChat 里的 providerDispatch 原有路径校验（不重复实现）。
// 读账本失败 fail-open（只告警不阻断聊天）：成本闸坏掉不应把主链一起打死；
// 但频控是纯内存，不依赖账本。
import { createActorEndpointLimiter, rateLimitRejection } from '../../lib/rateLimit.js';
import { readUsageState } from './usageLedger.js';
import fs from 'node:fs';
import path from 'node:path';

const DAY_MS = 86_400_000;
const SHANGHAI_OFFSET_MS = 8 * 3_600_000;
export const CHAT_ENDPOINT = 'chat.turn';
export const CHAT_RATE_WINDOW_MS = 60_000;
// 内测可用档（P0-6，2026-12-14 核实）：默认不是「无闸」——每 actor 每分钟 20 轮 + 每业务日 500 万 token。
// 只有显式设 0 才关闭（e2e/p5 测试档常用 0 / 50M；不要把测试档当默认值写进部署 env）。
// 建议内测沿用这组默认值；放宽可调高数值（如 60 / 20_000_000），见 docs/plan/2026-12-14-内测运维-第二轮.md。
export const CHAT_GATE_BETA_DEFAULTS = Object.freeze({
  rateMaxPerMinute: 20,
  dailyTokenBudget: 5_000_000,
});

function readIntEnv(env, name, fallback, min) {
  const raw = String((env && env[name]) ?? '').trim();
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isInteger(parsed) && parsed >= min ? parsed : fallback;
}

/** 业务日（Asia/Shanghai）起点 epoch ms——与 billingLedger.dayAt 同口径。 */
export function chatDayStart(now = Date.now()) {
  return Math.floor((now + SHANGHAI_OFFSET_MS) / DAY_MS) * DAY_MS - SHANGHAI_OFFSET_MS;
}

/** 每分钟轮数上限；0 = 关闭频控。 */
export function chatRateMax(env = process.env) {
  return readIntEnv(env, 'TOMORROW_CHAT_RATE_MAX', CHAT_GATE_BETA_DEFAULTS.rateMaxPerMinute, 0);
}

/** 每业务日 token 预算（input+output）；0 = 关闭预算。 */
export function chatDailyTokenBudget(env = process.env) {
  return readIntEnv(env, 'TOMORROW_CHAT_DAILY_TOKEN_BUDGET', CHAT_GATE_BETA_DEFAULTS.dailyTokenBudget, 0);
}

/** 读 usage.json：该 actor 在 [dayStart, dayStart+1d) 内的 chat 用量（只读，不写账）。 */
export function dailyChatTokens({ actor, now = Date.now(), env = process.env } = {}) {
  const dayStart = chatDayStart(now);
  const empty = { ok: true, tokens: 0, inputTokens: 0, outputTokens: 0, events: 0, dayStart };
  if (!actor) return { ...empty, ok: false, error: 'missing actor' };
  // E0 第 3 批：经 readUsageState 按存储模式读（json / dual 读 usage.json，sqlite 读库）
  const read = readUsageState(env, { actor });
  if (!read.ok) return { ...empty, ok: false, error: read.error };
  if (read.missing) return empty; // 还没有用过模型：0
  const state = read.state;
  const events = state && state.actors && state.actors[actor] && state.actors[actor].events;
  if (!Array.isArray(events)) return empty;
  let inputTokens = 0;
  let outputTokens = 0;
  let count = 0;
  for (const e of events) {
    if (!e || e.kind !== 'chat') continue;
    const at = Number(e.at);
    if (!(at >= dayStart && at < dayStart + DAY_MS)) continue;
    inputTokens += Number(e.inputTokens) || 0;
    outputTokens += Number(e.outputTokens) || 0;
    count += 1;
  }
  return { ok: true, tokens: inputTokens + outputTokens, inputTokens, outputTokens, events: count, dayStart };
}

// 2026-12-16（R9.5）：按 actor 配发额外额度（内测走查/管理员发放）。文件默认 STORE_DATA_DIR/chat-quota-grants.json
// （或 TOMORROW_CHAT_QUOTA_GRANTS 指定路径）：{version:1, grants:[{actor, day:'2026-12-16'|null, extraTokens, reason, grantedAt}]}。
// day=null/'*' 表示每天生效；只加在基础日预算上（基础预算 0=关闭时仍关闭）。读取失败按 0（fail-open，不影响聊天）。
export function chatGrantBusinessDay(now = Date.now()) {
  return new Date(chatDayStart(now) + SHANGHAI_OFFSET_MS).toISOString().slice(0, 10);
}
export function chatDailyTokenGrant({ actor, now = Date.now(), env = process.env } = {}) {
  const result = { ok: true, extraTokens: 0, grants: [] };
  try {
    if (!actor) return result;
    const file = String((env && env.TOMORROW_CHAT_QUOTA_GRANTS) || '').trim()
      || path.join(String((env && env.STORE_DATA_DIR) || process.env.STORE_DATA_DIR || ''), 'chat-quota-grants.json');
    if (!file || !fs.existsSync(file)) return result;
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    const list = Array.isArray(data && data.grants) ? data.grants : [];
    const day = chatGrantBusinessDay(now);
    let extra = 0; const hits = [];
    for (const g of list) {
      if (!g || g.actor !== actor) continue;
      const gday = g.day == null || g.day === '' || g.day === '*' ? null : String(g.day);
      if (gday !== null && gday !== day) continue;
      const n = Number(g.extraTokens);
      if (!Number.isFinite(n) || n <= 0) continue;
      extra += Math.floor(n); hits.push({ extraTokens: Math.floor(n), day: gday, reason: String(g.reason || '') });
    }
    result.extraTokens = Math.min(extra, 100_000_000); // 单 actor 单日配发上限 1 亿 tokens，防误写
    result.grants = hits;
    return result;
  } catch { return result; }
}

let limiter = null;
let limiterMax = null;

/** 进程级 limiter（按 env 的 max 懒建；测试可直接注入 limiter 绕过单例）。 */
export function chatRateLimiter(env = process.env) {
  const max = chatRateMax(env);
  if (max <= 0) return null;
  if (!limiter || limiterMax !== max) {
    limiter = createActorEndpointLimiter({ windowMs: CHAT_RATE_WINDOW_MS, max, endpointMax: {} });
    limiterMax = max;
  }
  return limiter;
}

/** 测试复位：清空频控桶与单例。生产无调用点。 */
export function resetChatGate() {
  limiter = null;
  limiterMax = null;
}

/**
 * 入口闸：允许返回 null；拒绝返回 {status, headers, body}（路由直接 Response.json）。
 * 顺序：先频控（纯内存、便宜），再 token 预算（读一次账本）。
 */
export function chatAdmissionGate({ actor, env = process.env, now = Date.now(), limiter: injected = undefined } = {}) {
  // 调用方可传部分 env（测试/单路由覆盖）：路径类键（STORE_DATA_DIR/USAGE_PATH）回退进程 env。
  const effectiveEnv = env && env !== process.env ? { ...process.env, ...env } : env;
  const rate = injected === undefined ? chatRateLimiter(effectiveEnv) : injected;
  if (rate) {
    const verdict = rate.consume(actor, CHAT_ENDPOINT);
    if (!verdict.ok) {
      const rejection = rateLimitRejection(verdict);
      rejection.body.code = 'chat.rate_limited';
      rejection.body.message = `请求过于频繁：每分钟最多 ${rate.maxOf(CHAT_ENDPOINT)} 轮，请稍后再试`;
      return rejection;
    }
  }
  const baseBudget = chatDailyTokenBudget(effectiveEnv);
  if (baseBudget > 0) {
    const used = dailyChatTokens({ actor, now, env: effectiveEnv });
    const grant = chatDailyTokenGrant({ actor, now, env: effectiveEnv });
    const budget = baseBudget + Math.max(0, Number(grant.extraTokens) || 0);
    if (!used.ok) {
      // 账本不可读：fail-open，但把原因打到服务端日志（成本闸坏掉不应阻断主链）。
      console.warn('[chat] daily token budget skipped:', used.error);
    } else if (used.tokens >= budget) {
      const retryAfterSeconds = Math.max(1, Math.ceil((used.dayStart + DAY_MS - now) / 1000));
      return {
        status: 429,
        headers: { 'Retry-After': String(retryAfterSeconds) },
        body: {
          object: 'error',
          code: 'chat.daily_token_budget_exceeded',
          message: `今天的对话 token 预算（${budget}）已经用完，明天再试或联系管理员调整`,
          dimension: 'chat_tokens',
          limit: budget,
          used: used.tokens,
          ...(grant.extraTokens ? { baseLimit: baseBudget, grantedTokens: grant.extraTokens } : {}),
          retryAfterSeconds,
        },
      };
    }
  }
  return null;
}
