// L4 owner brief policy: read-only override resolution; no legacy global mutation or dispatch.
import {store} from '../../store/index.js';
export function resolveManagedBriefs(actor,{env=process.env,port=store.managementPreferences,legacy=()=>store.briefs.list(),nowMs=Date.now(),trigger='manual'}={}){
 if(env.MANAGE_BYPASS!=='1')return {enabled:false};
 try{const read=port.read(actor);if(!read.ok)return read;const overrides=read.state.content.briefs;const rows=legacy();if(!Array.isArray(rows))throw Error('invalid_legacy_briefs');
 const enabled={morning:true,evening:true,health:true};const effective=rows.map(row=>{
 const override=Object.hasOwn(overrides,row.id)?overrides[row.id]:{};const value={...row,...override,owner:actor,overrideApplied:Object.keys(override).length>0};
 const enableAuthorized=!Object.hasOwn(override,'enabled')||override.enabled===false||read.state.capabilities['briefs.enabled']?.state==='granted';
 let due=true;if(trigger==='scheduled'){
  const scheduleAuthorized=!Object.hasOwn(override,'schedule')||read.state.capabilities['briefs.schedule']?.state==='granted';
  if(!scheduleAuthorized||value.schedule?.cadence!=='daily'||!Number.isFinite(nowMs)||!value.schedule?.time||!value.schedule?.timezone)due=false;
  else {const parts=new Intl.DateTimeFormat('en-GB',{timeZone:value.schedule.timezone,hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(nowMs);const hm=parts.find(p=>p.type==='hour')?.value+':'+parts.find(p=>p.type==='minute')?.value;due=hm===value.schedule.time;}
 }
 const key=row.kind==='morning_brief'?'morning':row.kind==='evening_brief'?'evening':row.kind==='health_brief'?'health':null;
 if(key)enabled[key]=value.enabled!==false&&enableAuthorized&&due;
 return {...value,due,allowed:value.enabled!==false&&enableAuthorized&&due};
 });return {ok:true,enabled:true,allowed:enabled,briefs:effective,version:read.snapshot.version};
 }catch{return {ok:false,code:'manage.brief_policy_unavailable',status:503};}
}
