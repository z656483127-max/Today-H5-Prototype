import { storeForOwner } from '../authn/ownerStore.js';
import { atlasFromProfile, recordSelfStatement, recordTextObservation } from '../personAtlas.js';
import { createProfileStore, profileFromHistory } from '../personProfile.js';
import { createRelationStore } from '../relationGraph.js';
import { createSceneStore } from '../sceneContext.js';
import { listProfile } from '../memory/profile.js';
import { createMemoryStore, memoryFactPermalink } from '../memory.js';

export const PROFILE_FIELDS = [
  { id: 'profile-name', label: '称呼', field: 'userName' },
  { id: 'profile-identity', label: '身份', field: 'identity' },
  // 12-10 盘点 P1：「我的资料 / 认识我」此前只存手机本地，与「我的画像」两套数据——统一存服务端（他自己说的，优先于推断）
  { id: 'profile-focus', label: '先盯什么', field: 'focus' },
  { id: 'profile-rhythm', label: '作息节律', field: 'rhythm' },
  { id: 'profile-energy', label: '精力', field: 'energy' },
  { id: 'profile-focus-time', label: '专注力', field: 'focusTime' },
  { id: 'profile-life-scene', label: '场合', field: 'lifeScene' },
  { id: 'profile-stage', label: '生命阶段', field: 'stage' },
  { id: 'profile-cogneed', label: '认知需求', field: 'cogneed' },
];

function readProfileAndScene(actor) {
  const history = createProfileStore().get(actor);
  const sceneInfo = createSceneStore().get(actor);
  return { profile: profileFromHistory(history, sceneInfo.scene), sceneInfo };
}

function readPreferences(explicitPrefs, actor) {
  try { return explicitPrefs.listByOwner(actor) || []; } catch { return []; }
}

// 早期偏好可使用任意 id；按文本前缀识别，写入仍使用两个固定 id。
function profileFields(prefs) {
  const fields = Object.fromEntries(PROFILE_FIELDS.map((f) => [f.field, '']));
  for (const pref of prefs) {
    const text = String(pref.text || '').trim();
    for (const spec of PROFILE_FIELDS) {
      const match = new RegExp('^' + spec.label + '：(.+)$').exec(text);
      if (match && match[1].trim()) fields[spec.field] = match[1].trim();
    }
  }
  return fields;
}

export function readProfileDetails(actor) {
  const snapshot = readProfileAndScene(actor);
  let counts = { core: 0, peripheral: 0, stranger: 0 };
  try { counts = createRelationStore().grouped(actor).counts || counts; } catch { /* 关系库不可用时保留原缺省值 */ }
  const prefs = readPreferences(storeForOwner(actor).explicitPrefs, actor);
  return { ...snapshot, counts, prefs, fields: profileFields(prefs) };
}

export function writeProfileFields(actor, patch) {
  const { explicitPrefs } = storeForOwner(actor);
  for (const { id, label, field } of PROFILE_FIELDS) {
    if (!(field in patch)) continue;
    const value = patch[field];
    if (!value) {
      explicitPrefs.remove({ id, ownerId: actor });
      continue;
    }
    const text = label + '：' + value;
    if (explicitPrefs.get(id)?.ownerId === actor) {
      explicitPrefs.updateText({ id, ownerId: actor, text });
    } else {
      explicitPrefs.create({ id, ownerId: actor, text });
    }
  }
  return profileFields(readPreferences(explicitPrefs, actor));
}

// MANAGE_BYPASS=1：资料写口与偏好写口同源，统一提交到新管理 CAS 权威
// （expectedVersion + expectedHash + operationId，缺 operationId → 409 version_required）。
// 一次请求 = 一条原子提交：称呼/身份要么都生效、要么都不变；同 operationId 重放幂等，
// 版本/哈希失配返回 version_conflict 且不改写。关态不进入本函数（旧 explicitPrefs 直写路径原样保留）。
export function writeManagedProfileFields(actor, patch, cas = {}) {
  const entries = [];
  for (const { id, label, field } of PROFILE_FIELDS) {
    if (!(field in patch)) continue;
    const value = patch[field];
    entries.push(value ? { id, text: label + '：' + value } : { id, remove: true });
  }
  const port = storeForOwner(actor);
  if (!entries.length) return { ok: true, fields: profileFields(readPreferences(port.explicitPrefs, actor)) };
  if (!cas || typeof cas.operationId !== 'string' || !cas.operationId.trim()) return { ok: false, code: 'version_required', status: 409 };
  const result = port.managementPreferences.compareAndSet({
    actor,
    operationId: cas.operationId,
    expectedVersion: cas.expectedVersion,
    expectedHash: cas.expectedHash,
    payload: { type: 'preferenceEntries', entries },
    nowMs: Date.now(),
  });
  if (!result.ok) return { ok: false, code: result.code, status: result.status || 400 };
  return { ok: true, fields: profileFields(readPreferences(port.explicitPrefs, actor)), snapshot: result.snapshot, replayed: !!result.replayed };
}

export function readOwnerAtlas(actor) {
  return atlasFromProfile(readProfileAndScene(actor).profile);
}

export function appendAtlasObservation(actor, text) {
  return recordTextObservation(createProfileStore(), actor, text);
}

export function saveAtlasStatement(actor, body) {
  return recordSelfStatement(createProfileStore(), actor, body);
}

// P1 画像溯源（MemMachine citations 模式）：memory 画像（userFacts）的双向溯源查询面。
//   正向：entries[].basis —— 每条画像事实记录来源 factId（citations 溯源，profile entry ↔ source fact）；
//   反向：byFact[factId] —— 每条来源事实可查到引用它的画像条目（删除/更正失效传播的检查入口）；
//   sourceStatus[factId] —— 画像生成时记录的来源在当前事实库中的状态：
//     valid（仍存在且指纹一致）/ missing（已删除）/ stale（已更正/被否定/过期）/ unknown（事实库不可读）。
// 与 listProfile 同一套只读有效性校验（删除/更正 → 对应条目失效），不写回、不缓存；
// entries 与 sourceStatus 各自即时读取，是审计视图而非跨读事务快照。
export function readMemoryProfileCitations(store, actor, options = {}) {
  const memoryStore = store ?? createMemoryStore();
  try {
    const result = listProfile(memoryStore, actor, options);
    if (!result.ok) return result;
    const profile = result.items.find(p => p.kind === 'userFacts' && p.actor === actor);
    if (!profile) return { ok: true, profileStatus: 'unknown', profileId: null, entries: [], byFact: {}, sourceStatus: {} };
    const entries = profile.facts.map(f => ({ profileId: profile.profileId, key: f.key, value: f.value, basis: [...f.basis], certainty: f.certainty || 'stated' }));
    const byFact = {};
    for (const entry of entries) for (const id of entry.basis) (byFact[id] ??= []).push({ profileId: entry.profileId, key: entry.key, value: entry.value });
    const tabooRefs = profile.tabooRefs || [];
    const valid = new Set([...entries.flatMap(e => e.basis), ...tabooRefs]);
    const sourceIds = profile.generatedFrom?.sourceIds || [];
    let factsById = null;
    try {
      const snapshot = memoryStore.profileSnapshot(actor);
      if (snapshot.ok) factsById = new Map(snapshot.state.facts.map(f => [f.factId, f]));
    } catch { /* 事实库不可读时来源状态按 unknown 处理 */ }
    const sourceStatus = {};
    for (const id of sourceIds) {
      if (valid.has(id)) sourceStatus[id] = 'valid';
      else if (factsById === null) sourceStatus[id] = 'unknown';
      else sourceStatus[id] = factsById.has(id) ? 'stale' : 'missing';
    }
    return { ok: true, profileStatus: entries.length || tabooRefs.length ? 'provided' : 'unknown', profileId: profile.profileId,
      entries, byFact, sourceStatus, tabooRefs, conflicts: profile.conflicts || [], unknown: profile.unknown || [] };
  } catch { return { ok: false, code: 'storage_error', profileStatus: 'unknown' }; }
}

// A2 卡片来源锚的单条解析面（与 readMemoryProfileCitations 同一权威，不另起一套来源判定）：
//   factId → status + permalink。status 词汇：
//     valid    事实存在、属当前 actor、且（若有画像记录）指纹未变 → 卡片来源可点击跳转；
//     stale    画像记录过但已更正（权威 sourceStatus=stale）→ 来源不可用（已更正）；
//     missing  已删除/已过期（权威 missing 或存在性探针 not_found）→ 来源不可用（已删除）；
//     foreign  事实存在但属其他账号（探针 forbidden）→ 来源不可用（跨账号）；
//     unknown  事实库不可读或无法判定 → 来源不可用（不可访问）。
//   判定顺序：画像 citations 权威记录（stale 优先撤下）→ 所有权/存在性探针（get 区分 foreign 与 missing）。
//   只读、不写回、不缓存；store 不可读不抛错（unknown）。permalink 复用 memoryFactPermalink 锚点约定。
export function resolveMemoryCitation(store, actor, factId, options = {}) {
  if (typeof factId !== 'string' || !/^[A-Za-z0-9._-]{1,100}$/.test(factId)) {
    return { ok: false, code: 'invalid_input', factId: String(factId), status: 'unavailable', permalink: null };
  }
  const memoryStore = store ?? createMemoryStore();
  let recorded = null;
  // 画像 citations 是审计视图，需要时钟；调用方未传 nowMs 时按实时（卡片消费是活视图）。
  const citationOptions = { ...options, ...(Number.isFinite(options.nowMs) ? {} : { nowMs: Date.now() }) };
  try { recorded = readMemoryProfileCitations(memoryStore, actor, citationOptions); } catch { recorded = null; }
  const authority = recorded && recorded.ok === true ? recorded.sourceStatus[factId] : undefined;
  let status = 'unknown';
  if (typeof actor === 'string' && actor) {
    try {
      if (typeof memoryStore.get === 'function') {
        const probe = memoryStore.get(actor, factId);
        if (probe && probe.ok === true) status = 'valid';
        else if (probe && probe.code === 'forbidden') status = 'foreign';
        else if (probe && probe.code === 'not_found') status = 'missing';
      }
    } catch { /* 事实库不可读 → unknown */ }
  }
  // citations 权威优先：已记录来源的更正/删除以权威为准；权威 valid 时不推翻探针（foreign 仍不可用）。
  if (authority === 'stale') status = 'stale';
  else if (authority === 'missing' && status !== 'valid') status = 'missing';
  const permalink = status === 'valid' ? memoryFactPermalink(factId, options.baseUrl ?? null) : null;
  return { ok: true, factId, status, permalink };
}
