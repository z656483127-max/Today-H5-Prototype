// 第 3 轮：卡片「问问」对话上下文——replyContext 携带任务+权威版本+原卡片 kind/summary 引用；
// 对话引用协议解析（composer 已填「（任务 xxx）」）；旧版本卡片动作过期识别（第 1 轮 task.version 权威）。
// 全部输入虚构；隔离临时目录 + SQLite；不联网、不启 Next 进程、不碰仓内 .data/。
import {test, after} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {registerHooks} from 'node:module';
import {fileURLToPath,pathToFileURL} from 'node:url';
const root=fileURLToPath(new URL('../../',import.meta.url));
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'card-context-'));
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
const actionsRoute=await import('../../app/api/tomorrow/tasks/[taskId]/actions/route.js');
const planRoute=await import('../../app/api/tomorrow/plan/route.js');
const {parseCardReference,resolveCardReference,authoritativeTaskVersion}=await import('./application/cardActions.js');
const {provisionAccount,loginAccount}=await import('./authn/index.js');
const {storeForOwner}=await import('./authn/ownerStore.js');
const {acceptRun,confirmRun}=await import('./runService.js');
const {createSceneStore}=await import('./sceneContext.js');
after(()=>{
  assert.equal(externalCalls,0);
  Date.now=wall;globalThis.fetch=network;hook.deregister();
  globalThis.__todaySqlite?.close();delete globalThis.__todaySqlite;
  fs.rmSync(dir,{recursive:true,force:true});
});
const STATE='capacity=ok;context=work;timing=yes';
async function owner(){
  clock=NOW;process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED='0';
  const username='card-context-'+(++serial),password='fictional-context-password';
  const account=await provisionAccount({username,password});assert.ok(account.ok,JSON.stringify(account));
  const login=await loginAccount({username,password});assert.ok(login.ok,JSON.stringify(login));
  const who={actor:login.actor,cookie:'tomorrow_session='+login.token};
  assert.ok(createSceneStore().set(who.actor,'work').ok);
  return who;
}
async function seed(who,label){
  const store=storeForOwner(who.actor);
  const accepted=acceptRun(store,{actor:who.actor,operationId:'ctx-op-'+(++serial),text:label||'整理验收资料 '+serial});
  assert.ok(accepted.ok,JSON.stringify(accepted));
  const result=await confirmRun(store,{actor:who.actor,runId:accepted.run.id,draftVersion:accepted.draftVersion});
  assert.ok(result.ok,JSON.stringify(result));return result.task.id;
}
async function action(who,id,body){
  const r=await actionsRoute.POST(new Request('https://brief.test/api/tomorrow/tasks/'+id+'/actions',{
    method:'POST',headers:{'x-requested-with':'fetch',cookie:who.cookie,origin:'https://brief.test','content-type':'application/json','x-tomorrow-state':STATE},body:JSON.stringify(body)}),{params:Promise.resolve({taskId:id})});
  return {status:r.status,body:await r.json()};
}
async function plan(who,body){
  const r=await planRoute.POST(new Request('https://brief.test/api/tomorrow/plan',{
    method:'POST',headers:{'x-requested-with':'fetch',cookie:who.cookie,origin:'https://brief.test','content-type':'application/json','x-tomorrow-state':STATE},body:JSON.stringify(body)}));
  return {status:r.status,body:await r.json()};
}

test('③权威版本口径：只认正整数 task.version，不拿 updatedAt/createdAt 冒充',()=>{
  assert.equal(authoritativeTaskVersion({id:'a',version:3}),3);
  assert.equal(authoritativeTaskVersion({id:'a',version:1}),1);
  assert.equal(authoritativeTaskVersion({id:'a',version:0}),null);
  assert.equal(authoritativeTaskVersion({id:'a',version:'2'}),null);
  assert.equal(authoritativeTaskVersion({id:'a',updatedAt:'2026-12-01T00:00:00Z'}),null);
  assert.equal(authoritativeTaskVersion({id:'a',createdAt:'2026-12-01T00:00:00Z'}),null);
  assert.equal(authoritativeTaskVersion(null),null);
});
test('②解析协议：composer 填充格式与版本尾巴都能解析，无关/超长文本返回 null',()=>{
  assert.deepEqual(parseCardReference('关于「整理验收资料」（任务 plan-abc123）：补充进度'),{taskId:'plan-abc123'});
  assert.deepEqual(parseCardReference('（任务 plan-abc123@v3）'),{taskId:'plan-abc123',taskVersion:3});
  assert.deepEqual(parseCardReference('(任务 task_9.x-y)'),{taskId:'task_9.x-y'});
  assert.deepEqual(parseCardReference('前缀（ 任务 t1 ）后缀'),{taskId:'t1'});
  assert.equal(parseCardReference('明天联系王总确认合作方案'),null);
  assert.equal(parseCardReference(''),null);
  assert.equal(parseCardReference(null),null);
  assert.equal(parseCardReference('（任务 '+'x'.repeat(200)+'）'),null);
});
test('①「问问」replyContext 携带 taskId+权威版本+原卡片 kind/summary 引用',async()=>{
  const who=await owner(),id=await seed(who);
  const version=storeForOwner(who.actor).tasks.get(id).version;
  assert.ok(Number.isInteger(version)&&version>=1,JSON.stringify(version));
  const p=await action(who,id,{action:'reply',requestId:'ctx-reply'});
  assert.equal(p.status,200,JSON.stringify(p));
  assert.equal(p.body.executed,false);
  assert.equal(p.body.receiptKind,'browser_report_only');
  assert.equal(p.body.taskVersion,version);
  assert.equal(p.body.receipt.taskVersion,version);
  const ctx=p.body.receipt.replyContext;
  assert.equal(ctx.taskId,id);
  assert.equal(ctx.taskVersion,version);
  assert.equal(typeof ctx.title,'string');
  assert.equal(ctx.conversationId,'main');
  assert.ok(['give_now','give_brief'].includes(ctx.card.kind),JSON.stringify(ctx.card));
  assert.equal(typeof ctx.card.summary,'string');
});
test('③提交校验：当前版本放行；旧版本 409 card.task_version_stale；非法版本 400',async()=>{
  const who=await owner(),id=await seed(who);
  const version=storeForOwner(who.actor).tasks.get(id).version;
  const fresh=await action(who,id,{action:'reply',requestId:'ctx-fresh',taskVersion:version});
  assert.equal(fresh.status,200,JSON.stringify(fresh));
  const stale=await action(who,id,{action:'reply',requestId:'ctx-stale',taskVersion:version-1});
  assert.equal(stale.status,409,JSON.stringify(stale));
  assert.equal(stale.body.code,'card.task_version_stale');
  for(const bad of [0,-1,1.5,'2',null]){
    const r=await action(who,id,{action:'reply',requestId:'ctx-bad-'+(++serial),taskVersion:bad});
    assert.equal(r.status,400,JSON.stringify(r));
    assert.equal(r.body.code,'card.invalid_task_version');
  }
});
test('③回执确认：权威版本推进后旧回执过期；未变化回执照常确认',async()=>{
  const who=await owner(),id=await seed(who);
  const store=storeForOwner(who.actor);
  const okPrepare=await action(who,id,{action:'reply',requestId:'ctx-ack-ok'});
  const okAck=await action(who,id,{stage:'ack',receiptId:okPrepare.body.receipt.id,outcome:'filled'});
  assert.equal(okAck.status,200,JSON.stringify(okAck));
  const p=await action(who,id,{action:'reply',requestId:'ctx-ack-v'});
  const before=store.tasks.get(id).version;
  assert.ok(store.tasks.update(id,{description:'内容修订 v2'}).ok);
  assert.equal(store.tasks.get(id).version,before+1);
  const ack=await action(who,id,{stage:'ack',receiptId:p.body.receipt.id,outcome:'filled'});
  assert.equal(ack.status,409,JSON.stringify(ack));
  assert.equal(ack.body.code,'card.task_changed');
});
test('②新对话引用解析：下一句话带（任务 id）→ 返回卡片上下文，版本以权威为准',async()=>{
  const who=await owner(),id=await seed(who);
  const version=storeForOwner(who.actor).tasks.get(id).version;
  const r=await plan(who,{text:'关于「整理验收资料」（任务 '+id+'）：补充一下进度',operationId:'ctx-plan-1'});
  assert.equal(r.status,200,JSON.stringify(r));
  const ref=r.body.cardReference;
  assert.ok(ref,'应有 cardReference：'+JSON.stringify(r.body));
  assert.equal(ref.taskId,id);
  assert.equal(ref.taskVersion,version);
  assert.ok(Number.isInteger(ref.taskVersion)&&ref.taskVersion>=1);
  assert.ok(['give_now','give_brief'].includes(ref.card.kind),JSON.stringify(ref.card));
  assert.equal(typeof ref.card.summary,'string');
  assert.equal(typeof ref.title,'string');
  assert.equal(ref.stale,false);
});
test('②引用过期标记 stale；引用任务不存在 → unavailable；无引用文本不出现 cardReference',async()=>{
  const who=await owner(),id=await seed(who);
  const version=storeForOwner(who.actor).tasks.get(id).version;
  const stale=await plan(who,{text:'（任务 '+id+'@v'+(version-1)+'）跟一下',operationId:'ctx-plan-2'});
  assert.equal(stale.status,200,JSON.stringify(stale));
  assert.equal(stale.body.cardReference.taskId,id);
  assert.equal(stale.body.cardReference.stale,true);
  assert.equal(stale.body.cardReference.taskVersion,version);
  const missing=await plan(who,{text:'（任务 plan-no-such）',operationId:'ctx-plan-3'});
  assert.equal(missing.status,200);
  assert.equal(missing.body.cardReference.unavailable,true);
  assert.equal(missing.body.cardReference.code,'card.reference_task_missing');
  const plain=await plan(who,{text:'明天联系王总确认合作方案',operationId:'ctx-plan-4'});
  assert.equal(plain.status,200);
  assert.equal('cardReference' in plain.body,false);
});
test('②resolveCardReference 直调：无引用 referenced:false；任务缺失显式失败不猜',async()=>{
  const who=await owner();
  assert.deepEqual(await resolveCardReference(who.actor,'明天开会',STATE),{referenced:false});
  const r=await resolveCardReference(who.actor,'（任务 plan-missing）',STATE);
  assert.equal(r.referenced,true);
  assert.equal(r.ok,false);
  assert.equal(r.code,'card.reference_task_missing');
});
