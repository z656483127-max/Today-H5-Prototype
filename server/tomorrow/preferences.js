// 批次B：显式偏好（持久化查看/修改/删除）。owner 由服务端 context 提供，body 不得授予。
import { randomUUID } from 'node:crypto';

export function mergeManagedPreferences(rows,state,{preferNewest=false}={}){
 const values=new Map((rows||[]).map(row=>[row.id,row]));
 for(const [id,row] of Object.entries(state.content.preferenceEntries||{})){
  if(row===null){values.delete(id);continue;}
  if(preferNewest){const prev=values.get(id);if(prev){const prevAt=Date.parse(prev.updatedAt||'');const rowAt=Date.parse(row.updatedAt||'');if(Number.isFinite(prevAt)&&Number.isFinite(rowAt)&&prevAt>rowAt)continue;}}
  values.set(id,row);
 }
 if(state.content.text)values.set('manage-text',{id:'manage-text',ownerId:state.owner,text:state.content.text,updatedAt:state.updatedAt});
 return [...values.values()];
}
// task-124：偏好双存储旁读/写入失败统一错误形状；读失败必须 fail-closed，不继续写、不误报成功。
function preferenceStorageFailure() {
  return { ok: false, code: 'storage_error', error: 'preference storage unavailable', status: 503 };
}
function prefStorageError() {
  const err = new Error('preference storage unavailable');
  err.code = 'storage_error'; err.status = 503;
  return err;
}

// task-120 P2-2：同一 source 判定。合并读口按 env 规则展示某 id 时，旧改/删入口必须命中同一来源：
//   · MANAGE_BYPASS=1：管理条目（含 manage-text）优先，其次旧表行；墓碑隐藏全部；
//   · MANAGE_BYPASS=0：读合并用 preferNewest（同 id 旧表更新者胜；并列/管理较新则管理胜），墓碑同样隐藏全部。
// 返回 {source:'legacy'|'managed'|null, legacy, managed, state, snapshot, receipts}；旧表行只认 ownerId===actor，避免跨 owner 误改/误删。
function managedPreferenceFor(state, id) {
  const content = state && state.content ? state.content : {};
  const entries = content.preferenceEntries || {};
  if (id === 'manage-text') {
    if (content.text) return { tombstone: false, row: { id: 'manage-text', ownerId: state.owner, text: content.text, updatedAt: state.updatedAt } };
    if (Object.hasOwn(entries, 'manage-text')) return entries['manage-text'] === null ? { tombstone: true, row: null } : { tombstone: false, row: entries['manage-text'] };
    return { tombstone: false, row: null };
  }
  if (Object.hasOwn(entries, id)) return entries[id] === null ? { tombstone: true, row: null } : { tombstone: false, row: entries[id] };
  return { tombstone: false, row: null };
}
function legacyPreferenceFor(taskStore, actor, id) {
  try {
    if (!taskStore || !taskStore.explicitPrefs || typeof taskStore.explicitPrefs.get !== 'function') return { ok: false };
    const row = taskStore.explicitPrefs.get(id);
    if (!row || (row.ownerId !== undefined && row.ownerId !== null && row.ownerId !== actor)) return { ok: true, row: null };
    return { ok: true, row };
  } catch { return { ok: false }; }
}
function visiblePreferenceSource(taskStore, actor, id) {
  // task-124：来源判定需要同时读取旧表与管理权威；任一读取抛错/返回非 ok 都必须 fail-closed 返回 503，
  // 绝不能把失败吞成「该侧无记录」后继续修改/删除或误报成功。
  const legacyRes = legacyPreferenceFor(taskStore, actor, id);
  if (!legacyRes.ok) return preferenceStorageFailure();
  const legacy = legacyRes.row;
  let state = null;
  let snapshot = null;
  let receipts = null;
  try {
    if (!taskStore || typeof taskStore.managementPreferences?.read !== 'function') return preferenceStorageFailure();
    const r = taskStore.managementPreferences.read(actor);
    if (!r || !r.ok || !r.state || !r.state.content || !r.snapshot) return preferenceStorageFailure();
    state = r.state; snapshot = r.snapshot; receipts = r.state.receipts || {};
  } catch { return preferenceStorageFailure(); }
  const managed = state ? managedPreferenceFor(state, id) : { tombstone: false, row: null };
  let source = null;
  if (managed.tombstone) source = null;
  else if (process.env.MANAGE_BYPASS === '1') source = managed.row ? 'managed' : (legacy ? 'legacy' : null);
  else if (managed.row) {
    if (!legacy) source = 'managed';
    else {
      const legacyAt = Date.parse(legacy.updatedAt || '');
      const managedAt = Date.parse(managed.row.updatedAt || '');
      // 与 mergeManagedPreferences(preferNewest) 完全同口径：旧表严格更新才保留旧表，并列时管理条目胜出。
      source = Number.isFinite(legacyAt) && Number.isFinite(managedAt) && legacyAt > managedAt ? 'legacy' : 'managed';
    }
  } else source = legacy ? 'legacy' : null;
  return { ok: true, source, legacy, managed, state, snapshot, receipts };
}
export function listPrefs(taskStore, actor) {
 let rows;
 try{rows=taskStore.explicitPrefs.listByOwner(actor);}catch{throw prefStorageError();}
  // task-124：合并读两来源任一失败都必须 fail-closed（抛 storage_error → 路由 503），不再吞掉管理读失败回退旧表。
  let r;
  try{r=taskStore.managementPreferences.read(actor);}catch{throw prefStorageError();}
  if(!r||!r.ok||!r.state||!r.state.content||!r.snapshot)throw prefStorageError();
  if(process.env.MANAGE_BYPASS==='1')return mergeManagedPreferences(rows,r.state);
  // 读回统一：即使管理总开关关闭，旧偏好读口也合并同一 owner 的管理偏好条目（如新用户入口的 adjust 文本），
  // 避免「写入成功但 GET 读不回」。同 id 冲突以较新的 updatedAt 为准（与 visiblePreferenceSource 同一口径）。
  return mergeManagedPreferences(rows,r.state,{preferNewest:true});
}

export function upsertPref(taskStore, { id, text, actor, expectedVersion, expectedHash, operationId }) {
  if(process.env.MANAGE_BYPASS==='1'){
   if(id){let exists=false;try{exists=listPrefs(taskStore,actor).some(row=>row.id===id);}catch{return preferenceStorageFailure();}if(!exists)return {ok:false,code:'not_found',error:'preference not found',status:404};}
   if(!operationId)return {ok:false,code:'version_required',error:'CAS version/hash/operationId required',status:409};
   const pid=id||'pref-'+operationId;
   let r;
   try{r=taskStore.managementPreferences.compareAndSet({actor,operationId,expectedVersion,expectedHash,payload:{type:'preferenceEntry',id:pid,text},nowMs:Date.now()});}catch{return preferenceStorageFailure();}
   if(!r||typeof r!=='object')return preferenceStorageFailure();
   const entries=r.ok?(r.snapshot.content.preferenceEntries||{}):{};
   const preference=r.ok?(entries[pid]??(pid==='manage-text'?{id:pid,ownerId:actor,text:r.snapshot.content.text,updatedAt:r.snapshot.updatedAt}:undefined)):undefined;
   return r.ok?{ok:true,preference,snapshot:r.snapshot,created:!id,modified:!!id}: {...r,error:r.code};
  }
  if (!actor) return { ok: false, error: 'actor required' };
  if (!text || !String(text).trim()) return { ok: false, error: 'text required' };
  const body = String(text).trim().slice(0, 500);
  if (id) {
    const view = visiblePreferenceSource(taskStore, actor, id);
    if (!view.ok) return preferenceStorageFailure();
    if (!view.source) return { ok: false, error: 'preference not found', status: 404 };
    if (view.source === 'legacy') {
      let r;
      try { r = taskStore.explicitPrefs.updateText({ id, ownerId: actor, text: body }); } catch { return preferenceStorageFailure(); }
      if (!r || !r.ok) return preferenceStorageFailure();
      let preference = null;
      try { preference = taskStore.explicitPrefs.get(id); } catch { preference = null; }
      if (!preference) preference = { id, ownerId: actor, text: body };
      return { ok: true, preference, modified: true };
    }
    // 合并列表里可见的记录来自管理权威（例如 adjust 的 manage-text 或开关曾开启时写入的条目）：
    // 关态旧改口同样走管理 CAS 写回（凭可选 expectedVersion/expectedHash；未带时以当前快照为基线），
    // 不再出现「列表能看到、按 id 改 404」或改旧表后被管理条目盖回去。
    const opId = operationId || ('pref-upd-' + randomUUID().slice(0, 12));
    const snap = view.snapshot;
    let cas;
    try {
      cas = taskStore.managementPreferences.compareAndSet({
        actor, operationId: opId,
        expectedVersion: expectedVersion ?? snap.version,
        expectedHash: expectedHash ?? snap.contentHash,
        payload: { type: 'preferenceEntry', id, text: body }, nowMs: Date.now(),
      });
    } catch { return preferenceStorageFailure(); }
    if (!cas || typeof cas !== 'object') return preferenceStorageFailure();
    if (!cas.ok) return { ...cas, error: cas.code || 'preference update failed', status: cas.status || (cas.code === 'version_conflict' ? 409 : cas.code === 'capability_denied' ? 403 : 503) };
    const entries = cas.snapshot.content.preferenceEntries || {};
    const preference = id === 'manage-text'
      ? { id: 'manage-text', ownerId: actor, text: cas.snapshot.content.text, updatedAt: cas.snapshot.updatedAt }
      : (entries[id] || { id, ownerId: actor, text: body, updatedAt: cas.snapshot.updatedAt });
    return { ok: true, preference, snapshot: cas.snapshot, modified: true };
  }
  const pid = 'pref-' + randomUUID().slice(0, 12);
  let r;
  try { r = taskStore.explicitPrefs.create({ id: pid, ownerId: actor, text: body }); } catch { return preferenceStorageFailure(); }
  if (!r || !r.ok) return preferenceStorageFailure();
  let preference = null;
  try { preference = taskStore.explicitPrefs.get(pid); } catch { preference = null; }
  if (!preference) preference = { id: pid, ownerId: actor, text: body };
  return { ok: true, preference, created: true };
}

export function deletePref(taskStore, { id, actor, expectedVersion, expectedHash, operationId }) {
  // 修（2026-12-12 DSH）：经典版设置项（setting-*：主题/字号/语音）不可经偏好接口删除。
  // 前端 Preferences.jsx 已拦截；后端此前直接删 → API 级可删掉经典版设置（实测 setting-theme 被删）。
  // 设置项只能经 POST /api/tomorrow/settings 修改，删除一律 403（防御深度）。
  if (typeof id === 'string' && id.startsWith('setting-')) {
    return { ok: false, code: 'preference_protected', error: '设置项不可删除（请用设置接口修改）', status: 403 };
  }
  if(process.env.MANAGE_BYPASS==='1'){
   if(!id)return {ok:false,code:'invalid_input',error:'id required',status:400};
   if(!operationId)return {ok:false,code:'version_required',error:'CAS version/hash/operationId required',status:409};
   try {
     const current=taskStore.managementPreferences.read(actor);if(!current||!current.ok||!current.state)return preferenceStorageFailure();
     const replay=Object.hasOwn(current.state.receipts||{},operationId);
     if(!replay&&!listPrefs(taskStore,actor).some(row=>row.id===id))return {ok:false,code:'not_found',error:'preference not found',status:404};
   } catch{return preferenceStorageFailure();}
   let r;
   try{r=taskStore.managementPreferences.compareAndSet({actor,operationId,expectedVersion,expectedHash,payload:{type:'preferenceEntry',id,remove:true},nowMs:Date.now()});}catch{return preferenceStorageFailure();}
   if(!r||typeof r!=='object')return preferenceStorageFailure();
   return r.ok?{ok:true,removed:true,snapshot:r.snapshot}:{...r,error:r.code||'preference delete failed',status:r.status||(r.code==='version_conflict'?409:r.code==='capability_denied'?403:503)};
  }
  if (!actor || !id) return { ok: false, error: 'id/actor required', status: 400 };
  // task-120 P2-2：按同一 source 判定删除，避免「删了旧表又被管理条目盖回来」：
  // 合并视图里该 id 若存在管理条目（无论当前展示的是哪一侧），先/同时写管理墓碑；旧表有行也删掉。
  // 只删旧表无法隐藏管理条目，会让记录重新出现——因此管理墓碑失败时不删除旧表并如实返回错误。
  const view = visiblePreferenceSource(taskStore, actor, id);
  if (!view.ok) return preferenceStorageFailure();
  const hasLegacy = !!view.legacy;
  const hasManagedLive = !!(view.managed && view.managed.row);
  if (!hasLegacy && !hasManagedLive) {
    // 关态同 operationId 重放：若该回执已把目标写成墓碑（删除已生效，仅响应丢失），幂等返回成功；其余情况仍 404。
    if (operationId && view.receipts && view.receipts[operationId]) {
      const snap = view.receipts[operationId].snapshot || {};
      const entries = snap.content && snap.content.preferenceEntries ? snap.content.preferenceEntries : {};
      const removedByReceipt = id === 'manage-text' ? !!(snap.content && snap.content.text === '') : entries[id] === null;
      if (removedByReceipt) return { ok: true, removed: true, snapshot: snap, replayed: true };
    }
    return { ok: false, error: 'preference not found', status: 404 };
  }
  let snapshot = null;
  if (hasManagedLive) {
    const opId = operationId || ('pref-del-' + randomUUID().slice(0, 12));
    const snap = view.snapshot;
    let cas;
    try {
      cas = taskStore.managementPreferences.compareAndSet({
        actor, operationId: opId,
        expectedVersion: expectedVersion ?? snap.version,
        expectedHash: expectedHash ?? snap.contentHash,
        payload: { type: 'preferenceEntry', id, remove: true }, nowMs: Date.now(),
      });
    } catch { return { ok: false, error: 'preference storage unavailable', status: 503 }; }
    if (!cas.ok) return { ...cas, error: cas.code || 'preference delete failed', status: cas.status || (cas.code === 'version_conflict' ? 409 : cas.code === 'capability_denied' ? 403 : 503) };
    snapshot = cas.snapshot;
  }
  if (hasLegacy) {
    let r;
    try { r = taskStore.explicitPrefs.remove({ id, ownerId: actor }); } catch { return preferenceStorageFailure(); }
    if (!r || !r.ok) return preferenceStorageFailure();
    if (!r.removed && !hasManagedLive) return { ok: false, error: 'preference not found', status: 404 };
  }
  return { ok: true, removed: true, ...(snapshot ? { snapshot } : {}) };
}

// OWN 规则：偏好对后续呈现生效的机制（纯函数）。当前唯一规则：偏好文本含「简洁」→ give_now 降级为 give_brief。
export function applyPrefsToDecision(decision, prefs) {
  if (decision !== 'give_now') return { decision };
  const concise = (prefs || []).some((p) => String(p.text || '').includes('简洁'));
  if (!concise) return { decision };
  return { decision: 'give_brief', reasonSuffix: '（按偏好：默认简洁）' };
}

// ============ 批次B 新增：任务呈现状态判定（OWN 规则版，非 Today user_state 算法） ============
// 冻结字段：TaskStateRecord { taskId, actor, state: 'pending'|'deferred'|'muted', deferredUntil: epoch-ms|null }
//   deferred：有期限，默认 DEFER_TTL_MS(24h) 后自动恢复 pending；
//   muted：持久直到手动恢复（restoreTaskState），期间 feed 不出现该任务；
//   pending：默认态，feed 正常出现。
// 存储由 server/tomorrow/feedback.js 的反馈域承载（taskStates 落库），本模块只提供判定（纯函数，可控 now 注入）。

export const TASK_STATES = ['pending', 'deferred', 'muted'];
export const DEFER_TTL_MS = 24 * 60 * 60 * 1000; // 冻结：deferred 默认 24h 自动恢复

// 有效状态（纯判定）：deferred 到期自动恢复为 pending；无记录/未知状态一律视为 pending。
export function effectiveTaskState(stateRecord, now) {
  if (!stateRecord) return 'pending';
  const s = stateRecord.state;
  if (s === 'deferred') {
    const until = stateRecord.deferredUntil;
    if (Number.isFinite(until) && now >= until) return 'pending';
    return 'deferred';
  }
  return TASK_STATES.includes(s) ? s : 'pending';
}

// feed 判定（纯判定）：muted 不出现；deferred 未到期不出现；pending/到期/无记录 出现。
export function taskVisibleInFeed(stateRecord, now) {
  const s = effectiveTaskState(stateRecord, now);
  return s !== 'muted' && s !== 'deferred';
}
