import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {createMemoryStore} from './memory.js';import {buildProfiles,saveProfile} from './memory/profile.js';
import {withStoreProfile} from './judge/storeContext.js';import {buildDecideContext,decideFeed} from './judge/decide.js';
const now=1796374800000,env={STORE_PROFILE:'1'};
const fbSnapshot={getTaskState:()=>null,feedbackKindsFor:()=>[],listFeedback:()=>[]};
const base={actor:'u',tasks:[],prefs:[],fbSnapshot,suppressionRules:[],header:{},now,wakeStore:{activeFor:()=>new Map()}};
function fixture(){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'store-feedback-'));const filePath=path.join(dir,'memory.json');const facts=[{factId:'a',actor:'u',text:'likes tea',certainty:'stated',type:'fact',scope:'global',version:1,createdAt:new Date(now).toISOString(),expiresAt:null},{factId:'t',actor:'u',text:'do not mention calls',certainty:'confirmed',type:'taboo',scope:'global',version:1,createdAt:new Date(now).toISOString(),expiresAt:null}];fs.writeFileSync(filePath,JSON.stringify({version:1,facts}));const store=createMemoryStore({filePath,now:()=>now});const p=buildProfiles({actor:'u',state:store.profileSnapshot('u').state,nowMs:now}).userFacts;assert.equal(saveProfile(store,p,{env}).ok,true);return {dir,filePath,store};}
function run(fn){const f=fixture();try{fn(f);}finally{fs.rmSync(f.dir,{recursive:true,force:true});}}
test('disabled production builder never reads profile and preserves original output',()=>{
 const profileStore=new Proxy({},{get(){throw Error('must not read');}});
 const a=buildDecideContext({...base,env:{}}),b=buildDecideContext({...base,env:{},profileStore});assert.deepEqual(a,b);assert.equal(b.profile,undefined);
 const c={value:1};assert.equal(withStoreProfile(c,{env:{},store:profileStore}),c);
});
test('production context reads current profile and taboo hints without writes or changing judge authority',()=>run(f=>{
 const before=fs.readFileSync(f.filePath,'utf8');let reads=0;const store={profileSnapshot:actor=>{reads++;return f.store.profileSnapshot(actor);},saveProfile(){throw Error('write forbidden');}};
 const plain=buildDecideContext({...base,env:{}}),wired=buildDecideContext({...base,env,profileStore:store});assert.equal(reads,1);assert.equal(wired.profile.facts.length,1);assert.deepEqual(wired.profileConstraints.tabooRefs,['t']);assert.equal(wired.profileConstraints.authority,'hint_only');
 const task={id:'task',taskType:'plan',status:'succeeded',name:'Example',createdAt:new Date(now).toISOString()};assert.deepEqual(decideFeed([task],wired),decideFeed([task],plain));assert.equal(fs.readFileSync(f.filePath,'utf8'),before);
}));
test('missing/expired profile is explicit unknown and does not block context',()=>run(f=>{
 let c=buildDecideContext({...base,actor:'other',env,profileStore:f.store});assert.equal(c.profileStatus,'unknown');assert.equal(c.profile,undefined);
 const data=JSON.parse(fs.readFileSync(f.filePath,'utf8'));data.profiles[0].expiresAt=now;fs.writeFileSync(f.filePath,JSON.stringify(data));c=buildDecideContext({...base,env,profileStore:f.store});assert.equal(c.profileStatus,'unknown');assert.equal(c.profile,undefined);
}));
test('source correction withdraws old labels and re-read never caches prior profile versions',()=>run(f=>{
 assert.equal(buildDecideContext({...base,env,profileStore:f.store}).profileVersion,1);
 const snapshot=f.store.profileSnapshot('u').state;const updated=buildProfiles({actor:'u',state:snapshot,nowMs:now}).userFacts;updated.version=1;assert.equal(saveProfile(f.store,updated,{env}).ok,true);assert.equal(buildDecideContext({...base,env,profileStore:f.store}).profileVersion,2);
 const data=JSON.parse(fs.readFileSync(f.filePath,'utf8'));data.facts[0].text='changed';data.facts[1].certainty='denied';fs.writeFileSync(f.filePath,JSON.stringify(data));const before=fs.readFileSync(f.filePath,'utf8');const c=buildDecideContext({...base,env,profileStore:f.store});assert.deepEqual(c.profile.facts,[]);assert.deepEqual(c.profileConstraints.tabooRefs,[]);assert.equal(c.profileStatus,'unknown');assert.equal(fs.readFileSync(f.filePath,'utf8'),before);
}));
test('parallel profiles or a failed reader become unknown, not an arbitrary authoritative profile',()=>{
 const error=withStoreProfile({}, {env,actor:'u',nowMs:now,store:{profileSnapshot(){throw Error('bad');}}});assert.equal(error.profileStatus,'unknown');assert.equal(error.profile,undefined);
 run(f=>{const state=JSON.parse(fs.readFileSync(f.filePath,'utf8'));state.profiles.push({...state.profiles[0],version:2});fs.writeFileSync(f.filePath,JSON.stringify(state));let c=buildDecideContext({...base,env,profileStore:f.store});assert.equal(c.profileUnavailable,'profile_conflict');assert.equal(c.profile,undefined);state.profiles[1].profileId='parallel';fs.writeFileSync(f.filePath,JSON.stringify(state));c=buildDecideContext({...base,env,profileStore:f.store});assert.equal(c.profileStatus,'unknown');});
});
