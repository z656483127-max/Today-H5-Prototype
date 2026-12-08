// L2 read-only profile context. No model calls, writes, or changes to judge4 authority.
import {listProfile} from '../memory/profile.js';
// P1 画像溯源（citations）：listProfile 已按 basis/generatedFrom 指纹做删除/更正失效传播，
// 因此下方 profile.facts 只含"有效"画像条目；失效条目仅以 key 形式留在 profile.unknown，不正向回喂判断层。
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
