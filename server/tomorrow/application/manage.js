import {store as storePort} from '../../store/index.js';
// L4 management: the new StorePort CAS is the sole management preference/grant authority.
// Existing feedback JSON contains accepted queue/projection status only; replay checks authoritative receipts.
import {defaultFeedbackStore} from '../feedback.js';
import {storeForOwner} from '../authn/ownerStore.js';
import {recordFeedbackSaved} from '../../store/eventCommands.js';
import {MANAGEMENT_CAPABILITIES,canonicalJson,manageHash,validManageId} from '../../store/managementPreferences.js';
export const CAPABILITIES=MANAGEMENT_CAPABILITIES;
const fail=(code,status=400)=>({ok:false,code,status});
export function createManageService({feedback=defaultFeedbackStore,ownerStore=storeForOwner,project=recordFeedbackSaved,now=Date.now,env=process.env,briefCatalog=()=>storePort.briefs.list()}={}){
 const enabled=()=>env.MANAGE_BYPASS==='1';
 function read(actor){if(!enabled())return {enabled:false};if(!validManageId(actor))return fail('invalid_actor');try{const r=ownerStore(actor).managementPreferences.read(actor);if(!r.ok)return r;const f=feedback().manageRead(actor);if(!f.ok)return f;return {ok:true,snapshot:r.snapshot,capabilities:CAPABILITIES.map(capabilityId=>({capabilityId,owner:actor,state:r.state.capabilities[capabilityId]?.state??'unknown',scope:'self',version:r.state.capabilities[capabilityId]?.version??0,updatedAt:r.state.capabilities[capabilityId]?.updatedAt??null,basis:r.state.capabilities[capabilityId]?.basis??null,applySupported:true})),operations:Object.values(f.state.operations),editChannels:{memory:'/api/tomorrow/memory',preferences:'/api/tomorrow/manage'}};}catch{return fail('storage_error',503);}}
 function write(actor,input){
 if(!enabled())return {enabled:false};if(!validManageId(actor)||!input||!validManageId(input.operationId))return fail('invalid_input');
 try{
 if(Object.keys(input).some(k=>!['type','action','operationId','capabilityId','state','expectedVersion','expectedHash','expectedCapabilityVersion','content','briefId','enabled','schedule','targetType','targetId','targetVersion'].includes(k)))return fail('unknown_field');
 const port=ownerStore(actor),authority=port.managementPreferences;
 if(['grant','preferences','brief'].includes(input.type)){
  const fields={grant:['type','operationId','capabilityId','state','expectedVersion','expectedHash','expectedCapabilityVersion'],preferences:['type','operationId','content','expectedVersion','expectedHash'],brief:['type','operationId','briefId','enabled','schedule','expectedVersion','expectedHash']};
  if(Object.keys(input).some(key=>!fields[input.type].includes(key)))return fail('unknown_field');
  let payload;if(input.type==='grant')payload={type:'grant',capabilityId:input.capabilityId,state:input.state,expectedCapabilityVersion:input.expectedCapabilityVersion};
  else if(input.type==='preferences'){if(!input.content||Object.keys(input.content).some(k=>k!=='text'))return fail('invalid_content');payload={type:'preferences',text:input.content.text};}
  else {if(!briefCatalog().some(brief=>brief.id===input.briefId))return fail('brief_not_found',404);payload={type:'brief',briefId:input.briefId,...(Object.hasOwn(input,'enabled')?{enabled:input.enabled}:{}),...(Object.hasOwn(input,'schedule')?{schedule:input.schedule}:{})};}
  const r=authority.compareAndSet({actor,operationId:input.operationId,expectedVersion:input.expectedVersion,expectedHash:input.expectedHash,payload,nowMs:now()});return r.ok?{ok:true,status:200,snapshot:r.snapshot,receipt:r.receipt,replayed:r.replayed}:r;
 }
 if(!['useful','not-interested','adjust','report'].includes(input.action))return fail('unsupported_action');
 if(input.targetType!=='task'||!validManageId(input.targetId))return fail('unsupported_target');
 const digest=manageHash(input),f=feedback();
 const existing=f.manageRead(actor);if(!existing.ok)return existing;const prior=existing.state.operations[input.operationId];if(prior)return prior.digest===digest?{ok:true,status:prior.status==='queued'?202:200,operation:{...prior,replayed:true}}:fail('operation_conflict',409);
 const target=port.tasks.get(input.targetId);if(!target)return fail('target_not_found',404);if((target.version??target.updatedAt??target.createdAt)!==input.targetVersion)return fail('version_conflict',409);
 if(input.action==='adjust'){
  if(!input.content||Object.keys(input.content).some(k=>k!=='text')||typeof input.content.text!=='string'||!input.content.text.trim()||Array.from(input.content.text).length>500)return fail('invalid_content');
  const current=authority.read(actor);if(!current.ok)return current;if(current.state.capabilities['preferences.edit']?.state!=='granted')return fail('capability_denied',403);if(input.expectedVersion!==current.snapshot.version||input.expectedHash!==current.snapshot.contentHash)return {...fail('version_conflict',409),current:current.snapshot};
 }
 const committed=f.manageCommit(actor,state=>{const old=state.operations[input.operationId];if(old)return old.digest===digest?{result:{...old,replayed:true}}:{error:fail('operation_conflict',409)};const operation={operationId:input.operationId,digest,input:structuredClone(input),authority:'manage/2',status:'queued',createdAt:new Date(now()).toISOString()};state.operations[input.operationId]=operation;return {result:operation};});return committed.ok?{ok:true,status:202,operation:committed.result}:committed;
 }catch{return fail('storage_error',503);}
 }
 function process(actor,operationId){
 if(!enabled())return {enabled:false};if(!validManageId(actor)||!validManageId(operationId))return fail('invalid_input');
 try{const port=ownerStore(actor),f=feedback(),loaded=f.manageRead(actor);if(!loaded.ok)return loaded;const op=loaded.state.operations[operationId];if(!op)return fail('not_found',404);if(op.status!=='queued')return {ok:true,result:op};const input=op.input;
 if(manageHash(input)!==op.digest)return fail('operation_conflict',409);
 if(op.authority!=='manage/2')return fail('version_conflict',409);
 let outcome;
 if(input.action==='adjust'){
  const receipt=port.managementPreferences.read(actor);if(!receipt.ok)return receipt;
  // A durable new-authority receipt, not coincidental equal text, proves this exact operation applied.
  const payload={type:'preferences',text:input.content.text};const durable=receipt.state.receipts[operationId];
  if(!durable){
   // Re-verify the delegated capability before applying a queued correction; a revocation
   // after enqueue must refuse here, even if the queued expectedVersion is now stale.
   if(receipt.state.capabilities['preferences.edit']?.state!=='granted')outcome=fail('capability_denied',403);
   else{const target=port.tasks.get(input.targetId);if(!target||(target.version??target.updatedAt??target.createdAt)!==input.targetVersion)outcome=fail('version_conflict',409);}
  }
  if(!outcome)outcome=port.managementPreferences.compareAndSet({actor,operationId,expectedVersion:input.expectedVersion,expectedHash:input.expectedHash,payload,receiptContext:{sourceDigest:op.digest},nowMs:now()});
 }else{
  const target=port.tasks.get(input.targetId);if(!target||(target.version??target.updatedAt??target.createdAt)!==input.targetVersion)outcome=fail('version_conflict',409);
  else {const kind=input.action==='not-interested'?'not_interested':'rating';const feedbackId='manage-'+manageHash([actor,operationId]);
  const already=f.listFeedback({actor,taskId:input.targetId}).find(row=>row.feedbackId===feedbackId);
  if(already){const matching=already.kind===kind&&(kind!=='rating'||already.rating===(input.action==='useful'?'up':'down'))&&(input.action!=='report'||already.reportTargetVersion===input.targetVersion);outcome=matching?{ok:true,feedback:already}:fail('operation_conflict',409);}
  else outcome=f.recordFeedback({actor,feedbackId,taskId:input.targetId,theme:null,kind,...(input.action==='report'?{reportTargetVersion:input.targetVersion}:{}),...(kind==='rating'?{rating:input.action==='useful'?'up':'down'}:{})},{project});}
 }
 if(!outcome.ok&&outcome.code!=='version_conflict'&&outcome.code!=='capability_denied')return outcome;
 return f.manageCommit(actor,state=>{const pending=state.operations[operationId];if(!pending)return {error:fail('not_found',404)};if(pending.digest!==op.digest)return {error:fail('operation_conflict',409)};if(pending.status!=='queued')return {result:pending};pending.status=outcome.ok?'applied':outcome.code;pending.updatedAt=new Date(now()).toISOString();if(outcome.receipt)pending.receipt=outcome.receipt;if(outcome.feedback)pending.feedbackId=outcome.feedback.feedbackId;if(input.action==='report'){pending.negativeSample=true;pending.thresholdChanged=false;pending.objectPolicy='narrow_current_version';}return {result:pending};});
 }catch{return fail('storage_error',503);}
 }
 function recover({limit=100}={}){if(!enabled())return {enabled:false};const queued=feedback().manageQueued({limit});if(!queued.ok)return queued;const results=queued.items.map(({actor,operationId})=>{const r=process(actor,operationId);return {actor,operationId,ok:r.ok,status:r.result?.status??r.code};});return {ok:true,processed:results.length,results};}
 return {read,write,process,recover};
}
