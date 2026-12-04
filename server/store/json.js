import {emptyManagement,managementSnapshot,validateManagement,commitManagement,managementPartition,validManageId} from './managementPreferences.js';
import {withFileLock} from '../tomorrow/fileLock.js';
import {persistStateAtomic} from '../../lib/atomicJson.js';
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
  fs.writeFileSync(DB_PATH, JSON.stringify(db, null, 2), 'utf8');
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
        const previous = db.tasks.find(task => task.id === taskId);
        if (previous?.status === 'failed') {
          Object.assign(previous, { status: 'queued', result_json: null, lease_until: null, lease_token: null, worker_id: null });
        }
        if(!db.tasks.some(task=>task.id===taskId))db.tasks.push({
          object:'task',id:taskId,name:queuedTask.name,description:queuedTask.description,
          status:'queued',taskType:'plan',labels:['tomorrow-plan'],outputFiles:[],
          conversationId:null,threadId:null,createdAt:now,
        });
      }
      run.status='executing';
      run.task_id=taskId;
      run.updated_at=now;
      saveDb(db);
      return {ok:true};
    },
    failGeneration:({id,error})=>{const db=seedIfEmpty(),r=(db.runs||[]).find(x=>x.id===id);if(!r||r.status!=='accepted'||(r.draft_version||0)!==0)return {ok:false};r.status='failed';r.error=error;saveDb(db);return {ok:true};},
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
    create: ({ id, name, description = '', status = null, taskType = null, labels = [], outputFiles = [], conversationId = null, threadId = null, createdAt }) => {
      const db = seedIfEmpty();
      if (!db.tasks) db.tasks = [];
      const row = { object: 'task', id, conversationId, name, description, status, taskType, threadId, labels: labels || [], outputFiles: outputFiles || [], createdAt: createdAt || new Date().toISOString() };
      const i = db.tasks.findIndex((x) => x.id === id);
      if (i >= 0) return { ok: true, id, created: false }; // 不覆写用户编辑
      db.tasks.push(row);
      saveDb(db);
      return { ok: true, id, created: true };
    },
    get: (id) => { const db = seedIfEmpty(); return (db.tasks || []).find((x) => x.id === id) || null; },
    claimQueued: (opts = {}) => {
      const db = seedIfEmpty();
      const now = Number.isFinite(opts.now) ? opts.now : Date.now();
      const leaseMs = Number.isFinite(opts.leaseMs) && opts.leaseMs > 0 ? opts.leaseMs : 60000;
      const workerId = opts.workerId || 'w1';
      const taskId = opts.taskId;
      const t = (db.tasks || []).find((x) => (taskId ? x.id === taskId : true) && (x.status === 'queued' || x.status === 'running') && (!x.lease_until || x.lease_until < now));
      if (!t) return null;
      t.status = 'running'; t.attempt = (t.attempt || 0) + 1; t.lease_until = now + leaseMs; t.lease_token = randomUUID(); t.worker_id = workerId;
      saveDb(db); return { ...t };
    },
    heartbeat: ({ taskId, leaseToken, now = Date.now(), leaseMs = 60000 } = {}) => {
      const db = seedIfEmpty();
      const t = (db.tasks || []).find((x) => x.id === taskId && x.lease_token === leaseToken && x.status === 'running' && x.lease_until >= now);
      if (!t) return { ok: false };
      t.lease_until = now + leaseMs; saveDb(db); return { ok: true };
    },
    checkpoint: ({ taskId, leaseToken, data, now = Date.now() } = {}) => {
      const db = seedIfEmpty();
      const t = (db.tasks || []).find((x) => x.id === taskId && x.lease_token === leaseToken && x.status === 'running' && x.lease_until >= now);
      if (!t) return { ok: false };
      t.checkpoint_json = JSON.stringify(data); saveDb(db); return { ok: true };
    },
    finishRun: ({ taskId, leaseToken, status, result, now = Date.now() } = {}) => {
      const db = seedIfEmpty();
      const t = (db.tasks || []).find((x) => x.id === taskId && x.lease_token === leaseToken && x.status === 'running' && x.lease_until >= now);
      if (!t) return { ok: false };
      t.status = status; t.result_json = result ? JSON.stringify(result) : null; t.lease_until = null; t.lease_token = null; t.worker_id = null;
      saveDb(db); return { ok: true };
    },
    update: (id, patch) => {
      const db = seedIfEmpty();
      const t = (db.tasks || []).find((x) => x.id === id);
      if (!t) return { ok: false, error: 'not found' };
      if (patch.name !== undefined) t.name = patch.name;
      if (patch.status !== undefined) t.status = patch.status;
      if (patch.description !== undefined) t.description = patch.description;
      if (patch.disposition !== undefined && patch.disposition !== t.disposition) {
        if (patch.disposition === 'done') t.completedAt = new Date().toISOString();
        else delete t.completedAt;
        t.disposition = patch.disposition;
      }
      // dueAt/freshUntil：任务级到期时间与时效（有限数字 epoch ms 或 null）。
      for (const key of ['dueAt', 'freshUntil']) {
        if (patch[key] === undefined) continue;
        if (patch[key] !== null && !Number.isFinite(patch[key])) continue;
        t[key] = patch[key];
      }
      saveDb(db);
      return { ok: true, id };
    },
    remove: (id) => { const db = seedIfEmpty(); const before = (db.tasks || []).length; db.tasks = (db.tasks || []).filter((x) => x.id !== id); if (db.tasks.length !== before) saveDb(db); return { ok: true, removed: db.tasks.length !== before }; },
    receipts: {
      create: ({ id, taskId, attempt, leaseToken, operationId, status, resultRef = null, error = null, createdAt }) => {
        const db = seedIfEmpty();
        if (!db.receipts) db.receipts = [];
        const i = db.receipts.findIndex((x) => x.id === id);
        const row = { id, task_id: taskId, attempt, lease_token: leaseToken, operation_id: operationId, status, result_ref: resultRef, error, created_at: createdAt || new Date().toISOString() };
        if (i >= 0) db.receipts[i] = row; else db.receipts.push(row);
        saveDb(db); return { ok: true, id };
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
