import {emptyManagement,managementSnapshot,validateManagement,commitManagement,managementPartition,validManageId} from './managementPreferences.js';
import { normalizeBundleRow, normalizeThresholdRow, mapBundleRow, mapThresholdRow, clampLoopLimit, loopActorKey } from './loopArtifacts.js';
import {withFileLock} from '../tomorrow/fileLock.js';
import {persistStateAtomic} from '../../lib/atomicJson.js';
// 8 状态机封口（JSON 侧与 sqlite 同口径）：直接复用 sqlite 导出的执行轴 5 态矩阵——
// 矩阵是纯数据/纯函数（sqlite 连接惰性建立，import 无副作用），单一定义防两后端口径漂移。
import { TASK_EXECUTION_STATUSES, TASK_DISPOSITIONS, legalTaskStatusTransition, normalizeDuePrecision } from './taskStatus.js';
// EVIDENCE: A —— 表结构来自实测批次/简报/偏好响应
// 说明：S1 用 JSON 文件持久化（data/app.db.json），StorePort 形状与 SQLite 一一对应。
// EVIDENCE: A —— JSON 文件实现（fallback / 对照用）
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';

const DATA_DIR = process.env.STORE_DATA_DIR || path.join(process.cwd(), 'data');
const DB_PATH = path.join(DATA_DIR, 'app.db.json');
const FIXTURES = path.join(process.cwd(), 'server', 'fixtures');

function readFixture(name) {
  try { return JSON.parse(fs.readFileSync(path.join(FIXTURES, name), 'utf8')); } catch { return null; }
}

function emptyDb() {
  return { batches: [], widgets: [], briefs: [], brief_preferences: [],
           feedbacks: [], feature_flags: [], ws_tickets: [], events: [], object_feedbacks: [], seeded: false, seq: 0 };
}

export function loadDb() {
  try { return JSON.parse(fs.readFileSync(DB_PATH, 'utf8')); } catch { return emptyDb(); }
}

export function saveDb(db) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const written = persistStateAtomic(DB_PATH, db);
  if (!written.ok) throw Object.assign(new Error(written.message || 'json store write failed'), { code: 'storage_error' });
}

// 接缝③+①（JSON 侧）：任务内容权威版本契约与 sqlite 对齐。
// version=内容权威版本（create/迁移基线=1；name/description 变化、result/checkpoint 内容变化时 +1）；
// updatedAt=最近一次写入时间（只作元数据，不参与版本语义；读取/心跳/租约不触碰）。
// 关键约束：读取路径（get/list）与 GET 派生读永远不补写 version —— 旧行必须先显式迁移。
const TASK_VERSION_BACKUP_DIR = path.join(DATA_DIR, 'backups');

function validTaskVersion(value) { return Number.isSafeInteger(value) && value >= 1; }

// 结构化内容稳定比较：对象键递归排序、数组顺序保留；不可序列化输入视为“不同”。
// 小标量字段直接 ===；只有 checkpoint/result 这类结构化结果才需要此规范化。
function canonicalJsonValue(value) {
  const walk = (x) => {
    if (x === null || typeof x === 'string' || typeof x === 'boolean') return x;
    if (typeof x === 'number' && Number.isFinite(x)) return x;
    if (Array.isArray(x)) return x.map(walk);
    if (x && typeof x === 'object' && (Object.getPrototypeOf(x) === Object.prototype || Object.getPrototypeOf(x) === null)) {
      const out = {};
      for (const key of Object.keys(x).sort()) { if (x[key] === undefined) continue; out[key] = walk(x[key]); }
      return out;
    }
    throw new Error('unsupported_json_value');
  };
  return JSON.stringify(walk(value));
}

function sameStructuredJson(storedJson, value) {
  if (storedJson == null) return value == null;
  try { return canonicalJsonValue(JSON.parse(storedJson)) === canonicalJsonValue(value); } catch { return false; }
}

function taskVersionOf(task) { return validTaskVersion(task?.version) ? task.version : null; }
function findTaskById(db, id) { return (db.tasks || []).find((task) => task && task.id === id) || null; }
function findLeasedTask(db, { taskId, leaseToken, now }) {
  return (db.tasks || []).find((task) => task && task.id === taskId && task.lease_token === leaseToken && task.status === 'running' && task.lease_until >= now) || null;
}
// 承接 CAS 选参：优先第 4 参数 options，其次 patch.expectedVersion；未提供则不做 CAS（内部调用）。
function expectedVersionOfTaskPatch(patch, options) {
  if (options && Object.hasOwn(options, 'expectedVersion')) return options.expectedVersion;
  if (patch && Object.hasOwn(patch, 'expectedVersion')) return patch.expectedVersion;
  return undefined;
}

// 10 积压水位（JSON 侧与 sqlite 同口径）：未终态积压（queued+running）计数上限。
// JSON 后端无 owner 分区 → 全表计数；开关口径与 sqlite 一致：create 的 maxQueued 参数优先，
// 否则读 env TASK_QUEUE_CAP（正整数）；两者皆无 → 不设闸（向后兼容）。
function backlogCapOf(maxQueued) {
  if (Number.isInteger(maxQueued) && maxQueued >= 1) return maxQueued;
  const envCap = Number(process.env.TASK_QUEUE_CAP);
  return Number.isInteger(envCap) && envCap >= 1 ? envCap : null;
}
function backlogCountsOf(tasks) {
  let queued = 0;
  let running = 0;
  for (const row of tasks || []) {
    if (!row || typeof row !== 'object') continue;
    if (row.status === 'queued') queued += 1;
    else if (row.status === 'running') running += 1;
  }
  return { queued, running, backlog: queued + running };
}

// 首次启动用 A 级 fixture 灌库
export function seedIfEmpty() {
  const db = loadDb();
  if (db.seeded) return db;
  const batches = readFixture('batches.json');
  for (const b of batches?.batches || []) {
    db.batches.push({
      id: b.id, kind: b.kind, pushed_at: b.pushedAt, is_read: b.isRead ? 1 : 0,
      is_debug: b.isDebug ? 1 : 0, debug_run_id: b.debugRunId || null,
      show_in_feed: b.showInFeed ? 1 : 0, title: b.title || null,
    });
    (b.widgets || []).forEach((w, i) => db.widgets.push({
      id: w.id, batch_id: b.id, ord: w.order ?? i,
      manifest_json: JSON.stringify(w.manifest || {}),
      bundle_hash: w.bundle?.hash || null, bundle_bytes: w.bundle?.bytes || 0,
    }));
  }
  const briefs = readFixture('briefs.json');
  for (const br of briefs?.data?.briefs || briefs?.data?.items || []) {
    db.briefs.push({ id: br.id, kind: br.kind, template_id: br.templateId, version: br.version,
      enabled: br.enabled ? 1 : 0, disabled_reason: br.disabledReason || null, disabled_at: br.disabledAt || null,
      schedule_json: JSON.stringify(br.schedule || {}), capabilities_json: JSON.stringify(br.capabilities || {}),
      name: br.name, header_image_json: JSON.stringify(br.headerImage || {}),
      content_preference_edit_entry_json: JSON.stringify(br.contentPreferenceEditEntry || {}) });
  }
  const prefs = readFixture('preferences.json');
  for (const [bid, p] of Object.entries(prefs?.data || {})) {
    if (!p || typeof p !== 'object' || Array.isArray(p) || !('text' in p) && !('version' in p)) continue;
    db.brief_preferences.push({ brief_id: bid, text: p.text || '', version_hash: p.version, is_default: p.isDefault ? 1 : 0, description: p.description || '' });
  }
  const flags = readFixture('feature-flags.json');
  for (const f of flags?.data?.items || []) {
    db.feature_flags.push({ key: f.key, value: JSON.stringify(f.value), value_type: f.valueType, source: f.source, default_value: JSON.stringify(f.defaultValue) });
  }
  db.seeded = true;
  saveDb(db);
  return db;
}

function mapFrozenRun(r) {
  return r ? {id:r.id,operationId:r.operation_id,actor:r.actor,text:r.text,payloadHash:r.payload_hash,memoryRefs:JSON.parse(r.memory_refs_json||'[]'),status:r.status,taskId:r.task_id,resultRef:r.result_ref,error:r.error,createdAt:r.created_at,updatedAt:r.updated_at,draft:r.draft_json?JSON.parse(r.draft_json):null,draftVersion:r.draft_version||0,plannerMode:r.planner_mode||'rule',providerRequestId:r.provider_request_id||null,lastRevisionId:r.last_revision_id||null,lastRevisionHash:r.last_revision_hash||null} : null;
}

// 显式版本迁移：为旧任务建立 1 号内容基线，保留已有合法版本。
// 约束：写锁内先备份、再原子写、写后校验；幂等可重复（无待迁移行时不写不备份）。
// 读取路径不调用本函数（GET 零补写）；JSON 后端在 store 模块初始化时调用一次，也可显式重调。
export function migrateTaskVersions() {
  const at = new Date().toISOString();
  try {
    if (!fs.existsSync(DB_PATH)) return { ok: true, migrated: 0, alreadyMigrated: true, backupPath: null, at };
    return withFileLock(DB_PATH, () => {
      let raw;
      try { raw = fs.readFileSync(DB_PATH, 'utf8'); } catch (error) { return { ok: false, code: 'storage_error', message: String(error?.message || error), at }; }
      let db;
      try { db = JSON.parse(raw); } catch { return { ok: false, code: 'invalid_json', at }; }
      if (!db || typeof db !== 'object' || Array.isArray(db)) return { ok: false, code: 'invalid_shape', at };
      const tasks = Array.isArray(db.tasks) ? db.tasks : [];
      const legacy = tasks.filter((task) => !task || typeof task !== 'object' || !validTaskVersion(task.version));
      if (!legacy.length) return { ok: true, migrated: 0, alreadyMigrated: true, backupPath: null, at };
      // 备份先于任何写入：备份失败即放弃迁移，原文件保持原样。
      fs.mkdirSync(TASK_VERSION_BACKUP_DIR, { recursive: true });
      const backupPath = path.join(TASK_VERSION_BACKUP_DIR, path.basename(DB_PATH) + '.task-version-' + at.replace(/[:.]/g, '-') + '-' + Math.random().toString(36).slice(2, 8) + '.bak');
      try { fs.copyFileSync(DB_PATH, backupPath, fs.constants.COPYFILE_EXCL); } catch (error) { return { ok: false, code: 'backup_failed', message: String(error?.message || error), at }; }
      let migrated = 0;
      for (const task of legacy) { if (task && typeof task === 'object') { task.version = 1; migrated += 1; } }
      const written = persistStateAtomic(DB_PATH, db);
      if (!written.ok) return { ok: false, code: 'storage_error', message: written.message || 'write failed', backupPath, at };
      // 可重复/可校验：迁移后所有任务行都必须持有合法版本；否则如实失败（备份仍在）。
      let verify = null;
      try { verify = JSON.parse(fs.readFileSync(DB_PATH, 'utf8')); } catch { verify = null; }
      if (!verify || !Array.isArray(verify.tasks) || verify.tasks.some((task) => !validTaskVersion(task?.version))) return { ok: false, code: 'verify_failed', backupPath, at };
      return { ok: true, migrated, alreadyMigrated: false, backupPath, at };
    }, { waitMs: 2000 });
  } catch (error) {
    return { ok: false, code: 'storage_error', message: String(error?.message || error), at };
  }
}

// 仅当 JSON 是实际选中的后端时才在 store 初始化时迁移（默认 sqlite 模式不写 JSON 文件）。
// 读取路径绝不触发迁移；显式调用 migrateTaskVersions() 可随时重试。
function jsonBackendSelected() {
  if (process.env.STORE_BACKEND === 'json') return true;
  if (process.env.STORE_BACKEND) return false;
  try { return !(process.getBuiltinModule && process.getBuiltinModule('node:sqlite')?.DatabaseSync); } catch { return true; }
}
if (jsonBackendSelected()) {
  try { migrateTaskVersions(); } catch { /* 存储不可用时不阻断读取；显式迁移可重试 */ }
}

export const jsonStore = {
  batches: {
    list: ({ limit = 20 } = {}) => {
      const db = seedIfEmpty();
      const sorted = [...db.batches].sort((a, b) => (a.pushed_at < b.pushed_at ? 1 : -1));
      const page = sorted.slice(0, limit);
      return {
        batches: page.map((b) => ({
          id: b.id, kind: b.kind, pushedAt: b.pushed_at, isRead: !!b.is_read,
          isDebug: !!b.is_debug, debugRunId: b.debug_run_id, showInFeed: !!b.show_in_feed,
          title: b.title,
          widgets: db.widgets.filter((w) => w.batch_id === b.id).sort((x, y) => x.ord - y.ord)
            .map((w) => ({ id: w.id, order: w.ord, manifest: JSON.parse(w.manifest_json), bundle: { hash: w.bundle_hash, bytes: w.bundle_bytes } })),
        })),
        nextCursor: null, hasMore: false, serverTime: new Date().toISOString(),
        showGetLatestBriefCard: true,
      };
    },
  },
  briefs: {
    setEnabled: (briefId, enabled) => {
      const db = seedIfEmpty();
      const b = db.briefs.find((x) => x.id === briefId);
      if (!b) return { ok: false, error: 'brief not found' };
      b.enabled = enabled ? 1 : 0;
      b.disabled_reason = enabled ? null : 'user_disabled';
      b.disabled_at = enabled ? null : new Date().toISOString();
      saveDb(db);
      return { ok: true, briefId, enabled };
    },
    setSchedule: (briefId, schedule) => {
      const db = seedIfEmpty();
      const b = db.briefs.find((x) => x.id === briefId);
      if (!b) return { ok: false, error: 'brief not found' };
      b.schedule_json = JSON.stringify(schedule || {});
      saveDb(db);
      return { ok: true, briefId, schedule };
    },
    list: () => {
      const db = seedIfEmpty();
      return db.briefs.map((b) => ({
        id: b.id, kind: b.kind, templateId: b.template_id, version: b.version,
        enabled: !!b.enabled, disabledReason: b.disabled_reason, disabledAt: b.disabled_at,
        schedule: JSON.parse(b.schedule_json || '{}'), capabilities: JSON.parse(b.capabilities_json || '{}'),
        name: b.name, headerImage: JSON.parse(b.header_image_json || '{}'),
        contentPreferenceEditEntry: JSON.parse(b.content_preference_edit_entry_json || '{}'),
      }));
    },
  },
  preferences: {
    set: (briefId, text, opts = {}) => {
      const db = seedIfEmpty();
      const v = (opts && opts.version) || 'own-' + Date.now().toString(36);
      const p = db.brief_preferences.find((x) => x.brief_id === briefId);
      if (p) { p.text = text; p.version_hash = v; }
      else db.brief_preferences.push({ brief_id: briefId, text, version_hash: v, is_default: 0, description: '' });
      saveDb(db);
      return { ok: true, briefId, text };
    },
    get: () => {
      const db = seedIfEmpty();
      const out = {};
      for (const p of db.brief_preferences) out[p.brief_id] = { text: p.text, version: p.version_hash, isDefault: !!p.is_default, description: p.description };
      return out;
    },
  },
  objectFeedbacks: {
    create: ({ id, objectType, objectId, rating = null, labels = [], note = null }) => {
      const db = seedIfEmpty();
      const now = new Date().toISOString();
      const fid = id || 'of-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
      const row = { id: fid, object_type: objectType, object_id: objectId, rating, labels_json: JSON.stringify(labels || []), note, created_at: now, updated_at: now };
      db.object_feedbacks.push(row);
      saveDb(db);
      return { ok: true, data: { id: fid, objectType, objectId, rating, labels: labels || [], note, createdAt: now, updatedAt: now, synthetic: true } };
    },
    get: (fid) => {
      const db = seedIfEmpty();
      const r = (db.object_feedbacks || []).find((x) => x.id === fid);
      return r ? { id: r.id, objectType: r.object_type, objectId: r.object_id, rating: r.rating, labels: JSON.parse(r.labels_json || '[]'), note: r.note, createdAt: r.created_at, updatedAt: r.updated_at } : null;
    },
    patch: (fid, patch) => {
      const db = seedIfEmpty();
      const r = (db.object_feedbacks || []).find((x) => x.id === fid);
      if (!r) return null;
      const now = new Date().toISOString();
      if (patch.rating !== undefined) r.rating = patch.rating;
      if (patch.labels !== undefined) r.labels_json = JSON.stringify(patch.labels || []);
      if (patch.note !== undefined) r.note = patch.note;
      r.updated_at = now;
      saveDb(db);
      return { id: r.id, objectType: r.object_type, objectId: r.object_id, rating: r.rating, labels: JSON.parse(r.labels_json || '[]'), note: r.note, createdAt: r.created_at, updatedAt: now };
    },
    list: ({ limit = 50 } = {}) => { const db = seedIfEmpty(); return (db.object_feedbacks || []).slice(-limit).reverse().map((r) => ({ id: r.id, objectType: r.object_type, objectId: r.object_id, rating: r.rating, labels: JSON.parse(r.labels_json || '[]'), note: r.note, createdAt: r.created_at, updatedAt: r.updated_at })); },
  },
  managementPreferences: {
    read(actor) {
      if(!validManageId(actor))return {ok:false,code:'invalid_actor'};
      try{const db=fs.existsSync(DB_PATH)?JSON.parse(fs.readFileSync(DB_PATH,'utf8')):emptyDb();if(!db||typeof db!=='object'||Array.isArray(db))throw Error('corrupt');const rows=db.owner_preferences??[];if(!Array.isArray(rows))throw Error('corrupt');const row=rows.find(r=>r.owner_id===managementPartition(actor)&&r.id==='state');const state=row?.management_state_json!=null?validateManagement(JSON.parse(row.management_state_json),actor):emptyManagement(actor);return {ok:true,state:structuredClone(state),snapshot:managementSnapshot(state)};}catch{return {ok:false,code:'storage_error',status:503};}
    },
    compareAndSet(input) {
      if(!validManageId(input?.actor))return {ok:false,code:'invalid_actor'};
      if(process.env.MANAGE_JSON_ISOLATED_TEST!=='1')return {ok:false,code:'manage.sqlite_required',status:503};
      try{return withFileLock(DB_PATH,()=>{const db=fs.existsSync(DB_PATH)?JSON.parse(fs.readFileSync(DB_PATH,'utf8')):emptyDb();if(!db||typeof db!=='object'||Array.isArray(db))throw Error('corrupt');db.owner_preferences??=[];if(!Array.isArray(db.owner_preferences))throw Error('corrupt');const partition=managementPartition(input.actor);const row=db.owner_preferences.find(r=>r.owner_id===partition&&r.id==='state');const state=row?.management_state_json!=null?validateManagement(JSON.parse(row.management_state_json),input.actor):emptyManagement(input.actor);const result=commitManagement(state,input);if(result.ok&&result.changed){const next={owner_id:partition,id:'state',text:'',created_at:row?.created_at??result.state.updatedAt,updated_at:result.state.updatedAt,management_state_json:JSON.stringify(result.state)};db.owner_preferences=db.owner_preferences.filter(r=>!(r.owner_id===partition&&r.id==='state'));db.owner_preferences.push(next);const written=persistStateAtomic(DB_PATH,db);if(!written.ok)return {ok:false,code:'storage_error',status:503};}return result;});}catch{return {ok:false,code:'storage_error',status:503};}
    },
  },
  // G1 调度与心跳（2026-12-11）：与 sqlite 同口径的 loopArtifacts 面。
  // JSON 后端没有 tomorrow_events 权威表；事件读取按 legacy events 行尽力映射（没有就是空），写建议/快照走 app.db.json。
  loopArtifacts: {
    eventActors({ limit = 500 } = {}) {
      const db = seedIfEmpty();
      const actors = [...new Set((db.events || []).map((row) => row && (row.actor || row.owner_id)).filter((actor) => loopActorKey(actor)))].sort();
      return actors.slice(0, clampLoopLimit(limit));
    },
    pendingEvents(actor, { sinceIso = '', limit = 500 } = {}) {
      if (!loopActorKey(actor)) return [];
      const db = seedIfEmpty();
      const used = new Set((db.loop_bundle_events || []).filter((row) => row && row.actor === actor).map((row) => row.event_id));
      const rows = (db.events || [])
        .filter((row) => row && (row.actor || row.owner_id) === actor && row.deleted_at == null && String(row.recorded_at || '') >= String(sinceIso || '') && !used.has(row.event_id || row.id))
        .sort((a, b) => String(b.recorded_at || '').localeCompare(String(a.recorded_at || '')))
        .slice(0, clampLoopLimit(limit));
      return rows.map((row) => ({ eventId: row.event_id || row.id, identityKey: row.identity_key, channel: row.channel, recordedAt: row.recorded_at }));
    },
    insertBundles(rows = []) {
      const db = seedIfEmpty();
      db.loop_bundles ||= [];
      db.loop_bundle_events ||= [];
      const ids = new Set(db.loop_bundles.map((row) => row.bundle_id));
      let inserted = 0, skipped = 0;
      for (const input of Array.isArray(rows) ? rows : []) {
        const row = normalizeBundleRow(input);
        if (!row || ids.has(row.bundleId)) { skipped += 1; continue; }
        ids.add(row.bundleId);
        db.loop_bundles.push({
          bundle_id: row.bundleId, actor: row.actor, bundle_key: row.key, person: row.person, topic: row.topic,
          event_count: row.eventCount, channels_json: JSON.stringify(row.channels), relation_reason: row.relationReason,
          note: row.note, window_start: row.windowStart, window_end: row.windowEnd, created_at: row.createdAt,
          run_id: row.runId, mode: row.mode,
        });
        for (const eventId of row.eventIds) db.loop_bundle_events.push({ bundle_id: row.bundleId, actor: row.actor, event_id: eventId });
        inserted += 1;
      }
      if (inserted) saveDb(db);
      return { inserted, skipped };
    },
    listBundles({ actor = null, limit = 20 } = {}) {
      const db = seedIfEmpty();
      const rows = (db.loop_bundles || [])
        .filter((row) => !loopActorKey(actor) || row.actor === actor)
        .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
        .slice(0, clampLoopLimit(limit));
      return rows.map((row) => ({
        ...mapBundleRow(row),
        eventIds: (db.loop_bundle_events || []).filter((link) => link.bundle_id === row.bundle_id).map((link) => link.event_id),
      }));
    },
    thresholdSnapshots(day, { limit = 500 } = {}) {
      const db = seedIfEmpty();
      return (db.threshold_snapshots || []).filter((row) => row.day === day).sort((a, b) => String(a.actor).localeCompare(String(b.actor)))
        .slice(0, clampLoopLimit(limit)).map(mapThresholdRow);
    },
    insertThresholdSnapshot(input) {
      const row = normalizeThresholdRow(input);
      if (!row) return { ok: false, code: 'invalid_input', inserted: false };
      const db = seedIfEmpty();
      db.threshold_snapshots ||= [];
      if (db.threshold_snapshots.some((existing) => existing.actor === row.actor && existing.day === row.day)) {
        return { ok: true, inserted: false, snapshotId: row.snapshotId };
      }
      db.threshold_snapshots.push({
        snapshot_id: row.snapshotId, actor: row.actor, day: row.day, shadow: row.shadow ? 1 : 0, applied: row.applied ? 1 : 0,
        thresholds_json: JSON.stringify(row.thresholds), signals_json: JSON.stringify(row.signals), created_at: row.createdAt,
        applied_at: row.appliedAt, run_id: row.runId,
      });
      saveDb(db);
      return { ok: true, inserted: true, snapshotId: row.snapshotId };
    },
    latestAppliedThreshold(actor, { day = '' } = {}) {
      if (!loopActorKey(actor)) return null;
      const db = seedIfEmpty();
      const rows = (db.threshold_snapshots || [])
        .filter((row) => row.actor === actor && row.applied === 1 && (!day || row.day <= day))
        .sort((a, b) => String(b.day).localeCompare(String(a.day)));
      return mapThresholdRow(rows[0] || null);
    },
    listThresholdSnapshots({ actor = null, limit = 20 } = {}) {
      const db = seedIfEmpty();
      const rows = (db.threshold_snapshots || [])
        .filter((row) => !loopActorKey(actor) || row.actor === actor)
        .sort((a, b) => String(b.day).localeCompare(String(a.day)) || String(b.created_at).localeCompare(String(a.created_at)));
      return rows.slice(0, clampLoopLimit(limit)).map(mapThresholdRow);
    },
  },
  explicitPrefs: {
    create: ({ id, ownerId, text, createdAt, updatedAt }) => {
      const db = seedIfEmpty();
      if (!db.preferences) db.preferences = [];
      const i = db.preferences.findIndex((x) => x.id === id);
      const row = { id, owner_id: ownerId, text, created_at: createdAt || new Date().toISOString(), updated_at: updatedAt || new Date().toISOString() };
      if (i >= 0) db.preferences[i] = row; else db.preferences.push(row);
      saveDb(db); return { ok: true, id };
    },
    get: (id) => { const db = seedIfEmpty(); const r = (db.preferences || []).find((x) => x.id === id); return r ? { id: r.id, ownerId: r.owner_id, text: r.text, createdAt: r.created_at, updatedAt: r.updated_at } : null; },
    listByOwner: (ownerId) => { const db = seedIfEmpty(); return (db.preferences || []).filter((x) => x.owner_id === ownerId).sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at))).map((r) => ({ id: r.id, ownerId: r.owner_id, text: r.text, createdAt: r.created_at, updatedAt: r.updated_at })); },
    updateText: ({ id, ownerId, text, updatedAt }) => { const db = seedIfEmpty(); const t = (db.preferences || []).find((x) => x.id === id && x.owner_id === ownerId); if (!t) return { ok: false }; t.text = text; t.updated_at = updatedAt || new Date().toISOString(); saveDb(db); return { ok: true }; },
    remove: ({ id, ownerId }) => { const db = seedIfEmpty(); const before = (db.preferences || []).length; db.preferences = (db.preferences || []).filter((x) => !(x.id === id && x.owner_id === ownerId)); const removed = db.preferences.length !== before; if (removed) saveDb(db); return { ok: true, removed }; },
  },
  runs: {
    create:({id,operationId,actor,text,payloadHash,status,memoryRefs=[],draft=null,draftVersion=0,plannerMode='rule',providerRequestId=null,taskId=null,resultRef=null,error=null,createdAt,updatedAt})=>{
      const db=seedIfEmpty();db.runs ||= [];
      if(db.runs.some(r=>r.id===id||r.operation_id===operationId))return {ok:true,id,created:false};
      db.runs.push({id,operation_id:operationId,actor,text,payload_hash:payloadHash,status,memory_refs_json:JSON.stringify(memoryRefs),draft_json:draft?JSON.stringify(draft):null,draft_version:draftVersion,planner_mode:plannerMode,provider_request_id:providerRequestId,task_id:taskId,result_ref:resultRef,error,created_at:createdAt||new Date().toISOString(),updated_at:updatedAt||new Date().toISOString()});saveDb(db);return {ok:true,id,created:true};
    },
    get:id=>mapFrozenRun((seedIfEmpty().runs||[]).find(r=>r.id===id)),
    getByOperation:operationId=>mapFrozenRun((seedIfEmpty().runs||[]).find(r=>r.operation_id===operationId)),
    listRecent:(limit=5)=>(seedIfEmpty().runs||[]).slice(-limit).reverse().map(mapFrozenRun),
    setDraft:({id,expectedVersion,draft,plannerMode,providerRequestId=null,revisionId=null,revisionHash=null})=>{
      const db=seedIfEmpty(),r=(db.runs||[]).find(x=>x.id===id);if(!r||(r.draft_version||0)!==expectedVersion||!['accepted','previewing','awaiting_confirm'].includes(r.status))return {ok:false};
      Object.assign(r,{draft_json:JSON.stringify(draft),draft_version:(r.draft_version||0)+1,planner_mode:plannerMode,provider_request_id:providerRequestId,last_revision_id:revisionId,last_revision_hash:revisionHash,status:'previewing',error:null,updated_at:new Date().toISOString()});saveDb(db);return {ok:true};
    },
    claimDraft:({id,draftVersion,taskId,queuedTask})=>{
      const db=seedIfEmpty();
      const run=(db.runs||[]).find(row=>row.id===id);
      if(!run||(run.draft_version||0)!==draftVersion||!['previewing','awaiting_confirm'].includes(run.status))return {ok:false};
      const now=new Date().toISOString();
      if(queuedTask){
        db.tasks??=[];
        const exists=db.tasks.some(task=>task&&task.id===taskId);
        // 10 积压水位（与 sqlite 同口径）：内联物化任务同样过闸——复用既有任务（不占新积压）不设闸；
        // 仅新建行受闸，超限在写盘前显式拒绝（runs 不落 executing，等价 sqlite 事务整体回滚），不静默丢弃。
        if(!exists){
          const cap=backlogCapOf(null);
          if(cap!==null){
            const counts=backlogCountsOf(db.tasks);
            if(counts.backlog>=cap){
              return {ok:false,code:'queue_capacity_exceeded',status:409,cap,...counts,error:'未完成任务积压已达上限 '+cap};
            }
          }
        }
        const previous = db.tasks.find(task => task.id === taskId);
        if (previous?.status === 'failed') {
          Object.assign(previous, { status: 'queued', result_json: null, lease_until: null, lease_token: null, worker_id: null });
          if (!validTaskVersion(previous.version)) previous.version = 1; // 写路径补基线（非内容推进）
        }
        if(!exists)db.tasks.push({
          object:'task',id:taskId,name:queuedTask.name,description:queuedTask.description,
          status:'queued',taskType:'plan',labels:['tomorrow-plan'],outputFiles:[],
          conversationId:null,threadId:null,createdAt:now,version:1,updatedAt:now,
        });
      }
      run.status='executing';
      run.task_id=taskId;
      run.updated_at=now;
      saveDb(db);
      return {ok:true};
    },
    failGeneration:({id,error})=>{const db=seedIfEmpty(),r=(db.runs||[]).find(x=>x.id===id);if(!r||r.status!=='accepted'||(r.draft_version||0)!==0)return {ok:false};r.status='failed';r.error=error;saveDb(db);return {ok:true};},
    // R1（2026-12-13 DSH）：JSON 后端同样按 draftVersion + 状态取消（单进程写盘前完成比对，等价原子）。
    cancelIfDraft:({id,draftVersion})=>{
      const db=seedIfEmpty();
      const run=(db.runs||[]).find(row=>row.id===id);
      if(!run||(run.draft_version||0)!==draftVersion)return {ok:false};
      if(['succeeded','failed','cancelled'].includes(run.status))return {ok:false};
      if(run.status==='executing'&&run.task_id)return {ok:false};
      run.status='cancelled';run.updated_at=new Date().toISOString();saveDb(db);
      return {ok:true};
    },
    updateStatus:({id,status,taskId,resultRef,error,updatedAt})=>{
      const db=seedIfEmpty(),cur=(db.runs||[]).find(r=>r.id===id);if(!cur)return {ok:false};
      if(taskId!==undefined)cur.task_id=taskId;if(resultRef!==undefined)cur.result_ref=resultRef;if(error!==undefined)cur.error=error;cur.status=status;cur.updated_at=updatedAt||new Date().toISOString();saveDb(db);return {ok:true};
    },
  },
  feedback: {
    add: (widgetId, kind, payload) => {
      const db = seedIfEmpty();
      db.feedbacks.push({ id: ++db.seq, widget_id: widgetId, kind, payload_json: JSON.stringify(payload || {}), created_at: new Date().toISOString() });
      saveDb(db);
      return { ok: true };
    },
    list: () => { const db = seedIfEmpty(); return db.feedbacks; },
  },
  tasks: {
    create: ({ id, name, description = '', status = null, taskType = null, labels = [], outputFiles = [], conversationId = null, threadId = null, createdAt, dueAt, duePrecision, version, updatedAt, ownerId = null, maxQueued }) => {
      // ownerId 仅为与 sqlite StorePort 形状兼容；JSON 后端无 owner 分区。
      return withFileLock(DB_PATH, () => {
        const db = seedIfEmpty();
        db.tasks ||= [];
        const existing = findTaskById(db, id);
        if (existing) return { ok: true, id, created: false, version: taskVersionOf(existing) }; // 不覆写用户编辑/已有合法版本
        // 10 积压水位：幂等命中（同 id 重放）先于计数——重放不占新积压、不拒绝；
        // 新行 status 属未终态（queued/running）才受积压约束；超限显式拒绝（与 sqlite 同 shape），绝不静默截断。
        const cap = backlogCapOf(maxQueued);
        const addsBacklog = status === 'queued' || status === 'running';
        if (cap !== null && addsBacklog) {
          const counts = backlogCountsOf(db.tasks);
          if (counts.backlog >= cap) {
            return { ok: false, id, created: false, code: 'queue_capacity_exceeded', status: 409, cap, ...counts, error: '未完成任务积压已达上限 ' + cap + '（queued ' + counts.queued + ' / running ' + counts.running + '），请先处理或对账' };
          }
        }
        const now = createdAt || new Date().toISOString();
        // 接缝③+①：create 默认 1 号内容基线；显式合法 version 保留，非法回落 1（与 sqlite 一致）。
        const safeVersion = validTaskVersion(version) ? version : 1;
        const safeDue = dueAt === null || Number.isFinite(dueAt) ? (dueAt ?? null) : null;
        const safePrecision = normalizeDuePrecision(duePrecision);
        const row = { object: 'task', id, conversationId, name, description, status, taskType, threadId, labels: labels || [], outputFiles: outputFiles || [], createdAt: now, version: safeVersion, updatedAt: updatedAt || now };
        if (safeDue !== null) row.dueAt = safeDue;
        if (safePrecision !== null) row.duePrecision = safePrecision;
        db.tasks.push(row);
        saveDb(db);
        return { ok: true, id, created: true, version: safeVersion };
      }, { waitMs: 2000 });
    },
    get: (id) => { const db = seedIfEmpty(); return (db.tasks || []).find((x) => x.id === id) || null; },
    claimQueued: (opts = {}) => {
      // 认领只迁移状态/租约，不推进内容版本；写锁内读取避免与并发认领重复。
      return withFileLock(DB_PATH, () => {
        const db = seedIfEmpty();
        const now = Number.isFinite(opts.now) ? opts.now : Date.now();
        const leaseMs = Number.isFinite(opts.leaseMs) && opts.leaseMs > 0 ? opts.leaseMs : 60000;
        const workerId = opts.workerId || 'w1';
        const taskId = opts.taskId;
        // 6 attempt 闸（与 sqlite 同口径）：maxAttempts（正整数）激活时 attempt 已达上限的行不可再认领——
        // taskId 指定则整体返回 null（同「不可认领」）；FIFO 则跳过封顶行取下一个。缺省/非法值不设闸。
        const maxAttempts = Number.isInteger(opts.maxAttempts) && opts.maxAttempts >= 1 ? opts.maxAttempts : null;
        const t = (db.tasks || []).find((x) => (taskId ? x.id === taskId : true) && (x.status === 'queued' || x.status === 'running') && (!x.lease_until || x.lease_until < now) && (maxAttempts === null || (x.attempt || 0) < maxAttempts));
        if (!t) return null;
        t.status = 'running'; t.attempt = (t.attempt || 0) + 1; t.lease_until = now + leaseMs; t.lease_token = randomUUID(); t.worker_id = workerId;
        saveDb(db); return { ...t };
      }, { waitMs: 2000 });
    },
    // 5 租约 reaper（JSON 侧与 sqlite 同口径）：扫描 running 且 lease_until 已过期（< now）的任务 →
    // 原子回收为 queued（清租约/worker），返回 {ok,reaped,taskIds}。JSON 后端无 attempt 台账表，
    // 只做状态回收不写事件（同其不实现 H1 台账的整体口径）；未过期/非 running 行不动。
    reapExpiredLeases: ({ now = Date.now() } = {}) => {
      return withFileLock(DB_PATH, () => {
        const db = seedIfEmpty();
        const t = Number.isFinite(now) ? now : Date.now();
        const stamp = new Date().toISOString();
        const taskIds = [];
        for (const task of (db.tasks || [])) {
          if (!task || task.status !== 'running' || task.lease_until == null || !(task.lease_until < t)) continue;
          task.status = 'queued';
          task.lease_until = null;
          task.lease_token = null;
          task.worker_id = null;
          task.updatedAt = stamp;
          taskIds.push(task.id);
        }
        if (taskIds.length) saveDb(db);
        return { ok: true, reaped: taskIds.length, taskIds };
      }, { waitMs: 2000 });
    },
    heartbeat: ({ taskId, leaseToken, now = Date.now(), leaseMs = 60000 } = {}) => {
      // 心跳只续租约，不推进内容版本、不写 updatedAt（与 sqlite 对齐）。
      return withFileLock(DB_PATH, () => {
        const db = seedIfEmpty();
        const t = (db.tasks || []).find((x) => x.id === taskId && x.lease_token === leaseToken && x.status === 'running' && x.lease_until >= now);
        if (!t) return { ok: false };
        t.lease_until = now + leaseMs; saveDb(db); return { ok: true };
      }, { waitMs: 2000 });
    },
    checkpoint: ({ taskId, leaseToken, data, now = Date.now() } = {}) => {
      // checkpoint 是内容写入 → 内容变化时权威版本 +1；同值不写、版本不变（与 sqlite 对齐）。
      if (data === undefined) return { ok: true, changed: false };
      return withFileLock(DB_PATH, () => {
        const db = seedIfEmpty();
        const t = findLeasedTask(db, { taskId, leaseToken, now });
        if (!t) return { ok: false };
        const changed = !sameStructuredJson(t.checkpoint_json ?? null, data);
        if (!changed) return { ok: true, changed: false, version: taskVersionOf(t) };
        t.checkpoint_json = JSON.stringify(data);
        t.version = validTaskVersion(t.version) ? t.version + 1 : 1;
        t.updatedAt = new Date().toISOString();
        saveDb(db); return { ok: true, changed: true, version: t.version };
      }, { waitMs: 2000 });
    },
    finishRun: ({ taskId, leaseToken, status, result, now = Date.now() } = {}) => {
      // 8 状态机封口（与 sqlite 同口径）：finishRun 只允许 running → succeeded/failed/queued(可重试回落)/
      // needs_reconciliation(对账)；白名单外（含 5 态以外任意值）一律 409 拒绝不落库、租约保留。
      if (!legalTaskStatusTransition('running', status)) {
        return { ok: false, code: 'invalid_status_transition', status: 409, from: 'running', to: status, taskId };
      }
      // result（非空生成内容）变化 → 权威版本 +1；空 result 的状态回落不推进（与 sqlite 对齐）。
      return withFileLock(DB_PATH, () => {
        const db = seedIfEmpty();
        const t = findLeasedTask(db, { taskId, leaseToken, now });
        if (!t) return { ok: false };
        const resultJson = result === undefined || result === null ? null : JSON.stringify(result);
        const contentChanged = resultJson !== null && !sameStructuredJson(t.result_json, result);
        const storeChanged = t.status !== status || (t.result_json ?? null) !== resultJson || t.lease_until != null || t.lease_token != null || t.worker_id != null;
        if (!storeChanged) return { ok: true, changed: false, version: taskVersionOf(t) };
        t.status = status; t.result_json = resultJson; t.lease_until = null; t.lease_token = null; t.worker_id = null;
        if (contentChanged) t.version = validTaskVersion(t.version) ? t.version + 1 : 1;
        else if (!validTaskVersion(t.version)) t.version = 1;
        t.updatedAt = new Date().toISOString();
        saveDb(db); return { ok: true, changed: contentChanged, version: taskVersionOf(t) };
      }, { waitMs: 2000 });
    },
    update: (id, patch, ownerId = null, options = {}) => {
      const input = patch && typeof patch === 'object' ? patch : {};
      const expectedVersion = expectedVersionOfTaskPatch(input, options);
      if (expectedVersion !== undefined && (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1)) {
        return { ok: false, code: 'invalid_expected_version', status: 400, id };
      }
      return withFileLock(DB_PATH, () => {
        const db = seedIfEmpty();
        db.tasks ||= [];
        const t = findTaskById(db, id);
        if (!t) return { ok: false, error: 'not found', code: 'not_found', status: 404, id };
        const currentVersion = taskVersionOf(t);
        // CAS 先于同值判定：陈旧 expectedVersion 即使内容相同也必须 409，不能用同值绕过。
        if (expectedVersion !== undefined) {
          if (currentVersion === null) return { ok: false, code: 'task_version_unavailable', status: 409, id };
          if (expectedVersion !== currentVersion) return { ok: false, code: 'version_conflict', status: 409, id, currentVersion };
        }
        const now = new Date().toISOString();
        let contentChanged = false;
        let changed = false;
        if (input.name !== undefined) {
          if (input.name === null) return { ok: false, code: 'invalid_input', status: 400, id, error: 'name cannot be null' };
          if (t.name !== input.name) { t.name = input.name; contentChanged = true; changed = true; }
        }
        if (input.description !== undefined && t.description !== input.description) { t.description = input.description; contentChanged = true; changed = true; }
        if (input.status !== undefined && t.status !== input.status) {
          // 8 状态机封口（与 sqlite 同口径）：5 态之间的 status 补丁必须走合法流转白名单，
          // 非法转换显式拒绝（409）；非 5 态的历史/扩展状态值（如 'stuck'）不属执行轴矩阵管辖，原样透传。
          const fromInEnum = TASK_EXECUTION_STATUSES.includes(t.status);
          const toInEnum = TASK_EXECUTION_STATUSES.includes(input.status);
          if (fromInEnum && toInEnum && !legalTaskStatusTransition(t.status, input.status)) {
            return { ok: false, code: 'invalid_status_transition', status: 409, id, from: t.status, to: input.status };
          }
          t.status = input.status; changed = true;
        }
        if (input.disposition !== undefined && input.disposition !== t.disposition) {
          t.disposition = input.disposition;
          if (input.disposition === 'done') t.completedAt = now; else delete t.completedAt;
          changed = true;
        }
        // dueAt/freshUntil：任务级到期时间与时效（有限数字 epoch ms 或 null；null 按契约清空）。
        for (const key of ['dueAt', 'freshUntil']) {
          if (input[key] === undefined) continue;
          if (input[key] !== null && !Number.isFinite(input[key])) continue;
          if (t[key] !== input[key]) { t[key] = input[key]; changed = true; }
        }
        // duePrecision：到期时间精度（四值枚举，null 清空）。非法值不落库；与 dueAt 同属时间元数据，不推进内容版本。
        if (input.duePrecision !== undefined) {
          const nextPrecision = input.duePrecision === null ? null : normalizeDuePrecision(input.duePrecision);
          if (input.duePrecision === null || nextPrecision !== null) {
            if ((t.duePrecision ?? null) !== nextPrecision) {
              if (nextPrecision === null) delete t.duePrecision; else t.duePrecision = nextPrecision;
              changed = true;
            }
          }
        }
        if (!changed) return { ok: true, id, changed: false, version: currentVersion };
        if (contentChanged) t.version = validTaskVersion(t.version) ? t.version + 1 : 1;
        else if (!validTaskVersion(t.version)) t.version = 1;
        t.updatedAt = now;
        saveDb(db);
        return { ok: true, id, changed: true, contentChanged, version: taskVersionOf(t) };
      }, { waitMs: 2000 });
    },
    // D-02 修复（2026-12-07）：处置轴原子 CAS——读-判-写在同一把文件锁内完成。
    // 背景：applyDisposition 之前是「get → nextStatus → update」三步，读到 pending 后若 worker 写完
    // succeeded / 另一用户先标 done，cancel 的盲写会把别人刚写的结果覆盖掉（审计 D-02）。
    // 本方法把调用方刚读到的快照（disposition/status/version）当期望值，在锁内重读并逐项比对；
    // 任一不符 → 409 且不写（state_conflict/version_conflict）。处置轴写入不推进内容版本（沿用批次A契约）。
    compareAndSetDisposition: (input = {}) => {
      const { id, ownerId = null, disposition } = input; // ownerId 仅为 StorePort 形状兼容，JSON 后端无 owner 分区
      if (typeof disposition !== 'string' || !TASK_DISPOSITIONS.includes(disposition)) {
        return { ok: false, id, code: 'invalid_input', status: 400, error: 'disposition invalid' };
      }
      if (input.status !== undefined && (typeof input.status !== 'string' || !input.status.trim())) {
        return { ok: false, id, code: 'invalid_input', status: 400, error: 'status invalid' };
      }
      const expectedVersion = input.expectedVersion;
      if (expectedVersion !== undefined && (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1)) {
        return { ok: false, id, code: 'invalid_expected_version', status: 400 };
      }
      return withFileLock(DB_PATH, () => {
        const db = seedIfEmpty();
        const t = findTaskById(db, id);
        if (!t) return { ok: false, id, error: 'not found', code: 'not_found', status: 404 };
        const currentVersion = taskVersionOf(t);
        // CAS 先于写入：期望不满足就是并发改动，绝不覆盖。
        if (expectedVersion !== undefined) {
          if (currentVersion === null) return { ok: false, id, code: 'task_version_unavailable', status: 409 };
          if (expectedVersion !== currentVersion) return { ok: false, id, code: 'version_conflict', status: 409, currentVersion };
        }
        const currentDisposition = t.disposition || 'pending';
        const currentStatus = t.status ?? null;
        if (Object.hasOwn(input, 'expectedDisposition') && currentDisposition !== (input.expectedDisposition || 'pending')) {
          return { ok: false, id, code: 'state_conflict', status: 409, currentDisposition, currentStatus };
        }
        if (Object.hasOwn(input, 'expectedStatus') && currentStatus !== (input.expectedStatus ?? null)) {
          return { ok: false, id, code: 'state_conflict', status: 409, currentDisposition, currentStatus };
        }
        const now = new Date().toISOString();
        let changed = false;
        if (t.disposition !== disposition) {
          t.disposition = disposition;
          if (disposition === 'done') t.completedAt = now; else delete t.completedAt;
          changed = true;
        }
        if (input.status !== undefined && t.status !== input.status) { t.status = input.status; changed = true; }
        if (input.clearLease) {
          // cancel 是唯一跨轴动作：终态写完后清租约，reaper（只扫 running）不再留下悬挂行。
          if (t.lease_until != null || t.lease_token != null || t.worker_id != null) {
            t.lease_until = null; t.lease_token = null; t.worker_id = null; changed = true;
          }
        }
        if (!changed) return { ok: true, id, changed: false, version: currentVersion };
        if (!validTaskVersion(t.version)) t.version = 1;
        t.updatedAt = now;
        saveDb(db);
        return { ok: true, id, changed: true, version: taskVersionOf(t) };
      }, { waitMs: 2000 });
    },
    // D-01 修复（2026-12-07）：任务页「改时间」原子 CAS。之前 dueAt 走通用 update + expectedVersion，
    // 但 dueAt 不推进 version → 客户端的 expectedVersion 永远等于当前版本，两次并发改时间都会成功
    // （后写覆盖先写、永不 409；审计 D-01「CAS 空转」）。本方法在锁内：校验 expectedVersion →
    // 确认任务仍可改期（done/cancelled 终态拒绝）→ 写 dueAt，并把这次用户改期当作一次显式修订推进
    // 内容版本（+1），后续带旧版本的改时间因此必然 409，不会再静默覆盖。
    // 说明：内部系统写 dueAt（推送延后等）仍走通用 update，不推进版本（批次A契约不变）。
    rescheduleDueAt: (input = {}) => {
      const { id, ownerId = null, dueAt, expectedVersion, now = Date.now() } = input; // ownerId 仅形状兼容
      if (dueAt !== null && !Number.isFinite(dueAt)) return { ok: false, id, code: 'invalid_input', status: 400, error: 'dueAt invalid' };
      if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1) return { ok: false, id, code: 'invalid_expected_version', status: 400 };
      return withFileLock(DB_PATH, () => {
        const db = seedIfEmpty();
        const t = findTaskById(db, id);
        if (!t) return { ok: false, id, error: 'not found', code: 'not_found', status: 404 };
        const currentVersion = taskVersionOf(t);
        if (currentVersion === null) return { ok: false, id, code: 'task_version_unavailable', status: 409 };
        if (expectedVersion !== currentVersion) return { ok: false, id, code: 'version_conflict', status: 409, currentVersion };
        const currentDisposition = t.disposition || 'pending';
        if (currentDisposition === 'done' || currentDisposition === 'cancelled') {
          return { ok: false, id, code: 'illegal_transition', status: 409, currentDisposition };
        }
        const currentDue = t.dueAt ?? null;
        // 用户手选具体时间（datetime-local / 改期接口）→ 精度=minute（清空时间则清精度）。
        const nextPrecision = dueAt === null ? null : 'minute';
        if (currentDue === dueAt && (t.duePrecision ?? null) === nextPrecision) return { ok: true, id, changed: false, version: currentVersion, dueAt };
        t.dueAt = dueAt;
        if (dueAt === null) delete t.duePrecision; else t.duePrecision = nextPrecision;
        t.version = currentVersion + 1;
        t.updatedAt = new Date(now).toISOString();
        saveDb(db);
        return { ok: true, id, changed: true, version: currentVersion + 1, dueAt };
      }, { waitMs: 2000 });
    },
    remove: (id) => {
      return withFileLock(DB_PATH, () => {
        const db = seedIfEmpty();
        const before = (db.tasks || []).length;
        db.tasks = (db.tasks || []).filter((x) => x.id !== id);
        const removed = db.tasks.length !== before;
        if (removed) saveDb(db);
        return { ok: true, removed };
      }, { waitMs: 2000 });
    },
    receipts: {
      create: ({ id, taskId, attempt, leaseToken, operationId, status, resultRef = null, error = null, createdAt }) => {
        return withFileLock(DB_PATH, () => {
          const db = seedIfEmpty();
          if (!db.receipts) db.receipts = [];
          const i = db.receipts.findIndex((x) => x.id === id);
          const row = { id, task_id: taskId, attempt, lease_token: leaseToken, operation_id: operationId, status, result_ref: resultRef, error, created_at: createdAt || new Date().toISOString() };
          if (i >= 0) db.receipts[i] = row; else db.receipts.push(row);
          saveDb(db); return { ok: true, id };
        }, { waitMs: 2000 });
      },
      listByTask: (taskId) => {
        const db = seedIfEmpty();
        return (db.receipts || []).filter((x) => x.task_id === taskId).sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))).map((r) => ({ id: r.id, taskId: r.task_id, attempt: r.attempt, leaseToken: r.lease_token, operationId: r.operation_id, status: r.status, resultRef: r.result_ref, error: r.error, createdAt: r.created_at }));
      },
    },
    list: () => {
      const db = seedIfEmpty();
      return (db.tasks || []);
    },
  },
  diaries: {
    list: () => {
      const db = seedIfEmpty();
      return (db.diaries || []);
    },
  },
  memories: {
    overview: () => {
      const db = seedIfEmpty();
      return (db.memories || []);
    },
  },
  flags: {
    list: () => { const db = seedIfEmpty(); return db.feature_flags.map((f) => ({ key: f.key, value: JSON.parse(f.value), valueType: f.value_type, source: f.source, defaultValue: JSON.parse(f.default_value) })); },
  },
  batchesWrite: {
    create: (batch) => {
      const db = seedIfEmpty();
      // 同一天同一 kind 覆盖（确定性：不产生重复批次）
      db.batches = db.batches.filter((b) => !(b.id.startsWith(batch.id.split('-').slice(0,3).join('-')) && b.kind === batch.kind));
      db.batches.push({ id: batch.id, kind: batch.kind, pushed_at: batch.pushedAt, is_read: 0, is_debug: 0, debug_run_id: null, show_in_feed: 1, title: null });
      db.widgets = db.widgets.filter((w) => w.batch_id !== batch.id);
      for (const w of batch.widgets) {
        db.widgets.push({ id: w.id, batch_id: batch.id, ord: w.order, manifest_json: JSON.stringify(w.manifest), bundle_hash: w.bundle.hash, bundle_bytes: w.bundle.bytes });
      }
      saveDb(db);
      return batch;
    },
  },
  wsTicket: {
    create: () => {
      const db = seedIfEmpty();
      const fx = readFixture('ws-ticket.json') || {};
      const now = Math.floor(Date.now() / 1000);
      const t = { jti: 'local_' + Math.random().toString(36).slice(2), user_id: 'local-user', lane: fx.trafficLane || 'baseline',
        capabilities: fx.clientCapabilities || '', issued_at: now, expires_at: now + 60 };
      db.ws_tickets.push(t); saveDb(db);
      return t;
    },
  },
};
