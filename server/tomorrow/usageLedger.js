// usageLedger.js —— P7 成本账最小骨架（内测防跑飞，2026-12-01）
// 语义（对齐 xagent points/request-stats 口径）：按账号记录 token/ASR/TTS 用量与成本，
//   只统计真实调用（fake/mock 不计），用于成本归因、防跑飞、定价决策。
// 红线：无评分——只记用量与成本（money），不做"用户评分/等级"。
// 存储：JSON 域（actor 分区），原子写；读损坏 fail-closed。
import fs from 'node:fs';
import path from 'node:path';
import { persistStateAtomic } from './feedback.js';
import { billingEnabled, billingRemaining } from './billingLedger.js';
import { openTomorrowDb, inTx } from './storage/tomorrowDb.js';
import { noteRead, noteWrite, noteMismatch } from './storage/parity.js';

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

function tx(filePath, fn, afterPersist) {
  const lock = filePath + '.lock';
  // 并发记账（chat/search/asr/tts/fetch 同刻到达）会撞 wx 独占锁；原来的行为是直接丢账。
  // 改为短促重试，最后仍失败时保留 'usage busy' 错误码，由 recordUsage 记入 parity 台账（可观测、可查数）。
  const RETRIES = 5, BACKOFF_MS = 20;
  for (let attempt = 0; ; attempt++) {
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
      if (w.ok) afterPersist?.();
      return w.ok ? r : { ok: false, error: w.message };
    } catch (e) {
      if (e && e.code === 'EEXIST' && attempt < RETRIES) {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, BACKOFF_MS);
        continue;
      }
      return { ok: false, error: e && e.code === 'EEXIST' ? 'usage busy' : String((e && e.message) || e) };
    } finally {
      if (fd !== null) { try { fs.closeSync(fd); } catch (_) {} try { fs.unlinkSync(lock); } catch (_) {} }
    }
  }
}

// ===== E0 第 3 批（2026-12-11）：用量账迁 SQLite =====
// TOMORROW_STORE_USAGE = json（默认，旧行为逐字不变）| dual（双写，读 JSON 并与 SQLite 对账）| sqlite（只读写 tomorrow.sqlite）。
// 所有读用量的地方（汇总、聊天每日预算闸、管理台花费）都经 readUsageState，不再各自直读 usage.json。
export const USAGE_KEEP = 2000;
export function usageStoreMode(env = process.env) {
  const v = String(env.TOMORROW_STORE_USAGE || '').trim();
  return v === 'dual' || v === 'sqlite' ? v : 'json';
}
function usageDbPath(env) {
  return env.TOMORROW_SQLITE_PATH || path.join(path.dirname(resolveUsagePath(env)), 'tomorrow.sqlite');
}
function usageDb(env) { return openTomorrowDb(usageDbPath(env)); }
function sqlAppend(env, actor, event) {
  const db = usageDb(env);
  inTx(db, () => {
    db.prepare('INSERT INTO tm_usage(actor, at, body) VALUES (?, ?, ?)').run(actor, Number(event.at) || 0, JSON.stringify(event));
    // 与 JSON 同口径：每人只留最近 USAGE_KEEP 条
    db.prepare('DELETE FROM tm_usage WHERE actor = ? AND id NOT IN (SELECT id FROM tm_usage WHERE actor = ? ORDER BY id DESC LIMIT ?)').run(actor, actor, USAGE_KEEP);
  });
}
function sqlState(env, actor = null) {
  const db = usageDb(env);
  const state = { version: USAGE_VERSION, actors: {} };
  const rows = actor ? db.prepare('SELECT actor, body FROM tm_usage WHERE actor = ? ORDER BY id').all(actor) : db.prepare('SELECT actor, body FROM tm_usage ORDER BY id').all();
  for (const r of rows) {
    (state.actors[r.actor] ||= { events: [] }).events.push(JSON.parse(r.body));
  }
  return state;
}

/**
 * 读用量账（按当前模式）：{ ok, state, missing }。
 * json / dual 读 usage.json（missing=true 表示文件不存在，调用方按旧口径处理）；sqlite 读库。dual 时顺带与库对账。
 */
export function readUsageState(env = process.env, { actor = null } = {}) {
  const mode = usageStoreMode(env);
  if (mode === 'sqlite') {
    try { return { ok: true, state: sqlState(env, actor), missing: false }; } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
  }
  const file = resolveUsagePath(env);
  const missing = !fs.existsSync(file);
  const cur = loadState(file);
  if (!cur.ok) return cur;
  if (mode === 'dual') {
    try {
      const sql = sqlState(env, actor);
      noteRead('usage');
      const who = actor ? [actor] : [...new Set([...Object.keys(cur.state.actors), ...Object.keys(sql.actors)])];
      for (const a0 of who) {
        const a = JSON.stringify((cur.state.actors[a0] || {}).events || []);
        const b = JSON.stringify((sql.actors[a0] || {}).events || []);
        if (a !== b) { noteMismatch('usage', 'read', String(a0).slice(0, 40)); break; }
      }
    } catch (e) { noteMismatch('usage', 'read', 'sqlite 抛错：' + (e && e.message)); }
  }
  return { ok: true, state: cur.state, missing };
}

/** 一次性导入 usage.json → SQLite（resync=true 时以 JSON 为准整份覆盖；否则库里已有该人记录就跳过该人） */
export function importUsageToSqlite({ env = process.env, resync = false } = {}) {
  const cur = loadState(resolveUsagePath(env));
  if (!cur.ok) return { ok: false, error: cur.error };
  const db = usageDb(env);
  let inserted = 0; const mismatched = [];
  inTx(db, () => {
    for (const [actor, p] of Object.entries(cur.state.actors)) {
      const events = Array.isArray(p && p.events) ? p.events : [];
      const has = db.prepare('SELECT COUNT(*) AS n FROM tm_usage WHERE actor = ?').get(actor).n;
      if (has && !resync) continue;
      if (resync) db.prepare('DELETE FROM tm_usage WHERE actor = ?').run(actor);
      const ins = db.prepare('INSERT INTO tm_usage(actor, at, body) VALUES (?, ?, ?)');
      for (const e of events) { ins.run(actor, Number(e.at) || 0, JSON.stringify(e)); inserted += 1; }
      const n = db.prepare('SELECT COUNT(*) AS n FROM tm_usage WHERE actor = ?').get(actor).n;
      if (n !== events.length) mismatched.push({ actor, json: events.length, sqlite: n });
    }
  });
  return { ok: mismatched.length === 0, actors: Object.keys(cur.state.actors).length, inserted, mismatched };
}

/** 账号清除：删库里这个人的用量（库不存在 = 没东西可删） */
export function purgeUsageSqlite(actor, env = process.env) {
  const file = usageDbPath(env);
  if (!fs.existsSync(file)) return { ok: true, removed: 0 };
  try { const r = usageDb(env).prepare('DELETE FROM tm_usage WHERE actor = ?').run(actor); return { ok: true, removed: Number(r.changes) || 0 }; }
  catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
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
  const event = { kind, model: String(model || '').slice(0, 40), inputTokens: Number(inputTokens) || 0, outputTokens: Number(outputTokens) || 0, seconds: Number(seconds) || 0, chars: Number(chars) || 0, requests: Number(requests) || 0, cost: Math.round(cost * 1e6) / 1e6, at: now, ...(attribution ? { fallback: attribution } : {}) };
  const mode = usageStoreMode(env);
  if (mode === 'sqlite') {
    try { sqlAppend(env, actor, event); return { ok: true, cost }; } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
  }
  const r = tx(resolveUsagePath(env), (state) => {
    const p = part(state, actor);
    p.events.push(event);
    // 只保留最近 2000 条（防无限增长；聚合看上条数足够）
    if (p.events.length > USAGE_KEEP) p.events = p.events.slice(-USAGE_KEEP);
    return { ok: true, cost };
  }, () => {
    // Keep JSON commit order and SQLite insertion order identical across workers.
    if (mode === 'dual') {
      try { sqlAppend(env, actor, event); noteWrite('usage'); } catch (e) { noteMismatch('usage', 'record', 'sqlite 抛错：' + (e && e.message)); }
    }
  });
  // G 观测（2026-12-13）：真丢了账必须可查，不能再静默。parity 台账在 /api/health?detail=1 的 storeParity 可读。
  if (!r.ok && r.error === 'usage busy') {
    try { noteMismatch('usage', 'record', 'busy:' + String(actor).slice(0, 40)); } catch (_) { /* 台账失败不放大主流程错误 */ }
  }
  return r;
}

// 聚合：按 kind 汇总条数/用量/成本 + 总计（raw 计数，不做评分）
export function usageSummary({ actor, env = process.env, now = Date.now() } = {}) {
  const cur = readUsageState(env, { actor });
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
