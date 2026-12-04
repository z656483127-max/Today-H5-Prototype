// L4 owner management facade. Existing feedback file owns durable operations; existing preference port owns text.
import {createHash} from 'node:crypto';
import {defaultFeedbackStore} from '../feedback.js';
import {storeForOwner} from '../authn/ownerStore.js';
import {upsertPref} from '../preferences.js';
import {recordFeedbackSaved} from '../../store/eventCommands.js';
export const CAPABILITIES=Object.freeze(['briefs.enabled','briefs.schedule','preferences.edit','memory.edit']);
const canonical=v=>{const walk=x=>{if(x===null||typeof x==='string'||typeof x==='boolean')return x;if(typeof x==='number'&&Number.isFinite(x))return x;if(Array.isArray(x))return Array.from(x,walk);if(x&&Object.getPrototypeOf(x)===Object.prototype)return Object.fromEntries(Object.keys(x).sort().map(k=>[k,walk(x[k])]));throw Error('invalid JSON');};return JSON.stringify(walk(v));};
const hash=v=>createHash('sha256').update(canonical(v)).digest('hex');
const failure=(code,status=400)=>({ok:false,code,status});
const validKey=v=>typeof v==='string'&&!['__proto__','constructor','prototype'].includes(v)&&/^[A-Za-z0-9._-]{1,100}$/.test(v);
export function createManageService({feedback=defaultFeedbackStore,ownerStore=storeForOwner,project=recordFeedbackSaved,now=Date.now,env=process.env}={}) {
 const on=()=>env.MANAGE_BYPASS==='1';
 const prefIdOf=actor=>'manage-pref-'+hash(actor).slice(0,32);
 const snapshot=(actor,store,state)=>{const row=store.explicitPrefs.get(prefIdOf(actor));if(row&&row.ownerId!==actor)throw Error('owner mismatch');const content={text:row?.text??''};return {owner:actor,schemaVersion:'manage/1',version:state.version,contentHash:hash({schemaVersion:'manage/1',content}),content,updatedAt:row?.updatedAt??null};};
 function read(actor){if(!on())return {enabled:false};if(!validKey(actor))return failure('invalid_actor');try{const f=feedback(),r=f.manageRead(actor);if(!r.ok)return r;const store=ownerStore(actor);return {ok:true,snapshot:snapshot(actor,store,r.state),capabilities:CAPABILITIES.map(capabilityId=>({capabilityId,owner:actor,state:r.state.capabilities[capabilityId]?.state??'unknown',scope:'self',version:r.state.capabilities[capabilityId]?.version??0,updatedAt:r.state.capabilities[capabilityId]?.updatedAt??null,basis:r.state.capabilities[capabilityId]?.basis??null,...(['briefs.enabled','briefs.schedule'].includes(capabilityId)?{applySupported:false,note:'unsupported_owner_scope: legacy briefs are globally shared'}:capabilityId==='memory.edit'?{applySupported:false,note:'existing memory editor remains delegated; management grant is not yet enforced there'}:{applySupported:true})})),operations:Object.values(r.state.operations),editChannels:{memory:'/api/tomorrow/memory',preferences:'/api/tomorrow/preferences'}};}catch{return failure('storage_error',503);}}
 function write(actor,input){
 if(!on())return {enabled:false};if(!validKey(actor)||!input||!validKey(input.operationId))return failure('invalid_input');
 try{
 if(Object.keys(input).some(k=>!['type','action','operationId','capabilityId','state','expectedVersion','expectedHash','content','targetType','targetId','targetVersion'].includes(k))||input.content&&Object.keys(input.content).some(k=>k!=='text'))return failure('unknown_field');
 const f=feedback(),store=ownerStore(actor),digest=hash(input),at=new Date(now()).toISOString();
 const result=f.manageCommit(actor,state=>{
  const prior=state.operations[input.operationId];if(prior)return prior.digest===digest?{result:{...prior,replayed:true}}:{error:failure('operation_conflict',409)};
  if(input.type==='grant'){
   if(!CAPABILITIES.includes(input.capabilityId)||!['granted','revoked'].includes(input.state))return {error:failure('unknown_capability')};
   const old=state.capabilities[input.capabilityId];if(input.expectedVersion!==(old?.version??0))return {error:failure('version_conflict',409)};
   state.capabilities[input.capabilityId]={state:input.state,version:(old?.version??0)+1,updatedAt:at,basis:'user_explicit'};
  }else if(input.type==='preferences'||input.action==='adjust'){
   if(state.capabilities['preferences.edit']?.state!=='granted')return {error:failure('capability_denied',403)};
   if(typeof input.content?.text!=='string'||!input.content.text.trim()||Array.from(input.content.text).length>500)return {error:failure('invalid_content')};
   const current=snapshot(actor,store,state);if(input.expectedVersion!==current.version||input.expectedHash!==current.contentHash)return {error:{...failure('version_conflict',409),current}};
  }else if(!['useful','not-interested','report'].includes(input.action))return {error:failure('unsupported_action')};
  if(input.type!=='grant'&&input.type!=='preferences'){
   if(input.targetType!=='task'||!validKey(input.targetId))return {error:failure('unsupported_target')};
   const target=store.tasks.get(input.targetId);if(!target)return {error:failure('target_not_found',404)};
   const version=target.version??target.updatedAt??target.createdAt;if(version===undefined||input.targetVersion!==version)return {error:failure('version_conflict',409)};
  }
  const operation={operationId:input.operationId,digest,input,status:input.type==='grant'?'applied':'queued',createdAt:at};state.operations[input.operationId]=operation;return {result:operation};
 });
 if(!result.ok)return result;const op=result.result;return {ok:true,status:op.status==='queued'?202:200,operation:op};
 }catch{return failure('storage_error',503);}
 }
 function process(actor,operationId){
 if(!on())return {enabled:false};if(!validKey(actor)||!validKey(operationId))return failure('invalid_input');
 try{const f=feedback(),store=ownerStore(actor);
 const before=f.manageRead(actor);if(!before.ok)return before;const pending=before.state.operations[operationId];
 let recorded=null;
 if(pending?.status==='queued'&&pending.input.type!=='preferences'&&pending.input.action!=='adjust'){
  const input=pending.input,target=store.tasks.get(input.targetId);if(!target||(target.version??target.updatedAt??target.createdAt)!==input.targetVersion)return failure('version_conflict',409);
  const kind=input.action==='not-interested'?'not_interested':'rating';
  recorded=f.recordFeedback({actor,feedbackId:'manage-'+hash([actor,operationId]),taskId:input.targetId,theme:null,kind,...(kind==='rating'?{rating:input.action==='useful'?'up':'down'}:{})},{project});
  if(!recorded.ok)return recorded;
 }
 return f.manageCommit(actor,state=>{
 const op=state.operations[operationId];if(!op)return {error:failure('not_found',404)};if(op.status!=='queued')return {result:op};const input=op.input;
 if(input.type==='preferences'||input.action==='adjust'){
  if(state.capabilities['preferences.edit']?.state!=='granted'){op.status='capability_denied';return {result:op};}
  if(input.action==='adjust'){const target=store.tasks.get(input.targetId);if(!target||(target.version??target.updatedAt??target.createdAt)!==input.targetVersion){op.status='version_conflict';return {result:op};}}
  const current=snapshot(actor,store,state),desired={text:input.content.text.trim()};
  if(current.version!==input.expectedVersion||current.contentHash!==input.expectedHash){op.status='version_conflict';return {result:op};}
  // Fail closed on ambiguous lost acknowledgements; no content-equality shortcut around CAS.
  if(current.contentHash!==hash({schemaVersion:'manage/1',content:desired})){
   if(current.version!==input.expectedVersion||current.contentHash!==input.expectedHash){op.status='version_conflict';return {result:op};}
   const row=store.explicitPrefs.get(prefIdOf(actor));const saved=row?upsertPref(store,{actor,text:desired.text,id:prefIdOf(actor)}):store.explicitPrefs.create({id:prefIdOf(actor),ownerId:actor,text:desired.text});
   if(!saved.ok)return {error:failure('preference_write_failed',503)};
   // The existing owner preference port remains the sole text authority.
  }
  state.version++;op.status='applied';
 }else{
  const target=store.tasks.get(input.targetId);if(!target||(target.version??target.updatedAt??target.createdAt)!==input.targetVersion){op.status='version_conflict';return {result:op};}
  op.status='applied';op.feedbackId=recorded.feedback.feedbackId;op.negativeSample=input.action==='report';op.thresholdChanged=false;
 }
 op.updatedAt=new Date(now()).toISOString();return {result:op};
 });}catch{return failure('storage_error',503);}
 }
 return {read,write,process};
}
