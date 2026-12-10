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
import fs from 'node:fs';
import { createActorEndpointLimiter, rateLimitRejection } from '../../lib/rateLimit.js';
import { resolveUsagePath } from './usageLedger.js';

const DAY_MS = 86_400_000;
const SHANGHAI_OFFSET_MS = 8 * 3_600_000;
export const CHAT_ENDPOINT = 'chat.turn';
export const CHAT_RATE_WINDOW_MS = 60_000;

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
  return readIntEnv(env, 'TOMORROW_CHAT_RATE_MAX', 20, 0);
}

/** 每业务日 token 预算（input+output）；0 = 关闭预算。 */
export function chatDailyTokenBudget(env = process.env) {
  return readIntEnv(env, 'TOMORROW_CHAT_DAILY_TOKEN_BUDGET', 5_000_000, 0);
}

/** 读 usage.json：该 actor 在 [dayStart, dayStart+1d) 内的 chat 用量（只读，不写账）。 */
export function dailyChatTokens({ actor, now = Date.now(), env = process.env } = {}) {
  const dayStart = chatDayStart(now);
  const empty = { ok: true, tokens: 0, inputTokens: 0, outputTokens: 0, events: 0, dayStart };
  if (!actor) return { ...empty, ok: false, error: 'missing actor' };
  let state;
  try {
    const raw = fs.readFileSync(resolveUsagePath(env), 'utf8').replace(/^\uFEFF/, '');
    state = JSON.parse(raw);
  } catch (error) {
    if (error && error.code === 'ENOENT') return empty; // 还没有用过模型：0
    return { ...empty, ok: false, error: String((error && error.message) || error) };
  }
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
  const budget = chatDailyTokenBudget(effectiveEnv);
  if (budget > 0) {
    const used = dailyChatTokens({ actor, now, env: effectiveEnv });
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
          retryAfterSeconds,
        },
      };
    }
  }
  return null;
}
