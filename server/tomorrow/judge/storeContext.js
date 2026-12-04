// L2 read-only profile context. No model calls, writes, or changes to judge4 authority.
import {listProfile} from '../memory/profile.js';
import {createMemoryStore} from '../memory.js';
export function withStoreProfile(context,{store,actor,nowMs,env=process.env}={}){
 if(env.STORE_PROFILE!=='1')return context;
 try{
  const result=listProfile(store??createMemoryStore(),actor,{nowMs,env});
  if(!result.ok)return {...context,profileStatus:'unknown',profileUnavailable:result.code};
  // The writer keeps one current row per profile ID. Duplicate/parallel rows are ambiguous, not a fallback version.
  const profiles=result.items.filter(p=>p.kind==='userFacts'&&p.actor===actor);
  if(profiles.length>1)return {...context,profileStatus:'unknown',profileUnavailable:'profile_conflict'};
  const profile=profiles[0];
  if(!profile)return {...context,profileStatus:'unknown'};
  return {...context,profileStatus:profile.facts.length||profile.tabooRefs.length?'provided':'unknown',
   profile:{facts:profile.facts,conflicts:profile.conflicts,tabooRefs:profile.tabooRefs,unknown:profile.unknown},
   profileConstraints:{tabooRefs:profile.tabooRefs,source:'userFacts',authority:'hint_only'},
   profileVersion:profile.version};
 }catch{return {...context,profileStatus:'unknown',profileUnavailable:'profile_read_failed'};}
}
