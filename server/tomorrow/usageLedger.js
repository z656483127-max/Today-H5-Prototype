// usageLedger.js —— P7 成本账最小骨架（内测防跑飞，2026-12-01）
// 语义（对齐 xagent points/request-stats 口径）：按账号记录 token/ASR/TTS 用量与成本，
//   只统计真实调用（fake/mock 不计），用于成本归因、防跑飞、定价决策。
// 红线：无评分——只记用量与成本（money），不做"用户评分/等级"。
// 存储：JSON 域（actor 分区），原子写；读损坏 fail-closed。
import fs from 'node:fs';
import path from 'node:path';
import { persistStateAtomic } from './feedback.js';
import { billingEnabled, billingRemaining } from './billingLedger.js';

export const USAGE_VERSION = 1;
// labels = TCK 今日卡素材四轴模型标签（2026-12-09 ccmeth 成本可观测）：与 chat/search 同为按 token 计价的模型调用，
// 但单独归一类，成本可归因（标签烧的钱不再混进聊天账）。
// fetch = 官方 Fetch 读链接（2026-12-10 P0）：按「成功请求次数」计价（官方 5 元/1000 次），与 token 账分开。
export const USAGE_KINDS = ['chat', 'search', 'labels', 'asr', 'tts', 'fetch'];
// 定价（元/百万 token 或 元/单位；可在 env 覆盖）。deepseek-flash 峰时价作默认。
export const PRICE = {
  inputPerMTokens: 2,   // 输入 2 元/百万 token
  outputPerMTokens: 8,  // 输出 8 元/百万 token
  asrPerSecond: 0.004,  // ASR 0.004 元/秒
  ttsPerKChars: 0.3,    // TTS 0.3 元/千字符
  fetchPerRequest: 0.005, // 官方 Fetch 5 元/1000 次成功请求（HTTP 200 且有正文才计费）
};

export function resolveUsagePath(env = process.env) {
  if (env.TOMORROW_USAGE_PATH) return env.TOMORROW_USAGE_PATH;
  const dataDir = env.STORE_DATA_DIR || path.join(process.cwd(), 'data');
  return path.join(dataDir, 'usage.json');
}

function loadState(filePath) {
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const j = JSON.parse(raw);
    if (!j || j.version !== USAGE_VERSION || typeof j.actors !== 'object') return { ok: false, error: 'invalid store' };
    return { ok: true, state: j };
  } catch (e) {
    if (e && e.code === 'ENOENT') return { ok: true, state: { version: USAGE_VERSION, actors: {} } };
    return { ok: false, error: String((e && e.message) || e) };
  }
}

function tx(filePath, fn) {
  const lock = filePath + '.lock';
  let fd = null;
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fd = fs.openSync(lock, 'wx');
    try { fs.writeSync(fd, String(process.pid)); } catch (_) {}
    const cur = loadState(filePath);
    if (!cur.ok) return { ok: false, error: cur.error };
    const r = fn(cur.state);
    if (!r.ok) return r;
    const w = persistStateAtomic(filePath, cur.state);
    return w.ok ? r : { ok: false, error: w.message };
  } catch (e) {
    return { ok: false, error: e && e.code === 'EEXIST' ? 'usage busy' : String((e && e.message) || e) };
  } finally {
    if (fd !== null) { try { fs.closeSync(fd); } catch (_) {} try { fs.unlinkSync(lock); } catch (_) {} }
  }
}

function part(state, actor) {
  if (!state.actors[actor]) state.actors[actor] = { events: [] };
  return state.actors[actor];
}

// 成本计算（纯函数，可测）
export function costOf({ kind, inputTokens = 0, outputTokens = 0, seconds = 0, chars = 0, requests = 0, price = PRICE } = {}) {
  if (kind === 'chat' || kind === 'search' || kind === 'labels') {
    return (Number(inputTokens) / 1e6) * price.inputPerMTokens + (Number(outputTokens) / 1e6) * price.outputPerMTokens;
  }
  if (kind === 'fetch') return Math.max(0, Number(requests) || 0) * price.fetchPerRequest;
  if (kind === 'asr') return Number(seconds) * price.asrPerSecond;
  if (kind === 'tts') return (Number(chars) / 1000) * price.ttsPerKChars;
  return 0;
}

// 记一条用量（只由真实调用方调用；mock/fake 不得调用）
// fallback（G2 · 2026-12-11）：可选归因对象 { from, to, role, reason } —— 本轮主型号降级到次级型号时，
// 由 application/modelFallback 补一条「发生了降级」的用量事件（0 token、0 元，不重复计费），
// 老调用方不传该字段时事件形状逐字不变（旧 JSON 兼容）。
export function recordUsage({ actor, kind, model = '', inputTokens = 0, outputTokens = 0, seconds = 0, chars = 0, requests = 0, env = process.env, now = Date.now(), fallback = null } = {}) {
  if (!actor || !USAGE_KINDS.includes(kind)) return { ok: false, error: 'invalid input' };
  const cost = Math.max(0, costOf({ kind, inputTokens, outputTokens, seconds, chars, requests }));
  const attribution = fallback && typeof fallback === 'object' && !Array.isArray(fallback)
    ? {
        from: typeof fallback.from === 'string' ? fallback.from.slice(0, 40) : null,
        to: typeof fallback.to === 'string' ? fallback.to.slice(0, 40) : null,
        role: typeof fallback.role === 'string' ? fallback.role.slice(0, 20) : null,
        reason: typeof fallback.reason === 'string' ? fallback.reason.slice(0, 64) : null,
      }
    : null;
  return tx(resolveUsagePath(env), (state) => {
    const p = part(state, actor);
    p.events.push({ kind, model: String(model || '').slice(0, 40), inputTokens: Number(inputTokens) || 0, outputTokens: Number(outputTokens) || 0, seconds: Number(seconds) || 0, chars: Number(chars) || 0, requests: Number(requests) || 0, cost: Math.round(cost * 1e6) / 1e6, at: now, ...(attribution ? { fallback: attribution } : {}) });
    // 只保留最近 2000 条（防无限增长；聚合看上条数足够）
    if (p.events.length > 2000) p.events = p.events.slice(-2000);
    return { ok: true, cost };
  });
}

// 聚合：按 kind 汇总条数/用量/成本 + 总计（raw 计数，不做评分）
export function usageSummary({ actor, env = process.env, now = Date.now() } = {}) {
  const cur = loadState(resolveUsagePath(env));
  if (!cur.ok) return { ok: false, error: cur.error };
  const p = part(cur.state, actor);
  // labels（TCK 素材模型标签成本账，2026-12-09 ccmeth）：只在真有标签记账时出现——无标签账（开关关/未调用）时
  // byKind 与旧版逐字一致，GET /api/tomorrow/usage 关态响应字节不变（billing.test 冻结该契约）。
  // fetch（官方 Fetch 读链接，2026-12-10 P0）同口径：没有 fetch 账时不出现该桶，旧响应逐字不变。
  const tokenBucket = () => ({ n: 0, inputTokens: 0, outputTokens: 0, cost: 0 });
  const byKind = { chat: tokenBucket(), search: tokenBucket(), asr: { n: 0, seconds: 0, cost: 0 }, tts: { n: 0, chars: 0, cost: 0 } };
  const lazyBucket = (kind) => {
    if (kind === 'labels') return (byKind.labels = tokenBucket());
    if (kind === 'fetch') return (byKind.fetch = { n: 0, requests: 0, cost: 0 });
    return null;
  };
  let totalCost = 0;
  for (const e of p.events) {
    const k = byKind[e.kind] || lazyBucket(e.kind);
    if (!k) continue;
    k.n += 1;
    k.cost += e.cost;
    if (e.kind === 'asr') k.seconds += e.seconds;
    else if (e.kind === 'tts') k.chars += e.chars;
    else if (e.kind === 'fetch') k.requests += Number(e.requests) || 0;
    else { k.inputTokens += e.inputTokens; k.outputTokens += e.outputTokens; }
    totalCost += e.cost;
  }
  totalCost = Math.round(totalCost * 1e6) / 1e6;
  for (const k of Object.keys(byKind)) byKind[k].cost = Math.round(byKind[k].cost * 1e6) / 1e6;
  const summary = { ok: true, totalCost, events: p.events.length, byKind };
  if (!billingEnabled(env)) return summary;
  const quota = billingRemaining({ actor, env, now });
  if (!quota.ok) return quota;
  // Native quota units across the actor's current billing day; monetary cost stays separate.
  let used = 0;
  let reserved = 0;
  for (const dimension of Object.values(quota.dimensions)) {
    used += dimension.used;
    reserved += dimension.reserved;
  }
  return { ...summary, billing: { used, reserved, dimensions: quota.dimensions } };
}

export { BILLING_DIMENSIONS, beginUsageDispatch, billingEnabled, billingRemaining, settleUsageDispatch, sweepStaleUsageDispatches } from './billingLedger.js';
