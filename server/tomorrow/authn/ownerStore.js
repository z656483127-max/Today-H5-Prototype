import {mergeManagedPreferences} from '../preferences.js';
import { createHash } from 'node:crypto';
import { store, storeBackend } from '../../store/index.js';
import { authnEnabled } from './index.js';

export function ownedOperationId(actor, operationId) {
  if (!authnEnabled() || typeof operationId !== 'string' || !operationId.trim() || operationId.length > 128 || operationId.includes('\0')) return operationId;
  if (/^(?:op|plan)-[a-f0-9]{64}$/.test(operationId) && store.runs.getByOperation(operationId, actor)) {
    return operationId;
  }
  return 'op-' + createHash('sha256').update(JSON.stringify([actor, operationId])).digest('hex');
}

// 读合并适配：旧 explicitPrefs 读口始终能看到同一 owner 的管理偏好条目，避免 MANAGE_BYPASS 切换时
// 「写入成功、读回为空」。关态（写仍走旧表）同 id 以较新的 updatedAt 为准；开态（唯一写权威）仍管理优先。
function mergedReadAdapter(actor,legacy,{preferNewest=false}={}){
 const listByOwner=()=>{if(!actor)return legacy.listByOwner(actor);const r=store.managementPreferences.read(actor);if(!r.ok)throw Error(r.code);return mergeManagedPreferences(legacy.listByOwner(actor),r.state,{preferNewest});};
 return {...legacy,listByOwner};
}
// MANAGE_BYPASS=1: the legacy owner-preference port keeps its shape but every write
// goes through the single new CAS authority; reads merge the authoritative snapshot.
function managedAdapter(actor,legacy){
 const apply=(input,remove)=>{if(!input||!input.operationId)return {ok:false,code:'version_required',status:409};const payload=remove?{type:'preferenceEntry',id:input.id,remove:true}:{type:'preferenceEntry',id:input.id,text:input.text};return store.managementPreferences.compareAndSet({actor,operationId:input.operationId,expectedVersion:input.expectedVersion,expectedHash:input.expectedHash,payload,nowMs:Date.now()});};
 return {...mergedReadAdapter(actor,legacy),create:input=>apply(input,false),updateText:input=>apply(input,false),remove:input=>apply(input,true)};
}
// Route callers bind the verified actor once. Every list filters before LIMIT.
export function storeForOwner(actor) {
  if (!authnEnabled()) return process.env.MANAGE_BYPASS==='1'?{...store,explicitPrefs:managedAdapter(actor,store.explicitPrefs)}:{...store,explicitPrefs:mergedReadAdapter(actor,store.explicitPrefs,{preferNewest:true})};
  if (!actor || storeBackend !== 'sqlite') throw new Error('Owner store unavailable');
  return {
    managementPreferences: {read: () => store.managementPreferences.read(actor), compareAndSet: input => store.managementPreferences.compareAndSet({...input,actor})},
    tasks: {
      ...store.tasks,
      create: (input) => store.tasks.create({ ...input, ownerId: actor }),
      get: (id) => store.tasks.get(id, actor),
      list: (options) => store.tasks.list({ ...options, ownerId: actor }),
      update: (id, patch) => store.tasks.update(id, patch, actor),
      // 处置轴原子 CAS / 改期 CAS（D-01/D-02）：owner 包装不丢第 4 参，也不允许越权改别人任务。
      compareAndSetDisposition: (input) => store.tasks.compareAndSetDisposition({ ...input, ownerId: actor }),
      rescheduleDueAt: (input) => store.tasks.rescheduleDueAt({ ...input, ownerId: actor }),
      remove: (id) => store.tasks.remove(id, actor),
      claimQueued: (input) => store.tasks.claimQueued({ ...input, ownerId: actor }),
    },
    runs: {
      ...store.runs,
      create: (input) => store.runs.create({ ...input, actor, ownerId: actor }),
      get: (id) => store.runs.get(id, actor),
      getByOperation: (id) => store.runs.getByOperation(id, actor),
      listRecent: (limit) => store.runs.listRecent(limit, actor),
      claimDraft: (input) => store.runs.claimDraft({ ...input, ownerId: actor }),
    },
    explicitPrefs: process.env.MANAGE_BYPASS==='1'?managedAdapter(actor,{get:id=>store.ownerPrefs.get(id,actor),listByOwner:()=>store.ownerPrefs.listByOwner(actor)}):mergedReadAdapter(actor,{
      get: (id) => store.ownerPrefs.get(id, actor),
      listByOwner: () => store.ownerPrefs.listByOwner(actor),
      create: (input) => store.ownerPrefs.create({ ...input, ownerId: actor }),
      updateText: (input) => store.ownerPrefs.updateText({ ...input, ownerId: actor }),
      remove: (input) => store.ownerPrefs.remove({ ...input, ownerId: actor }),
    },{preferNewest:true}),
  };
}
