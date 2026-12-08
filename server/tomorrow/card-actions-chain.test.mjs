// Brief batch contract: actual authenticated route, Run/worker, Feed gates and owner SQLite.
// All input is fictional. No production data, models, pushes, schedulers or browser changes.
import {test, after} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {registerHooks} from 'node:module';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {spawnSync} from 'node:child_process';
const root=fileURLToPath(new URL('../../',import.meta.url));
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'brief-batch-chain-'));
for(const [key,file] of Object.entries({
 STORE_DATA_DIR:'store',LEGACY_STORE_DIR:'legacy',P5_STORE_PATH:'p5.sqlite',TOMORROW_AUTHN_DB:'authn.sqlite',
 TOMORROW_STATE_PATH:'feedback.json',TOMORROW_MEMORY_PATH:'memory.json',TOMORROW_SCENE_PATH:'scene.json',
 TOMORROW_SUPPRESSION_PATH:'suppression.json',TOMORROW_RELATIONS_PATH:'relations.json',
 TOMORROW_CALENDAR_PATH:'calendar.json',TOMORROW_BRAKE_PATH:'brake.json',TOMORROW_WAKE_PATH:'wake.json',
})) process.env[key]=path.join(dir,file);
Object.assign(process.env,{STORE_BACKEND:'sqlite',TOMORROW_AUTHN_ENABLED:'1',SCHEDULER_ENABLED:'0',
 TOMORROW_PLANNER_MODE:'rule',TOMORROW_CANDIDATE_PIPELINE_ENABLED:'0',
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
const wall=Date.now,network=globalThis.fetch;
const date=new Date();date.setHours(10,0,0,0);const NOW=+date;
let clock=NOW,externalCalls=0,serial=0;
Date.now=()=>clock;
globalThis.fetch=async()=>{externalCalls++;throw Error('unexpected external request');};
const route=await import('../../app/api/tomorrow/tasks/[taskId]/actions/route.js');
const detail=await import('../../app/api/tomorrow/tasks/[taskId]/route.js');
const {runCardAction}=await import('./application/cardActions.js');
const {GET:feedGET}=await import('../../app/api/tomorrow/feed/route.js');
const {provisionAccount,loginAccount}=await import('./authn/index.js');
const {storeForOwner}=await import('./authn/ownerStore.js');
const {acceptRun,confirmRun}=await import('./runService.js');
const {defaultFeedbackStore}=await import('./feedback.js');
const {createSceneStore}=await import('./sceneContext.js');
const {createSuppressionStore}=await import('./suppression.js');
const {createRelationStore}=await import('./relationGraph.js');
const {ensureSqlite}=await import('../store/sqlite.js');
after(()=>{
 assert.equal(externalCalls,0);
 Date.now=wall;globalThis.fetch=network;hook.deregister();
 globalThis.__todaySqlite?.close();delete globalThis.__todaySqlite;
 fs.rmSync(dir,{recursive:true,force:true});
});
const STATE='capacity=ok;context=work;timing=yes';
async function owner(){
 clock=NOW;process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED='0';
 const username='brief-fixture-'+(++serial),password='fictional-brief-password';
 const account=await provisionAccount({username,password});assert.ok(account.ok,JSON.stringify(account));
 const login=await loginAccount({username,password});assert.ok(login.ok,JSON.stringify(login));
 const who={actor:login.actor,cookie:'tomorrow_session='+login.token};
 assert.ok(createSceneStore().set(who.actor,'work').ok);
 return who;
}
async function seed(who,label){
 const store=storeForOwner(who.actor);
 const accepted=acceptRun(store,{actor:who.actor,operationId:'brief-op-'+(++serial),text:label||'整理验收资料 '+serial});
 assert.ok(accepted.ok,JSON.stringify(accepted));
 const result=await confirmRun(store,{actor:who.actor,runId:accepted.run.id,draftVersion:accepted.draftVersion});
 assert.ok(result.ok,JSON.stringify(result));return result.task.id;
}

async function action(who,id,body,headers={}){
 const r=await route.POST(new Request('https://brief.test/api/tomorrow/tasks/'+id+'/actions',{
 method:'POST',headers:{'x-requested-with':'fetch',cookie:who.cookie,origin:'https://brief.test','content-type':'application/json','x-tomorrow-state':STATE,...headers},body:JSON.stringify(body)}),{params:Promise.resolve({taskId:id})});
 return {status:r.status,body:await r.json()};
}
async function getDetail(who,id){const r=await detail.GET(new Request('https://brief.test/api/tomorrow/tasks/'+id,{headers:{cookie:who.cookie,'x-tomorrow-state':STATE}}),{params:Promise.resolve({taskId:id})});return {status:r.status,body:await r.json()};}
function url(who,id,value){const store=storeForOwner(who.actor),t=store.tasks.get(id);ensureSqlite().prepare('UPDATE tasks SET result_json=? WHERE id=? AND owner_id=?').run(JSON.stringify({...t.result,evidence:{...t.result.evidence,url:value}}),id,who.actor);}
test('production task detail exposes seven truthful elements and saved provenance',async()=>{
 const who=await owner(),id=await seed(who);const r=await getDetail(who,id);assert.equal(r.status,200,JSON.stringify(r));
 const c=r.body.task.card;assert.equal(c.taskId,id);assert.deepEqual(Object.keys(c.elements),['title','conclusion','basis','uncertainty','sources','timing','actions']);
 assert.equal(c.elements.sources.taskId,id);assert.ok(c.elements.basis.length);assert.equal(c.elements.actions[0].enabled,true);
 const feed=await (await feedGET(new Request('https://brief.test/api/tomorrow/feed',{headers:{cookie:who.cookie,'x-tomorrow-state':STATE}}))).json();
 assert.equal(feed.items.find(x=>x.id===id).card.elements.sources.taskId,id);
});
test('owner and origin boundaries apply to prepare, detail and acknowledgement',async()=>{
 const a=await owner(),b=await owner(),id=await seed(a);
 assert.equal((await getDetail(b,id)).status,404);assert.equal((await action(b,id,{action:'reply',requestId:'cross'})).status,404);
 assert.equal((await action(a,id,{action:'reply',requestId:'origin'},{origin:'https://evil.test'})).status,403);
 const prep=await action(a,id,{action:'reply',requestId:'same'});assert.equal(prep.status,200,JSON.stringify(prep));
 const bId=await seed(b);assert.equal((await action(b,bId,{stage:'ack',receiptId:prep.body.receipt.id,outcome:'filled'})).status,404);
});
test('prepare is idempotent, never claims execution, and rejects changed payload with same key',async()=>{
 const a=await owner(),id=await seed(a);url(a,id,'https://example.com/fictional');
 // A3：web.open=L3，prepare 只登记待确认意图（不签发可执行回执），确认后才拿到服务端推导的安全链接。
 const p=await action(a,id,{action:'open',requestId:'dedup',url:'https://evil.test'});
 assert.equal(p.status,200,JSON.stringify(p));assert.equal(p.body.executed,false);assert.equal(p.body.confirmationRequired,true);assert.equal(p.body.tier,'L3');assert.equal(p.body.receipt,undefined);
 const q=await action(a,id,{action:'open',requestId:'dedup'});
 assert.equal(q.status,200);assert.equal(q.body.confirmationRequired,true,JSON.stringify(q));
 const c=await action(a,id,{stage:'confirm',requestId:'dedup',consent:true});
 assert.equal(c.status,200,JSON.stringify(c));assert.equal(c.body.executed,false);assert.equal(c.body.receipt.url,'https://example.com/fictional');assert.equal(c.body.receipt.tier,'L3');assert.equal(c.body.receipt.consented,true);
 const d=await action(a,id,{action:'open',requestId:'dedup'});
 assert.equal(d.status,200);assert.equal(d.body.duplicate,true);assert.equal(d.body.receipt.id,c.body.receipt.id);
 assert.equal((await action(a,id,{action:'reply',requestId:'dedup'})).status,409);
});
test('browser outcome is explicitly a client report; acknowledgements are idempotent and action-specific',async()=>{
 const a=await owner(),id=await seed(a),p=await action(a,id,{action:'reply',requestId:'ack'}),receiptId=p.body.receipt.id;
 assert.equal((await action(a,id,{stage:'ack',receiptId,outcome:'opened'})).status,400);
 const r=await action(a,id,{stage:'ack',receiptId,outcome:'filled'});assert.equal(r.status,200);assert.equal(r.body.receiptKind,'browser_report_only');assert.equal(r.body.receipt.state,'browser_reported');
 assert.equal((await action(a,id,{stage:'ack',receiptId,outcome:'filled'})).body.duplicate,true);
 assert.equal((await action(a,id,{stage:'ack',receiptId,outcome:'blocked'})).status,409);
});
test('unsafe or absent saved links fail closed; client cannot supply executable URL',async()=>{
 const a=await owner(),id=await seed(a);
 for(const value of ['javascript:alert(1)','data:text/html,bad','https://user:pass@example.com','https://example.com/white space','\\\\evil.test','']){
 url(a,id,value);assert.equal((await action(a,id,{action:'open',requestId:'bad-'+(++serial),url:'https://example.com'})).status,409,value);
 }
});
test('mute and defer win over action requests and stale browser receipts',async()=>{
 const a=await owner(),id=await seed(a),p=await action(a,id,{action:'reply',requestId:'gate'});
 assert.ok(defaultFeedbackStore().setTaskState({actor:a.actor,taskId:id,state:'muted'}).ok);
 assert.equal((await action(a,id,{action:'reply',requestId:'muted'})).status,409);
 assert.equal((await action(a,id,{stage:'ack',receiptId:p.body.receipt.id,outcome:'filled'})).status,409);
 assert.equal((await getDetail(a,id)).body.task.card.elements.actions[0].enabled,false);
 defaultFeedbackStore().restoreTaskState({actor:a.actor,taskId:id});storeForOwner(a.actor).tasks.update(id,{disposition:'deferred'});
 assert.equal((await action(a,id,{action:'reply',requestId:'deferred'})).status,409);
});
test('changed task and expired prepare cannot be acknowledged as successful',async()=>{
 const a=await owner(),id=await seed(a),p=await action(a,id,{action:'reply',requestId:'revision'});
 const store=storeForOwner(a.actor),t=store.tasks.get(id);ensureSqlite().prepare('UPDATE tasks SET result_json=? WHERE id=? AND owner_id=?').run(JSON.stringify({...t.result,title:'修改后的资料'}),id,a.actor);
 assert.equal((await action(a,id,{stage:'ack',receiptId:p.body.receipt.id,outcome:'filled'})).status,409);
 const q=await action(a,id,{action:'reply',requestId:'expiry'});clock+=300001;
 assert.equal((await action(a,id,{stage:'ack',receiptId:q.body.receipt.id,outcome:'filled'})).status,410);
});
test('corrupt receipt store reports unavailable without overwriting evidence',async()=>{
 const a=await owner(),id=await seed(a),file=path.join(process.env.STORE_DATA_DIR,'card-actions.json'),backup=fs.readFileSync(file);
 try{fs.writeFileSync(file,'broken');assert.equal((await action(a,id,{action:'reply',requestId:'corrupt'})).status,503);assert.equal(fs.readFileSync(file,'utf8'),'broken');}finally{fs.writeFileSync(file,backup);}
});
