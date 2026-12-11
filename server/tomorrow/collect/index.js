import {recordEvent} from '../events/record.js';
import {sourceRunsEnabled} from '../pipelineFlags.js';
import {recordSourceRun} from '../../store/sourceRuns.js';
// L3 normalizer is pure; the opt-in Event entry explicitly reuses recordEvent/eventJournal.
// Method: explicit evidence; types: three envelopes; time: preserve unknown;
// weight: none; presentation: original payload and explainable entity references.
import {identityKeyOf,eventIdOf} from '../events/identity.js';
import {computeFourHashes} from '../fourHashes.js';
const own=(o,k)=>Object.prototype.hasOwnProperty.call(o??{},k);
const object=v=>v&&typeof v==='object'&&!Array.isArray(v)?v:{};
const text=v=>typeof v==='string'&&v.trim()?v:null;
const types=['Event','Sample','Document'];
function iso(v){if(typeof v!=='string'&&typeof v!=='number')return null;if(v===''||v===null)return null;const n=typeof v==='number'?v:Date.parse(v);return Number.isFinite(n)&&Math.abs(n)<=8.64e15?new Date(n).toISOString():null;}
function canonical(v){
 if(v===null||typeof v==='string'||typeof v==='boolean')return v;
 if(typeof v==='number'&&Number.isFinite(v))return v;
 if(Array.isArray(v))return Array.from(v,canonical);
 if(v&&typeof v==='object'&&[Object.prototype,null].includes(Object.getPrototypeOf(v)))return Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])]));
 throw new TypeError('unsupported_payload');
}
export function normalizeEntities(mentions=[],{owner,source,aliases=[]}={}){
 return (Array.isArray(mentions)?mentions:[]).map(raw=>{
  const matches=(owner&&source&&typeof raw==='string'&&Array.isArray(aliases)?aliases:[]).filter(a=>a&&['owner','source','alias','basis','entityId'].every(k=>own(a,k))&&a.owner===owner&&a.source===source&&a.alias===raw&&['user_explicit','memory_fixed'].includes(a.basis)&&text(a.entityId));
  const ids=[...new Set(matches.map(a=>a.entityId))];
  return ids.length===1?{raw,status:'resolved',entityId:ids[0],basis:matches[0].basis}:{raw,status:'unknown',entityId:null,basis:ids.length?'ambiguous_alias':'missing_explicit_alias'};
 });
}
export function normalizeCollected(value={}, {aliases=[]}={}){
 const raw=object(value),input=Object.fromEntries(Object.keys(raw).map(k=>[k,raw[k]])),recordRaw=object(input.record),record=Object.fromEntries(Object.keys(recordRaw).map(k=>[k,recordRaw[k]])),existing=Boolean(text(record.event_id));
 let collection=null;try{collection=object(JSON.parse(record.tags_json??'{}').collection);}catch{}
 if(existing&&own(input,'type')&&input.type!==undefined&&input.type!=='Event')return {ok:false,code:'collect.type_mismatch'};
 if(existing&&text(input.owner)&&input.owner!==record.actor)return {ok:false,code:'collect.owner_mismatch'};
 const owner=text(existing?record.actor:input.owner),source=text(existing?(collection?.type==='Event'&&text(collection.originSource)?collection.originSource:record.channel):input.source);
 const unknown=[];
 let type='unknown';
 if(existing)type='Event';
 else if(own(input,'type')&&input.type!==undefined)type=types.includes(input.type)?input.type:'unknown';
 else {
  const sample=text(input.metric)&&typeof input.value==='number'&&Number.isFinite(input.value);
  const document=text(input.filename)||text(input.mime);
  if(Boolean(sample)!==Boolean(document))type=sample?'Sample':'Document';
 }
 if(type==='unknown')unknown.push('type');if(!owner)unknown.push('owner');if(!source)unknown.push('source');
 const occurredAt=iso(existing?record.occurred_at:input.occurredAt);if(!occurredAt)unknown.push('occurredAt');
 let existingPayload={text:record.text??null};if(existing&&collection?.type==='Event'&&collection.originSource)try{existingPayload=JSON.parse(record.text);}catch{}
 const payload=existing?existingPayload:own(input,'payload')?input.payload:Object.fromEntries(['text','metric','value','unit','filename','mime'].filter(k=>own(input,k)).map(k=>[k,input[k]]));
 const entityRefs=existing&&Array.isArray(collection?.entityRefs)?structuredClone(collection.entityRefs):normalizeEntities(input.entities,{owner,source,aliases});if(entityRefs.some(e=>e.status==='unknown'))unknown.push('entityRefs');
 let hashes=null,identityKey=null,id=null,recordInput=null;
 if(existing){
  id=record.event_id;identityKey=text(record.identity_key);
  try{const h=record.hashes??JSON.parse(record.hashes_json??'null');if(h&&['contentHash','parentHash','versionHash','auditHash'].every(k=>/^[a-f0-9]{64}$/.test(h[k])))hashes=h;}catch{}
 }else{
  let content=null;
  try{const serialized=JSON.stringify(canonical(payload));if(serialized!==undefined)content=(type==='Event'?'':type+':')+serialized;}catch{}
  const at=iso(input.recordedAt);if(!at)unknown.push('recordedAt'); // Audit time is when the system recorded it; occurrence time stays independent.
  if(content!==null&&owner&&source&&type!=='unknown'&&at){
   const parent=typeof input.parentContent==='string'?(type==='Event'?'':type+':')+input.parentContent:input.parentContent;
   const h=computeFourHashes({content,parentContent:parent,version:input.version??1,actor:owner,at});
   if(h.ok){
    hashes=h.hashes;
    // Reuse the identity primitive; type/source are unambiguous structured content keys.
    const key=text(input.identityKey)??hashes.contentHash;
    // P0 修正（架构评审 2026-12-04）：
      // ① Sample 完整发生时点进 identity：同日同值不同时间也不是重复采样
      // ② source 保留为 identity 分量：跨来源隔离（宁可多存不误合并——有意的设计，非缺陷）
      const dayKey = type === 'Sample' ? occurredAt : 'nodate';
      if(type!=='Sample'||occurredAt)identityKey=identityKeyOf({topicKey:JSON.stringify([type,source,key]),recordedDay:dayKey});
    id=identityKey?eventIdOf(owner,identityKey):null;
    // Pure handoff descriptor; runCollectTypes executes it only for valid Events.
    if(occurredAt&&(input.version??1)===1&&input.parentContent==null)recordInput={type,collectionSource:source,collectionEntities:entityRefs,actor:owner,channel:'system',sourceKey:identityKey,occurredAt,recordedAt:at,text:content};
   }
  }
 }
 if(!hashes)unknown.push('hashes');if(!identityKey)unknown.push('identityKey');if(!id)unknown.push('id');
 return {id,type,owner,occurredAt,source,identityKey,contentHash:hashes?.contentHash??null,payload,entityRefs,unknown,hashes,recordInput};
}
export function runCollectTypes(input,{env=process.env,...options}={}){
 if(env.COLLECT_TYPES!=='1')return {enabled:false};
 const startedAt=new Date().toISOString();
 // 链路① P0-2：写入口落一行 sourceRuns（开关默认关；记录失败不影响采集结果）。
 const finish=result=>{
  if(sourceRunsEnabled(env)){
   try{
    const actor=typeof input?.owner==='string'?input.owner:null;
    const sourceId=typeof input?.source==='string'?input.source:(result?.envelope?.source??null);
    if(actor&&sourceId){
     const ok=result?.ok===true;
     const failureCode=!ok?(result?.code||result?.reasonCode||null):null;
     recordSourceRun({actor,sourceId,taskId:input?.sourceTaskId??input?.taskId,traceId:input?.traceId,
       iterations:Number.isSafeInteger(input?.iterations)?input.iterations:1,
       toolCalls:Number.isSafeInteger(input?.toolCalls)?input.toolCalls:0,
       candidatesFound:ok?1:0,
       outcomeSummary:(ok?'collected':(failureCode||'failed'))+(result?.envelope?.type?':'+result.envelope.type:''),
       status:ok?'succeeded':(result?.ok===false?'failed':'partial'),
       error:ok?null:String(result?.message||failureCode||'collect failed'),startedAt});
    }
   }catch{}
  }
  return result;
 };
 const envelope=normalizeCollected(input,options);
 if(envelope.ok===false)return finish({enabled:true,...envelope});
 // Only Event enters the existing journal. Samples/documents remain typed envelopes.
 if(envelope.type!=='Event'||(own(input,'record')&&own(input.record,'event_id')&&input.record.event_id))return finish({enabled:true,envelope});
 if(!envelope.recordInput)return finish({enabled:true,ok:false,code:'collect.event_invalid',envelope});
 const recorded=recordEvent(envelope.recordInput);
 if(recorded.ok&&recorded.hashes?.contentHash!==envelope.contentHash)return finish({enabled:true,ok:false,code:'collect.event_conflict',envelope});
 // Replays report the authoritative journal hashes, including the first audit receipt.
 return finish({enabled:true,...recorded,envelope:recorded.ok?{...envelope,hashes:recorded.hashes,contentHash:recorded.hashes.contentHash}:envelope});
}
