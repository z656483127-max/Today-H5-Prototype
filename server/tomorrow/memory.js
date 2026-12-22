// B1a 记住域：#46 遗忘衰减 + #47 记忆三档删除（type/lastRefreshedAt/decay 字段扩展）。
// 语义（规则版）：type='fact'|'taboo'（默认 fact）；lastRefreshedAt=最近刷新时间戳（ms）；decay=弱记忆衰减系数（null=不衰减，taboo 永不衰减）。
// 既有 CAS 语义不变：save 仍按 (factId, version) 乐观锁；remove 仍按 (id, version)；仅新增 removeForce（显式真删，无版本）。
// P0 检索升级：新增 search()（FTS5 全文检索 + IDF 排序，见下方 P0 注释段）；list/get 等既有读路径与返回形状不变。
import { reconcileSlots } from './memory/slots.js';
import { validRetentionFields, retentionFieldsOnSave } from '../store/factRetention.js';
// 2026-12-14 语义检索补偿 T1.3：写入侧结构化（key/tags/importance，规则推导，只增字段、不改正文/版本/时间）。
import { deriveFactStructure, normalizeFactStructureFields } from './memory/conceptLexicon.js';
import path from 'node:path';
import {createHash, randomUUID} from 'node:crypto';
import {withAsyncFileLock} from './fileLock.js';
// E0 第 2 批（2026-12-11）：整份 state 的读 / 锁内写抽到后端（json / dual / sqlite）；18 处 transaction 与 flushHeat 自动跟随。
import {createMemoryBackend, memoryPath, memoryStoreMode} from './memory/backend.js';
import { computeFourHashes } from './fourHashes.js';
import { HEAT_DEFAULTS, heatOf, heatFactor, recordSearchHits, pendingHeatOf, clearPendingHeat, shouldFlushHeat } from './memory/heat.js';
import { RRF_K, RRF_WEIGHTS, rrfFuse, rankByRelation } from './memory/fusion.js';
import { synthesizeConfidence, shouldArchive, archiveRowOf } from './memory/confidence.js';
import { createRelationStore } from './relationGraph.js';
import { goalFactType, inferLabels } from './memory/goal.js';
import { checkMemoryWrite, checkLabelWrite, MEMORY_PROVENANCES } from './memory/writePermission.js';
import { normalizeMemoryTheme, isMemoryTheme } from '../../lib/memory-themes.js';
// P0-B 事实分型（A2）：新写入的普通事实落 factKind（user_fact/preference/commitment/event/system_outcome/meta_test）。
import { classifyFactKindDetailed } from './memory/factKind.js';

// 记忆事实类（2026-12-11）：fact / goal 走同一套读路径（可见性、注入、画像、检索、整理）；
// goal 是「反复回来的目标」这一类，不是禁忌。历史数据没有 goal，行为不变。
export function isFactType(type) {
  return type === undefined || type === null || type === 'fact' || type === 'goal';
}
export function isGoalFact(fact) {
  return !!fact && (fact.type === 'goal' || fact.goal === true) && fact.type !== 'taboo';
}
const validActor = actor => typeof actor === 'string' && !!actor.trim();
const fail=(code,message)=>({ok:false,object:'error',code,message});
const validId = value => typeof value === 'string' && !!value.trim();
const versionSnapshot = (fact, op, minimumTime = -Infinity) => {
  const timestamp = fact.updatedAt || (fact.version === 1 ? fact.createdAt : null);
  const at = typeof timestamp === 'string' ? Date.parse(timestamp) : NaN;
  if (!Number.isFinite(at)) return null;
  return { version: fact.version, text: fact.text, changedAt: new Date(Math.max(at, minimumTime)).toISOString(), op,
    ...(fact.title !== undefined ? { title: fact.title } : {}) };
};
function validateHistories(state, factsById) {
  if (state.histories === undefined) return;
  if (!Array.isArray(state.histories)) throw Error('invalid memory history');
  const keys = new Set();
  for (const row of state.histories) {
    const key = JSON.stringify([row?.actor, row?.factId]);
    if (!validActor(row?.actor) || !validId(row?.factId) || keys.has(key) || typeof row.complete !== 'boolean' || !Array.isArray(row.versions) || !row.versions.length) throw Error('invalid memory history');
    keys.add(key);
    let lastVersion = 0, lastTime = -Infinity;
    for (const entry of row.versions) {
      const at = Date.parse(entry?.changedAt);
      if (!Number.isSafeInteger(entry?.version) || entry.version < 1 || (lastVersion && entry.version !== lastVersion + 1) ||
        typeof entry.text !== 'string' || !validId(entry.op) || typeof entry.changedAt !== 'string' || !Number.isFinite(at) || at < lastTime) throw Error('invalid memory history version');
      lastVersion = entry.version; lastTime = at;
    }
    if (row.complete && row.versions[0].version !== 1) throw Error('incomplete memory history');
    if (factsById) {
      const fact = factsById.get(row.factId), tail = row.versions.at(-1);
      if (!fact || fact.actor !== row.actor || tail.version !== fact.version || tail.text !== fact.text || tail.title !== fact.title) throw Error('memory history does not match current fact');
    }
  }
}
export const validateMemoryHistories = validateHistories;
function historyRow(state, fact) {
  const existing = state.histories?.find(row => row.actor === fact.actor && row.factId === fact.factId);
  if (existing) return existing;
  // Before this feature shipped, only the current fact was saved. Never invent old texts.
  const snapshot = versionSnapshot(fact, fact.version === 1 ? 'create' : 'snapshot');
  return { actor: fact.actor, factId: fact.factId, complete: fact.version === 1 && !!snapshot, versions: snapshot ? [snapshot] : [] };
}

// Day-state uses the time of the current statement. Older stores recorded only version times.
export function memoryEvidenceAt(state, fact) {
  if (fact.evidenceAt !== undefined) {
    const at = typeof fact.evidenceAt === 'string' ? Date.parse(fact.evidenceAt) : NaN;
    return Number.isFinite(at) ? new Date(at).toISOString() : null;
  }
  const {versions} = historyRow(state, fact);
  for (let i = versions.length - 1; i >= 0; i--) {
    const entry = versions[i];
    if (entry.op === 'nightly_compress') return null;
    if (entry.op === 'nightly_refresh' || entry.op === 'rename') continue;
    if (entry.op === 'update' && i && versions[i - 1].text === entry.text) continue;
    return new Date(entry.changedAt).toISOString();
  }
  return null;
}

// A5 四哈希：版本快照写盘时统一生成（单一来源），并挂到当前事实对象，使 get()/getMemoryHistory() 读回可见。
// 读路径不做哈希校验（篡改识别归 fourHashes.verifyHashChain），旧数据无 hashes 仍可读取。
function versionHashes(fact, previousFact, snapshot) {
  const result = computeFourHashes({
    content: fact.text,
    parentContent: previousFact ? previousFact.text : null,
    version: fact.version,
    actor: fact.actor,
    at: Date.parse(snapshot.changedAt),
  });
  return result.ok ? result.hashes : null;
}

// Pure state mutation, called only inside the caller's memory.json.lock transaction.
// The nightly runner uses the same helper and commits facts + histories in one rename.
export function appendMemoryVersion(state, fact, op, previousFact = null) {
  if (!validActor(fact?.actor) || !validId(fact?.factId) || !Number.isSafeInteger(fact?.version) || fact.version < 1 || typeof fact.text !== 'string') throw Error('invalid memory version');
  validateHistories(state);
  const row = previousFact ? historyRow(state, previousFact) : { actor: fact.actor, factId: fact.factId, complete: fact.version === 1, versions: [] };
  const tail = row.versions.at(-1);
  if (previousFact && tail && (tail.version !== previousFact.version || tail.text !== previousFact.text || tail.title !== previousFact.title)) throw Error('memory history does not match current fact');
  if (tail && fact.version !== tail.version + 1) throw Error('memory history version conflict');
  const snapshot = versionSnapshot(fact, op, tail ? Date.parse(tail.changedAt) : -Infinity);
  if (!snapshot) throw Error('invalid memory history timestamp');
  const hashes = versionHashes(fact, previousFact, snapshot);
  if (hashes) {
    snapshot.hashes = hashes;
    fact.hashes = hashes;
  }
  const next = { ...row, versions: [...row.versions, snapshot] };
  state.histories = [...(state.histories || []).filter(item => !(item.actor === fact.actor && item.factId === fact.factId)), next];
}

function eraseMemoryHistory(state, fact) {
  if (state.histories) state.histories = state.histories.filter(row => !(row.actor === fact.actor && row.factId === fact.factId));
  // Explicit deletion also destroys local rollback copies containing this fact.
  // The nightly side journal contains only ids/tokens, never memory contents.
  if (state.nightlyRuns) state.nightlyRuns = state.nightlyRuns.map(record => {
    const containsFact = record.actor === fact.actor && ['before','after','beforeHistories','afterHistories'].some(
      key => Array.isArray(record[key]) && record[key].some(row => row.factId === fact.factId));
    if (!containsFact) return record;
    // Preserve the committed key so retrying an old run cannot edit newly-created facts.
    const {id, window, startedAt, finishedAt, rollbackToken} = record.run;
    const inferenceId = record.inferenceId || record.after.find(isNightlyInference)?.factId;
    return {actor:record.actor, key:record.key, status:'invalidated', ...(inferenceId ? { inferenceId } : {}),
      // 只留条数（不含任何记忆内容），夜间整理摘要仍能对用户交代"昨晚做了什么"（cc 2026-12-07）
      run:{id, window, startedAt, finishedAt, rollbackToken, built:[], ...(record.run.build ? { build: {
        taskType: record.run.build.taskType, factsSeen: record.run.build.factsSeen, expired: record.run.build.expired,
        compressed: record.run.build.compressed, inferred: record.run.build.inferred,
        skipped: Array.isArray(record.run.build.skipped) ? record.run.build.skipped.map(() => ({})) : [] } } : {})},
      before:[], after:[], beforeHistories:[], afterHistories:[]};
  });
}
function sameBinding(fact, input) {
  return fact.scope === input.scope &&
    (input.scope !== 'task' || fact.taskId === input.taskId) &&
    (input.scope !== 'theme' || fact.theme === input.theme);
}

// A denial is retained for correction. Equal text in another scope or about
// another person has a different meaning and stays eligible.
export function withoutDeniedMemories(facts) {
  const key = f => JSON.stringify([f.actor, f.scope, f.theme ?? null, f.taskId ?? null, f.subject || 'self', f.type || 'fact', f.text]);
  const denied = new Set(facts.filter(f => f.certainty === 'denied').map(key));
  return facts.filter(f => !denied.has(key(f)));
}
export function currentAffirmedFacts(facts) {
  return withoutDeniedMemories(facts.filter(f => isFactType(f.type)));
}
function isNightlyInference(fact) {
  return fact?.provenance === 'nightly_inference';
}
const activeAt = (fact, at) => fact.expiresAt == null || fact.expiresAt > at;

export function currentNightlySources(state, actor, at) {
  return currentAffirmedFacts(state.facts.filter(fact =>
    fact.actor === actor && fact.scope === 'global' && (fact.subject || 'self') === 'self' && activeAt(fact, at)))
    .filter(fact => ['stated', 'confirmed'].includes(fact.certainty || 'stated') && !isNightlyInference(fact));
}

export function nightlySourceFingerprint(state, fact) {
  return createHash('sha256').update(JSON.stringify([fact.text, memoryEvidenceAt(state, fact)])).digest('hex');
}

function hasNightlySources(state, fact, sources) {
  const { sourceIds, fingerprints } = fact.inferenceBasis || {};
  // Older derived rows have no snapshot to verify. Their source records stay intact.
  return Array.isArray(sourceIds) && sourceIds.length === 2 && sourceIds[0] !== sourceIds[1] &&
    Array.isArray(fingerprints) && fingerprints.length === 2 && sourceIds.every((id, index) => {
      const source = sources.get(id);
      return source && nightlySourceFingerprint(state, source) === fingerprints[index];
    });
}

function nightlySourceIndex(state, actor, at) {
  return new Map(currentNightlySources(state, actor, at).map(fact => [fact.factId, fact]));
}

function retireUnsupportedInferences(state, actor, at) {
  const derived = state.facts.filter(fact => fact.actor === actor && isNightlyInference(fact) && activeAt(fact, at));
  if (!derived.length) return;
  const sources = nightlySourceIndex(state, actor, at);
  const retired = new Set(derived.filter(fact => !hasNightlySources(state, fact, sources)));
  if (!retired.size) return;
  state.facts = state.facts.filter(fact => !retired.has(fact));
  for (const fact of retired) eraseMemoryHistory(state, fact);
}

const derivedConflict = () => fail('conflict', '系统推断可撤下。请另存本人确认的事实，或更正原始依据。');

function validProfileBody(p){
 return !!p&&p.schemaVersion==='store-profile/1'&&p.generatedFrom&&Array.isArray(p.generatedFrom.sourceIds)&&p.generatedFrom.sourceIds.every(validId)&&Array.isArray(p.generatedFrom.fingerprints)&&p.generatedFrom.fingerprints.length===p.generatedFrom.sourceIds.length&&p.generatedFrom.fingerprints.every(h=>typeof h==='string'&&/^[a-f0-9]{64}$/.test(h))&&(p.expiresAt==null||Number.isFinite(p.expiresAt))&&(p.kind==='userFacts'?Array.isArray(p.facts)&&p.facts.every(f=>f&&typeof f==='object'&&Array.isArray(f.basis)&&f.basis.every(validId))&&Array.isArray(p.tabooRefs)&&p.tabooRefs.every(validId):(p.kind==='memorySummary'||p.kind==='diary')&&typeof p.text==='string'); // diary：每日记录（cc 12-09，memory/diaryService.js）
}
// ══ P0 记忆检索升级：FTS5 全文检索（engram 机制）+ IDF 加权（nanoMuse CJK bigram）════════════════════
// search({actor,scope,theme,taskId,type,q,limit}) 在 list 同一可见集内检索；list 等既有读路径形状不变。
//   ① 索引：SQLite FTS5 侧车（<memory.json>.fts.sqlite，node:sqlite 内置模块，零外部依赖），
//      token 流 = 中文连续段逐字 bigram + 字母数字词（大小写折叠）；FTS5 只做候选召回与 df 统计，不决定排序。
//   ② 排序（nanoMuse IDF）：score = Σ log(N/df)（N=可见语料条数，df=可见语料中含该 token 的条数）
//      + 整句命中加分 log(N)+1；「匹配优先、最近兜底」——命中者按分降序在前，
//      未命中按 updatedAt 近者补后，limit 截断（缺省全量，保底最新一条语义）。
//   ③ fallback：node:sqlite 不可用 / 无 FTS5 模块 / MEMORY_FTS=0 / fts:false / 索引异常
//      → 线性扫同款 IDF 排序（结果与 FTS5 一致，仅返回 engine:'scan' 标记）。
//   ④ 同步：索引是 memory.json 的派生缓存，search 时按 facts 内容 digest 惰性重建（DELETE+INSERT，
//      覆盖含 nightly 直写的全部写入口）；list/get 读路径永不建索引；memory.json 仍是唯一权威。
//   ⑤ 红线：score 仅用于内部排序，不进入任何返回对象。
const sqliteDatabaseSync = (() => {
  try { return process.getBuiltinModule?.('node:sqlite')?.DatabaseSync ?? null; } catch { return null; }
})();

const isHan = ch => /\p{Script=Han}/u.test(ch);

// nanoMuse tokenize：中文连续段逐字 bigram（单字段自成 token）+ 字母数字词（大小写折叠）。
// 与索引端共用同一函数，保证 FTS5 召回集必然覆盖全部命中者。
// 删除指纹（cc 2026-12-07，S2-② 情景记忆的配套）：记忆删掉后，别的对话里那句原话不能再被情景检索捞回来。
// 删除会抹掉事实与历史；这里只留不可读的指纹（二字片段的截断哈希），不留原文。
export function erasureFingerprint(text) {
  return [...new Set(tokenizeCjkBigrams(text).filter((w) => w.length >= 2))]
    .map((w) => createHash('sha256').update('ep-erase|' + w).digest('hex').slice(0, 16));
}

export function tokenizeCjkBigrams(text) {
  const chars = Array.from(String(text ?? '').toLowerCase());
  const out = [];
  let i = 0;
  while (i < chars.length) {
    const ch = chars[i];
    if (isHan(ch)) {
      const run = [];
      while (i < chars.length && isHan(chars[i])) run.push(chars[i++]);
      for (let j = 0; j + 1 < run.length; j++) out.push(run[j] + run[j + 1]);
      if (run.length === 1) out.push(run[0]);
    } else if (/[0-9a-z]/.test(ch)) {
      let run = '';
      while (i < chars.length && /[0-9a-z]/.test(chars[i])) run += chars[i++];
      out.push(run);
    } else i += 1;
  }
  return out;
}

const uniqueTokens = tokens => [...new Set(tokens)];
const factTokens = fact => uniqueTokens(tokenizeCjkBigrams(String(fact?.text ?? '') + '\n' + String(fact?.title ?? '')));

// 内容指纹：任何事实的增删/文本或版本变化都会改变 digest；按 factId 排序使纯顺序变化不触发重建。
function memoryFactsDigest(state) {
  const rows = state.facts
    .map(f => [f.factId, f.version, f.text, f.title ?? null])
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return createHash('sha256').update(JSON.stringify(rows)).digest('hex');
}

const memoryRecencyAt = fact => {
  const at = Date.parse(fact?.updatedAt || fact?.createdAt);
  return Number.isFinite(at) ? at : 0;
};

const byRecency = (a, b) => memoryRecencyAt(b) - memoryRecencyAt(a) || (a.factId < b.factId ? -1 : 1);

// 线性扫引擎的语料统计（fallback 口径）：df 由可见集逐条 tokenize 得出，候选=全集。
function scanCorpus(items, qTokens) {
  const df = new Map();
  for (const item of items) for (const t of factTokens(item)) df.set(t, (df.get(t) || 0) + 1);
  return { df, candidates: null };
}

// FTS5 引擎的语料统计：df 与候选都来自倒排索引（与索引同源的 token 流，限于可见集）。
// 整句命中者可能不共享任何 bigram token（如单字查询「我」命中「我住在北京」），
// 做一遍轻量子串检查补进候选，保证两引擎命中集完全一致。
function ftsCorpus(db, items, query, qTokens) {
  const visible = new Set(items.map(f => f.factId));
  const trimmed = String(query).trim().toLowerCase();
  const quote = t => '"' + t.replace(/"/g, '""') + '"';
  const df = new Map();
  for (const t of qTokens) {
    let count = 0;
    for (const row of db.prepare('SELECT fact_id FROM memory_fts WHERE memory_fts MATCH ?').all(quote(t))) {
      if (visible.has(row.fact_id)) count += 1;
    }
    if (count > 0) df.set(t, count);
  }
  const candidates = new Set();
  for (const row of db.prepare('SELECT fact_id FROM memory_fts WHERE memory_fts MATCH ?')
    .all(qTokens.map(quote).join(' OR '))) {
    if (visible.has(row.fact_id)) candidates.add(row.fact_id);
  }
  for (const item of items) {
    if (trimmed && (String(item.text).toLowerCase().includes(trimmed) ||
        String(item.title ?? '').toLowerCase().includes(trimmed))) candidates.add(item.factId);
  }
  return { df, candidates };
}

// 纯排序（两引擎共用）：IDF 降序 → 最近优先 → factId 稳定序。
// candidates 为 null 时对全集打分（扫描口径）；否则仅对候选打分——候选集已证明覆盖全部 score>0 者。
// heatIndex（可选）：factId → 有效热度（已落盘 + 挂账）；热度乘数只放大命中分数（score>0），
// 未命中兜底（score=0）保持「最近兜底」语义不变。
function rankSearchItems(items, query, limit, corpus, heatIndex = null) {
  if (!items.length) return { ordered: [], matchedCount: 0, matchedIds: [] };
  const { df, candidates } = corpus;
  const qTokens = uniqueTokens(tokenizeCjkBigrams(query));
  const trimmed = String(query).trim().toLowerCase();
  if (!qTokens.length) {
    const recency = [...items].sort(byRecency);
    return { ordered: limit != null ? recency.slice(0, limit) : recency, matchedCount: 0, matchedIds: [] };
  }
  const N = items.length;
  const eligible = item => !candidates || candidates.has(item.factId);
  const scored = items.map(item => {
    if (!eligible(item)) return { item, score: 0 };
    const own = new Set(factTokens(item));
    let score = 0;
    for (const t of qTokens) if (own.has(t) && df.has(t)) score += Math.log(N / df.get(t));
    if (trimmed && (String(item.text).toLowerCase().includes(trimmed) ||
        String(item.title ?? '').toLowerCase().includes(trimmed))) score += Math.log(N) + 1; // 整句命中加分
    if (score > 0) score *= heatFactor(heatIndex?.get(item.factId) ?? 0); // ② 热度排序乘数（越用越前）
    return { item, score };
  });
  const ordered = scored.sort((a, b) => b.score - a.score || byRecency(a.item, b.item)).map(s => s.item);
  const matchedCount = scored.reduce((n, s) => n + (s.score > 0 ? 1 : 0), 0);
  const matchedIds = scored.filter(s => s.score > 0).map(s => s.item.factId);
  return { ordered: limit != null ? ordered.slice(0, limit) : ordered, matchedCount, matchedIds };
}

const memoryFtsPath = filePath => filePath + '.fts.sqlite';

function openMemoryIndex(filePath) {
  if (!sqliteDatabaseSync) return null;
  const db = new sqliteDatabaseSync(memoryFtsPath(filePath));
  db.exec('PRAGMA busy_timeout = 3000');
  db.exec('CREATE TABLE IF NOT EXISTS memory_fts_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  db.exec('CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(tokens, fact_id UNINDEXED)');
  return db;
}

// digest 一致则复用索引；不一致则事务内 DELETE+INSERT 全量重建（幂等、自愈；跨进程由 busy_timeout 串行）。
function syncMemoryIndex(db, state) {
  const digest = memoryFactsDigest(state);
  const row = db.prepare("SELECT value FROM memory_fts_meta WHERE key='digest'").get();
  if (row?.value === digest) return;
  const insert = db.prepare('INSERT INTO memory_fts(tokens, fact_id) VALUES (?, ?)');
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec('DELETE FROM memory_fts');
    for (const fact of state.facts) {
      const tokens = factTokens(fact).join(' ');
      if (tokens) insert.run(tokens, fact.factId);
    }
    db.prepare("INSERT INTO memory_fts_meta(key,value) VALUES('digest',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(digest);
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* 回滚失败不掩盖原错误 */ }
    throw error;
  }
}

// 诊断出口（测试/验收用）：索引可用性、当前条数与 digest。
export function memorySearchStatus({filePath = process.env.TOMORROW_MEMORY_PATH || path.join(process.env.STORE_DATA_DIR || path.join(process.cwd(), 'data'), 'memory.json')} = {}) {
  if (!sqliteDatabaseSync) return { available: false, reason: 'node:sqlite unavailable' };
  let db = null;
  try {
    db = openMemoryIndex(filePath);
    const row = db.prepare("SELECT value FROM memory_fts_meta WHERE key='digest'").get();
    const count = db.prepare('SELECT COUNT(*) AS c FROM memory_fts').get().c;
    return { available: true, filePath: memoryFtsPath(filePath), docs: count, digest: row?.value ?? null };
  } catch (error) {
    return { available: false, reason: error.message };
  } finally {
    try { db?.close(); } catch { /* 忽略 */ }
  }
}

// ══ #19 记忆导出：memory.json facts → Markdown（纯只读派生层）══════════════════════════════
// 红线：只读派生——不写 memory.json、不改任何既有读/写路径与返回形状；导出可见集与 list() 完全一致
// （同 actor/scope 绑定 + 同 active/夜间推断可见性口径），含 denied 事实（用「#已否认」标记透出，
// 与 list 读回一致，不隐瞒否定记录）。
// factId → permalink：每条 fact 一个「## <factId>」锚点标题（store 的 factId 本身即 fact- 前缀的锚点安全 id），
// permalink = <baseUrl>#<factId>（无 baseUrl 时仅锚点链接）。
// 人可读格式：每条 fact 一段正文 + 类别标记行（类型/范围/置信度）+ 永久链接行；正文原样输出
// （不做 markdown 转义，避免与权威文本不一致）。
const FACT_TYPE_LABELS = Object.freeze({ fact: '#记忆', goal: '#目标', taboo: '#禁忌' });
const FACT_SCOPE_LABELS = Object.freeze({ global: '#全局', theme: '#主题', task: '#任务' });
const FACT_CERTAINTY_LABELS = Object.freeze({ stated: '#本人所述', confirmed: '#已确认', inferred: '#推断', denied: '#已否认' });

export function memoryFactPermalink(factId, baseUrl = null) {
  return (baseUrl ? String(baseUrl).replace(/\/+$/, '') : '') + '#' + String(factId);
}

export function factCategoryMarkers(fact) {
  const type = (fact && fact.type) || 'fact';
  const scope = (fact && fact.scope) || 'global';
  const certainty = (fact && fact.certainty) || 'stated';
  const scopeMarker = FACT_SCOPE_LABELS[scope] === undefined ? '#全局'
    : FACT_SCOPE_LABELS[scope] + (scope === 'theme' ? '·' + String(fact.theme ?? '') : scope === 'task' ? '·' + String(fact.taskId ?? '') : '');
  return [
    FACT_TYPE_LABELS[type] || '#记忆',
    scopeMarker,
    FACT_CERTAINTY_LABELS[certainty] || '#本人所述',
  ];
}

// 纯渲染（无 fs、无 store）：facts（list()/visibleItems 同形状）→ Markdown 字符串。
export function renderMemoryMarkdown(facts, { baseUrl = null, actor = null, exportedAt = null } = {}) {
  const list = Array.isArray(facts) ? facts : [];
  const stamp = exportedAt || new Date().toISOString();
  const lines = [];
  lines.push('# 记忆导出' + (actor ? '（' + String(actor) + '）' : ''));
  lines.push('');
  lines.push('> 导出时间：' + stamp + ' · 共 ' + list.length + ' 条');
  lines.push('> 本文件由 memory.json 只读派生；事实以 memory.json 为唯一权威。');
  for (const fact of list) {
    if (!fact || typeof fact !== 'object' || typeof fact.factId !== 'string' || !fact.factId) continue;
    lines.push('');
    lines.push('## ' + fact.factId);
    lines.push('');
    if (typeof fact.title === 'string' && fact.title.trim()) {
      lines.push('**' + fact.title.replace(/\s*\n+\s*/g, ' ').trim() + '**');
      lines.push('');
    }
    lines.push(String(fact.text ?? '').trim());
    lines.push('');
    lines.push('类别：' + factCategoryMarkers(fact).join(' '));
    lines.push('');
    lines.push('永久链接：[' + '#' + fact.factId + '](' + memoryFactPermalink(fact.factId, baseUrl) + ')');
  }
  return lines.join('\n').trimEnd() + '\n';
}

export function createMemoryStore({filePath=memoryPath(),now=Date.now,fts=true,heat={},relationsPath=null,relationStore=null,mode=memoryStoreMode(),dbPath=null,factsCap=2000}={}) {
  const heatOptions = { ...HEAT_DEFAULTS, ...(heat && typeof heat === 'object' ? heat : {}) };
  const relations = relationStore || createRelationStore({ filePath: relationsPath || undefined });
  // 后端只管「整份 state 的读 + 锁内写」；下面的校验、业务改写与返回形状三种模式共用一份。
  const backend = createMemoryBackend({ filePath, mode, dbPath });
  function read() {
    const state = backend.read();
    if (state?.version !== 1 || !Array.isArray(state.facts)) throw Error('invalid memory store');
    const factsById = new Map();
    for (const fact of state.facts) {
      if (!validId(fact?.factId) || !validActor(fact.actor) || typeof fact.text !== 'string' ||
        !Number.isSafeInteger(fact.version) || fact.version < 1 || factsById.has(fact.factId)) throw Error('invalid memory store');
      factsById.set(fact.factId, fact);
    }
    if(state.profiles!==undefined&&(!Array.isArray(state.profiles)||state.profiles.some(p=>!p||!validActor(p.actor)||!validId(p.profileId)||!validProfileBody(p)||!Number.isSafeInteger(p.version)||p.version<1)))throw Error('invalid profiles');
    if (state.archive !== undefined && (!Array.isArray(state.archive) || state.archive.some(row =>
      !validId(row?.factId) || !validActor(row?.actor) || typeof row.text !== 'string' ||
      typeof row.reason !== 'string' || !Number.isFinite(Date.parse(row?.archivedAt))))) throw Error('invalid memory archive');
    validateHistories(state, factsById);
    return state;
  }
  // 热度挂账搭车合并（写路径本来就写盘）：同锁内读-改-写；合并成功（persist ok）后才清注册表，
  // 写失败保留挂账（不丢更新）；已删事实的挂账自然丢弃。
  function applyPendingHeat(state) {
    const pending = pendingHeatOf(filePath);
    if (!pending.size) return 0;
    let applied = 0;
    for (const fact of state.facts) {
      const delta = pending.get(fact.factId);
      if (!delta || delta <= 0) continue;
      fact.heat = Math.round((heatOf(fact) + delta) * 1000) / 1000;
      applied += delta;
    }
    return applied;
  }
  // 18 归档巡检：置信度衰减到底（非 denied、active）→ 移出 facts 进 archive（精华行），历史一并擦除。
  function sweepArchivedFacts(state, at, actorFilter = null) {
    const archived = [];
    const keep = [];
    for (const fact of state.facts) {
      const scoped = actorFilter == null || fact.actor === actorFilter;
      if (scoped && shouldArchive(fact, at, f => active(f, at))) {
        (state.archive ??= []).push(archiveRowOf(fact, at));
        eraseMemoryHistory(state, fact);
        archived.push(fact);
      } else keep.push(fact);
    }
    if (archived.length) state.facts = keep;
    return archived;
  }
  function transaction(fn, actor) {
    try {
      return backend.lock(() => {
        const state = read(), result = fn(state);
        if (!result.ok) return result;
        applyPendingHeat(state);
        if (actor) retireUnsupportedInferences(state, actor, now());
        const write = backend.write(state);
        if (write.ok) clearPendingHeat(filePath);
        return write.ok ? result : fail('storage_error', write.message);
      });
    } catch (error) {
      return fail('storage_error', error.code === 'EEXIST' ? 'memory busy' : error.message);
    }
  }
  // ⑤ RRF 第二分路数据源：读关系边（失败/无库 → 空数组，融合退化为文本单路）。
  function readRelationEdges(actor) {
    try {
      const result = relations.grouped(actor);
      if (!result.ok) return [];
      return [...(result.groups?.core || []), ...(result.groups?.peripheral || []), ...(result.groups?.stranger || [])];
    } catch { return []; }
  }
  // ② 批量落盘：锁内读-改-写合并挂账（含归档巡检同一写事务）；写失败保留挂账（fail-soft，不丢更新）。
  function flushHeat() {
    const pending = pendingHeatOf(filePath);
    if (!pending.size) return { ok: true, applied: 0 };
    try {
      return backend.lock(() => {
        const state = read();
        let applied = 0;
        for (const fact of state.facts) {
          const delta = pending.get(fact.factId);
          if (!delta || delta <= 0) continue;
          fact.heat = Math.round((heatOf(fact) + delta) * 1000) / 1000;
          applied += delta;
        }
        if (applied > 0) {
          sweepArchivedFacts(state, now());
          const write = backend.write(state);
          if (!write.ok) return fail('storage_error', write.message);
        }
        clearPendingHeat(filePath);
        return { ok: true, applied };
      });
    } catch (error) {
      return fail('storage_error', error.code === 'EEXIST' ? 'memory busy' : error.message);
    }
  }
  const active=(f, at=now())=>f.expiresAt===null||f.expiresAt>at;
  const ftsEnabled = fts !== false && !['0', 'false', 'off'].includes(String(process.env.MEMORY_FTS ?? '').trim().toLowerCase());
  function visible(state, fact, at, sourceIndex) {
    return !!fact && active(fact, at) && (!isNightlyInference(fact) ||
      hasNightlySources(state, fact, sourceIndex ?? nightlySourceIndex(state, fact.actor, at)));
  }
  // list 与 search 共用的可见集过滤（同 actor/scope 绑定 + 同可见性语义）。
  function visibleItems(state, { actor, scope, theme, taskId, type }, at) {
    let sourceIndex;
    return state.facts.filter(fact => {
      if (fact.actor !== actor || fact.scope !== scope || (scope === 'theme' && fact.theme !== theme) ||
          (scope === 'task' && fact.taskId !== taskId) || (type != null && (fact.type || 'fact') !== type)) return false;
      if (isNightlyInference(fact)) sourceIndex ??= nightlySourceIndex(state, actor, at);
      return visible(state, fact, at, sourceIndex);
    });
  }
  // L2 关系时效（G-08 删除联动）：删事实/转禁忌时按事实文本里出现的人，把其关系边标 suppressed（墓碑，不复活）。
  // 关系存储不可用/失败时降级为跳过——删记忆是数据权利主流程，不能被关系旁路阻断。
  function suppressRelations(actor, text, opts = {}) {
    try {
      if (!relations || typeof relations.suppressForText !== 'function') return { ok: false, skipped: 'relations_unavailable' };
      return relations.suppressForText(actor, text, opts);
    } catch (_) {
      return { ok: false, skipped: 'relations_error' };
    }
  }
  // S4 删除分因（cc 2026-12-08，吸收 DSH/xagent 评审）：只有用户主动删（user_forget，默认）才留删除指纹、挡住同内容原话；
  // 系统撤下自己的推断（system_withdraw：夜间推断被确认转正 / 被否定）不是「用户要忘掉」，不留指纹——
  // 否则确认一条推断会顺带把相关原话从情景记忆里挡掉（假删除）。
  function removeFact(actor, id, version, force, projection, { reason = 'user_forget' } = {}) {
    if (!validActor(actor)) return fail('invalid_input','actor required');
    let removedFact = null;
    const result = transaction(state => {
      const fact = state.facts.find(row => row.factId === id);
      if (!fact) {
        const retained = state.nightlyRuns?.some(record => record.actor === actor && record.status === 'committed' &&
          record.before.some(row => row.factId === id));
        if (retained) return fail('conflict','夜间整理保留了这条记忆，请先回滚相关运行，再删除原记忆');
        if (projection && state.pendingProjectionDeletes?.some(row => row.actor === actor && row.factId === id)) {
          return fail('projection_pending','原记忆已删除，投影清理待完成');
        }
        return fail('not_found','fact not found');
      }
      if (fact.actor !== actor) return fail('forbidden','owner mismatch');
      if (!force && version !== fact.version) return fail('conflict','fact changed; reload');
      if (projection?.retire) {
        projection.retire();
        // Persist proof with the actual erasure until SQLite has acknowledged its commit.
        (state.pendingProjectionDeletes ??= []).push({actor, factId:id});
      }
      state.facts = state.facts.filter(row => row !== fact);
      eraseMemoryHistory(state, fact);
      removedFact = fact;
      const grams = reason === 'system_withdraw' ? [] : erasureFingerprint(fact.text);
      if (grams.length >= 2) {
        const all = state.erasures || [];
        state.erasures = [...all.filter(row => row.actor !== actor), ...all.filter(row => row.actor === actor).slice(-499), { actor, grams, reason, at: now() }];
      }
      return force ? {ok:true,removed:id} : {ok:true};
    }, actor);
    // 删记忆 → 关系失效（数据一致性，G-08）：只在用户主动遗忘时做；系统撤下推断不动关系。
    if (result.ok && removedFact && removedFact.text && reason !== 'system_withdraw') {
      suppressRelations(actor, removedFact.text, { reason: 'fact_deleted', at: now() });
    }
    return result;
  }
  function command(input, op) {
    if (!input || !validActor(input.actor) || !validId(input.factId)) return fail('invalid_input','actor and factId required');
    if (input.version !== undefined && (!Number.isSafeInteger(input.version) || input.version < 1)) return fail('invalid_input','invalid version');
    if (op === 'insert' && (typeof input.text !== 'string' || !input.text.trim())) return fail('invalid_input','non-empty text required');
    if (op === 'rename' && (typeof input.title !== 'string' || !input.title.trim() || input.title.length > 256)) return fail('invalid_input','non-empty title up to 256 characters required');
    return transaction(state => {
      const old = state.facts.find(f => f.factId === input.factId);
      const stamp = now();
      if (!old || !active(old, stamp)) return fail('not_found','fact not found');
      if (old.actor !== input.actor) return fail('forbidden','owner mismatch');
      if (isNightlyInference(old)) return derivedConflict();
      if (input.version !== undefined && old.version !== input.version) return fail('conflict','fact changed; reload');
      let text = old.text;
      if (op === 'insert') {
        const position = input.position === undefined ? old.text.length : input.position;
        if (!Number.isInteger(position) || position < 0 || position > old.text.length) return fail('invalid_input','position must be within the current text');
        text = old.text.slice(0, position) + input.text + old.text.slice(position);
        if (text.length > 1000) return fail('invalid_input','memory text exceeds 1000 characters');
      }
      const updatedAt = new Date(stamp).toISOString();
      const fact = { ...old, text, version: old.version + 1, updatedAt,
        evidenceAt: op === 'insert' ? updatedAt : memoryEvidenceAt(state, old), ...(op === 'rename' ? {title:input.title} : {}) };
      if (op === 'insert') {
        const owned = state.facts.filter(row => row.actor === input.actor && active(row, stamp));
        const allowedBefore = new Set(currentAffirmedFacts(owned).map(row => row.factId));
        const after = owned.map(row => row === old ? fact : row);
        if (currentAffirmedFacts(after).some(row => !allowedBefore.has(row.factId))) {
          return fail('conflict','追加会恢复被否定内容，请使用明确更正流程');
        }
      }
      appendMemoryVersion(state, fact, op, old);
      state.facts[state.facts.indexOf(old)] = fact;
      return {ok:true,fact};
    }, input.actor);
  }
  function validate(b){if(!b || typeof b!=='object' || Array.isArray(b))return false;if(typeof b.text!=='string'||!b.text.trim()||b.text.length>1000)return false;if(!['global','theme','task'].includes(b.scope))return false;if(b.scope==='task'&&(typeof b.taskId!=='string'||!b.taskId.trim()))return false;if(b.scope==='theme'&&(typeof b.theme!=='string'||!b.theme.trim()))return false;if(b.source!=null&&(typeof b.source!=='string'||b.source.length>2000))return false;if(b.type!==undefined&&b.type!==null&&!['fact','goal','taboo'].includes(b.type))return false;if(b.topic!==undefined&&b.topic!==null&&b.topic!==''&&!isMemoryTheme(normalizeMemoryTheme(b.topic)))return false;if(b.goal!==undefined&&typeof b.goal!=='boolean')return false;if(b.goalReason!==undefined&&b.goalReason!==null&&typeof b.goalReason!=='string')return false;if(b.pinned!==undefined&&typeof b.pinned!=='boolean')return false;if(b.key!==undefined&&b.key!==null&&(typeof b.key!=='string'||b.key.length>120))return false;if(b.tags!==undefined&&(!Array.isArray(b.tags)||b.tags.length>8||b.tags.some(t=>typeof t!=='string'||!t.trim()||t.length>24)))return false;if(b.importance!==undefined&&!(Number.isInteger(b.importance)&&b.importance>=1&&b.importance<=5))return false;if(!validRetentionFields(b))return false;return b.expiresAt==null||(Number.isFinite(b.expiresAt)&&b.expiresAt>=0);}
  return {
    profileSnapshot(actor) {
      if (!validActor(actor)) return fail('invalid_input','actor required');
      try { const state=read(); return {ok:true,state:{facts:state.facts.filter(f=>f.actor===actor),histories:(state.histories||[]).filter(h=>h.actor===actor),profiles:(state.profiles||[]).filter(p=>p.actor===actor)}}; }
      catch(error){return fail('storage_error',error.message);}
    },
    saveProfile(actor, input) {
      if(!validActor(actor)||input?.actor!==actor||!['userFacts','memorySummary','diary'].includes(input.kind)||!validId(input.profileId)||input.schemaVersion!=='store-profile/1'||!Number.isSafeInteger(input.version)||input.version<0||!Number.isFinite(Date.parse(input.updatedAt)))return fail('invalid_input','invalid profile');
      if(!input.generatedFrom||!Array.isArray(input.generatedFrom.sourceIds)||!Array.isArray(input.generatedFrom.fingerprints)||input.generatedFrom.sourceIds.length!==input.generatedFrom.fingerprints.length||input.generatedFrom.fingerprints.some(h=>typeof h!=='string'||! /^[a-f0-9]{64}$/.test(h))||(input.expiresAt!=null&&!Number.isFinite(input.expiresAt))||(input.kind==='userFacts'&&(!Array.isArray(input.facts)||!Array.isArray(input.tabooRefs)))||((input.kind==='memorySummary'||input.kind==='diary')&&typeof input.text!=='string'))return fail('invalid_input','invalid profile body');
      if(!validProfileBody(input))return fail('invalid_input','invalid profile body');
      return transaction(state=>{
        if(state.profiles!==undefined&&!Array.isArray(state.profiles))return fail('storage_error','invalid profiles');
        const old=(state.profiles||[]).find(p=>p.actor===actor&&p.profileId===input.profileId);
        if((old?.version??0)!==input.version)return fail('conflict','profile version conflict');
        const next={...input,version:input.version+1};delete next.hashes;
        const h=computeFourHashes({content:JSON.stringify(next),parentContent:old?JSON.stringify(Object.fromEntries(Object.entries(old).filter(([k])=>k!=='hashes'))):null,version:next.version,actor,at:input.updatedAt});
        if(!h.ok)return fail('invalid_input',h.message);
        next.hashes=h.hashes;state.profiles=[...(state.profiles||[]).filter(p=>!(p.actor===actor&&p.profileId===input.profileId)),next];
        // 18 置信度：引用事件 = 画像条目 basis 引用的源事实 citations+1（同 actor 内记账）。
        if(next.kind==='userFacts'){
          const basisIds=new Set((next.facts||[]).flatMap(entry=>Array.isArray(entry?.basis)?entry.basis:[]));
          for(const fact of state.facts){
            if(fact.actor===actor&&basisIds.has(fact.factId)){
              const basis=fact.confidenceBasis&&typeof fact.confidenceBasis==='object'?fact.confidenceBasis:(fact.confidenceBasis={});
              basis.citations=(Number(basis.citations)||0)+1;
            }
          }
        }
        return {ok:true,profile:next};
      });
    },
    selfReports(actor, start, end) {
      // The current version is authoritative after a correction, denial, expiry or deletion.
      const state = read();
      const owned = state.facts.filter(f => f.actor === actor && active(f) && (f.subject || 'self') === 'self');
      return currentAffirmedFacts(owned).flatMap(f => {
        if (!['stated', 'confirmed'].includes(f.certainty || 'stated')) return [];
        const evidenceAt = memoryEvidenceAt(state, f), at = Date.parse(evidenceAt);
        return at >= start && at < end ? [{...f, evidenceAt}] : [];
      });
    },
    async withReferences(actor, refs, fn) {
      if (!refs.length) return fn();
      try {
        // sqlite 模式：写走库事务、保存走 CAS 乐观锁（version 不匹配即 conflict），文件锁与库事务不同源——
        // 继续锁文件只会造成「参考记忆正在修改」的互斥假象；json/dual 保持原文件锁口径。
        return memoryStoreMode() === 'sqlite'
          ? await fn()
          : await withAsyncFileLock(filePath, fn);
      } catch (e) {
        return {ok:false,status:503,error:e.code === 'EEXIST' ? '参考记忆正在修改，请重试' : '记忆锁失败：' + e.message};
      }
    },
    get(actor, id) {
      if (!validActor(actor)) return fail('invalid_input', 'actor required');
      try {
        const state = read(), fact = state.facts.find(row => row.factId === id);
        if (!fact || !active(fact)) return fail('not_found', 'fact not found');
        if (fact.actor !== actor) return fail('forbidden', 'owner mismatch');
        return visible(state, fact, now()) ? { ok: true, fact } : fail('not_found', 'fact not found');
      } catch (error) { return fail('storage_error', error.message); }
    },
    insertIntoMemory(input) { return command(input, 'insert'); },
    renameMemory(input) { return command(input, 'rename'); },
    getMemoryHistory(input) {
      if (!input || !validActor(input.actor) || !validId(input.factId)) return fail('invalid_input','actor and factId required');
      try {
        const state = read(), fact = state.facts.find(f => f.factId === input.factId);
        if (!fact || !active(fact)) return fail('not_found','fact not found');
        if (fact.actor !== input.actor) return fail('forbidden','owner mismatch');
        if (!visible(state, fact, now())) return fail('not_found', 'fact not found');
        const history = historyRow(state, fact);
        return {ok:true,versions:history.versions,complete:history.complete,
          ...(!history.complete ? {note:'旧版本正文未被记录，无法恢复；仅返回有存储依据的版本'} : {})};
      } catch (error) { return fail('storage_error',error.message); }
    },
    list({ actor, scope, theme, taskId, type } = {}) {
      if (!validActor(actor) || !['global', 'theme', 'task'].includes(scope) ||
          (scope === 'theme' && !theme) || (scope === 'task' && !taskId)) {
        return fail('invalid_input', 'actor and explicit scope context required');
      }
      try {
        const state = read();
        return { ok: true, items: visibleItems(state, { actor, scope, theme, taskId, type }, now()) };
      } catch (error) { return fail('storage_error', error.message); }
    },
    // P0 检索：FTS5 候选召回 + IDF 排序；无索引/异常时线性扫（结果一致）。q 必填，limit 可选。
    // ② 热度：命中只挂内存账（recordSearchHits），达到批量阈值/超时才落盘（fail-soft）——读路径不实时写盘。
    // ⑤ RRF：fuse=true 时加 relationGraph 第二分路（只消费排名；向量分路权重 0 退化，不引 embedding）。
    search({ actor, scope, theme, taskId, type, q, limit, fuse } = {}) {
      if (!validActor(actor) || !['global', 'theme', 'task'].includes(scope) ||
          (scope === 'theme' && !theme) || (scope === 'task' && !taskId)) {
        return fail('invalid_input', 'actor and explicit scope context required');
      }
      if (typeof q !== 'string' || !q.trim()) return fail('invalid_input', 'non-empty q required');
      if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1)) return fail('invalid_input', 'invalid limit');
      try {
        const state = read(), at = now();
        const items = visibleItems(state, { actor, scope, theme, taskId, type }, at);
        if (!items.length) return { ok: true, items: [], engine: 'scan' };
        const qTokens = uniqueTokens(tokenizeCjkBigrams(q));
        // 有效热度 = 已落盘 heat + 本进程挂账（同文件多实例共享注册表，两引擎排序口径一致）
        const pending = pendingHeatOf(filePath);
        const heatIndex = new Map(items.map(f => [f.factId, heatOf(f) + (pending.get(f.factId) || 0)]));
        let corpus = null, engine = 'scan';
        if (ftsEnabled && qTokens.length > 0 && qTokens.length <= 64) {
          let db = null;
          try {
            db = openMemoryIndex(filePath);
            syncMemoryIndex(db, state);
            corpus = ftsCorpus(db, items, q, qTokens);
            engine = 'fts5';
          } catch {
            engine = 'scan';
            corpus = null;
          } finally {
            try { db?.close(); } catch { /* 关闭失败不影响检索结果 */ }
          }
        }
        const ranking = rankSearchItems(items, q, null, corpus ?? scanCorpus(items, qTokens), heatIndex);
        // 检索命中挂账：只计 score>0 的命中者（最近兜底的非命中者不算命中）
        recordSearchHits(filePath, ranking.matchedIds, now);
        // 批量落盘：达到阈值/超时 → fail-soft flush（写失败保留挂账，不阻塞检索）
        if (shouldFlushHeat(filePath, heatOptions, now)) flushHeat();
        let ordered = ranking.ordered;
        let fuseMeta = null;
        if (fuse) {
          const edges = readRelationEdges(actor);
          const relationBranch = rankByRelation(items, q, edges);
          ordered = rrfFuse(
            [{ id: 'text', items: ranking.ordered }, { id: 'relation', items: relationBranch }],
            { weights: RRF_WEIGHTS, k: RRF_K });
          fuseMeta = { method: 'rrf', k: RRF_K, weights: { ...RRF_WEIGHTS }, relationBranch: relationBranch.length };
        }
        return { ok: true, items: limit != null ? ordered.slice(0, limit) : ordered, engine,
          ...(fuseMeta ? { fuse: fuseMeta } : {}) };
      } catch (error) { return fail('storage_error', error.message); }
    },
    // U8 受控写入方入口（cc 2026-12-11）：先按 memory/writePermission.js 的表判权限，再走同一套 save。
    // 越权 → 与 save 同一错误信封（code='forbidden'），不落盘；权限通过后写入方随 body 进 save 再判一次（双保险）。
    saveAs(writer, actor, b) {
      const body = b && typeof b === 'object' && !Array.isArray(b) ? b : {};
      const gate = checkMemoryWrite(writer, {
        intent: body.factId ? 'update' : 'create',
        fact: {
          scope: body.scope || 'global',
          subject: body.subject,
          certainty: body.certainty,
          type: body.type || (body.goal === true ? 'goal' : 'fact'),
          provenance: body.provenance,
        },
      });
      // 越权拒绝带上撞的是哪一格（reason），调用方/日志能分辨是主体、来源性质还是意图越界。
      if (!gate.ok) return { ...fail(gate.code, gate.message), reason: gate.reason, writer: gate.writer };
      return this.save(actor, { ...body, writer });
    },
    save(actor, b) {
      if (!validActor(actor) || !validate(b)) return fail('invalid_input','invalid fact');
      return transaction(s => {
        const old = b.factId ? s.facts.find(f => f.factId === b.factId) : null;
        if (b.factId && !old) return fail('not_found','fact not found');
        if (old && old.actor !== actor) return fail('forbidden','owner mismatch');
        if (isNightlyInference(old)) return derivedConflict();
        if (old && b.version !== old.version) return fail('conflict','fact changed; reload');
        const text = b.text.trim();
        // 记忆架构补强 #2：goal 是事实类（不是禁忌）；b.goal=true 或 type='goal' 任一都归一成 type='goal'。
        // 老数据只有 fact/taboo：没有 goal 字段时类型不变，读路径行为不变。
        const requestedType = b.type || old?.type || 'fact';
        const labels = !old && b.writer === 'chat' && requestedType !== 'taboo' && b.scope === 'global'
          ? inferLabels(text, b.subject) : {};
        const goal = requestedType !== 'taboo' && (requestedType === 'goal' || b.goal === true || (b.goal === undefined && labels.goal === true) ||
          (old?.type === 'goal' && b.goal !== false));
        const type = goalFactType(requestedType, goal);
        const topic = b.topic !== undefined ? normalizeMemoryTheme(b.topic)
          : (b.theme != null && b.scope !== 'theme' ? normalizeMemoryTheme(b.theme) : (old?.topic ?? normalizeMemoryTheme(labels.topic)));
        const goalReason = typeof b.goalReason === 'string' && b.goalReason.trim()
          ? b.goalReason.trim().slice(0, 80) : (goal ? (old?.goalReason || null) : null);
        const subject = ['self','agent','other'].includes(b.subject) ? b.subject : old?.subject || 'self';
        const certainty = ['stated','confirmed','inferred','denied'].includes(b.certainty) ? b.certainty : old?.certainty || 'stated';
        // U8 记忆写入方权限矩阵（cc 2026-12-11，见 memory/writePermission.js）：声明了写入方的路径必须落在自己那几格里，
        // 越权一律 forbidden 且不落盘；没声明写入方 = 旧调用方，行为一字不变（加性）。
        // provenance 只由受控写入方设置（「我猜的」= nightly、「我办成的」= steward），普通用户写入恒为 user_statement。
        const provenance = b.writer && MEMORY_PROVENANCES.includes(b.provenance) ? b.provenance : (old?.provenance || 'user_statement');
        const writeGate = checkMemoryWrite(b.writer, {
          intent: old ? 'update' : 'create', fact: { scope: b.scope, subject, certainty, type, provenance },
        });
        if (!writeGate.ok) return fail(writeGate.code, writeGate.message);
        if (!old) {
          // P1-1 配额上限（xagent limits 口径：属主条目 ≤2000；测试可注入更小值）：只挡新建，不挡更新/更正。
          const activeCount = s.facts.filter(f => f.actor === actor && activeAt(f, now())).length;
          if (activeCount >= factsCap) return fail('quota_exceeded', '记忆条数已达上限（' + factsCap + ' 条/账号），先删除或整理后再记');
          const duplicate = s.facts.find(f => f.actor === actor && sameBinding(f,b) && active(f) &&
            (f.type || 'fact') === type && f.text === text && (f.subject || 'self') === subject &&
            (f.certainty || 'stated') === certainty);
          if (duplicate) return {ok:true, fact:duplicate, duplicate:true};
        }
        const stamp = now(), updatedAt = new Date(stamp).toISOString();
        // 18 置信度：确认事件 = 显式 certainty:'confirmed' 的写入；搜索增量复用热度计数（不重复记账）。
        const basis = old?.confidenceBasis && typeof old.confidenceBasis === 'object' ? { ...old.confidenceBasis } : {};
        if (b.certainty === 'confirmed') basis.confirmations = (Number(basis.confirmations) || 0) + 1;
        // 2026-12-14 T1.3：写入侧结构化（key/tags/importance，规则推导，只增字段、不改正文/版本/时间）。
        //   · 显式传入优先（key/tags/importance）；· 更新且正文没变 → 沿用旧结构化字段（不覆写手工/模型标注）；
        //   · 正文变了 → 重新规则推导；· TOMORROW_MEMORY_STRUCTURE=0 关闭（默认开）。
        const structureGate = process.env.TOMORROW_MEMORY_STRUCTURE !== '0';
        const explicitStruct = normalizeFactStructureFields({ key: b.key, tags: b.tags, importance: b.importance });
        let structure = {};
        if (structureGate) {
          const derived = deriveFactStructure(text, { topic, type });
          const sameText = !!(old && old.text === text);
          const oldKey = old && old.key !== undefined ? old.key : undefined;
          const oldTags = old && Array.isArray(old.tags) ? old.tags : undefined;
          const oldImp = old && Number.isInteger(old.importance) ? old.importance : undefined;
          structure = {
            ...(explicitStruct.key !== undefined ? { key: explicitStruct.key } : (sameText && oldKey !== undefined ? { key: oldKey } : (derived.key != null ? { key: derived.key } : {}))),
            ...(explicitStruct.tags !== undefined ? { tags: explicitStruct.tags } : (sameText && oldTags !== undefined ? { tags: oldTags } : { tags: derived.tags })),
            ...(explicitStruct.importance !== undefined ? { importance: explicitStruct.importance } : (sameText && oldImp !== undefined ? { importance: oldImp } : { importance: derived.importance })),
          };
        }
        // 更新路径不再用固定白名单重建事实：labelSensitivity/steward/合并/任务联动直写的扩展字段
        // （敏感标签、部分过时槽、复核/恢复注记、失效凭据等）原样带过，避免任何一次 save 静默丢字段。
        const carry = (keys) => { const out = {}; for (const k of keys) { if (old && old[k] !== undefined) out[k] = old[k]; } return out; };
        // P0-1 写侧来源（R7.1，additive）：只带调用方给出的真实上下文（origin/conversationId/messageId/turnId/sourceKind）；
        // 缺省/空串不落字段，不编造；更新路径未显式给来源时沿用旧值（一次更正不抹掉来源）。不改 factKind/权限/槽位规则。
        const sourceFields = {};
        for (const [key, max] of [['origin', 60], ['conversationId', 100], ['messageId', 120], ['turnId', 100], ['sourceKind', 40]]) {
          const value = b[key] !== undefined ? b[key] : old?.[key];
          if (typeof value === 'string' && value.trim()) sourceFields[key] = value.trim().slice(0, max);
        }
        const f = {
          factId: old?.factId || 'fact-' + randomUUID(), actor, text, scope: b.scope,
          theme: b.scope === 'theme' ? b.theme : null, taskId: b.scope === 'task' ? b.taskId : null,
          source: b.source || null, provenance, subject, certainty, type, ...sourceFields,
          pinned: b.pinned !== undefined ? !!b.pinned : !!(old?.pinned),
          // P0-B 事实分型（A2）：新写/更新时按文本+元数据落 kind（系统动作/测试元问题也会被标出，读口过滤用；
          // 旧无 factKind 数据不迁移，读时由 factKind.js 推断）。taboo 是独立禁忌轴，不贴六分类。
          ...(type === 'taboo' ? {} : (() => {
            const kind = classifyFactKindDetailed(text, {
              factKind: b.factKind !== undefined ? b.factKind : (old && old.text === text ? old.factKind : undefined),
              provenance, source: b.source || null, subject, type, certainty,
              expiresAt: b.expiresAt ?? null,
            });
            return { factKind: kind.kind, factKindReason: kind.rule };
          })()),
          ...structure,
          ...(topic ? { topic } : {}), ...(goal ? { goal: true, ...(goalReason ? { goalReason } : {}) } : {}),
          ...(old?.topicText !== undefined && old?.text === text ? { topicText: old.topicText } : {}),
          ...carry(['sensitivity', 'sensitivityBy', 'sensitivityText', 'sensitivityAt', 'topicAt', 'confirmedStillAt',
            'slotPrevExpiresAt', 'slotReviewedAt', 'slotRestoredNote', 'restoredNote', 'supersededBy', 'supersededNote',
            'timeContext', 'timeUnconfirmed']),
          ...(old && old.text === text ? carry(['outdatedSlots', 'notSameAs']) : {}),
          ...(b.timeContext !== undefined ? { timeContext: b.timeContext } : {}),
          ...(b.timeUnconfirmed !== undefined ? { timeUnconfirmed: !!b.timeUnconfirmed } : {}),
          domain: typeof b.domain === 'string' && b.domain.trim() ? b.domain.trim().slice(0, 40) : (old?.domain ?? null),
          expiresAt: b.expiresAt ?? null, ...retentionFieldsOnSave(b, old, stamp), version: (old?.version || 0) + 1,
          createdAt: old?.createdAt || updatedAt, updatedAt,
          evidenceAt: old && old.text === text ? memoryEvidenceAt(s, old) : updatedAt,
          ...(old?.title !== undefined ? {title:old.title} : {}),
          heat: heatOf(old),
          confidenceBasis: basis,
        };
        appendMemoryVersion(s, f, old ? 'update' : 'create', old);
        if (old) s.facts[s.facts.indexOf(old)] = f;
        else s.facts.push(f);
        // 槽位对账（cc 2026-12-06，见 memory/slots.js）：新的"关于我"全局事实 vs 同人旧事实——
        // 槽全被覆盖 → 旧的失效（expiresAt=此刻，不删、历史可追溯）；部分覆盖 → 旧的标出过时槽。
        const updates = [];
        if (!old && isFactType(type) && f.scope === 'global' && subject === 'self' && certainty !== 'denied') {
          for (const prev of s.facts) {
            if (prev === f || prev.actor !== actor || prev.scope !== 'global' || (prev.subject || 'self') !== 'self' ||
                !isFactType(prev.type) || prev.certainty === 'denied' || !active(prev, stamp) || isNightlyInference(prev)) continue;
            const r = reconcileSlots(text, prev.text);
            if (!r) continue;
            if (r.op === 'supersede') { prev.slotPrevExpiresAt = prev.expiresAt ?? null; prev.expiresAt = stamp; prev.supersededBy = f.factId; }
            else prev.outdatedSlots = [...new Set([...(prev.outdatedSlots || []), ...r.slots])];
            updates.push({ factId: prev.factId, op: r.op, slots: r.slots });
          }
        }
        // S3（2026-12-19）：更正带来的「旧说法不算了」与写新值放进同一个事务——要么新值写进、旧值同时失效，要么都不动。
        // 之前是写完新值后另起一次 supersedeByStatement，两次之间失败会留下新旧两条都生效的冲突记忆。
        // 只动本人仍生效的全局事实（与 supersedeByStatement 同一口径）；已失效的跳过（幂等）。
        if (!old && Array.isArray(b.supersedes) && b.supersedes.length) {
          for (const it of b.supersedes.slice(0, 8)) {
            const prev = it && typeof it.factId === 'string' ? s.facts.find(x => x.factId === it.factId && x.actor === actor) : null;
            if (!prev || prev === f || !active(prev, stamp) || !isFactType(prev.type) || prev.scope !== 'global' || (prev.subject || 'self') !== 'self') continue;
            prev.expiresAt = stamp; prev.supersededBy = 'statement';
            prev.supersededNote = { text: String(it.text || text).slice(0, 200), at: stamp, reason: String(it.reason || '').slice(0, 200) };
            updates.push({ factId: prev.factId, op: 'supersede', slots: [], via: 'statement' });
          }
        }
        return {ok:true,fact:f,...(updates.length ? {slotUpdates:updates} : {})};
      }, actor);
    },
    // P0-1 写侧反向锚点（R7.1，additive）：只给真实被工作对象引用的 fact 追加 workRefs（{type:'task'|'artifact', id, at}），
    // 幂等去重、不改正文/版本/历史/热度的语义；找不到 fact 或参数不合法直接 no-op（绝不造引用）。
    addWorkRefs(actor, factIds, ref = {}) {
      if (!validActor(actor) || !Array.isArray(factIds)) return { ok: true, updated: 0 };
      const type = ref && (ref.type === 'task' || ref.type === 'artifact') ? ref.type : null;
      const id = ref && typeof ref.id === 'string' && ref.id.trim() ? ref.id.trim().slice(0, 160) : '';
      if (!type || !id) return { ok: true, updated: 0 };
      const at = typeof ref.at === 'string' && ref.at.trim() ? ref.at.trim() : new Date(now()).toISOString();
      return transaction(s => {
        const changed = [];
        for (const raw of factIds) {
          const factId = typeof raw === 'string' ? raw : (raw && (raw.factId || raw.memoryId || raw.id)) || null;
          if (!factId) continue;
          const fact = s.facts.find(x => x && x.factId === factId && x.actor === actor);
          if (!fact) continue;
          const list = Array.isArray(fact.workRefs) ? fact.workRefs : [];
          if (list.some(x => x && x.type === type && String(x.id) === id)) continue;
          fact.workRefs = [...list, { type, id, at, ...(typeof ref.basis === 'string' && ref.basis.trim() ? { basis: ref.basis.trim().slice(0, 60) } : {}) }];
          changed.push(factId);
        }
        return { ok: true, updated: changed.length, factIds: changed };
      }, actor);
    },
    // M1（cc 2026-12-08，见 memory/outdated.js）：本人的新说法让旧事实不再是现状 → 失效不删除（同规则槽 supersede：
    // expiresAt=此刻，历史保留可追溯），并记下是哪句话、什么时候、依据——记忆页可解释「为什么不算了」。
    // 只动仍生效的、本人关于自己的全局事实；幂等（已失效的跳过）。
    supersedeByStatement(actor, items, { text = '', at } = {}) {
      if (!validActor(actor) || !Array.isArray(items) || !items.length) return { ok: true, superseded: [] };
      return transaction(s => {
        const stamp = Number.isFinite(at) ? at : now();
        const done = [];
        for (const it of items) {
          const f = s.facts.find(x => x.factId === it.factId && x.actor === actor);
          if (!f || !active(f, stamp) || !isFactType(f.type) || f.scope !== 'global' || (f.subject || 'self') !== 'self') continue;
          f.expiresAt = stamp; f.supersededBy = 'statement';
          f.supersededNote = { text: String(text).slice(0, 200), at: stamp, reason: String(it.reason || '').slice(0, 200) };
          done.push(f.factId);
        }
        return { ok: true, superseded: done };
      }, actor);
    },
    // 记忆整理（cc 2026-12-10）：同一件事被记成好几条（「计划带爸妈去杭州泡温泉」×3）→ 留信息最全的一条，其余失效不删除
    // （supersededBy='merge'，记忆页「已过时」能看到并「还是旧的对」撤回）。确定性规则、零模型调用：
    // 只比本人、全局、仍生效、普通事实；用户改过的（version>1）和他确认过的优先留；文字两两的二元组相似度 ≥ threshold 才算同一件事。
    mergeDuplicates(actor, { threshold = 0.6, at, oneOff = null } = {}) {
      if (!validActor(actor)) return { ok: true, merged: [] };
      const norm = (t) => String(t || '').replace(/^用户(的)?|^我(的)?/, '').replace(/[，。、；：！？,.;:!?\s（）()「」"'“”]/g, '').replace(/[了的呢吧啊]/g, '');
      const grams = (t) => { const s = norm(t); const g = new Set(); for (let i = 0; i < s.length - 1; i++) g.add(s.slice(i, i + 2)); return g; };
      const sim = (a, b) => { if (!a.size || !b.size) return 0; let n = 0; for (const x of a) if (b.has(x)) n++; return n / Math.min(a.size, b.size); };
      return transaction(s => {
        const stamp = Number.isFinite(at) ? at : now();
        const pool = s.facts.filter(f => f.actor === actor && active(f, stamp) && isFactType(f.type) && f.scope === 'global'
          && (f.subject || 'self') === 'self' && f.certainty !== 'denied' && !isNightlyInference(f));
        const rank = (f) => [Number(f.version || 1) > 1 ? 1 : 0, f.certainty === 'confirmed' ? 1 : 0, norm(f.text).length, Number(f.updatedAt || f.createdAt || 0)];
        const better = (a, b) => { const x = rank(a), y = rank(b); for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] > y[i]; return false; };
        const gone = new Set(); const done = [];
        // 早先误记进来的一次性请求/任务进度（oneOff 由调用方给规则，见 autoCommit.ONE_OFF_REQUEST）：同样失效不删除、可撤回
        if (oneOff instanceof RegExp) for (const f of pool) {
          if (Number(f.version || 1) > 1 || !oneOff.test(String(f.text || ''))) continue;
          f.expiresAt = stamp; f.supersededBy = 'merge';
          f.supersededNote = { text: '', at: stamp, reason: '这是让我做的一次性的事（或任务进度），不算关于你的长期记忆；任务和文件那边有记录' };
          gone.add(f.factId); done.push({ dropped: f.factId, kept: null });
        }
        const g = new Map(pool.map(f => [f.factId, grams(f.text)]));
        for (let i = 0; i < pool.length; i++) {
          for (let j = i + 1; j < pool.length; j++) {
            const a = pool[i], b = pool[j];
            if (gone.has(a.factId) || gone.has(b.factId)) continue;
            if (sim(g.get(a.factId), g.get(b.factId)) < threshold) continue;
            const [keep, drop] = better(a, b) ? [a, b] : [b, a];
            if (Number(drop.version || 1) > 1) continue; // 他亲手改过的不合并掉
            // 合并时归类：主题/目标随条目一起并到保留的那条
            if (!keep.topic && drop.topic) { keep.topic = drop.topic; keep.topicText = keep.text; keep.topicAt = stamp; }
            if ((drop.goal === true || drop.type === 'goal') && keep.type !== 'taboo') {
              keep.goal = true; keep.type = 'goal';
              if (!keep.goalReason && drop.goalReason) keep.goalReason = drop.goalReason;
            }
            drop.expiresAt = stamp; drop.supersededBy = 'merge';
            drop.supersededNote = { text: String(keep.text).slice(0, 200), at: stamp, reason: '和「' + String(keep.text).slice(0, 40) + '」是同一件事，合并成一条' };
            gone.add(drop.factId); done.push({ dropped: drop.factId, kept: keep.factId });
          }
        }
        return { ok: true, merged: done };
      }, actor);
    },
    // 记忆时效：他点「还在」→ 只刷新「说过的时间」（evidenceAt），正文与版本不变；之后重新从现在起算「多久没提」
    touchEvidence(actor, factId, { at } = {}) {
      if (!validActor(actor)) return fail('invalid_input', 'actor required');
      return transaction(s => {
        const stamp = Number.isFinite(at) ? at : now();
        const f = s.facts.find(x => x.factId === factId && x.actor === actor && active(x, stamp));
        if (!f) return fail('not_found', 'fact not found');
        f.evidenceAt = new Date(stamp).toISOString(); f.confirmedStillAt = stamp;
        return { ok: true, factId };
      }, actor);
    },
    // 任务联动（记忆成熟度 #2）：任务完成/取消 → 和它同一件事的计划类记忆失效（supersededBy='task'，可撤回）；
    // 任务恢复（restore）→ 因这条任务失效的记忆复原。他改过的（version>1）也照样处理：任务结果是他自己的操作。
    settleByTask(actor, { taskId, title, outcome = 'done', at, matches } = {}) {
      if (!validActor(actor) || !taskId || typeof matches !== 'function') return { ok: true, settled: [] };
      return transaction(s => {
        const stamp = Number.isFinite(at) ? at : now();
        const done = [];
        for (const f of s.facts) {
          if (f.actor !== actor || !active(f, stamp) || !isFactType(f.type) || f.scope !== 'global' || (f.subject || 'self') !== 'self' || f.certainty === 'denied') continue;
          if (!matches(f.text)) continue;
          f.expiresAt = stamp; f.supersededBy = 'task';
          f.supersededNote = { text: String(outcome === 'cancelled' ? '任务「' + String(title || '').slice(0, 40) + '」取消了' : '任务「' + String(title || '').slice(0, 40) + '」已完成'), at: stamp, reason: outcome === 'cancelled' ? 'task_cancelled' : 'task_done', taskId: String(taskId) };
          done.push(f.factId);
        }
        return { ok: true, settled: done };
      }, actor);
    },
    unsettleByTask(actor, { taskId } = {}) {
      if (!validActor(actor) || !taskId) return { ok: true, restored: [] };
      return transaction(s => {
        const back = [];
        for (const f of s.facts) {
          if (f.actor !== actor || f.supersededBy !== 'task' || !f.supersededNote || f.supersededNote.taskId !== String(taskId)) continue;
          f.expiresAt = null; delete f.supersededBy; f.restoredNote = { at: now(), from: f.supersededNote }; delete f.supersededNote;
          back.push(f.factId);
        }
        return { ok: true, restored: back };
      }, actor);
    },
    // 记忆整理第二层（模型判的）：same=true → 留 keep、drop 失效（同 mergeDuplicates 口径，可撤回，他改过的不动）；
    // same=false → 两条互记 notSameAs，下次不再拿去问。
    mergeChosen(actor, decisions, { at } = {}) {
      if (!validActor(actor) || !Array.isArray(decisions) || !decisions.length) return { ok: true, merged: [], kept: 0 };
      return transaction(s => {
        const stamp = Number.isFinite(at) ? at : now();
        const find = (id) => s.facts.find(x => x.factId === id && x.actor === actor && active(x, stamp));
        const merged = []; let noted = 0;
        for (const d of decisions) {
          if (d.same) {
            const keep = find(d.keep), drop = find(d.drop);
            if (!keep || !drop || keep === drop || Number(drop.version || 1) > 1) continue;
            // 合并时归类：主题/目标从被合并条目带到保留条目（之前两条各标一半，合并后不丢主题）。
            if (!keep.topic && drop.topic) { keep.topic = drop.topic; keep.topicText = keep.text; keep.topicAt = stamp; }
            if ((drop.goal === true || drop.type === 'goal') && keep.type !== 'taboo') {
              keep.goal = true; keep.type = 'goal';
              if (!keep.goalReason && drop.goalReason) keep.goalReason = drop.goalReason;
            }
            drop.expiresAt = stamp; drop.supersededBy = 'merge';
            drop.supersededNote = { text: String(keep.text).slice(0, 200), at: stamp, reason: '和「' + String(keep.text).slice(0, 40) + '」是同一件事，合并成一条' };
            merged.push({ dropped: drop.factId, kept: keep.factId });
          } else {
            const a = find(d.a), b = find(d.b); if (!a || !b) continue;
            a.notSameAs = [...new Set([...(a.notSameAs || []), b.factId])].slice(-50);
            b.notSameAs = [...new Set([...(b.notSameAs || []), a.factId])].slice(-50);
            noted++;
          }
        }
        return { ok: true, merged, notSame: noted };
      }, actor);
    },
    // 记忆页「已过时」（cc 2026-12-08，M1 配套）：被新说法取代的事实 + 依据（哪天、哪句话）。只读，最近的在前。
    listSuperseded(actor, { limit = 30 } = {}) {
      if (!validActor(actor)) return fail('invalid_input', 'actor required');
      try {
        const t = now();
        const items = read().facts.filter(f => f.actor === actor && (f.supersededBy === 'statement' || f.supersededBy === 'merge' || f.supersededBy === 'task') && f.expiresAt != null && f.expiresAt <= t)
          .sort((x, y) => y.expiresAt - x.expiresAt).slice(0, limit)
          .map(f => ({ factId: f.factId, text: f.text, version: f.version, supersededAt: f.expiresAt, by: f.supersededNote || null }));
        return { ok: true, items };
      } catch (error) { return fail('storage_error', error.message); }
    },
    // 「还是旧的对」：撤回模型判定的失效（只撤 M1 判定的，不碰规则槽/到期/删除）
    restoreSuperseded(actor, factId) {
      if (!validActor(actor)) return fail('invalid_input', 'actor required');
      return transaction(s => {
        const f = s.facts.find(x => x.factId === factId && x.actor === actor);
        if (!f || (f.supersededBy !== 'statement' && f.supersededBy !== 'merge' && f.supersededBy !== 'task')) return fail('not_found', 'fact not found');
        f.expiresAt = null; delete f.supersededBy; f.restoredNote = { at: now(), from: f.supersededNote || null }; delete f.supersededNote;
        return { ok: true, factId };
      }, actor);
    },
    // P1 记忆管家（cc 2026-12-08）：模型给条目标的敏感类别（normal/health/finance/identity/others/intimate）。
    // 只是标签：不改正文、不升版本、不影响画像依据指纹；已标过的不覆盖（用户改了正文会是新条目/新版本，见 save）。
    // 记忆成熟度 #3：主题 + 目标标签（不改作用域/可见性）；正文改过会被重新归类（topicText 对不上）
    labelTopics(actor, items, opts = {}) {
      const labelGate = checkLabelWrite(opts && opts.writer);
      if (!labelGate.ok) return fail(labelGate.code, labelGate.message);
      if (!validActor(actor) || !Array.isArray(items) || !items.length) return { ok: true, labeled: [] };
      return transaction(s => {
        const done = [];
        for (const it of items) {
          const f = s.facts.find(x => x.factId === it.factId && x.actor === actor);
          const topic = normalizeMemoryTheme(it.topic);
          if (!f || !topic) continue;
          f.topic = topic; f.topicText = f.text; f.topicAt = now();
          // 目标只升不降：归类模型判 goal=false 时不把已判定的目标打回普通事实（正文改过也一样，下次可再判）。
          if (it.goal === true) {
            f.goal = true;
            if (f.type !== 'taboo') f.type = 'goal';
            if (typeof it.reason === 'string' && it.reason.trim()) f.goalReason = it.reason.trim().slice(0, 80);
          }
          done.push(f.factId);
        }
        return { ok: true, labeled: done };
      }, actor);
    },
    labelSensitivity(actor, items, opts = {}) {
      const labelGate = checkLabelWrite(opts && opts.writer);
      if (!labelGate.ok) return fail(labelGate.code, labelGate.message);
      if (!validActor(actor) || !Array.isArray(items) || !items.length) return { ok: true, labeled: [] };
      return transaction(s => {
        const done = [];
        for (const it of items) {
          const f = s.facts.find(x => x.factId === it.factId && x.actor === actor);
          if (!f || typeof it.level !== 'string' || (f.sensitivity && f.sensitivityText === f.text)) continue;
          f.sensitivity = it.level; f.sensitivityBy = 'model'; f.sensitivityText = f.text; f.sensitivityAt = now();
          done.push(f.factId);
        }
        return { ok: true, labeled: done };
      }, actor);
    },
    // P1 规则复核：规则槽位按新说法判了失效、还没让模型复核过的（新说法条目仍在）
    slotSupersedesToReview(actor, { limit = 5, since = 0 } = {}) {
      if (!validActor(actor)) return [];
      try {
        const facts = read().facts.filter(f => f.actor === actor);
        const byId = new Map(facts.map(f => [f.factId, f]));
        return facts.filter(f => f.supersededBy && f.supersededBy !== 'statement' && !f.slotReviewedAt && f.expiresAt != null && f.expiresAt >= since && byId.has(f.supersededBy))
          .sort((a, b) => b.expiresAt - a.expiresAt).slice(0, limit)
          .map(f => ({ oldFactId: f.factId, newFactId: f.supersededBy, oldText: f.text, newText: byId.get(f.supersededBy).text }));
      } catch { return []; }
    },
    // 复核结果落盘：都记 slotReviewedAt；模型判「不是同一件事」→ 恢复旧条目（留 slotRestoredNote 可追溯）
    reviewSlotSupersedes(actor, results, opts = {}) {
      const labelGate = checkLabelWrite(opts && opts.writer);
      if (!labelGate.ok) return fail(labelGate.code, labelGate.message);
      if (!validActor(actor) || !Array.isArray(results) || !results.length) return { ok: true, restored: [] };
      return transaction(s => {
        const restored = [];
        const t = now();
        for (const r of results) {
          const f = s.facts.find(x => x.factId === r.oldFactId && x.actor === actor);
          if (!f || f.supersededBy !== r.newFactId || f.slotReviewedAt) continue;
          f.slotReviewedAt = t;
          if (r.valid === false) {
            f.expiresAt = f.slotPrevExpiresAt ?? null; delete f.supersededBy; delete f.slotPrevExpiresAt;
            f.slotRestoredNote = { at: t, by: r.newFactId, reason: String(r.reason || '').slice(0, 200) };
            restored.push(f.factId);
          }
        }
        return { ok: true, restored };
      }, actor);
    },
    // 用户在聊天里删一句原话（cc 2026-12-08）：没有对应事实也要留删除指纹，别的会话里同样的话不再被情景检索捞回
    rememberErasure(actor, text, { reason = 'user_forget' } = {}) {
      if (!validActor(actor)) return fail('invalid_input', 'actor required');
      const grams = erasureFingerprint(text);
      if (grams.length < 2) return { ok: true, recorded: false };
      return transaction(s => {
        const all = s.erasures || [];
        s.erasures = [...all.filter(row => row.actor !== actor), ...all.filter(row => row.actor === actor).slice(-499), { actor, grams, reason, at: now() }];
        return { ok: true, recorded: true };
      }, actor);
    },
    // 删除指纹（只读）：情景检索据此跳过已删记忆对应的原话
    // E3 记忆完整变更记录（对齐 Today fullChangeLog，2026-12-11）：从已有痕迹派生，不另存一份——
    //   版本史（新建/改/夜间整理）+ 条目上的失效/合并/任务带走/恢复/归类注记 + 删除记录（只记「删了一条」，不留原文）。
    changeLog(actor, { limit = 100 } = {}) {
      if (!validActor(actor)) return fail('invalid_input', 'actor required');
      try {
        const st = read();
        const out = [];
        const toMs = (v) => (typeof v === 'number' ? v : Date.parse(v));
        const facts = (st.facts || []).filter(f => f.actor === actor);
        const textOf = new Map(facts.map(f => [f.factId, f.text]));
        for (const h of (st.histories || []).filter(r => r.actor === actor)) {
          for (const v of h.versions || []) {
            const kind = v.op === 'create' ? 'create' : String(v.op || '').startsWith('nightly') ? 'nightly' : v.op === 'snapshot' ? null : 'update';
            if (kind) out.push({ at: toMs(v.changedAt), kind, factId: h.factId, text: v.text });
          }
        }
        for (const f of facts) {
          if (f.supersededNote && f.supersededBy) out.push({ at: toMs(f.supersededNote.at), kind: f.supersededBy === 'merge' ? 'merged' : f.supersededBy === 'task' ? 'task_done' : 'superseded', factId: f.factId, text: f.text, why: String((f.supersededBy === 'task' ? f.supersededNote.text : f.supersededNote.reason) || f.supersededNote.text || '').slice(0, 120) });
          if (f.restoredNote) {
            const was = f.restoredNote.from; // 恢复前那次失效（restoreSuperseded 把 supersededNote 挪进 restoredNote.from）
            if (was && was.at !== undefined) out.push({ at: toMs(was.at), kind: was.taskId ? 'task_done' : 'superseded', factId: f.factId, text: f.text, why: String((was.taskId ? was.text : was.reason) || was.text || '').slice(0, 120) });
            out.push({ at: toMs(f.restoredNote.at), kind: 'restored', factId: f.factId, text: f.text });
          }
          if (f.topicAt && f.topic) out.push({ at: toMs(f.topicAt), kind: 'topic', factId: f.factId, text: f.text, why: f.topic + (f.goal ? ' · 长期目标' : '') });
        }
        for (const e of (st.erasures || []).filter(r => r.actor === actor && Number.isFinite(toMs(r.at)))) out.push({ at: toMs(e.at), kind: 'deleted', factId: null, text: null, why: e.reason || 'user_forget' });
        const items = out.filter(x => Number.isFinite(x.at)).sort((a, b) => b.at - a.at).slice(0, Math.max(1, Math.min(500, limit)))
          .map(x => ({ ...x, at: new Date(x.at).toISOString(), current: x.factId ? (textOf.get(x.factId) ?? null) : null }));
        return { ok: true, items };
      } catch (error) { return fail('storage_error', error.message); }
    },
    erasures(actor) {
      if (!validActor(actor)) return [];
      try { return (read().erasures || []).filter(row => row && row.actor === actor && Array.isArray(row.grams)).map(row => row.grams); }
      catch { return []; }
    },
    remove(actor,id,version,projection,opts) { return removeFact(actor,id,version,false,projection,opts); },
    // B1a #47：显式真删（removeForce）——不校验版本，仅供「mode:clear」等显式入口使用；路由层负责防误删门禁。
    removeForce(actor,id,projection,opts) { return removeFact(actor,id,undefined,true,projection,opts); },
    // L2 关系时效：转禁忌等「不删事实但语义上不再提」的入口，也能写关系失效（suppressed）。
    suppressRelationsByText(actor, text, opts) { return suppressRelations(actor, text, opts); },
    finishProjectionDelete(actor,id) {
      return transaction(state => {
        if (state.pendingProjectionDeletes) {
          state.pendingProjectionDeletes = state.pendingProjectionDeletes.filter(row => row.actor !== actor || row.factId !== id);
          if (!state.pendingProjectionDeletes.length) delete state.pendingProjectionDeletes;
        }
        return {ok:true};
      });
    },
    // ② 热度批量落盘（显式入口；search 达阈值/写事务搭车也会触发）。返回落盘增量（未命中挂账 → 0）。
    flushHeat() { return flushHeat(); },
    // 18 归档巡检（显式入口）：置信度衰减到底的 fact 移入 archive；actor 可空=全量巡检。
    archiveSweep(actor = null) {
      if (actor != null && !validActor(actor)) return fail('invalid_input', 'actor required');
      return transaction(state => {
        const archived = sweepArchivedFacts(state, now(), actor);
        return { ok: true, archived: archived.map(fact => fact.factId) };
      }, actor ?? undefined);
    },
    // 18 归档精华只读面：返回该 actor 的归档行（factId/actor/text/title/certainty/confidence/archivedAt/reason）。
    archived(actor) {
      if (!validActor(actor)) return fail('invalid_input','actor required');
      try {
        const state = read();
        return { ok: true, items: (state.archive || []).filter(row => row.actor === actor) };
      } catch (error) { return fail('storage_error', error.message); }
    },
    // #19 记忆导出（纯只读派生层）：与 list() 同校验、同可见集；只读 state，不落盘、不改 memory.json。
    exportMarkdown(actor, { scope, theme, taskId, type, baseUrl = null, exportedAt = null } = {}) {
      if (!validActor(actor) || !['global', 'theme', 'task'].includes(scope) ||
          (scope === 'theme' && !theme) || (scope === 'task' && !taskId)) {
        return fail('invalid_input', 'actor and explicit scope context required');
      }
      try {
        const state = read();
        const items = visibleItems(state, { actor, scope, theme, taskId, type }, now());
        return { ok: true, count: items.length, markdown: renderMemoryMarkdown(items, { baseUrl, actor, exportedAt }) };
      } catch (error) { return fail('storage_error', error.message); }
    }
  };
}

export const insertIntoMemory = input => createMemoryStore().insertIntoMemory(input);
export const renameMemory = input => createMemoryStore().renameMemory(input);
export const getMemoryHistory = input => createMemoryStore().getMemoryHistory(input);
// #19 记忆导出：模块级入口（默认 memory.json 路径，只读派生，绝不写盘）。
export const exportMemoryMarkdown = (actor, options) => createMemoryStore().exportMarkdown(actor, options);
