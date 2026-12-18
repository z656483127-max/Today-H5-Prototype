import {store as storePort} from '../../store/index.js';
// L4 management: the new StorePort CAS is the sole management preference/grant authority.
// Existing feedback JSON contains accepted queue/projection status only; replay checks authoritative receipts.
import {defaultFeedbackStore} from '../feedback.js';
import {storeForOwner} from '../authn/ownerStore.js';
import {readFeedbackTask} from '../../store/feedbackTask.js';
import {recordFeedbackSaved} from '../../store/eventCommands.js';
import {MANAGEMENT_CAPABILITIES,canonicalJson,manageHash,validManageId} from '../../store/managementPreferences.js';
import {EVENTS} from '../dynamics/bus.js';
export const CAPABILITIES=MANAGEMENT_CAPABILITIES;
const fail=(code,status=400)=>({ok:false,code,status});
export function createManageService({feedback=defaultFeedbackStore,ownerStore=storeForOwner,project=recordFeedbackSaved,now=Date.now,env=process.env,briefCatalog=()=>storePort.briefs.list(),userEntry=false,topicOf=null}={}){
 // userEntry=true 只供独立用户卡片反馈入口（/api/tomorrow/feedback/card）使用：该入口只放行四类卡片反馈，
 // 管理读/授权/偏好/简报等类型由 createCardFeedbackService 拒绝；默认 false 时管理总开关语义不变。
 const enabled=()=>userEntry===true||env.MANAGE_BYPASS==='1';
 // 任务目标版本只认合法 task.version（正整数）；旧时间戳（updatedAt/createdAt）不得冒充版本 1。
 // 缺失版本 → 409 target_version_unavailable（明确错误码 + 刷新提示 + 审计上下文）；版本失配 → 409 version_conflict。
 // 审计记录：写入口在响应里带 audit（operationId/targetId/digest/at）；process 重放会把失败码写入队列操作状态，保留旧操作原文。
 function validTaskVersion(value){return Number.isSafeInteger(value)&&value>=1;}
 function targetVersionAudit(input){let digest=null;try{digest=manageHash(input);}catch{digest=null;}return {operationId:input?.operationId??null,targetId:input?.targetId??null,digest,at:new Date(now()).toISOString()};}
 function targetVersionUnavailable(input){return {...fail('target_version_unavailable',409),refreshRequired:true,message:'任务版本缺失或不可用：旧时间戳不能当作版本，请刷新任务后重新确认',audit:targetVersionAudit(input)};}
 function targetVersionConflict(input,currentVersion){return {...fail('version_conflict',409),currentVersion,refreshRequired:true,message:'任务内容已更新，请刷新后重新确认',audit:targetVersionAudit(input)};}
 function checkTarget(port,input){const target=port.tasks.get(input.targetId);if(!target)return {error:fail('target_not_found',404)};const version=validTaskVersion(target.version)?target.version:null;if(version===null)return {error:targetVersionUnavailable(input)};if(version!==input.targetVersion)return {error:targetVersionConflict(input,version)};return {target};}
 function read(actor){if(!enabled())return {enabled:false};if(!validManageId(actor))return fail('invalid_actor');try{const r=ownerStore(actor).managementPreferences.read(actor);if(!r.ok)return r;const f=feedback().manageRead(actor);if(!f.ok)return f;return {ok:true,snapshot:r.snapshot,capabilities:CAPABILITIES.map(capabilityId=>({capabilityId,owner:actor,state:r.state.capabilities[capabilityId]?.state??'unknown',scope:'self',version:r.state.capabilities[capabilityId]?.version??0,updatedAt:r.state.capabilities[capabilityId]?.updatedAt??null,basis:r.state.capabilities[capabilityId]?.basis??null,applySupported:true})),operations:Object.values(f.state.operations),editChannels:{memory:'/api/tomorrow/memory',preferences:'/api/tomorrow/manage'}};}catch{return fail('storage_error',503);}}
 function write(actor,input){
 if(!enabled())return {enabled:false};if(!validManageId(actor)||!input||!validManageId(input.operationId))return fail('invalid_input');
 try{
 if(Object.keys(input).some(k=>!['type','action','operationId','capabilityId','state','expectedVersion','expectedHash','expectedCapabilityVersion','content','briefId','enabled','schedule','targetType','targetId','targetVersion','actionPolicies'].includes(k)))return fail('unknown_field');
 const port=ownerStore(actor),authority=port.managementPreferences;
 if(['grant','preferences','brief','actionPolicy'].includes(input.type)){
  const fields={grant:['type','operationId','capabilityId','state','expectedVersion','expectedHash','expectedCapabilityVersion'],preferences:['type','operationId','content','expectedVersion','expectedHash'],brief:['type','operationId','briefId','enabled','schedule','expectedVersion','expectedHash'],actionPolicy:['type','operationId','actionPolicies','expectedVersion','expectedHash']};
  if(Object.keys(input).some(key=>!fields[input.type].includes(key)))return fail('unknown_field');
  let payload;if(input.type==='grant')payload={type:'grant',capabilityId:input.capabilityId,state:input.state,expectedCapabilityVersion:input.expectedCapabilityVersion};
  else if(input.type==='preferences'){if(!input.content||Object.keys(input.content).some(k=>k!=='text'))return fail('invalid_content');payload={type:'preferences',text:input.content.text};}
  else if(input.type==='actionPolicy'){if(!input.actionPolicies||typeof input.actionPolicies!=='object'||Array.isArray(input.actionPolicies)||Object.keys(input.actionPolicies).length<1)return fail('invalid_content');payload={type:'actionPolicy',actionPolicies:input.actionPolicies};}
  else {if(!briefCatalog().some(brief=>brief.id===input.briefId))return fail('brief_not_found',404);payload={type:'brief',briefId:input.briefId,...(Object.hasOwn(input,'enabled')?{enabled:input.enabled}:{}),...(Object.hasOwn(input,'schedule')?{schedule:input.schedule}:{})};}
  const r=authority.compareAndSet({actor,operationId:input.operationId,expectedVersion:input.expectedVersion,expectedHash:input.expectedHash,payload,nowMs:now()});return r.ok?{ok:true,status:200,snapshot:r.snapshot,receipt:r.receipt,replayed:r.replayed}:r;
 }
 if(!['useful','not-interested','adjust','report'].includes(input.action))return fail('unsupported_action');
 if(input.targetType!=='task'||!validManageId(input.targetId))return fail('unsupported_target');
 const digest=manageHash(input),f=feedback();
 const existing=f.manageRead(actor);if(!existing.ok)return existing;const prior=existing.state.operations[input.operationId];if(prior)return prior.digest===digest?{ok:true,status:prior.status==='queued'?202:200,operation:{...prior,replayed:true}}:fail('operation_conflict',409);
 const targetCheck=checkTarget(port,input);if(targetCheck.error)return targetCheck.error;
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
   else{const targetCheck=checkTarget(port,input);if(targetCheck.error)outcome=targetCheck.error;}
  }
  if(!outcome)outcome=port.managementPreferences.compareAndSet({actor,operationId,expectedVersion:input.expectedVersion,expectedHash:input.expectedHash,payload,receiptContext:{sourceDigest:op.digest},nowMs:now()});
 }else{
  const targetCheck=checkTarget(port,input);if(targetCheck.error)outcome=targetCheck.error;
  else {const kind=input.action==='not-interested'?'not_interested':'rating';const feedbackId='manage-'+manageHash([actor,operationId]);
   // 用户卡片入口的反馈进入真实学习/feed 下游：报告带来源标记（MANAGE_BYPASS=0 下也只收窄本人同任务同版本）；
   // 有用/不感兴趣带任务主题（qualityTopic）供慢回路聚合，但 theme 仍为 null：不把「此条不感兴趣」升级为整主题禁提。
   const qualityTopic=userEntry&&typeof topicOf==='function'?topicOf(actor,input.targetId,targetCheck.target):null;
   const already=f.listFeedback({actor,taskId:input.targetId}).find(row=>row.feedbackId===feedbackId);
   if(already){const matching=already.kind===kind&&(kind!=='rating'||already.rating===(input.action==='useful'?'up':'down'))&&(input.action!=='report'||already.reportTargetVersion===input.targetVersion);outcome=matching?{ok:true,feedback:already}:fail('operation_conflict',409);}
   else outcome=f.recordFeedback({actor,feedbackId,taskId:input.targetId,theme:null,kind,...(input.action==='report'?{reportTargetVersion:input.targetVersion,...(userEntry?{reportSource:'card-feedback'}:{})}:{}),...(kind==='rating'?{rating:input.action==='useful'?'up':'down'}:{}),...(typeof qualityTopic==='string'&&qualityTopic?{qualityTopic}:{})},{project});}
 }
 const appliedNow=outcome.ok===true&&(input.action==='adjust'?outcome.replayed!==true:outcome.created===true);
 if(!outcome.ok&&outcome.code!=='version_conflict'&&outcome.code!=='capability_denied'&&outcome.code!=='target_version_unavailable')return outcome;
 const committed=f.manageCommit(actor,state=>{const pending=state.operations[operationId];if(!pending)return {error:fail('not_found',404)};if(pending.digest!==op.digest)return {error:fail('operation_conflict',409)};if(pending.status!=='queued')return {result:pending};pending.status=outcome.ok?'applied':outcome.code;pending.updatedAt=new Date(now()).toISOString();if(outcome.receipt)pending.receipt=outcome.receipt;if(outcome.feedback)pending.feedbackId=outcome.feedback.feedbackId;if(input.action==='report'){pending.negativeSample=true;pending.thresholdChanged=false;pending.objectPolicy='narrow_current_version';}return {result:pending};});
 if(committed.ok&&appliedNow)committed.appliedNow=true;
 return committed;
 }catch{return fail('storage_error',503);}
 }
 function recover({limit=100}={}){if(!enabled())return {enabled:false};const queued=feedback().manageQueued({limit});if(!queued.ok)return queued;const results=queued.items.map(({actor,operationId})=>{const r=process(actor,operationId);return {actor,operationId,ok:r.ok,status:r.result?.status??r.code};});return {ok:true,processed:results.length,results};}
 return {read,write,process,recover};
}

// ============================================================================
// 独立用户卡片反馈入口（/api/tomorrow/feedback/card）
// ----------------------------------------------------------------------------
// 生产 MANAGE_BYPASS=0 时管理端点整体关闭；今日批次卡四类反馈（有用/不感兴趣/反馈问题/调整偏好）是普通用户能力，
// 不应依赖管理总开关。本服务复用 manage 的同一套安全实现（目标版本 CAS、operationId 幂等、report 只收窄
// 本人×同任务×当前版本、adjust 的 preferences.edit 授权 + 管理偏好快照 CAS + 回执），但：
//   · 只暴露四类卡片动作与 read（不提供 grant/preferences/brief/actionPolicy 等管理写口）；
//   · 首次「调整」走显式同意（consent:true）的 self-scope 授权；已撤销 revoked 的授权不能自助恢复；
//   · 写入成功后补发真实学习事件（feedback.given / card.dispositioned / preference.changed），失败或重放不重复发。
const CARD_ACTIONS=['useful','not-interested','adjust','report'];
const CARD_FIELDS=['action','operationId','targetType','targetId','targetVersion','content','expectedVersion','expectedHash'];
const CARD_AUTHORIZE_FIELDS=['action','operationId','consent','expectedVersion','expectedHash','expectedCapabilityVersion'];
const CARD_FAIL_STATUS={invalid_actor:400,unsupported_action:400,unknown_field:400,invalid_input:400,invalid_content:400,consent_required:400,not_found:404,target_not_found:404,capability_denied:403,capability_revoked:403,version_conflict:409,target_version_unavailable:409,operation_conflict:409,storage_error:503,brief_not_found:404};
const CARD_FAIL_MESSAGE={invalid_actor:'账号标识无效',unsupported_action:'不支持的卡片反馈动作',unknown_field:'请求包含未知字段',invalid_input:'请求参数不合法',invalid_content:'调整内容不合法（1–500 字）',consent_required:'需要明确的用户同意才能允许编辑偏好',not_found:'操作记录不存在',target_not_found:'目标任务不可用',capability_denied:'缺少 preferences.edit 授权，调整未生效',capability_revoked:'偏好编辑授权已被撤销，请先恢复授权',version_conflict:'版本已变化，请刷新后重试（本次未生效）',target_version_unavailable:'任务版本缺失，请刷新任务后重试',operation_conflict:'同一操作号载荷冲突，未生效',storage_error:'反馈暂未保存，请稍后重试'};
const cardFail=(code,status=CARD_FAIL_STATUS[code]||400,extra={})=>({ok:false,object:'error',code,status,message:CARD_FAIL_MESSAGE[code]||code,...extra});
const publicSnapshotOf=snapshot=>snapshot?{version:snapshot.version,contentHash:snapshot.contentHash,updatedAt:snapshot.updatedAt??null}:null;
export function createCardFeedbackService({feedback=defaultFeedbackStore,ownerStore=storeForOwner,project=recordFeedbackSaved,now=Date.now,emit=null,topicOf=(actor,taskId)=>readFeedbackTask(actor,taskId)?.qualityTopic??null}={}){
 const manage=createManageService({feedback,ownerStore,project,now,env:process.env,userEntry:true,topicOf});
 async function emitEvent(event,payload){
  try{
   if(typeof emit==='function'){await emit(event,payload);return;}
   const mod=await import('../dynamics/publish.js');await mod.emit(event,payload);
  }catch{/* 学习事件失败不改变已落库的反馈事实，不伪报成功/失败 */}
 }
 function prefState(actor){
  let port;try{port=ownerStore(actor);}catch{return {ok:false,code:'storage_error',status:503};}
  const mp=port&&port.managementPreferences;
  if(!mp||typeof mp.read!=='function')return {ok:false,code:'storage_error',status:503};
  let r;try{r=mp.read(actor);}catch{return {ok:false,code:'storage_error',status:503};}
  if(!r||!r.ok)return {ok:false,code:r?.code||'storage_error',status:r?.status||503};
  const cap=r.state?.capabilities?.['preferences.edit'];
  return {ok:true,snapshot:publicSnapshotOf(r.snapshot),preferenceText:typeof r.state?.content?.text==='string'?r.state.content.text:'',
   capability:{capabilityId:'preferences.edit',owner:actor,state:cap?.state??'unknown',scope:'self',version:cap?.version??0,updatedAt:cap?.updatedAt??null,basis:cap?.basis??null,applySupported:true}};
 }
 function read(actor){
  if(!validManageId(actor))return cardFail('invalid_actor');
  const ps=prefState(actor);if(!ps.ok)return cardFail(ps.code||'storage_error',ps.status||503);
  const r=manage.read(actor);if(!r.ok)return cardFail(r.code||'storage_error',r.status||503);
  const operations=(Array.isArray(r.operations)?r.operations:[]).filter(op=>op&&op.input&&CARD_ACTIONS.includes(op.input.action));
  return {ok:true,object:'card-feedback',snapshot:ps.snapshot,preferenceText:ps.preferenceText,capabilities:[ps.capability],operations};
 }
 async function authorize(actor,input){
  if(!validManageId(actor))return cardFail('invalid_actor');
  if(input.consent!==true)return cardFail('consent_required');
  if(Object.keys(input).some(k=>!CARD_AUTHORIZE_FIELDS.includes(k)))return cardFail('unknown_field');
  if(!validManageId(input.operationId))return cardFail('invalid_input');
  let port;try{port=ownerStore(actor);}catch{return cardFail('storage_error',503);}
  const mp=port&&port.managementPreferences;
  if(!mp||typeof mp.read!=='function'||typeof mp.compareAndSet!=='function')return cardFail('storage_error',503);
  let cur;try{cur=mp.read(actor);}catch{return cardFail('storage_error',503);}
  if(!cur||!cur.ok)return cardFail(cur?.code||'storage_error',503);
  const existing=cur.state?.capabilities?.['preferences.edit'];const state=existing?.state??'unknown';
  // 已被管理端撤销的授权不能由用户入口自助恢复；未授权(unknown)只经显式同意授予本人 preferences.edit。
  if(state==='revoked')return cardFail('capability_revoked',403);
  if(state==='granted'){
   const ps=prefState(actor);if(!ps.ok)return cardFail(ps.code||'storage_error',ps.status||503);
   return {ok:true,object:'card-feedback',authorized:true,alreadyAuthorized:true,snapshot:ps.snapshot,preferenceText:ps.preferenceText,capabilities:[ps.capability]};
  }
  let r;try{r=mp.compareAndSet({actor,operationId:input.operationId,expectedVersion:input.expectedVersion,expectedHash:input.expectedHash,payload:{type:'grant',capabilityId:'preferences.edit',state:'granted',expectedCapabilityVersion:input.expectedCapabilityVersion},nowMs:now()});}catch{return cardFail('storage_error',503);}
  if(!r||!r.ok){const code=r?.code||'storage_error';return cardFail(code,CARD_FAIL_STATUS[code]||r?.status||503,{...(r?.current?{current:publicSnapshotOf(r.current)}:{})});}
  const ps=prefState(actor);if(!ps.ok)return cardFail(ps.code||'storage_error',ps.status||503);
  return {ok:true,object:'card-feedback',authorized:true,alreadyAuthorized:false,snapshot:ps.snapshot,preferenceText:ps.preferenceText,capabilities:[ps.capability]};
 }
 async function completeOutcome(actor,input,applied,{recovered=false}={}){
  const action=input.action;
  if(applied&&applied.ok&&applied.result&&applied.result.status==='applied'){
   const op=applied.result;
   if(applied.appliedNow===true){
    if(action==='adjust'){
     await emitEvent(EVENTS.PREFERENCE_CHANGED,{actor,text:input.content?.text??'',action:'adjust',at:now()});
    }else{
     const kind=action==='not-interested'?'not_interested':'rating';
     await emitEvent(EVENTS.FEEDBACK_GIVEN,{actor,kind,taskId:input.targetId,at:now()});
     if(action==='not-interested')await emitEvent(EVENTS.CARD_DISPOSITIONED,{actor,decision:kind,at:now()});
    }
   }
   const body={ok:true,object:'card-feedback',operationStatus:'applied',action,operationId:input.operationId,feedbackId:op.feedbackId??null,operation:op};
   if(recovered)body.recovered=true;
   if(action==='adjust'){
    const ps=prefState(actor);
    if(ps.ok){body.snapshot=ps.snapshot;body.preferenceText=ps.preferenceText;body.capabilities=[ps.capability];}
   }
   return body;
  }
  if(applied&&applied.ok&&applied.result){
   const op=applied.result;const status=op.status;
   if(status==='queued')return {ok:true,object:'card-feedback',operationStatus:'queued',action,operationId:input.operationId,operation:op,...(recovered?{recovered:true}:{})};
   const code=status||'feedback_failed';
   const extra={operation:op};
   if(recovered)extra.recovered=true;
   if(action==='adjust'&&code==='version_conflict')extra.message='偏好版本已变化，请刷新后重试（本次未生效）';
   return cardFail(code,CARD_FAIL_STATUS[code]||409,extra);
  }
  return cardFail(applied?.code||'storage_error',applied?.status||503,{operationId:input.operationId});
 }
 // task-120 P2-1：独立用户入口的 operationId 恢复。只处理本人已入队（queued）的四类卡片操作，
 // 不调用 /api/tomorrow/manage/recover、不读 MANAGE_BYPASS；MANAGE_BYPASS=0 与 =1 下同样可用。
 // 权限/目标版本重验与回执仍由同源 manage.process 完成；已 applied 的只回读，不重复落库/不重复发学习事件。
 async function recover(actor,input){
  if(!validManageId(actor))return cardFail('invalid_actor');
  if(Object.keys(input).some(k=>!['action','operationId'].includes(k)))return cardFail('unknown_field');
  if(!validManageId(input.operationId))return cardFail('invalid_input');
  let loaded;try{loaded=manage.read(actor);}catch{return cardFail('storage_error',503);}
  if(!loaded||!loaded.ok)return cardFail(loaded?.code||'storage_error',loaded?.status||503);
  const op=(Array.isArray(loaded.operations)?loaded.operations:[]).find(item=>item&&item.operationId===input.operationId);
  if(!op||!op.input||!CARD_ACTIONS.includes(op.input.action))return cardFail('not_found',404);
  let applied;
  if(op.status==='queued'){try{applied=manage.process(actor,input.operationId);}catch{applied=null;}}
  else applied={ok:true,result:op};
  if(!applied)return cardFail('storage_error',503,{operationId:input.operationId});
  return completeOutcome(actor,op.input,applied,{recovered:true});
 }
 async function submit(actor,input){
  if(!validManageId(actor))return cardFail('invalid_actor');
  if(!input||typeof input!=='object'||Array.isArray(input))return cardFail('invalid_input');
  if(input.action==='recover')return recover(actor,input);
  if(input.action==='authorize-preferences')return authorize(actor,input);
  if(!CARD_ACTIONS.includes(input.action))return cardFail('unsupported_action');
  if(Object.keys(input).some(k=>!CARD_FIELDS.includes(k)))return cardFail('unknown_field');
  if(input.action!=='adjust'&&(input.content!==undefined||input.expectedVersion!==undefined||input.expectedHash!==undefined))return cardFail('unknown_field');
  let written;try{written=manage.write(actor,input);}catch{return cardFail('storage_error',503);}
  if(!written||!written.ok){
   const code=written?.code||'storage_error';const extra={};
   if(written?.current)extra.current=publicSnapshotOf(written.current);
   if(written?.currentVersion!==undefined)extra.currentVersion=written.currentVersion;
   if(written?.refreshRequired)extra.refreshRequired=true;
   return cardFail(code,CARD_FAIL_STATUS[code]||written?.status||400,extra);
  }
  let applied=null;
  if(written.status===202||(written.status===200&&written.operation)){try{applied=manage.process(actor,input.operationId);}catch{applied=null;}}
  else applied=written;
  return completeOutcome(actor,input,applied);
 }
 return {read,submit};
}
