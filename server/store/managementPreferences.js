// Shared semantics for SQLite/JSON StorePort. Persistence and transaction belong to each backend.
import {createHash} from 'node:crypto';
export const MANAGEMENT_SCHEMA='manage/2';
export const MANAGEMENT_CAPABILITIES=Object.freeze(['briefs.enabled','briefs.schedule','preferences.edit','memory.edit']);
export function canonicalJson(value){const walk=x=>{if(x===null||typeof x==='string'||typeof x==='boolean')return x;if(typeof x==='number'&&Number.isFinite(x))return x;if(Array.isArray(x))return Array.from(x,walk);if(x&&[Object.prototype,null].includes(Object.getPrototypeOf(x)))return Object.fromEntries(Object.keys(x).sort().map(k=>[k,walk(x[k])]));throw Error('invalid_json');};return JSON.stringify(walk(value));}
export const manageHash=value=>createHash('sha256').update(canonicalJson(value)).digest('hex');
export const managementPartition=actor=>'__manage_v2__'+manageHash(actor);
export const validManageId=v=>typeof v==='string'&&/^[A-Za-z0-9._-]{1,100}$/.test(v)&&!['__proto__','constructor','prototype'].includes(v);
export function emptyManagement(actor){return {owner:actor,schemaVersion:MANAGEMENT_SCHEMA,version:0,content:{text:'',briefs:{}},capabilities:{},receipts:{},updatedAt:null};}
export function managementSnapshot(state){return {owner:state.owner,schemaVersion:state.schemaVersion,version:state.version,contentHash:manageHash({schemaVersion:state.schemaVersion,content:state.content}),content:structuredClone(state.content),updatedAt:state.updatedAt};}
export function validateManagement(state,actor){if(!state||state.owner!==actor||state.schemaVersion!==MANAGEMENT_SCHEMA||!Number.isSafeInteger(state.version)||state.version<0||typeof state.content?.text!=='string'||!state.content.briefs||typeof state.content.briefs!=='object'||Array.isArray(state.content.briefs)||!state.capabilities||typeof state.capabilities!=='object'||Array.isArray(state.capabilities)||!state.receipts||typeof state.receipts!=='object'||Array.isArray(state.receipts))throw Error('invalid_management_state');for(const [key,value] of Object.entries(state.content.briefs)){if(!validManageId(key)||!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>!['enabled','schedule'].includes(k))||(Object.hasOwn(value,'enabled')&&typeof value.enabled!=='boolean'))throw Error('invalid_brief_override');if(value.schedule){const x=value.schedule;if(x.cadence!=='daily'||!/^([01]\d|2[0-3]):[0-5]\d$/.test(x.time)||typeof x.timezone!=='string'||x.weekday!=null)throw Error('invalid_schedule');new Intl.DateTimeFormat('en',{timeZone:x.timezone}).format(0);}}
for(const [id,cap] of Object.entries(state.capabilities))if(!MANAGEMENT_CAPABILITIES.includes(id)||!cap||!['granted','revoked'].includes(cap.state)||cap.scope!=='self'||!Number.isSafeInteger(cap.version)||cap.version<1||!Number.isFinite(Date.parse(cap.updatedAt))||cap.basis!=='user_explicit')throw Error('invalid_capability');
for(const [id,receipt] of Object.entries(state.receipts))if(!validManageId(id)||!receipt||receipt.operationId!==id||!/^[a-f0-9]{64}$/.test(receipt.digest)||!Number.isSafeInteger(receipt.version)||receipt.version<1||receipt.version>state.version||receipt.snapshot?.owner!==actor||receipt.snapshot?.version!==receipt.version||(! /^[a-f0-9]{64}$/.test(receipt.snapshot?.contentHash)||receipt.snapshot.contentHash!==manageHash({schemaVersion:MANAGEMENT_SCHEMA,content:receipt.snapshot.content})))throw Error('invalid_receipt');
canonicalJson(state);return state;}
const fail=(code,status=400)=>({ok:false,code,status});
export function commitManagement(current,input){
 try{
 const {actor,operationId,expectedVersion,expectedHash,payload,nowMs}=input??{};
 if(!validManageId(actor)||!validManageId(operationId)||!Number.isFinite(nowMs)||Math.abs(nowMs)>8.64e15||!Number.isSafeInteger(expectedVersion)||expectedVersion<0||typeof expectedHash!=='string'||!payload||typeof payload!=='object'||Array.isArray(payload))return fail('invalid_input');
 validateManagement(current,actor);const digest=manageHash({expectedVersion,expectedHash,payload,...(Object.hasOwn(input,'receiptContext')?{receiptContext:input.receiptContext}:{})});
 const prior=Object.hasOwn(current.receipts,operationId)?current.receipts[operationId]:null;
 if(prior)return prior.digest===digest?{ok:true,replayed:true,receipt:structuredClone(prior),snapshot:structuredClone(prior.snapshot),state:current,changed:false}:fail('operation_conflict',409);
 const snapshot=managementSnapshot(current);if(expectedVersion!==snapshot.version||expectedHash!==snapshot.contentHash)return {...fail('version_conflict',409),current:snapshot};
 const next=structuredClone(current),at=new Date(nowMs).toISOString();
 const requireCapability=id=>next.capabilities[id]?.state==='granted';
 if(payload.type==='grant'){
  if(Object.keys(payload).some(k=>!['type','capabilityId','state','expectedCapabilityVersion'].includes(k))||!MANAGEMENT_CAPABILITIES.includes(payload.capabilityId)||!['granted','revoked'].includes(payload.state))return fail('unknown_capability');
  const old=next.capabilities[payload.capabilityId];if(payload.expectedCapabilityVersion!==(old?.version??0))return fail('version_conflict',409);
  next.capabilities[payload.capabilityId]={state:payload.state,scope:'self',version:(old?.version??0)+1,updatedAt:at,basis:'user_explicit'};
 }else if(payload.type==='preferences'){
  if(Object.keys(payload).some(k=>!['type','text'].includes(k))||typeof payload.text!=='string'||!payload.text.trim()||Array.from(payload.text).length>500)return fail('invalid_content');
  if(!requireCapability('preferences.edit'))return fail('capability_denied',403);
  next.content.text=payload.text.trim();
 }else if(payload.type==='preferenceEntry'){
  if(Object.keys(payload).some(k=>!['type','id','text','remove'].includes(k))||!validManageId(payload.id))return fail('invalid_content');
  if(payload.remove!==true&&(typeof payload.text!=='string'||!payload.text.trim()||Array.from(payload.text).length>500))return fail('invalid_content');
  if(!requireCapability('preferences.edit'))return fail('capability_denied',403);
  if(payload.id==='manage-text')next.content.text=payload.remove===true?'':payload.text.trim();else{next.content.preferenceEntries??={};next.content.preferenceEntries[payload.id]=payload.remove===true?null:{id:payload.id,text:payload.text.trim(),ownerId:actor,updatedAt:at};}
 }else if(payload.type==='preferenceEntries'){
  // 一次提交多条偏好条目（资料页「称呼+身份」这类一次保存多行的入口），原子生效：
  // 先整体形状/ID/内容校验，再能力校验，最后写入；任一条非法则整批拒绝，不留半写入。
  if(Object.keys(payload).some(k=>!['type','entries'].includes(k))||!Array.isArray(payload.entries)||payload.entries.length<1||payload.entries.length>16)return fail('invalid_content');
  const seen=new Set();
  for(const entry of payload.entries){
   if(!entry||typeof entry!=='object'||Array.isArray(entry)||Object.keys(entry).some(k=>!['id','text','remove'].includes(k))||!validManageId(entry.id)||seen.has(entry.id))return fail('invalid_content');
   if(entry.remove!==true&&(typeof entry.text!=='string'||!entry.text.trim()||Array.from(entry.text).length>500))return fail('invalid_content');
   seen.add(entry.id);
  }
  if(!requireCapability('preferences.edit'))return fail('capability_denied',403);
  for(const entry of payload.entries){
   if(entry.id==='manage-text')next.content.text=entry.remove===true?'':entry.text.trim();else{next.content.preferenceEntries??={};next.content.preferenceEntries[entry.id]=entry.remove===true?null:{id:entry.id,text:entry.text.trim(),ownerId:actor,updatedAt:at};}
  }
 }else if(payload.type==='brief'){
  if(Object.keys(payload).some(k=>!['type','briefId','enabled','schedule'].includes(k))||!validManageId(payload.briefId)||(!Object.hasOwn(payload,'enabled')&&!Object.hasOwn(payload,'schedule')))return fail('invalid_brief_override');
  const change={};
  if(Object.hasOwn(payload,'enabled')){if(typeof payload.enabled!=='boolean')return fail('invalid_enabled');if(!requireCapability('briefs.enabled'))return fail('capability_denied',403);change.enabled=payload.enabled;}
  if(Object.hasOwn(payload,'schedule')){
   if(!requireCapability('briefs.schedule'))return fail('capability_denied',403);const schedule=payload.schedule;
   if(!schedule||typeof schedule!=='object'||Array.isArray(schedule)||Object.keys(schedule).some(k=>!['cadence','time','timezone','weekday'].includes(k))||schedule.cadence!=='daily'||!/^([01]\d|2[0-3]):[0-5]\d$/.test(schedule.time)||typeof schedule.timezone!=='string'||schedule.weekday!=null)return fail('invalid_schedule');
   try{new Intl.DateTimeFormat('en',{timeZone:schedule.timezone}).format(0);}catch{return fail('invalid_schedule');}
   change.schedule={cadence:'daily',time:schedule.time,timezone:schedule.timezone,weekday:null};
  }
  next.content.briefs[payload.briefId]={...(next.content.briefs[payload.briefId]??{}),...change};
 }else return fail('unsupported_action');
 next.version++;next.updatedAt=at;const after=managementSnapshot(next);
 const receipt={operationId,digest,version:next.version,createdAt:at,snapshot:after};next.receipts[operationId]=receipt;
 return {ok:true,replayed:false,receipt,snapshot:after,state:next,changed:true};
 }catch{return fail('invalid_input');}
}
