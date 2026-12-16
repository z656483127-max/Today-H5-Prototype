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
const wall=Date.now,network=globalThis.fetch,RealDate=Date;
// 固定业务日 10:00（Asia/Shanghai）为 NOW；不依赖宿主本地时区（p5 environment() 会过滤 TZ，PST 下会跨日假红）。
const shToday=new Date(Date.now()+8*3600e3);
const NOW=Date.UTC(shToday.getUTCFullYear(),shToday.getUTCMonth(),shToday.getUTCDate(),2,0,0);
let clock=NOW,externalCalls=0,serial=0;
// 固定业务日的同时也必须固定 new Date()：任务创建/存储路径并非全部走 Date.now()。
// 否则在上海日期比 UTC 早一天的 16:00Z–24:00Z 窗口，UTC 批次会因真实日期而得到空批。
class FixedDate extends RealDate {
  constructor(...args){ if(args.length===0) super(clock); else super(...args); }
  static now(){ return clock; }
}
globalThis.Date=FixedDate;
globalThis.fetch=async()=>{externalCalls++;throw Error('unexpected external request');};
const route=await import('../../app/api/tomorrow/briefs/route.js');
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
 globalThis.Date=RealDate;globalThis.fetch=network;hook.deregister();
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
const request=(who,suffix='?view=batch',state=STATE,headers={})=>new Request('https://brief.test/api/tomorrow/briefs'+suffix,{
 headers:{...(who?{cookie:who.cookie,'x-tomorrow-owner':who.actor}:{}),'x-tomorrow-state':state,...headers}});
async function batch(who,suffix='?view=batch',state=STATE){
 const r=await route.GET(request(who,suffix,state));
 return {status:r.status,headers:r.headers,body:await r.json()};
}
function visible(body){return body.items.filter(it=>['give_now','give_brief'].includes(it.decision)&&it.suppressed!==true);}
function needBatch(result){
 assert.equal(result.status,200,JSON.stringify(result.body));
 assert.equal(result.body.object,'brief-batch');
 assert.equal(result.body.readOnly,true);assert.equal(result.body.scope,'current_feed');
 assert.ok(result.body.batch,'expected batch: '+JSON.stringify(result.body));
 return result.body.batch;
}

test('legacy GET remains synchronous and keeps its original shape; no new POST handler',async()=>{
 const who=await owner();await seed(who);
 const old=route.GET(request(who,''));
 assert.ok(old instanceof Response,'old synchronous contract must remain');
 const body=await old.json();
 assert.deepEqual(Object.keys(body).sort(),['object','morning','evening','health','generatedAt'].sort());
 assert.equal(body.object,'briefs');assert.equal(typeof body.morning,'string');
 assert.equal(route.POST,undefined,'existing source has no POST export; preserve it');
 const bad=route.GET(request(who,'?timeZone=Bad%2FZone'));assert.equal(bad.status,400);
});

test('batch read requires session and enforces owner header before exposing any member',async()=>{
 const denied=await batch(null);assert.equal(denied.status,401);
 const a=await owner(),b=await owner();await seed(b,'乙账号独有事项');
 const mismatch=await route.GET(request(a,'?view=batch',STATE,{'x-tomorrow-owner':b.actor}));
 assert.equal(mismatch.status,403);
 const result=await batch(a,'?view=batch&actor='+encodeURIComponent(b.actor));
 assert.equal(result.status,200);assert.equal(result.body.object,'brief-batch');
 assert.equal(result.body.batch,null);
 assert.doesNotMatch(JSON.stringify(result.body),/乙账号独有事项/);
});

test('batch contains exactly current eligible Feed members with saved provenance and internal reasons',async()=>{
 const who=await owner();const ids=[await seed(who,'和小周整理资料'),await seed(who,'整理报价资料')];
 assert.ok(createRelationStore().upsert(who.actor,{from:'爸爸',to:'小周',kind:'fact',depth:'core'}).ok);
 const feed=await (await feedGET(new Request('https://brief.test/api/tomorrow/feed',{
  headers:{cookie:who.cookie,'x-tomorrow-owner':who.actor,'x-tomorrow-state':STATE}}))).json();
 const result=await batch(who),b=needBatch(result);
 assert.deepEqual(b.memberTaskIds,visible(feed).map(it=>it.id));
 assert.equal(b.count,ids.length);assert.equal(b.members.length,b.count);
 for(const member of b.members){
  assert.ok(ids.includes(member.taskId));assert.equal(member.brief.source.taskId,member.taskId);
  assert.equal(member.brief.proposal,false);assert.ok(member.brief.evidence.length);
  assert.equal(typeof member.internal.reason,'string');assert.ok(member.internal.reason.length);
  assert.ok(Array.isArray(member.internal.reasons));
 }
 assert.match(b.id,/^brief-batch-[a-f0-9]{64}$/);
 assert.doesNotMatch(b.summary,/RELATION_EVIDENCE|深度=|核心家庭关系|规则版判断/);
 assert.equal(result.headers.get('Cache-Control'),'private, no-store');
});

test('identical eligible content has stable ID across clock ticks and makes no store writes',async()=>{
 const who=await owner();await seed(who);
 const snapshot=()=>Object.fromEntries(fs.readdirSync(dir).filter(f=>f.endsWith('.json'))
  .map(f=>[f,fs.readFileSync(path.join(dir,f),'utf8')]));
 const first=needBatch(await batch(who)),before=snapshot();
 const changes=()=>Number(ensureSqlite().prepare('SELECT total_changes() n').get().n);
 const writes=changes();clock=NOW+2000;
 const second=needBatch(await batch(who));
 assert.equal(first.id,second.id);assert.deepEqual(first.members,second.members);
 assert.deepEqual(snapshot(),before);assert.equal(changes(),writes);
 clock=NOW;
});

test('saved result change updates batch identity and shows the current result',async()=>{
 const who=await owner(),id=await seed(who,'整理原始资料');
 const first=needBatch(await batch(who)),store=storeForOwner(who.actor),task=store.tasks.get(id);
 const updated={...task.result,title:'已更新的真实成果'};
 ensureSqlite().prepare('UPDATE tasks SET result_json=? WHERE id=?').run(JSON.stringify(updated),id);
 const second=needBatch(await batch(who));
 assert.notEqual(second.id,first.id);assert.equal(second.members[0].brief.conclusion,updated.title);
 assert.equal(second.members[0].taskId,id);
});

test('new mute or defer removes only the affected member; restore rechecks current source',async()=>{
 for(const kind of ['muted','deferred']){
  const who=await owner(),hidden=await seed(who,'应撤下的事项'),kept=await seed(who,'仍可查看的事项');
  const first=needBatch(await batch(who));
  if(kind==='muted') assert.ok(defaultFeedbackStore().setTaskState({actor:who.actor,taskId:hidden,state:'muted'}).ok);
  else storeForOwner(who.actor).tasks.update(hidden,{disposition:'deferred'});
  const second=needBatch(await batch(who));
  assert.deepEqual(second.memberTaskIds,[kept]);assert.notEqual(second.id,first.id);
  assert.doesNotMatch(JSON.stringify(second),/应撤下的事项/);
  if(kind==='muted') defaultFeedbackStore().restoreTaskState({actor:who.actor,taskId:hidden});
  else storeForOwner(who.actor).tasks.update(hidden,{disposition:'pending'});
  assert.ok(needBatch(await batch(who)).memberTaskIds.includes(hidden));
 }
});

test('suppression prevents old batch content returning; revocation permits a fresh read',async()=>{
 const who=await owner(),id=await seed(who,'应被禁提的内容');
 const first=needBatch(await batch(who));
 const rule=createSuppressionStore().create({actor:who.actor,scope:'task',taskId:id,reason:'fixture suppression'});
 assert.ok(rule.ok);
 const denied=await batch(who);assert.equal(denied.status,200);assert.equal(denied.body.batch,null);
 assert.doesNotMatch(JSON.stringify(denied.body),/应被禁提的内容/);
 createSuppressionStore().revoke(who.actor,rule.rule.id);
 assert.equal(needBatch(await batch(who)).id,first.id);
});

test('empty, resting or explicitly held Feed has no fabricated batch',async()=>{
 const who=await owner();assert.equal((await batch(who)).body.batch,null);
 await seed(who,'休息期间不带出的事项');
 createSceneStore().set(who.actor,'rest');
 const rest=await batch(who);assert.equal(rest.status,200);assert.equal(rest.body.batch,null);
 createSceneStore().set(who.actor,'work');
 const later=await batch(who,'?view=batch','capacity=full;context=rest;timing=no');
 assert.equal(later.body.batch,null);
});

test('broken dependency stores fail explicitly rather than falling back to legacy brief or empty',async()=>{
 const who=await owner();await seed(who);
 for(const key of ['TOMORROW_SUPPRESSION_PATH','TOMORROW_STATE_PATH','TOMORROW_RELATIONS_PATH']){
  const file=key==='TOMORROW_STATE_PATH'?defaultFeedbackStore().filePath:process.env[key],before=fs.existsSync(file)?fs.readFileSync(file):null;
  fs.writeFileSync(file,'{fixture corrupt');
  try{
   const r=await batch(who);assert.equal(r.status,503,key+': '+JSON.stringify(r.body));
   assert.equal(r.body.object,'error');assert.equal(typeof r.body.code,'string');
   assert.equal('batch' in r.body,false);assert.equal('morning' in r.body,false);
  }finally{if(before)fs.writeFileSync(file,before);else fs.rmSync(file,{force:true});}
 }
});

test('candidate mode uses only admitted current route members and retires expired sources',async()=>{
 const who=await owner();process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED='1';
 const id=await seed(who,'候选来源中的验收事项');
 assert.ok(needBatch(await batch(who)).memberTaskIds.includes(id));
 const db=ensureSqlite();
 db.prepare('UPDATE tomorrow_admission_candidates SET fresh_until=? WHERE actor=?').run(new Date(NOW+3000).toISOString(),who.actor);
 clock=NOW+4000;
 const expired=await batch(who);assert.equal(expired.status,200);assert.equal(expired.body.batch,null);
 clock=NOW;process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED='0';
});

test('batch time zone and invalid zone are explicit and represented in identity',async()=>{
 const who=await owner();await seed(who);
 const sh=await batch(who),utc=await batch(who,'?view=batch&timeZone=UTC');
 assert.equal(sh.body.timeZone,'Asia/Shanghai');assert.equal(utc.body.timeZone,'UTC');
 assert.notEqual(needBatch(sh).id,needBatch(utc).id);
 assert.equal((await batch(who,'?view=batch&timeZone=Bad%2FZone')).status,400);
 const {readBriefBatch}=await import('./application/taskBriefs.js');
 assert.equal(typeof readBriefBatch,'function');
 const formatter=await import('./presentation/dailyBriefs.js');
 assert.equal(typeof formatter.presentBriefBatch,'function');
});

test('batch reports its Feed window and summary truncation without inventing or changing saved text',async()=>{
 const who=await owner(),id=await seed(who,'整理长标题资料');
 const db=ensureSqlite(),task=storeForOwner(who.actor).tasks.get(id),title='资料标题'.repeat(90);
 db.prepare('UPDATE tasks SET result_json=? WHERE id=?').run(JSON.stringify({...task.result,title}),id);
 const result=await batch(who),b=needBatch(result);
 assert.equal(result.body.scope,'current_feed');
 assert.ok(b.summary.length<=200);assert.equal(b.summaryTruncated,true);
 assert.equal(b.members[0].brief.conclusion,title);
 assert.equal(storeForOwner(who.actor).tasks.get(id).result.title,title);
 assert.equal(externalCalls,0);
});

test('same wording for two accounts yields separate batches and cannot be selected via actor query',async()=>{
 const a=await owner(),b=await owner();
 const aId=await seed(a,'相同措辞的事项'),bId=await seed(b,'相同措辞的事项');
 const aBatch=needBatch(await batch(a,'?view=batch&actor='+encodeURIComponent(b.actor)));
 const bBatch=needBatch(await batch(b));
 assert.deepEqual(aBatch.memberTaskIds,[aId]);assert.deepEqual(bBatch.memberTaskIds,[bId]);
 assert.notEqual(aBatch.id,bBatch.id);
 assert.equal(aBatch.members[0].brief.source.taskId,aId);
 assert.equal(bBatch.members[0].brief.source.taskId,bId);
});

test('bounded Feed window is reused instead of claiming all historical tasks are included',async()=>{
 const who=await owner();
 for(let i=0;i<51;i++) await seed(who,'窗口验收事项 '+i);
 const feed=await (await feedGET(new Request('https://brief.test/api/tomorrow/feed',{
  headers:{cookie:who.cookie,'x-tomorrow-owner':who.actor,'x-tomorrow-state':STATE}}))).json();
 const r=await batch(who),b=needBatch(r);
 assert.deepEqual(b.memberTaskIds,visible(feed).map(item=>item.id));
 assert.ok(b.count<=50);assert.equal(r.body.scope,'current_feed');
 assert.ok(b.summary.length<=200);
 assert.equal(b.summaryTruncated,true);
});


test('legacy compose import stays cold and never initializes Feed storage',()=>{
 const cold=fs.mkdtempSync(path.join(dir,'cold-'));
 const source=[
  "import fs from 'node:fs';",
  "await import("+JSON.stringify(new URL('./briefs.js',import.meta.url).href)+");",
  "console.log(JSON.stringify(fs.readdirSync(process.cwd())));",
 ].join('\n');
 const r=spawnSync(process.execPath,['--no-warnings','--input-type=module','-e',source],{
  cwd:cold,encoding:'utf8',env:{...process.env,STORE_DATA_DIR:path.join(cold,'store'),
   LEGACY_STORE_DIR:path.join(cold,'legacy'),P5_STORE_PATH:path.join(cold,'p5.sqlite')}});
 assert.equal(r.status,0,r.stderr);assert.deepEqual(JSON.parse(r.stdout.trim()),[]);
});

test('preference-driven form and reason changes revise the batch without changing stored facts',async()=>{
 const who=await owner(),id=await seed(who,'整理形态验收资料');
 const first=needBatch(await batch(who)),store=storeForOwner(who.actor);
 const before=store.tasks.get(id);
 assert.equal(first.members[0].form,'full');
 store.explicitPrefs.create({id:'brief-pref-'+(++serial),ownerId:who.actor,text:'默认简洁呈现'});
 const second=needBatch(await batch(who));
 assert.equal(second.members[0].form,'one');assert.notEqual(second.id,first.id);
 assert.deepEqual(store.tasks.get(id).result,before.result);
 assert.equal(second.members[0].brief.conclusion,first.members[0].brief.conclusion);
});
