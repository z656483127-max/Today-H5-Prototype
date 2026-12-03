// Real push/tick handler + owner-scoped SQLite, real Run/worker results and encrypted
// Web Push. Only the last transport is replaced. No real devices, keys or network.
import {test, beforeEach, after} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {registerHooks} from 'node:module';
import {fileURLToPath,pathToFileURL} from 'node:url';
import crypto from 'node:crypto';

const root=fileURLToPath(new URL('../../',import.meta.url));
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'push-production-chain-'));
for(const [key,file] of Object.entries({
 STORE_DATA_DIR:'store',LEGACY_STORE_DIR:'legacy',P5_STORE_PATH:'p5.sqlite',
 TOMORROW_STATE_PATH:'feedback.json',TOMORROW_MEMORY_PATH:'memory.json',
 TOMORROW_SCENE_PATH:'scene.json',TOMORROW_SUPPRESSION_PATH:'suppression.json',
 TOMORROW_CALENDAR_PATH:'calendar.json',TOMORROW_RELATIONS_PATH:'relations.json',
 TOMORROW_AUTHN_DB:'authn.sqlite',PUSH_SUBSCRIPTIONS_PATH:'push.json',
})) process.env[key]=path.join(dir,file);
Object.assign(process.env,{STORE_BACKEND:'sqlite',TOMORROW_AUTHN_ENABLED:'1',SCHEDULER_ENABLED:'0',
 REAL_MODEL_ENABLED:'0',REAL_EXECUTION:'0',REAL_OBSERVATION:'0',EXTERNAL_ACTION:'0'});
const hook=registerHooks({resolve(specifier,context,next){
 if(specifier==='next/server') return {url:pathToFileURL(path.join(root,'node_modules/next/server.js')).href,shortCircuit:true};
 if(specifier.startsWith('@/')){
  const base=path.join(root,specifier.slice(2));
  for(const file of [base+'.js',path.join(base,'index.js')])
   if(fs.existsSync(file)) return {url:pathToFileURL(file).href,shortCircuit:true};
 }
 return next(specifier,context);
}});
const {POST}=await import('../../app/api/tomorrow/push/tick/route.js');
const {guardianTick,listActors}=await import('./pushGuardian.js');
const {createPushService}=await import('./pushService.js');
const {storeForOwner}=await import('./authn/ownerStore.js');
const {acceptRun,confirmRun}=await import('./runService.js');
const {defaultFeedbackStore}=await import('./feedback.js');
const {createSuppressionStore}=await import('./suppression.js');
const {readDayState}=await import('./events/state.js');
const {localDayKey}=await import('./events/identity.js');
const {ensureSqlite}=await import('../store/sqlite.js');

const wall=Date.now,originalFetch=globalThis.fetch;
const date=new Date();date.setHours(10,0,0,0);const NOW=+date;
let clock=NOW;
Date.now=()=>clock;
let serial=0,calls=[],transport=async()=>new Response(null,{status:201});
globalThis.fetch=async (...args)=>{calls.push(args);return transport(...args);};
const SECRET='push-fixture-internal-token';
const PRIVATE=Buffer.alloc(32,7).toString('base64url');
const devices=new Map();
beforeEach(()=>{
 fs.rmSync(process.env.PUSH_SUBSCRIPTIONS_PATH,{force:true});
 clock=NOW;calls=[];devices.clear();transport=async()=>new Response(null,{status:201});
 process.env.GUARDIAN_TOKEN=SECRET;
 process.env.PUSH_VAPID_PRIVATE=PRIVATE;
 process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED='0';
});
after(()=>{Date.now=wall;globalThis.fetch=originalFetch;hook.deregister();
 globalThis.__todaySqlite?.close();delete globalThis.__todaySqlite;fs.rmSync(dir,{recursive:true,force:true});});
const owner=()=> 'own-push-fixture-'+(++serial);
async function seed(actor,{due=true,subscribe=true}={}){
 const store=storeForOwner(actor);
 const accepted=acceptRun(store,{actor,operationId:'push-fixture-'+(++serial),text:'整理验收资料 '+serial});
 assert.equal(accepted.ok,true,JSON.stringify(accepted));
 const result=await confirmRun(store,{actor,runId:accepted.run.id,draftVersion:accepted.draftVersion});
 assert.equal(result.ok,true,JSON.stringify(result));
 const taskId=result.task.id;
 store.tasks.update(taskId,{dueAt:due?NOW-1000:NOW+3600000});
 if(subscribe) addDevice(actor);
 return taskId;
}
function addDevice(actor,suffix='one'){
 const key=crypto.createECDH('prime256v1');key.generateKeys();
 const auth=Buffer.alloc(16,5),endpoint='https://push.example/'+actor+'/'+suffix;
 const result=createPushService().upsertSubscription({actor,subscription:{endpoint,
  keys:{p256dh:key.getPublicKey('base64url'),auth:auth.toString('base64url')}}});
 assert.equal(result.ok,true,JSON.stringify(result));devices.set(endpoint,{key,auth});return endpoint;
}
async function tick(token=SECRET){
 const res=await POST(new Request('http://fixture/api/tomorrow/push/tick',{
  method:'POST',headers:token==null?{}:{'x-guardian-token':token}}));
 return {status:res.status,body:await res.json()};
}
function delivered(actor){
 const state=readDayState({actor,dayKey:localDayKey(NOW),fields:['deliveredToday']});
 assert.equal(state.ok,true);return state.values.deliveredToday?.count||0;
}
function decode([url,request]){
 const {key,auth}=devices.get(url),body=Buffer.from(request.body);
 const salt=body.subarray(0,16),asPub=body.subarray(21,21+body[20]);
 const secret=key.computeSecret(asPub);
 const ikm=crypto.hkdfSync('sha256',secret,auth,Buffer.concat([Buffer.from('WebPush: info\0'),key.getPublicKey(),asPub]),32);
 const cek=crypto.hkdfSync('sha256',ikm,salt,Buffer.from('Content-Encoding: aes128gcm\0'),16);
 const nonce=crypto.hkdfSync('sha256',ikm,salt,Buffer.from('Content-Encoding: nonce\0'),12);
 const ct=body.subarray(21+body[20]),decipher=crypto.createDecipheriv('aes-128-gcm',cek,nonce);
 decipher.setAuthTag(ct.subarray(-16));
 const plain=Buffer.concat([decipher.update(ct.subarray(0,-16)),decipher.final()]);
 assert.equal(plain.at(-1),2);return JSON.parse(plain.subarray(0,-1));
}

test('internal token is mandatory in both candidate modes before any subscriber enumeration',async t=>{
 const read=fs.readFileSync;let inspected=0;
 t.mock.method(fs,'readFileSync',function(file,...args){
  if(String(file)===process.env.PUSH_SUBSCRIPTIONS_PATH) inspected++;
  return read.call(this,file,...args);
 });
 for(const mode of ['0','1']){
  process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED=mode;
  delete process.env.GUARDIAN_TOKEN;
  assert.equal((await tick()).status,503);
  process.env.GUARDIAN_TOKEN=SECRET;
  for(const token of [null,'wrong']) assert.equal((await tick(token)).status,403);
 }
 assert.equal(inspected,0);assert.equal(calls.length,0);
});

test('corrupt subscription state is explicit failure, never a successful empty tick',async()=>{
 for(const raw of ['{broken',
  JSON.stringify({version:2,subs:[],sent:[]}),
  JSON.stringify({version:1,subs:[{actor:''}],sent:[]}),
  JSON.stringify({version:1,subs:[],sent:[],consents:[{actor:'fixture',enabled:'yes'}]})]){
  fs.writeFileSync(process.env.PUSH_SUBSCRIPTIONS_PATH,raw);
  const r=await tick();
  assert.equal(r.status,503);assert.equal(r.body.ok,false);
  assert.equal(r.body.code,'push.storage_error');
  assert.equal(calls.length,0);
  assert.equal(fs.readFileSync(process.env.PUSH_SUBSCRIPTIONS_PATH,'utf8'),raw);
 }
});

test('empty subscriber store is an explicit successful idle tick',async()=>{
 const r=await tick();assert.equal(r.status,200);assert.equal(r.body.ok,true);
 assert.equal(r.body.actors,0);assert.deepEqual(r.body.results,[]);assert.equal(calls.length,0);
});

test('due task reaches provider with owner and task URL; two devices count once, other owner stays separate',async()=>{
 const a=owner(),b=owner();
 const taskId=await seed(a);addDevice(a,'two');await seed(b,{subscribe:false});
 assert.deepEqual(listActors(),[a]);
 const r=await tick();assert.equal(r.status,200);assert.equal(r.body.ok,true,JSON.stringify(r.body));
 assert.equal(r.body.actors,1);
 const [row]=r.body.results;assert.equal(row.actor,a);
 assert.equal(row.sent[0].taskId,taskId);assert.equal(row.sent[0].subscriptions,2);
 assert.equal(calls.length,2);assert.equal(delivered(a),1);assert.equal(delivered(b),0);
 for(const call of calls){
  const payload=decode(call);
  assert.equal(payload.recipient,a);
  assert.equal(new URL(payload.url,'https://tomorrow.test').searchParams.get('taskId'),taskId);
 }
 const again=await tick();assert.equal(again.status,200);
 assert.equal(calls.length,2);assert.equal(delivered(a),1);
});

test('concurrent ticks reserve and deliver one task once',async()=>{
 const a=owner();await seed(a);
 let entered,release;const started=new Promise(r=>entered=r),wait=new Promise(r=>release=r);
 transport=async()=>{entered();await wait;return new Response(null,{status:201});};
 const first=tick();await started;
 try{
  const second=await tick();assert.equal(second.status,200);assert.equal(calls.length,1);
 }finally{release();}
 await first;assert.equal(calls.length,1);assert.equal(delivered(a),1);
});

test('mute, suppression, defer and disabled consent prevent delivery with readable reasons',async()=>{
 for(const kind of ['muted','suppressed','deferred','consent']){
  fs.rmSync(process.env.PUSH_SUBSCRIPTIONS_PATH,{force:true});
  const a=owner(),taskId=await seed(a);
  if(kind==='muted') assert.ok(defaultFeedbackStore().setTaskState({actor:a,taskId,state:'muted'}).ok);
  if(kind==='deferred') storeForOwner(a).tasks.update(taskId,{disposition:'deferred'});
  if(kind==='suppressed') assert.ok(createSuppressionStore().create({actor:a,scope:'task',taskId,reason:'fixture禁提'}).ok);
  if(kind==='consent') assert.ok(createPushService().setConsent(a,{enabled:false}).ok);
  const before=calls.length,r=await tick();
  assert.equal(r.status,200);assert.equal(calls.length,before);assert.equal(delivered(a),0);
  const row=r.body.results.find(x=>x.actor===a);assert.ok(row);assert.ok(row.skipped);
 }
});

test('constraints added during asynchronous judgment are rechecked before dispatch',async()=>{
 for(const kind of ['muted','deferred','suppressed','done']){
  const a=owner(),taskId=await seed(a,{due:false});
  const before=calls.length;
  const llm={run:async()=>{
   if(kind==='muted') defaultFeedbackStore().setTaskState({actor:a,taskId,state:'muted'});
   if(kind==='deferred') storeForOwner(a).tasks.update(taskId,{disposition:'deferred'});
   if(kind==='done') storeForOwner(a).tasks.update(taskId,{disposition:'done'});
   if(kind==='suppressed') createSuppressionStore().create({actor:a,scope:'task',taskId,reason:'fixture后置禁提'});
   return {ok:true,text:JSON.stringify({speak:true,confidence:1})};
  }};
  const r=await guardianTick({actor:a,nowMs:NOW,llm});
  assert.equal(r.ok,true,JSON.stringify(r));assert.equal(calls.length,before,kind);
  assert.equal(r.sent.length,0);assert.ok(r.skipped.some(x=>x.hold),kind);
 }
});

test('model refusal and unavailable model never deliver; disabled model baseline remains explicit',async()=>{
 for(const [label,llm] of [['refuse',{run:async()=>({ok:true,text:'{"speak":false}'})}],['unavailable',{run:async()=>({ok:false})}]]){
  const a=owner();await seed(a,{due:false});const before=calls.length;
  const r=await guardianTick({actor:a,nowMs:NOW,llm});
  assert.equal(calls.length,before,label);assert.equal(r.sent.length,0);
  assert.ok(r.skipped.some(x=>x.speak===false));
 }
 const a=owner();await seed(a,{due:false});
 const r=await guardianTick({actor:a,nowMs:NOW});
 assert.equal(r.sent[0].speak.baseline,true);assert.equal(r.sent[0].speak.judged,false);
});

test('configured provider failure is observable and an explicit rejection can retry without consuming quota',async()=>{
 const a=owner();await seed(a);transport=async()=>new Response(null,{status:503});
 const r=await tick();assert.equal(r.status,200);assert.equal(r.body.ok,false);
 assert.equal(r.body.results[0].deliveryStatus,'failed');assert.equal(delivered(a),0);
 transport=async()=>new Response(null,{status:201});await tick();
 assert.equal(delivered(a),1);assert.equal(calls.length,2);
});

test('unknown delivery is observable, holds reservation and never counts as received or retries automatically',async()=>{
 const a=owner();await seed(a);transport=async()=>{throw Error('fixture interrupted response');};
 const r=await tick();assert.equal(r.status,200);assert.equal(r.body.ok,false);
 assert.equal(r.body.results[0].deliveryStatus,'unconfirmed');assert.equal(delivered(a),0);
 await tick();assert.equal(calls.length,1);assert.equal(delivered(a),0);
});

test('missing VAPID is observable per owner and aggregate tick is not reported healthy',async()=>{
 const a=owner();await seed(a);delete process.env.PUSH_VAPID_PRIVATE;
 const r=await tick();assert.equal(r.status,200);assert.equal(r.body.ok,false);
 assert.equal(r.body.results[0].code,'push.unconfigured');assert.equal(calls.length,0);
});

test('candidate expiry during model judgment prevents dispatch without changing route truth',async()=>{
 process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED='1';
 const a=owner(),taskId=await seed(a,{due:false});
 const source=ensureSqlite().prepare('SELECT a.fresh_until FROM tomorrow_admission_candidates a '+
  'JOIN tomorrow_candidate_routes r ON r.candidate_id=a.id AND r.actor=a.actor '+
  'WHERE r.actor=? AND r.target_id=?').get(a,taskId);
 assert.ok(source,'fixture must be published through real Run confirmation');
 let judged=0;
 const r=await guardianTick({actor:a,nowMs:NOW,llm:{run:async()=>{
  judged++;clock=Date.parse(source.fresh_until)+1;
  if(!Number.isFinite(clock)) clock=Number(source.fresh_until)+1;
  assert.ok(Number.isFinite(clock));
  return {ok:true,text:'{"speak":true,"confidence":1}'};
 }}});
 assert.equal(judged,1);
 assert.equal(r.ok,true,JSON.stringify(r));
 assert.equal(calls.length,0);assert.equal(r.sent.length,0);
 assert.ok(r.skipped.some(row=>row.code==='candidate_ineligible'));
});

test('a late constraint read failure fails closed before any dispatch claim',async()=>{
 const a=owner();await seed(a,{due:false});
 const r=await guardianTick({actor:a,nowMs:NOW,llm:{run:async()=>{
  fs.writeFileSync(process.env.TOMORROW_SUPPRESSION_PATH,'{fixture broken');
  return {ok:true,text:'{"speak":true,"confidence":1}'};
 }}});
 try{
  assert.equal(r.ok,false);assert.equal(calls.length,0);
  assert.equal(ensureSqlite().prepare('SELECT COUNT(*) n FROM tomorrow_guardian_dispatches WHERE actor=?').get(a).n,0);
 }finally{fs.rmSync(process.env.TOMORROW_SUPPRESSION_PATH,{force:true});}
});

test('partial provider acceptance remains visible and counts one task without resending both devices',async()=>{
 const a=owner();await seed(a);addDevice(a,'two');
 transport=async url=>new Response(null,{status:url.endsWith('/two')?503:201});
 const r=await tick();assert.equal(r.status,200);assert.equal(r.body.ok,false);
 assert.equal(r.body.results[0].deliveryStatus,'partial');
 assert.equal(r.body.results[0].sent[0].subscriptions,1);
 assert.equal(r.body.results[0].sent[0].failures.length,1);
 assert.equal(r.body.deliveryReceipt,'provider_acceptance_only');
 assert.equal(delivered(a),1);
 await tick();assert.equal(calls.length,2);assert.equal(delivered(a),1);
});

test('a task explicitly disposed as done is not sent again even when due',async()=>{
 const a=owner(),taskId=await seed(a);
 storeForOwner(a).tasks.update(taskId,{disposition:'done'});
 const r=await tick();assert.equal(r.status,200);
 assert.equal(calls.length,0);assert.equal(delivered(a),0);
 assert.ok(r.body.results[0].skipped.some(row=>row.code==='task_done'));
 storeForOwner(a).tasks.update(taskId,{disposition:'pending'});
 const restored=await tick();
 assert.equal(restored.body.results[0].sent[0].taskId,taskId);
 assert.equal(calls.length,1);assert.equal(delivered(a),1);
});
