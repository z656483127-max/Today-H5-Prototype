// L2 explicit bypass context assembler. GET is read-only; production decide is unchanged.
import {listProfile} from '../memory/profile.js';
export function withStoreProfile(context,{store,actor,nowMs,env=process.env}={}){
 if(env.STORE_PROFILE!=='1')return context;
 const result=listProfile(store,actor,{nowMs,env});if(!result.ok)return {...context,profileUnavailable:result.code};
 const profile=result.items.filter(p=>p.kind==='userFacts').sort((a,b)=>b.version-a.version)[0];
 return profile?{...context,profile:{facts:profile.facts,conflicts:profile.conflicts,tabooRefs:profile.tabooRefs,unknown:profile.unknown}}:context;
}
