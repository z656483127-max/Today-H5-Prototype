import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import { randomUUID } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('../../',import.meta.url));
const dir = fs.mkdtempSync(path.join(os.tmpdir(),'b4-automation-extra-'));
const NOW = new Date(2026,11,1,12).getTime(), HOUR = 3600000;
Object.assign(process.env,{
  STORE_BACKEND:'sqlite',STORE_DATA_DIR:dir,LEGACY_STORE_DIR:path.join(dir,'legacy'),P5_STORE_PATH:path.join(dir,'p5.sqlite'),
  TOMORROW_AUTOMATION_PATH:path.join(dir,'automations.json'),TOMORROW_CANDIDATE_PIPELINE_ENABLED:'1',SCHEDULER_ENABLED:'0',
  TOMORROW_AUTHN_ENABLED:'1',TOMORROW_AUTHN_DB:path.join(dir,'authn.sqlite'),TOMORROW_AUTHN_ORIGIN:'https://tomorrow.test',
  TOMORROW_STATE_PATH:path.join(dir,'feedback.json'),TOMORROW_MEMORY_PATH:path.join(dir,'memory.json'),
  TOMORROW_SCENE_PATH:path.join(dir,'scene.json'),TOMORROW_SUPPRESSION_PATH:path.join(dir,'suppression.json'),
  TOMORROW_BRAKE_PATH:path.join(dir,'brake.json'),PUSH_SUBSCRIPTIONS_PATH:path.join(dir,'push.json'),
});
module.registerHooks({resolve(specifier,context,nextResolve){
  if(specifier === 'next/server') return {url:pathToFileURL(path.join(ROOT,'node_modules/next/server.js')).href,shortCircuit:true};
  if(specifier.startsWith('@/')) {
    const base = path.join(ROOT,specifier.slice(2));
    for(const candidate of [base+'.js',path.join(base,'index.js'),base]) if(fs.existsSync(candidate)) return {url:pathToFileURL(candidate).href,shortCircuit:true};
  }
  return nextResolve(specifier,context);
}});
const {provisionAccount,loginAccount} = await import('./authn/index.js');
const {storeForOwner} = await import('./authn/ownerStore.js');
const {fireAutomation,dueAutomations} = await import('./automationScheduler.js');
const {readRoutedTasks,readCandidateReceipts} = await import('./candidatePipeline.js');
const {readPushCandidates} = await import('./pushCandidates.js');
const {bumpDayState} = await import('./events/state.js');
const {recordEvent} = await import('./events/record.js');
const {listEventsFor} = await import('./discovery/eventReader.js');
const {tagBehavior} = await import('./judge/behaviorTag.js');
const feedRoute = await import('../../app/api/tomorrow/feed/route.js');
const file = process.env.TOMORROW_AUTOMATION_PATH;
const read = () => JSON.parse(fs.readFileSync(file,'utf8'));
const write = rows => fs.writeFileSync(file,JSON.stringify({version:1,automations:rows}));
const bytes = () => fs.readFileSync(file,'utf8');

async function account(t) {
  t.mock.method(Date,'now',()=>NOW);
  const username='b4-'+randomUUID(),password='isolated-b4-password';
  assert.equal((await provisionAccount({username,password})).ok,true);
  const session=await loginAccount({username,password},{now:()=>NOW});
  assert.equal(session.ok,true);
  return {actor:session.actor,token:session.token};
}
function task(actor,{evidence=true,freshUntil=NOW+2*HOUR,withTitle=true}={}) {
  const id='plan-'+randomUUID(),tasks=storeForOwner(actor).tasks,title='明天核对合同附件';
  assert.equal(tasks.create({id,name:title,taskType:'plan',status:'queued'}).ok,true);
  const claimed=tasks.claimQueued({taskId:id,now:NOW,leaseMs:60000,workerId:'b4'});
  assert.ok(claimed);
  assert.equal(tasks.finishRun({taskId:id,leaseToken:claimed.lease_token,status:'succeeded',now:NOW,
    result:{...(withTitle ? {title} : {}),runId:'run-'+randomUUID(),items:[{what:title}],sourceText:title,
      ...(evidence ? {evidence:{occurredAt:new Date(NOW-HOUR).toISOString(),quotes:[title],sourceText:title}} : {}),
      freshUntil:new Date(freshUntil).toISOString()}}).ok,true);
  return id;
}
function row(actor,taskId,patch={}) {
  return {id:'auto-'+randomUUID(),actor,taskId,notifyPolicy:'always',enabled:true,
    schedule:{type:'once',executeAt:new Date(NOW-HOUR).toISOString()},lastTriggeredAt:null,createdAt:new Date(NOW-HOUR).toISOString(),...patch};
}
const routed = actor => readRoutedTasks({actor,taskStore:storeForOwner(actor),now:NOW});
const receipts = actor => readCandidateReceipts({actor}).items;
async function feed(user) {
  const r=await feedRoute.GET(new Request('https://tomorrow.test/api/tomorrow/feed',{
    headers:{cookie:'tomorrow_session='+user.token,'x-tomorrow-state':'capacity=ok;context=work;timing=yes'}}));
  return {status:r.status,body:await r.json()};
}
after(()=>{globalThis.__todaySqlite?.close();delete globalThis.__todaySqlite;fs.rmSync(dir,{recursive:true,force:true});});

test('B4 automation crosses publication → owner-scoped queue → Feed/push, and cannot bind another owner task',async t=>{
  const a=await account(t),b=await account(t),id=task(a.actor),auto=row(a.actor,id),foreign=row(b.actor,id);
  write([auto,foreign]);
  const fired=fireAutomation({actor:a.actor,id:auto.id,now:NOW});
  assert.equal(fired.ok,true,JSON.stringify(fired));
  assert.deepEqual(routed(a.actor).tasks.map(x=>x.id),[id]);
  assert.equal((await feed(a)).body.items.some(x=>x.id===id),true);
  assert.equal(readPushCandidates({actor:a.actor,now:NOW}).entries.some(x=>x.taskId===id),true);
  assert.equal((await feed(b)).body.items.some(x=>x.id===id),false);
  assert.equal(fireAutomation({actor:b.actor,id:auto.id,now:NOW}).code,'automation.not_found');
  assert.equal(fireAutomation({actor:b.actor,id:foreign.id,now:NOW}).code,'automation.task_unavailable');
  assert.equal(receipts(b.actor).length,0);
});

test('B4 automation final receipt failure keeps candidate undispatchable and retry closes the same publication',async t=>{
  const user=await account(t),id=task(user.actor),auto=row(user.actor,id);write([auto]);
  const rename=fs.renameSync;let writes=0;
  fs.renameSync=function(source,dest){if(dest===file&&++writes===2)throw Error('injected final receipt failure');return rename.call(this,source,dest);};
  let failed;
  try {failed=fireAutomation({actor:user.actor,id:auto.id,now:NOW});} finally {fs.renameSync=rename;}
  assert.equal(failed.ok,false);assert.equal(failed.code,'automation.storage_error');
  assert.equal(read().automations[0].lastTriggeredAt,null);assert.ok(read().automations[0].pendingFire);
  assert.equal(receipts(user.actor).length,1,'publication is durable but not permission to deliver');
  assert.deepEqual(routed(user.actor).tasks,[]);
  assert.deepEqual(readPushCandidates({actor:user.actor,now:NOW}).entries,[]);
  assert.equal((await feed(user)).body.items.length,0);
  const retry=fireAutomation({actor:user.actor,id:auto.id,now:NOW});
  assert.equal(retry.ok,true,JSON.stringify(retry));assert.equal(retry.duplicate,true);
  assert.equal(receipts(user.actor).length,1);assert.equal(read().automations[0].pendingFire,undefined);
  assert.deepEqual(routed(user.actor).tasks.map(x=>x.id),[id]);
});

test('B4 automation checks due time, pipeline switch, quota and malformed quota without consuming the trigger',async t=>{
  const user=await account(t),id=task(user.actor);
  const auto=row(user.actor,id);write([auto]);const before=bytes();
  assert.equal(fireAutomation({actor:user.actor,id:auto.id,now:NOW-2*HOUR}).code,'automation.not_due');
  process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED='0';
  try {assert.equal(fireAutomation({actor:user.actor,id:auto.id,now:NOW}).code,'candidate.disabled');} finally {process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED='1';}
  assert.equal(bytes(),before);
  assert.equal(bumpDayState({actor:user.actor,field:'deliveredToday',value:{count:5},now:NOW}).ok,true);
  assert.equal(fireAutomation({actor:user.actor,id:auto.id,now:NOW}).code,'quota_exceeded');assert.equal(bytes(),before);
  assert.equal(bumpDayState({actor:user.actor,field:'deliveredToday',value:{count:'unknown'},now:NOW}).ok,true);
  assert.equal(fireAutomation({actor:user.actor,id:auto.id,now:NOW}).ok,false);assert.equal(bytes(),before);
  assert.equal(receipts(user.actor).length,0);
});

test('B4 automation daily clock is explicit, pure, stable and respects prior-day versus same-day receipts',async t=>{
  const user=await account(t),id=task(user.actor);
  const a=row(user.actor,id,{id:'a',schedule:{type:'daily',time:'09:00'},lastTriggeredAt:new Date(NOW-24*HOUR).toISOString()});
  const b=row(user.actor,id,{id:'b',schedule:{type:'daily',time:'09:00'}});
  const c=row(user.actor,id,{id:'c',schedule:{type:'daily',time:'09:00'},lastTriggeredAt:new Date(NOW-HOUR).toISOString()});
  write([c,b,a]);const before=bytes();
  assert.deepEqual(dueAutomations({actor:user.actor,now:NOW}).map(x=>x.id),['a','b']);
  assert.deepEqual(dueAutomations({actor:user.actor,now:new Date(2026,11,1,8,59).getTime()}),[]);
  assert.equal(bytes(),before);
  for(const now of [undefined,NaN,Infinity,'2026-12-01',9e15])assert.equal(dueAutomations({actor:user.actor,now}).ok,false);
  write([{...a,lastTriggeredAt:'bad-date'}]);assert.equal(dueAutomations({actor:user.actor,now:NOW}).ok,false);
});

test('B4 automation stale or unsupported evidence is refused without consumer-visible candidates',async t=>{
  const user=await account(t);
  for(const options of [{freshUntil:NOW},{evidence:false}]) {
    const id=task(user.actor,options),auto=row(user.actor,id);write([auto]);
    const fired=fireAutomation({actor:user.actor,id:auto.id,now:NOW});
    assert.equal(fired.ok,false);assert.equal(fired.code,'candidate.refused');
    assert.equal(read().automations[0].lastTriggeredAt,null);
    assert.deepEqual(routed(user.actor).tasks,[]);
  }
});

test('B4 automation current result changes and disabled or damaged authority stop already queued delivery',async t=>{
  const user=await account(t),id=task(user.actor),auto=row(user.actor,id);write([auto]);
  assert.equal(fireAutomation({actor:user.actor,id:auto.id,now:NOW}).ok,true);
  const saved=bytes(),state=read();state.automations[0].enabled=false;fs.writeFileSync(file,JSON.stringify(state));
  assert.deepEqual(routed(user.actor).tasks,[]);
  fs.writeFileSync(file,'{broken');
  assert.equal(dueAutomations({actor:user.actor,now:NOW}).ok,false);
  assert.equal(fireAutomation({actor:user.actor,id:auto.id,now:NOW}).ok,false);
  assert.equal(routed(user.actor).ok,false);assert.equal((await feed(user)).status,503);
  fs.writeFileSync(file,saved);
  const tasks=storeForOwner(user.actor).tasks,current=tasks.get(id);
  assert.equal(globalThis.__todaySqlite.prepare('UPDATE tasks SET result_json=? WHERE id=?').run(JSON.stringify({...current.result,title:'已经修改的结果'}),id).changes,1);
  assert.deepEqual(routed(user.actor).tasks,[]);
});

test('B4 event labeling preserves frozen caller tags and replaces unsupported spoofed behavior without inventing a label',()=>{
  const actor='event-extra-'+randomUUID();
  const tags=Object.freeze({T4:Object.freeze({value:'stated',source:'user'}),behavior:Object.freeze({value:'feedback',source:'forged'})});
  for(const text of ['今天已更新材料','普通描述']) {
    const result=recordEvent({actor,channel:'chat',text,tags,recordedAt:new Date(NOW).toISOString()});
    assert.equal(result.ok,true,JSON.stringify(result));
    const event=listEventsFor(actor,{feedbackIds:'[]'}).find(x=>x.event_id===result.eventId);
    assert.ok(event);
    assert.equal(event.tags.behavior?.value || '',tagBehavior({text}).behavior);
    assert.deepEqual(event.tags.T4,tags.T4);
  }
  assert.equal(tags.behavior.source,'forged');
});

test('B4 automation missing result title uses task.name end-to-end and invalidates that evidence after a rename',async t=>{
  const user=await account(t),id=task(user.actor,{withTitle:false}),auto=row(user.actor,id);write([auto]);
  assert.equal(fireAutomation({actor:user.actor,id:auto.id,now:NOW}).ok,true);
  const consumed=routed(user.actor);assert.equal(consumed.ok,true);assert.equal(consumed.tasks.length,1);
  assert.equal(consumed.tasks[0].result.titleSource,'task.name');
  assert.equal(consumed.tasks[0].result.title,storeForOwner(user.actor).tasks.get(id).name);
  assert.equal((await feed(user)).body.items.some(item=>item.id===id),true);
  assert.equal(storeForOwner(user.actor).tasks.get(id).result.title,undefined,'read projection never rewrites the result');
  assert.equal(globalThis.__todaySqlite.prepare('UPDATE tasks SET name=? WHERE id=?').run('新的任务名称',id).changes,1);
  assert.deepEqual(routed(user.actor).tasks,[]);
});

test('B4 event labels confirmed plan evidence even when its compact action title omits the time phrase',()=>{
  const actor='plan-source-'+randomUUID(),text='整理内测回执',sourceText='明天上午十点整理内测回执';
  const result=recordEvent({actor,channel:'plan',text,evidence:{sourceText},recordedAt:new Date(NOW).toISOString()});
  assert.equal(result.ok,true);
  const event=listEventsFor(actor,{feedbackIds:'[]'}).find(item=>item.event_id===result.eventId);
  assert.equal(event.text,text);
  assert.equal(event.tags.behavior.value,'inform');
  assert.match(event.tags.behavior.basis,/明天/);
});
