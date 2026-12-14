// W1 语义检索 · embedding 索引 + 语义召回（2026-12-14）
// 目标：让「换说法也能找到」接进记忆按需召回（retrieve.js R6）与 memory_search（searchTool 混合分路）。
//
// 设计口径：
//  · 纯派生物：落 <STORE_DATA_DIR>/memory-embeddings.json（可用 TOMORROW_SEMANTIC_EMBEDDINGS_PATH 覆盖）；只存 向量 + 文本 sha256 + 时间戳，
//    不存原文；memory.json / tomorrow.sqlite 仍是唯一权威。删号按 owner 清除：ownerPurge.js jsonDomains 里登记 memory-embeddings.json。
//  · 文件锁 + 原子写：写入在 withFileLock 内「重读盘上最新状态 → 合并本进程结果 → 裁剪 → 写临时文件 + fsync + rename」；
//    多进程/多轮并发互不覆盖；读走 mtime/size/ino 缓存，外部清除（purgeJson）后自动失效。
//  · owner 隔离：owners[actor] 分桶；检索只对调用方传入的「当前生效事实集合」打分，且只读 owners[actor]；
//    删除/取代/过期/别人的事实不在候选里就绝不会返回（索引里残留的旧条目在下次同步时按候选集 pruned，另有 hash 校验防旧文本向量）。
//  · 懒同步/增量：同步时只对缺失或文本 hash 变化的候选调 embedding（批量 ≤25，默认 16/批）；未变的不重复调用。
//  · 上限/裁剪：每 owner 默认 1000 条（TOMORROW_SEMANTIC_MAX_ENTRIES，1–5000），按 usedAt 新→旧保留；全库默认 4000 条、最多 40 个 owner（常量兜底）。
//  · fail-open：无 key / embed 失败 / 超时 / 锁失败 / 文件损坏 → 计数并返回空结果或 ok:false，调用方回退纯 FTS；不抛、不阻断对话。连续失败有 30s 冷却（仅默认真实客户端）。
//  · 红线：这里对外只返回按余弦降序的 fact 对象列表（不带相似度分数）；RRF 融合在 fusion.js / searchTool.js 里只消费名次。
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { withFileLock } from '../fileLock.js';
import {
  embedTexts, semanticSwitchOn, hasEmbeddingKey,
  SEMANTIC_MODEL, EMBED_BATCH_MAX, EMBED_TIMEOUT_MS, DEFAULT_TOP_K, DEFAULT_MIN_SCORE,
} from './embeddingClient.js';
import { createMemoryStore } from '../memory.js';

const MAX_OWNERS = 40;
const MAX_TOTAL_ENTRIES = 4000;
const TOUCH_INTERVAL_MS = 60 * 60 * 1000; // 纯 touch（无增删改）最多每小时落一次盘
const QUERY_TTL_MS = 5 * 60 * 1000; // 预取 query 向量缓存：5 分钟
const QUERY_CACHE_MAX = 128;
const FAILURE_COOLDOWN_MS = 30 * 1000; // 真实客户端连续失败后的冷却（避免每轮都等一次超时/403）
const UNSAFE_ACTORS = new Set(['__proto__', 'constructor', 'prototype']);

const emptyStats = () => ({
  syncs: 0, added: 0, updated: 0, pruned: 0, trimmed: 0, embeddings: 0, batches: 0,
  queries: 0, hits: 0, misses: 0, cacheMisses: 0,
  prefetches: 0, prefetchFailures: 0,
  failures: 0, timeouts: 0, notConfigured: 0, readFailures: 0, writeFailures: 0, cooldownSkips: 0,
  lastError: null, lastErrorAt: null, lastSyncAt: null, lastQueryAt: null, lastLatencyMs: null,
  lastTopSimilarity: null, lastQueryCandidates: 0, indexedFacts: 0, indexedOwners: 0, cooldownUntil: 0,
});
const stats = emptyStats();

const indexCache = new Map(); // filePath -> { mtimeMs, size, ino, state }
const queryCache = new Map(); // filePath \0 actor \0 query -> { vec, at, dim }

export function semanticStats() {
  let cfg = null;
  try { cfg = resolveConfig({}); } catch { cfg = null; }
  return {
    ...stats,
    enabled: cfg ? semanticSwitchOn(cfg.env) : false,
    configured: cfg ? hasEmbeddingKey(cfg.env) : false,
    model: SEMANTIC_MODEL,
    topK: cfg ? cfg.topK : DEFAULT_TOP_K,
    minScore: cfg ? cfg.minScore : DEFAULT_MIN_SCORE,
    maxEntriesPerOwner: cfg ? cfg.maxEntries : 0,
    path: cfg ? cfg.filePath : null,
    queryCacheSize: queryCache.size,
  };
}

export function resetSemanticStats() {
  Object.assign(stats, emptyStats());
}

// 测试用：清掉进程内索引/query 缓存（不删文件）。
export function resetSemanticCaches() {
  indexCache.clear();
  queryCache.clear();
}

function clampInt(raw, def, min, max) {
  if (raw === undefined || raw === null || raw === '') return def;
  const n = Number(raw);
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, Math.round(n)));
}
function clampFloat(raw, def, min, max) {
  if (raw === undefined || raw === null || raw === '') return def;
  const n = Number(raw);
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, n));
}
function isSafeActor(actor) {
  return typeof actor === 'string' && !!actor.trim() && actor.length <= 200 && !UNSAFE_ACTORS.has(actor);
}
function cleanQuery(query) {
  return String(query ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);
}
function hashText(text) {
  return createHash('sha256').update(String(text), 'utf8').digest('hex');
}
function recencyOf(fact) {
  const at = Date.parse(fact && (fact.updatedAt || fact.createdAt) || '');
  return Number.isFinite(at) ? at : 0;
}
function roundVector(vec) {
  return vec.map((v) => Math.round(v * 1e4) / 1e4); // 1024 维存 JSON 体积减半，对余弦影响可忽略
}
function countEntries(state) {
  let n = 0;
  for (const o of Object.values((state && state.owners) || {})) n += Object.keys((o && o.facts) || {}).length;
  return n;
}

function resolveConfig({ env = process.env, filePath, topK, minScore, maxEntriesPerOwner, maxOwners, maxTotalEntries, timeoutMs, batchSize } = {}) {
  return {
    env,
    // 数据地图扫描口径：路径表达式与 memory.js 的 memoryPath 同形，新存储文件必须登记 DATA_MAP + ownerPurge。
    filePath: filePath || env.TOMORROW_SEMANTIC_EMBEDDINGS_PATH
      || path.join(env.STORE_DATA_DIR || path.join(process.cwd(), 'data'), 'memory-embeddings.json'),
    topK: clampInt(topK ?? env.TOMORROW_SEMANTIC_TOP_K, DEFAULT_TOP_K, 1, 20),
    minScore: clampFloat(minScore ?? env.TOMORROW_SEMANTIC_MIN_SCORE, DEFAULT_MIN_SCORE, 0, 1),
    maxEntries: clampInt(maxEntriesPerOwner ?? env.TOMORROW_SEMANTIC_MAX_ENTRIES, 1000, 1, 5000),
    maxOwners: clampInt(maxOwners, MAX_OWNERS, 1, 500),
    maxTotal: clampInt(maxTotalEntries, MAX_TOTAL_ENTRIES, 1, 50000),
    timeoutMs: clampInt(timeoutMs ?? env.TOMORROW_SEMANTIC_TIMEOUT_MS, EMBED_TIMEOUT_MS, 1, 30000),
    batchSize: clampInt(batchSize, 16, 1, EMBED_BATCH_MAX),
  };
}

// ── 索引文件读写 ────────────────────────────────────────────────────────────────
function emptyState() {
  return { version: 1, model: null, dim: 0, updatedAt: 0, owners: {} };
}

function ownerOf(state, actor, create = false) {
  if (!state.owners || typeof state.owners !== 'object' || Array.isArray(state.owners)) state.owners = {};
  let owner = Object.prototype.hasOwnProperty.call(state.owners, actor) ? state.owners[actor] : null;
  if (!owner || typeof owner !== 'object' || Array.isArray(owner)) {
    if (!create) return null;
    owner = { facts: {}, updatedAt: 0, touchedAt: 0 };
    state.owners[actor] = owner;
  }
  if (!owner.facts || typeof owner.facts !== 'object' || Array.isArray(owner.facts)) owner.facts = {};
  return owner;
}

function normalizeState(parsed) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || parsed.version !== 1) return emptyState();
  const state = {
    version: 1,
    model: typeof parsed.model === 'string' && parsed.model ? parsed.model : null,
    dim: Number.isSafeInteger(parsed.dim) && parsed.dim > 0 ? parsed.dim : 0,
    updatedAt: Number.isFinite(parsed.updatedAt) ? parsed.updatedAt : 0,
    owners: {},
  };
  const owners = parsed.owners && typeof parsed.owners === 'object' && !Array.isArray(parsed.owners) ? parsed.owners : {};
  for (const actor of Object.keys(owners)) {
    if (!isSafeActor(actor)) continue;
    const raw = owners[actor];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const facts = {};
    const source = raw.facts && typeof raw.facts === 'object' && !Array.isArray(raw.facts) ? raw.facts : {};
    for (const id of Object.keys(source)) {
      const e = source[id];
      if (!e || typeof e !== 'object' || typeof e.hash !== 'string' || !Array.isArray(e.vec) || e.vec.length < 2 || e.vec.length > 8192 || !e.vec.every(Number.isFinite)) continue;
      const at = Number.isFinite(e.at) ? e.at : 0;
      facts[id] = { hash: e.hash, vec: e.vec, at, usedAt: Number.isFinite(e.usedAt) ? e.usedAt : at };
    }
    state.owners[actor] = { facts, updatedAt: Number.isFinite(raw.updatedAt) ? raw.updatedAt : 0, touchedAt: Number.isFinite(raw.touchedAt) ? raw.touchedAt : 0 };
  }
  return state;
}

function loadIndex(filePath, { fresh = false } = {}) {
  let st = null;
  try { st = fs.statSync(filePath); } catch { indexCache.delete(filePath); return emptyState(); }
  const cached = indexCache.get(filePath);
  if (!fresh && cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size && cached.ino === st.ino) return cached.state;
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    const state = normalizeState(parsed);
    indexCache.set(filePath, { mtimeMs: st.mtimeMs, size: st.size, ino: st.ino, state });
    return state;
  } catch (error) {
    stats.readFailures++;
    stats.lastError = ('索引文件损坏/不可读：' + String((error && error.message) || error)).slice(0, 200);
    stats.lastErrorAt = Date.now();
    indexCache.delete(filePath);
    return emptyState();
  }
}

function writeCompactAtomic(filePath, state) {
  const dir = path.dirname(filePath);
  const tmp = filePath + '.tmp-' + process.pid + '-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
  let fd = null;
  try {
    fs.mkdirSync(dir, { recursive: true });
    fd = fs.openSync(tmp, 'wx');
    fs.writeFileSync(fd, JSON.stringify(state), 'utf8');
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(tmp, filePath);
    return { ok: true };
  } catch (error) {
    try { if (fd !== null) fs.closeSync(fd); } catch {}
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch {}
    return { ok: false, message: String((error && error.message) || error).slice(0, 200) };
  }
}

// ── 候选事实筛选（与 retrieve.js/searchTool.js 的 active 口径一致：本人、非 denied、fact/goal、未过期、未被取代） ──
function eligibleFact(fact, now) {
  if (!fact || typeof fact !== 'object') return false;
  if (typeof fact.factId !== 'string' || !fact.factId || typeof fact.text !== 'string' || !fact.text.trim()) return false;
  if (fact.certainty === 'denied') return false;
  if (fact.type !== undefined && fact.type !== null && fact.type !== 'fact' && fact.type !== 'goal') return false;
  if (fact.expiresAt != null && !(Number(fact.expiresAt) > now)) return false;
  if (fact.supersededBy) return false;
  return true;
}
function dedupeEligible(facts, now) {
  const out = [];
  const seen = new Set();
  for (const f of Array.isArray(facts) ? facts : []) {
    if (!eligibleFact(f, now) || seen.has(f.factId)) continue;
    seen.add(f.factId);
    out.push(f);
  }
  return out;
}

// 取本人当前生效的全局 + 主题事实（与 memory_search 的候选范围同口径；任务事实不进召回）。
function gatherOwnerFacts({ actor, store = null, now = Date.now() } = {}) {
  try {
    if (!isSafeActor(actor)) return [];
    const s = store || createMemoryStore();
    let all = null;
    try {
      const snap = s.profileSnapshot(actor);
      if (snap && snap.ok === true && snap.state && Array.isArray(snap.state.facts)) all = snap.state.facts;
    } catch { all = null; }
    if (!Array.isArray(all)) {
      try { const g = s.list({ actor, scope: 'global' }); if (g && g.ok === true && Array.isArray(g.items)) all = g.items; } catch { all = null; }
    }
    if (!Array.isArray(all)) return [];
    return dedupeEligible(all.filter((f) => f && (f.scope === 'global' || f.scope === 'theme')), now);
  } catch { return []; }
}

// ── 同步（懒同步/增量） ─────────────────────────────────────────────────────────
// 在文件锁内把本进程算好的向量合并进盘上最新状态，再裁剪；调用方已按「本人当前完整候选集」传入 list。
function applyCommit({ cfg, actor, list, currentIds, vectors, runModel, runDim, now }) {
  const state = loadIndex(cfg.filePath, { fresh: true });
  const model = runModel || state.model || SEMANTIC_MODEL;
  const dim = runDim || state.dim || 0;
  // 换了模型/维度（旧向量不可比）：整库旧向量作废，按本次结果重建（其他 owner 下次用到时自动补嵌）。
  if (state.model && (state.model !== model || (dim && state.dim !== dim))) state.owners = {};
  state.version = 1;
  state.model = model;
  state.dim = dim;
  const owner = ownerOf(state, actor, true);
  const facts = owner.facts;
  let added = 0;
  let updated = 0;
  for (const [id, v] of vectors) {
    const prev = facts[id];
    if (prev && prev.hash === v.hash && Array.isArray(prev.vec) && prev.vec.length === dim) {
      facts[id] = { hash: v.hash, vec: prev.vec, at: prev.at || now, usedAt: now };
    } else if (prev) {
      updated++;
      facts[id] = { hash: v.hash, vec: v.vec, at: now, usedAt: now };
    } else {
      added++;
      facts[id] = { hash: v.hash, vec: v.vec, at: now, usedAt: now };
    }
  }
  let pruned = 0;
  // 不在本次完整候选集里的旧条目清掉（已删/已取代/已过期/范围变化）。检索侧另有 active 交集 + hash 双保险。
  for (const id of Object.keys(facts)) if (!currentIds.has(id)) { delete facts[id]; pruned++; }
  // 当前候选全部 touch：LRU 保留「最近还在用」的记忆。
  for (const id of currentIds) if (facts[id]) facts[id].usedAt = now;
  let trimmed = 0;
  // 每 owner 上限：按 usedAt 新→旧保留。
  const ids = Object.keys(facts);
  if (ids.length > cfg.maxEntries) {
    const keep = new Set(ids.slice().sort((a, b) => ((facts[b].usedAt || 0) - (facts[a].usedAt || 0)) || (a < b ? -1 : a > b ? 1 : 0)).slice(0, cfg.maxEntries));
    for (const id of ids) if (!keep.has(id)) { delete facts[id]; trimmed++; }
  }
  owner.updatedAt = now;
  owner.touchedAt = now;
  if (!Object.keys(facts).length) delete state.owners[actor];
  // owner 数上限：淘汰最久没更新的其他 owner。
  const actors = Object.keys(state.owners);
  if (actors.length > cfg.maxOwners) {
    const drop = actors.filter((a) => a !== actor)
      .sort((a, b) => ((state.owners[a].updatedAt || 0) - (state.owners[b].updatedAt || 0)) || (a < b ? -1 : a > b ? 1 : 0))
      .slice(0, actors.length - cfg.maxOwners);
    for (const a of drop) { trimmed += Object.keys(state.owners[a].facts || {}).length; delete state.owners[a]; }
  }
  // 全库条数上限：按 usedAt 全局淘汰最旧（先淘汰别的 owner 的旧条目；当前 owner 有自己的上限兜底）。
  const all = [];
  for (const a of Object.keys(state.owners)) for (const id of Object.keys(state.owners[a].facts)) all.push([a, id, state.owners[a].facts[id].usedAt || 0]);
  if (all.length > cfg.maxTotal) {
    all.sort((x, y) => (x[2] - y[2]) || (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0) || (x[1] < y[1] ? -1 : x[1] > y[1] ? 1 : 0));
    for (const [a, id] of all.slice(0, all.length - cfg.maxTotal)) {
      delete state.owners[a].facts[id];
      trimmed++;
      if (!Object.keys(state.owners[a].facts).length) delete state.owners[a];
    }
  }
  state.updatedAt = now;
  const written = writeCompactAtomic(cfg.filePath, state);
  if (!written.ok) return { ok: false, message: written.message };
  try {
    const st = fs.statSync(cfg.filePath);
    indexCache.set(cfg.filePath, { mtimeMs: st.mtimeMs, size: st.size, ino: st.ino, state });
  } catch { indexCache.delete(cfg.filePath); }
  stats.added += added;
  stats.updated += updated;
  stats.pruned += pruned;
  stats.trimmed += trimmed;
  stats.indexedFacts = countEntries(state);
  stats.indexedOwners = Object.keys(state.owners).length;
  stats.lastSyncAt = now;
  return { ok: true, added, updated, pruned, trimmed, total: Object.keys(facts).length };
}

// syncSemanticIndex({ actor, facts, embed?, now?, env?, filePath?, maxEntriesPerOwner?, ... })
// → { ok:true, added, updated, pruned, trimmed, total, skipped? } | { ok:false, code, added?, ... }
// 只对缺失/文本 hash 变化的候选调 embedding；无候选时不调用；失败时已成功批次仍落盘（partial）。
export async function syncSemanticIndex({ actor, facts = [], embed = null, now = Date.now(), env = process.env, ...opts } = {}) {
  try {
    const cfg = resolveConfig({ env, ...opts });
    if (!semanticSwitchOn(cfg.env)) return { ok: false, code: 'disabled', added: 0, updated: 0, pruned: 0, trimmed: 0 };
    if (!embed && !hasEmbeddingKey(cfg.env)) { stats.notConfigured++; return { ok: false, code: 'embed.not_configured', added: 0, updated: 0, pruned: 0, trimmed: 0 }; }
    if (!isSafeActor(actor)) return { ok: false, code: 'invalid_actor', added: 0, updated: 0, pruned: 0, trimmed: 0 };
    if (!embed && now < stats.cooldownUntil) { stats.cooldownSkips++; return { ok: false, code: 'cooldown', added: 0, updated: 0, pruned: 0, trimmed: 0 }; }
    const all = dedupeEligible(facts, now);
    // 每 owner 上限：候选超过上限时只给「最近更新的事实」嵌（旧的留给 LRU/裁剪；避免为超限旧事实白花 embedding）。
    const list = all.length > cfg.maxEntries
      ? all.map((f, i) => ({ f, i, r: recencyOf(f) })).sort((a, b) => (b.r - a.r) || (a.i - b.i)).slice(0, cfg.maxEntries).map((x) => x.f)
      : all;
    const state0 = loadIndex(cfg.filePath);
    const owner0 = ownerOf(state0, actor, false);
    const facts0 = owner0 ? owner0.facts : {};
    const modelOk = state0.model === SEMANTIC_MODEL && state0.dim > 0;
    const missing = list.filter((f) => {
      const e = facts0[f.factId];
      return !(modelOk && e && e.hash === hashText(f.text) && Array.isArray(e.vec) && e.vec.length === state0.dim);
    });
    const currentIds = new Set(list.map((f) => f.factId));
    const staleCount = Object.keys(facts0).filter((id) => !currentIds.has(id)).length;
    if (!list.length && !staleCount && !owner0) return { ok: true, added: 0, updated: 0, pruned: 0, trimmed: 0, total: 0, skipped: true };
    if (!missing.length && !staleCount && owner0 && now - (owner0.touchedAt || 0) < TOUCH_INTERVAL_MS) {
      return { ok: true, added: 0, updated: 0, pruned: 0, trimmed: 0, total: Object.keys(facts0).length, skipped: true };
    }
    stats.syncs++;
    const vectors = new Map();
    let runModel = SEMANTIC_MODEL;
    let runDim = 0;
    let failed = null;
    for (let i = 0; i < missing.length; i += cfg.batchSize) {
      const batch = missing.slice(i, i + cfg.batchSize);
      const r = await embedTexts(batch.map((f) => f.text), { embed, timeoutMs: cfg.timeoutMs, env: cfg.env });
      stats.batches++;
      if (!r.ok) { failed = r; break; }
      if (!runDim) { runDim = r.dim; runModel = r.model || SEMANTIC_MODEL; }
      else if (r.dim !== runDim || (r.model || SEMANTIC_MODEL) !== runModel) {
        failed = { ok: false, code: 'embed.invalid_response', message: 'embedding 维度/模型在批次间不一致' };
        break;
      }
      for (let j = 0; j < batch.length; j++) vectors.set(batch[j].factId, { hash: hashText(batch[j].text), vec: roundVector(r.vectors[j]) });
      stats.embeddings += batch.length;
    }
    let commit = { added: 0, updated: 0, pruned: 0, trimmed: 0, total: Object.keys(facts0).length };
    const needCommit = vectors.size > 0 || staleCount > 0 || (!!owner0 && now - (owner0.touchedAt || 0) >= TOUCH_INTERVAL_MS);
    if (needCommit) {
      let locked;
      try {
        locked = withFileLock(cfg.filePath, () => applyCommit({ cfg, actor, list, currentIds, vectors, runModel, runDim, now }), { waitMs: 2500 });
      } catch (error) {
        stats.writeFailures++;
        stats.lastError = ('索引写入失败：' + String((error && error.message) || error)).slice(0, 200);
        stats.lastErrorAt = now;
        if (failed && !embed) stats.cooldownUntil = now + FAILURE_COOLDOWN_MS;
        return { ok: false, code: failed ? failed.code : 'storage_error', added: 0, updated: 0, pruned: 0, trimmed: 0, message: stats.lastError };
      }
      if (!locked.ok) {
        stats.writeFailures++;
        stats.lastError = ('索引写入失败：' + locked.message).slice(0, 200);
        stats.lastErrorAt = now;
        if (failed && !embed) stats.cooldownUntil = now + FAILURE_COOLDOWN_MS;
        return { ok: false, code: failed ? failed.code : 'storage_error', added: 0, updated: 0, pruned: 0, trimmed: 0, message: stats.lastError };
      }
      commit = { added: locked.added, updated: locked.updated, pruned: locked.pruned, trimmed: locked.trimmed, total: locked.total };
    }
    if (failed) {
      stats.failures++;
      if (failed.code === 'embed.timeout') stats.timeouts++;
      stats.lastError = String((failed.code || 'embed.upstream_error') + (failed.message ? ': ' + failed.message : '')).slice(0, 200);
      stats.lastErrorAt = now;
      if (!embed) stats.cooldownUntil = now + FAILURE_COOLDOWN_MS;
      return { ok: false, code: failed.code || 'embed.upstream_error', ...commit, partial: vectors.size > 0, message: failed.message };
    }
    return { ok: true, ...commit, skipped: false };
  } catch (error) {
    stats.failures++;
    stats.lastError = String((error && error.message) || error).slice(0, 200);
    stats.lastErrorAt = Date.now();
    return { ok: false, code: (error && error.code) || 'semantic.error', added: 0, updated: 0, pruned: 0, trimmed: 0 };
  }
}

// ── 打分（只内部用；对外不返回分数） ─────────────────────────────────────────────
function cosine(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length || a.length < 2) return -1;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (!Number.isFinite(x) || !Number.isFinite(y)) return -1;
    dot += x * y;
    na += x * x;
    nb += y * y;
  }
  if (na <= 0 || nb <= 0) return -1;
  return dot / Math.sqrt(na * nb);
}

function rankFacts({ state, actor, candidates, queryVec, cfg }) {
  if (!state || state.model !== SEMANTIC_MODEL || !Array.isArray(queryVec) || !queryVec.length || queryVec.length !== state.dim) return [];
  const owner = ownerOf(state, actor, false);
  if (!owner) return [];
  const scored = [];
  for (let i = 0; i < candidates.length; i++) {
    const f = candidates[i];
    const e = owner.facts[f.factId];
    // 文本变了的旧向量不能用（hash 不符 → 等下次同步重嵌入）；别人/已删的条目不在候选里，天然不参与。
    if (!e || e.hash !== hashText(f.text) || !Array.isArray(e.vec) || e.vec.length !== queryVec.length) continue;
    const similarity = cosine(queryVec, e.vec);
    if (Number.isFinite(similarity) && similarity >= cfg.minScore) scored.push({ fact: f, similarity, index: i });
  }
  scored.sort((a, b) => (b.similarity - a.similarity) || (a.index - b.index));
  return scored.slice(0, cfg.topK);
}

function cacheKey(filePath, actor, q) {
  return filePath + '\u0000' + actor + '\u0000' + q;
}
function cacheQuery(filePath, actor, q, qr, now) {
  const key = cacheKey(filePath, actor, q);
  if (queryCache.has(key)) queryCache.delete(key);
  queryCache.set(key, { vec: qr.vectors[0], at: now, dim: qr.dim });
  while (queryCache.size > QUERY_CACHE_MAX) queryCache.delete(queryCache.keys().next().value);
}

function noteQueryResult(ranked, now) {
  stats.queries++;
  stats.lastQueryAt = now;
  if (ranked.length) {
    stats.hits += ranked.length;
    stats.lastTopSimilarity = Math.round(ranked[0].similarity * 10000) / 10000;
  } else stats.misses++;
}

function noteFailure(code, message, now, realClient) {
  stats.failures++;
  if (code === 'embed.timeout') stats.timeouts++;
  stats.lastError = String((code || 'embed.upstream_error') + (message ? ': ' + message : '')).slice(0, 200);
  stats.lastErrorAt = now;
  if (realClient) stats.cooldownUntil = now + FAILURE_COOLDOWN_MS;
}

// ── 语义召回（async，memory_search 用：同步索引 + 嵌入问句 + 打分一步到位） ─────────
// semanticRecall({ actor, query, facts, embed?, now?, env?, ...cfg }) → { ok, items: fact[], count, candidates? }
export async function semanticRecall({ actor, query, facts = [], embed = null, now = Date.now(), env = process.env, ...opts } = {}) {
  const t0 = Date.now();
  try {
    const cfg = resolveConfig({ env, ...opts });
    if (!semanticSwitchOn(cfg.env)) return { ok: false, code: 'disabled', items: [], count: 0 };
    if (!embed && !hasEmbeddingKey(cfg.env)) { stats.notConfigured++; return { ok: false, code: 'embed.not_configured', items: [], count: 0 }; }
    if (!embed && now < stats.cooldownUntil) { stats.cooldownSkips++; return { ok: false, code: 'cooldown', items: [], count: 0 }; }
    if (!isSafeActor(actor)) return { ok: false, code: 'invalid_actor', items: [], count: 0 };
    const q = cleanQuery(query);
    if (!q) return { ok: false, code: 'invalid_query', items: [], count: 0 };
    const candidates = dedupeEligible(facts, now);
    if (!candidates.length) return { ok: true, items: [], count: 0, candidates: 0 };
    const sync = await syncSemanticIndex({ actor, facts: candidates, embed, now, env, ...opts });
    if (!sync.ok) return { ok: false, code: sync.code || 'sync_failed', items: [], count: 0, candidates: candidates.length };
    const qr = await embedTexts([q], { embed, timeoutMs: cfg.timeoutMs, env: cfg.env });
    if (!qr.ok) { noteFailure(qr.code, qr.message, now, !embed); return { ok: false, code: qr.code || 'embed.upstream_error', items: [], count: 0, candidates: candidates.length }; }
    cacheQuery(cfg.filePath, actor, q, qr, now);
    const state = loadIndex(cfg.filePath);
    const ranked = rankFacts({ state, actor, candidates, queryVec: qr.vectors[0], cfg });
    noteQueryResult(ranked, now);
    stats.lastQueryCandidates = candidates.length;
    stats.lastLatencyMs = Date.now() - t0;
    return { ok: true, items: ranked.map((x) => x.fact), count: ranked.length, candidates: candidates.length };
  } catch (error) {
    noteFailure('semantic.error', String((error && error.message) || error), Date.now(), false);
    return { ok: false, code: 'semantic.error', items: [], count: 0 };
  }
}

// ── 聊天召回预取（async，application/chat.js 在 prepareOwnerReply 之前 await） ──────
// 做两件事：① 对本人当前生效的全局+主题事实懒同步（缺失/改文本才调 embedding）② 把问句向量放进进程内 query 缓存。
// 之后 chat/context.js 里同步的 cachedSemanticRecall 直接读缓存打分（retrieveMemory 仍是同步纯函数）。
// prefetchSemanticRecall({ actor, query, facts?, store?, embed?, now?, env?, ...cfg }) → { ok, code?, ... }
export async function prefetchSemanticRecall({ actor, query, facts = null, store = null, embed = null, now = Date.now(), env = process.env, ...opts } = {}) {
  const t0 = Date.now();
  try {
    const cfg = resolveConfig({ env, ...opts });
    if (!semanticSwitchOn(cfg.env)) return { ok: false, code: 'disabled' };
    if (!embed && !hasEmbeddingKey(cfg.env)) { stats.notConfigured++; return { ok: false, code: 'embed.not_configured' }; }
    if (!embed && now < stats.cooldownUntil) { stats.cooldownSkips++; return { ok: false, code: 'cooldown' }; }
    if (!isSafeActor(actor)) return { ok: false, code: 'invalid_actor' };
    const q = cleanQuery(query);
    if (!q) return { ok: false, code: 'invalid_query' };
    stats.prefetches++;
    const candidates = Array.isArray(facts) ? dedupeEligible(facts, now) : gatherOwnerFacts({ actor, store, now });
    if (!candidates.length) return { ok: true, candidates: 0, synced: 0 };
    const sync = await syncSemanticIndex({ actor, facts: candidates, embed, now, env, ...opts });
    if (!sync.ok) { stats.prefetchFailures++; return { ok: false, code: sync.code || 'sync_failed', candidates: candidates.length }; }
    const qr = await embedTexts([q], { embed, timeoutMs: cfg.timeoutMs, env: cfg.env });
    if (!qr.ok) { stats.prefetchFailures++; noteFailure(qr.code, qr.message, now, !embed); return { ok: false, code: qr.code || 'embed.upstream_error', candidates: candidates.length }; }
    cacheQuery(cfg.filePath, actor, q, qr, now);
    stats.lastLatencyMs = Date.now() - t0;
    return { ok: true, candidates: candidates.length, synced: candidates.length, added: sync.added || 0, updated: sync.updated || 0 };
  } catch (error) {
    stats.prefetchFailures++;
    noteFailure('semantic.error', String((error && error.message) || error), Date.now(), false);
    return { ok: false, code: 'semantic.error' };
  }
}

// ── 聊天召回同步读（chat/context.js 的 loadOwnerMemories 调用；不 await、不联网、不抛） ──
// 只读预取好的 query 向量 + 盘上/缓存索引，对传入的 facts（已按本轮 active 事实取好）打分；缺缓存 → 返回 []（本轮纯 FTS）。
// 传 store 时，缓存未命中会在后台补热（下一轮生效）；本轮仍纯 FTS，不增加首轮延迟。
// cachedSemanticRecall({ actor, query, facts, store?, now?, env?, filePath?, ...cfg }) → fact[]（按余弦降序，≤topK）
export function cachedSemanticRecall({ actor, query, facts = [], store = null, now = Date.now(), env = process.env, ...opts } = {}) {
  try {
    const cfg = resolveConfig({ env, ...opts });
    if (!semanticSwitchOn(cfg.env) || !isSafeActor(actor)) return [];
    const q = cleanQuery(query);
    if (!q || !Array.isArray(facts) || !facts.length) return [];
    const key = cacheKey(cfg.filePath, actor, q);
    let hit = queryCache.get(key) || null;
    if (hit && !(now >= hit.at && now - hit.at <= QUERY_TTL_MS)) { queryCache.delete(key); hit = null; }
    if (!hit) {
      stats.cacheMisses++;
      if (store && hasEmbeddingKey(cfg.env)) {
        // 后台补热：不阻塞本轮、失败静默（下一轮 cached 才有值；本轮保持纯 FTS）。
        try { Promise.resolve(prefetchSemanticRecall({ actor, query: q, store, now, env: cfg.env, ...opts })).catch(() => {}); } catch { /* ignore */ }
      }
      return [];
    }
    const candidates = dedupeEligible(facts, now);
    if (!candidates.length) return [];
    const state = loadIndex(cfg.filePath);
    const ranked = rankFacts({ state, actor, candidates, queryVec: hit.vec, cfg });
    noteQueryResult(ranked, now);
    stats.lastQueryCandidates = candidates.length;
    return ranked.map((x) => x.fact);
  } catch (error) {
    noteFailure('semantic.error', String((error && error.message) || error), Date.now(), false);
    return [];
  }
}
