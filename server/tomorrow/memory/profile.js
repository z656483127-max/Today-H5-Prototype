// L3 profile adapter: same memory lock/CAS/four-hashes, no independent persistence.
import {nightlySourceFingerprint,currentAffirmedFacts} from '../memory.js';
const active=(f,now)=>f.expiresAt==null||f.expiresAt>now;
export function buildProfiles({actor,state,nowMs}) {
 if(!actor||(!Number.isFinite(nowMs)||Math.abs(nowMs)>8.64e15))throw new TypeError('actor and explicit nowMs required');
 const sources=state.facts.filter(f=>f.actor===actor&&active(f,nowMs)&&['stated','confirmed'].includes(f.certainty||'stated'));
 const positive=currentAffirmedFacts(sources.filter(f=>['fact','goal',undefined,null].includes(f.type)));
 const isGoal=f=>f.type==='goal'||f.goal===true;
 const goals=positive.filter(isGoal).map(f=>({key:f.profileKey||f.factId,value:f.text,topic:f.topic||null,reason:f.goalReason||null,basis:[f.factId]}));
 const generatedFrom={sourceIds:sources.map(f=>f.factId),fingerprints:sources.map(f=>nightlySourceFingerprint(state,f))};
 const updatedAt=new Date(nowMs).toISOString();
 const common={actor,schemaVersion:'store-profile/1',version:0,updatedAt,expiresAt:null,generatedFrom};
 // Rules preserve source text; they do not infer occupations/roles/preferences from narrative.
 return {summary:{...common,profileId:'summary-'+actor,kind:'memorySummary',state:'draft',text:positive.map(f=>f.text).join('\n'),generatedAt:updatedAt,unknown:['model_synthesis_not_implemented']},
 userFacts:{...common,profileId:'facts-'+actor,kind:'userFacts',facts:positive.map(f=>({key:f.profileKey||f.factId,value:f.text,basis:[f.factId],certainty:f.certainty||'stated',updatedAt,unknown:false,...(isGoal(f)?{goal:true,topic:f.topic||null}:{})})),goals,tabooRefs:sources.filter(f=>f.type==='taboo').map(f=>f.factId),conflicts:[],unknown:[]}};
}
export function saveProfile(store,input,{env=process.env}={}){if(env.STORE_PROFILE!=='1')return {enabled:false};return store.saveProfile(input.actor,input);}
export function listProfile(store,actor,{env=process.env,nowMs}={}){
 if(env.STORE_PROFILE!=='1')return {enabled:false};
 if((!Number.isFinite(nowMs)||Math.abs(nowMs)>8.64e15))return {ok:false,code:'invalid_clock'};
 const snapshot=store.profileSnapshot(actor);if(!snapshot.ok)return snapshot;
 const {state}=snapshot;
 const affirmed=currentAffirmedFacts(state.facts);
 const current=new Map(state.facts.filter(f=>f.actor===actor&&active(f,nowMs)&&['stated','confirmed'].includes(f.certainty||'stated')&&(f.type==='taboo'||affirmed.includes(f))).map(f=>[f.factId,f]));
 const items=state.profiles.filter(p=>p.schemaVersion==='store-profile/1'&&(p.expiresAt==null||p.expiresAt>nowMs)).map(p=>{
 const valid=new Set((p.generatedFrom?.sourceIds||[]).filter((id,i)=>{const f=current.get(id);return f&&nightlySourceFingerprint(state,f)===p.generatedFrom.fingerprints[i];}));
 if(p.kind==='memorySummary')return {...p,state:valid.size===(p.generatedFrom?.sourceIds?.length??0)?p.state:'stale'};
 const facts=(p.facts||[]).filter(f=>f.unknown!==true&&typeof f.key==='string'&&f.key.length>0&&f.value!==undefined&&f.basis?.length&&f.basis.every(id=>valid.has(id)&&current.get(id).type!=='taboo')&&['stated','confirmed'].includes(f.certainty));
 const grouped=new Map();for(const f of facts){const group=grouped.get(f.key)||[];group.push(f);grouped.set(f.key,group);}
 const conflicts=[...grouped.entries()].filter(([,rows])=>new Set(rows.map(r=>JSON.stringify(r.value))).size>1).map(([key,rows])=>({key,candidates:rows.flatMap(r=>r.basis),resolved:null}));
 return {...p,facts:facts.filter(f=>!conflicts.some(c=>c.key===f.key)),conflicts,tabooRefs:(p.tabooRefs||[]).filter(id=>valid.has(id)&&current.get(id).type==='taboo'),unknown:(p.facts||[]).filter(f=>!facts.includes(f)).map(f=>f.key)};
 });return {ok:true,items};
}
export function getProfile(store,actor,id,options){const r=listProfile(store,actor,options);return r.ok?{ok:true,profile:r.items.find(p=>p.profileId===id)??null}:r;}
