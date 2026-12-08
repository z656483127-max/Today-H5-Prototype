import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {spawnSync} from 'node:child_process';import {pathToFileURL} from 'node:url';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ai2-frozen-'));
process.env.STORE_BACKEND='sqlite';process.env.STORE_DATA_DIR=path.join(dir,'store');process.env.P5_STORE_PATH=path.join(dir,'p5.sqlite');
const {store,jsonStore}=await import('../store/index.js');
const {acceptRun,acceptConfiguredRun,readbackRun,clarifyRun,confirmRun,cancelRun,retryRun,runIdOf,payloadHashOf}=await import('./runService.js');
const {createMemoryStore}=await import('./memory.js');
const {createPlannerGateway}=await import('../ports/plannerGateway.js');
const {createFakePlannerProvider}=await import('../ports/fakePlanner.js');
const {streamRun,fullTextOf}=await import('./runStream.js');
const memoryStore=createMemoryStore({filePath:path.join(dir,'memory.json')});
const actor='ai2-owner',text='明天上午整理方案';
const args=operationId=>({actor,text,operationId,memoryStore});
const rule=id=>acceptRun(store,args(id));
const confirm=(r,v=r.draftVersion)=>confirmRun(store,{actor,runId:r.run.id,draftVersion:v,memoryStore});
const revise=(r,extra={})=>clarifyRun(store,{actor,runId:r.run.id,draftVersion:r.draftVersion,itemIndex:0,when:'明天下午14:00',revisionId:'rev-'+r.run.id,memoryStore,...extra});

test('version is mandatory; stale and foreign confirmations create no tasks',async()=>{
 const r=rule('versions');
 assert.equal((await confirmRun(store,{actor,runId:r.run.id,memoryStore})).status,400);
 assert.equal((await confirm(r,0)).status,409);
 assert.equal((await confirmRun(store,{actor:'other',runId:r.run.id,draftVersion:1,memoryStore})).status,403);
 assert.equal(store.runs.get(r.run.id).taskId,null);
});
test('fake provider called once across duplicate POST, GET, stream and confirmation',async()=>{
 let calls=0;const provider=createFakePlannerProvider();const gateway=createPlannerGateway({provider:{kind:'fake',complete:async x=>{calls++;return provider.complete(x);}}});
 const r=await acceptConfiguredRun(store,{...args('frozen-fake'),mode:'fake',gateway});assert.equal(r.ok,true);
 const original=structuredClone(r.draft);assert.equal(r.draft.mode,'fake-model');
 assert.equal((await acceptConfiguredRun(store,{...args('frozen-fake'),mode:'fake',gateway})).duplicate,true);
 const rb=readbackRun(store,{actor,runId:r.run.id,memoryStore});assert.deepEqual(rb.draft,original);
 const events=[];for await(const event of streamRun(rb.run,{draft:rb.draft}))events.push(event);
 assert.equal(events.at(-1).text,fullTextOf(rb.run,original));
 const result=await confirm(r);assert.equal(result.ok,true);assert.deepEqual(result.task.result.items,original.items);assert.equal(result.task.result.draftVersion,1);assert.equal(calls,1);
});
test('time clarification persists v2; old approval rejected and replay revision is idempotent',async()=>{
 const r=rule('clarify');const revised=await revise(r);assert.equal(revised.draftVersion,2);assert.equal(revised.draft.items[0].when,'明天下午14:00');
 assert.equal((await revise(r)).duplicate,true);assert.equal((await revise(r,{when:'不同时间'})).status,409);
 assert.equal((await confirm(r)).status,409);
 const saved=await confirm(revised);assert.equal(saved.ok,true);assert.equal(saved.task.result.items[0].when,'明天下午14:00');assert.equal(saved.task.result.draftVersion,2);
 assert.match(saved.task.result.evidence.sourceText,/用户补充第1项时间/);
});
test('two simultaneous confirmations admit one task claim; later repeat returns duplicate',async()=>{
 const r=rule('double-confirm');const results=await Promise.all([confirm(r),confirm(r)]);
 assert.equal(results.filter(x=>x.ok).length,1);assert.equal(results.filter(x=>x.status===409).length,1);
 const repeat=await confirm(r);assert.equal(repeat.duplicate,true);assert.equal(store.tasks.list({limit:1000}).filter(t=>t.id===repeat.task.id).length,1);
});
test('bad provider output stays failed, cannot confirm or silently regenerate',async()=>{
 let calls=0;const gateway=createPlannerGateway({provider:{kind:'fake',async complete(){calls++;return {text:'invalid',finish:'stop'};}}});
 const a={...args('invalid-output'),mode:'fake',gateway};assert.equal((await acceptConfiguredRun(store,a)).ok,false);
 const run=store.runs.getByOperation(a.operationId);assert.equal(run.status,'failed');assert.equal(run.draftVersion,0);
 assert.equal(retryRun(store,{actor,runId:run.id}).status,409);assert.equal((await acceptConfiguredRun(store,a)).status,409);assert.equal(calls,1);assert.equal(run.taskId,null);
});
test('pending duplicate makes no second provider call; cancelling discards late draft',async()=>{
 let release,calls=0;const fake=createFakePlannerProvider();const gateway=createPlannerGateway({provider:{kind:'fake',async complete(x){calls++;await new Promise(r=>release=r);return fake.complete(x);}}});
 const a={...args('pending'),mode:'fake',gateway};const pending=acceptConfiguredRun(store,a);await new Promise(r=>setImmediate(r));
 assert.equal((await acceptConfiguredRun(store,a)).status,202);
 assert.equal(cancelRun(store,{actor,runId:runIdOf(a.operationId)}).ok,true);release();assert.equal((await pending).status,409);assert.equal(calls,1);assert.equal(store.runs.getByOperation(a.operationId).draftVersion,0);
});
test('stream stops obsolete version without done; new version replays new snapshot',async()=>{
 const r=rule('stream-revision');const iterator=streamRun(r.run,{draft:r.draft,isCurrent:()=>store.runs.get(r.run.id).draftVersion===1});
 assert.equal((await iterator.next()).value.type,'run.started');const revised=await revise(r);assert.equal((await iterator.next()).done,true);
 const events=[];for await(const event of streamRun(revised.run))events.push(event);assert.equal(events.at(-1).draftVersion,2);assert.match(events.at(-1).text,/14:00/);
});
test('legacy unfinished GET is read-only and requires explicit freeze POST service',()=>{
 const a=args('legacy');const id=runIdOf(a.operationId);store.runs.create({id,...a,payloadHash:payloadHashOf(text),status:'previewing'});
 assert.equal(readbackRun(store,{actor,runId:id,memoryStore}).code,'legacy_preview_required');assert.equal(store.runs.get(id).draftVersion,0);
 const upgraded=acceptRun(store,a);assert.equal(upgraded.draftVersion,1);assert.equal(upgraded.duplicate,true);
});
test('process restart reads and executes persisted v2 without provider regeneration',async()=>{
 const r=rule('restart');const revised=await revise(r);
 const service=pathToFileURL(path.resolve('server/tomorrow/runService.js')).href,storeUrl=pathToFileURL(path.resolve('server/store/index.js')).href;
 const code=`const {store}=await import(${JSON.stringify(storeUrl)});const {readbackRun,confirmRun}=await import(${JSON.stringify(service)});const r=readbackRun(store,{actor:${JSON.stringify(actor)},runId:${JSON.stringify(r.run.id)}});const c=await confirmRun(store,{actor:${JSON.stringify(actor)},runId:r.run.id,draftVersion:r.draftVersion});console.log(JSON.stringify({v:r.draftVersion,when:c.task.result.items[0].when,ok:c.ok}));`;
 const child=spawnSync(process.execPath,['--input-type=module','-e',code],{env:{...process.env},encoding:'utf8'});assert.equal(child.status,0,child.stderr);const out=JSON.parse(child.stdout.trim().split('\n').at(-1));assert.deepEqual(out,{v:2,when:revised.draft.items[0].when,ok:true});
});
test('referenced memory is not persisted as plaintext snapshot and stale reference blocks confirmation',async()=>{
 const f=memoryStore.save(actor,{text:'PRIVATE_BACKGROUND',scope:'global'}).fact;const r=acceptRun(store,{...args('memory'),memoryRefs:[{factId:f.factId,version:f.version}]});
 assert.equal(r.ok,true);assert.equal(JSON.stringify(store.runs.get(r.run.id).draft).includes('PRIVATE_BACKGROUND'),false);
 memoryStore.remove(actor,f.factId,f.version);assert.equal((await confirm(r)).status,409);assert.equal(store.runs.get(r.run.id).taskId,null);
});
test('JSON single-process store matches version CAS and frozen result contract',async()=>{
 const r=acceptRun(jsonStore,args('json'));assert.equal(r.draftVersion,1);
 const revised=await clarifyRun(jsonStore,{actor,runId:r.run.id,draftVersion:1,itemIndex:0,when:'15:00',revisionId:'json-v2',memoryStore});assert.equal(revised.draftVersion,2);
 assert.equal(jsonStore.runs.setDraft({id:r.run.id,expectedVersion:1,draft:r.draft,plannerMode:'rule'}).ok,false);
 const done=await confirmRun(jsonStore,{actor,runId:r.run.id,draftVersion:2,memoryStore});assert.equal(done.ok,true);assert.equal(JSON.parse(done.task.result_json).items[0].when,'15:00');
});
test('unsupported real mode cannot generate a draft or task',async()=>{
 const a=args('real-disabled');assert.equal((await acceptConfiguredRun(store,{...a,mode:'real'})).status,503);assert.equal(store.runs.getByOperation(a.operationId),null);
});

test('note clarification persists contact/ref supplement, lowers confirmNeeded, keeps sourceQuote',async()=>{
  const r=acceptRun(store,{actor,text:'明天下午把合作方案发给王总确认',operationId:'note-clarify',memoryStore});
  assert.equal(r.ok,true);
  const idx=r.draft.items.findIndex(i=>/王总/.test(i.what));
  assert.ok(idx>=0,'找到缺联系方式的项');
  assert.equal(r.draft.items[idx].confirmNeeded,true);
  const revised=await clarifyRun(store,{actor,runId:r.run.id,draftVersion:r.draftVersion,itemIndex:idx,note:'13800001234',revisionId:'note-'+r.run.id,memoryStore});
  assert.equal(revised.draftVersion,2);
  const item=revised.draft.items[idx];
  assert.match(item.note,/13800001234/);
  assert.equal(item.confirmNeeded,false,'补答后降级待确认');
  assert.match(item.sourceQuote,/用户补充第/);
  const dup=await clarifyRun(store,{actor,runId:r.run.id,draftVersion:r.draftVersion,itemIndex:idx,note:'13800001234',revisionId:'note-'+r.run.id,memoryStore});
  assert.equal(dup.duplicate,true);
});
test('note clarification without note field keeps legacy when-only behavior',async()=>{
  const r=acceptRun(store,{actor,text:'明天上午整理方案',operationId:'when-only',memoryStore});
  const revised=await clarifyRun(store,{actor,runId:r.run.id,draftVersion:r.draftVersion,itemIndex:0,when:'15:00',revisionId:'w-'+r.run.id,memoryStore});
  assert.equal(revised.draftVersion,2);assert.equal(revised.draft.items[0].when,'15:00');
});
test('customer document does not imply a contact action',()=>{
 const r=acceptRun(store,{...args('customer-document'),text:'明天整理客户演示方案'});
 assert.equal(r.ok,true);
 assert.equal(r.draft.items[0].confirmNeeded,false);
 assert.equal(r.draft.uncertainties.some(x=>x.includes('联系人')),false);
});
test('note supplement removes resolved contact warning but preserves missing time',async()=>{
 const r=acceptRun(store,{...args('contact-no-time'),text:'联系供应商确认报价'});
 assert.equal(r.ok,true);
 const revised=await clarifyRun(store,{actor,runId:r.run.id,draftVersion:1,itemIndex:0,note:'演示供应商甲',revisionId:'contact-note',memoryStore});
 assert.equal(revised.ok,true);
 assert.equal(revised.draft.items[0].confirmNeeded,true);
 assert.equal(revised.draft.uncertainties.some(x=>x.includes('联系人')),false);
 assert.equal(revised.draft.items[0].note.includes('未提供'),false);
 assert.equal(revised.draft.items[0].when,null);
});


test('completed task reconciles interrupted Run without another attempt',async()=>{
 for(const interrupted of ['executing','failed']){
  const r=rule('reconcile-'+interrupted);
  const saved=await confirm(r);
  assert.equal(saved.ok,true);
  const attempt=saved.task.attempt;
  store.runs.updateStatus({id:r.run.id,status:interrupted,error:'interrupted after task commit'});
  const recovered=await confirm(r);
  assert.equal(recovered.ok,true);
  assert.equal(recovered.reconciled,true);
  assert.equal(recovered.duplicate,true);
  assert.equal(recovered.run.status,'succeeded');
  assert.equal(recovered.task.attempt,attempt);
 }
});
test('reconciliation refuses result from a different draft version',async()=>{
 const r=rule('reconcile-mismatch');
 const saved=await confirm(r);
 assert.equal(saved.ok,true);
 store.runs.updateStatus({id:r.run.id,status:'executing'});
 const original=store.tasks.get;
 const taskStore={...store,tasks:{...store.tasks,get:id=>({...original(id),result:{...saved.task.result,draftVersion:999}})}};
 const recovered=await confirmRun(taskStore,{actor,runId:r.run.id,draftVersion:1,memoryStore});
 assert.equal(recovered.status,409);
 assert.equal(store.runs.get(r.run.id).status,'executing');
});


test('retry and explicit recovery reuse completed result and enforce owner',async()=>{
 const {recoverRun}=await import('./runService.js');
 for(const mode of ['retry','recover']){
  const r=rule('shared-recovery-'+mode);
  const saved=await confirm(r);
  assert.equal(saved.ok,true);
  store.runs.updateStatus({id:r.run.id,status:mode==='retry'?'failed':'executing'});
  assert.equal(recoverRun(store,{actor:'other',runId:r.run.id}).status,403);
  const restored=mode==='retry'?retryRun(store,{actor,runId:r.run.id}):recoverRun(store,{actor,runId:r.run.id});
  assert.equal(restored.reconciled,true);
  assert.equal(restored.run.status,'succeeded');
  assert.equal(restored.task.attempt,saved.task.attempt);
 }
});


test('audit degradation persists through successful confirmation and duplicate readback',async()=>{
 const r=rule('audit-warning');
 const injected={...store,tasks:{...store.tasks,receipts:{...store.tasks.receipts,create:receipt=>{
  if(receipt.status==='succeeded')throw Error('receipt unavailable');
  return store.tasks.receipts.create(receipt);
 }}}};
 const saved=await confirmRun(injected,{actor,runId:r.run.id,draftVersion:1,memoryStore});
 assert.equal(saved.ok,true);
 assert.deepEqual(saved.auditWarnings,['receipt_write_failed']);
 assert.equal(saved.task.status,'succeeded');
 assert.match(store.runs.get(r.run.id).error,/audit_degraded/);
 const repeated=await confirm(r);
 assert.equal(repeated.duplicate,true);
 assert.deepEqual(repeated.auditWarnings,['receipt_write_failed']);
 assert.deepEqual(readbackRun(store,{actor,runId:r.run.id,memoryStore}).auditWarnings,['receipt_write_failed']);
 const {recoverRun}=await import('./runService.js');
 assert.deepEqual(recoverRun(store,{actor,runId:r.run.id}).auditWarnings,['receipt_write_failed']);
});


for (const change of ['delete', 'expire', 'revise']) {
  test(`memory ${change} blocks pending confirmation and preserves completed readback`, async () => {
    let now = 1000;
    const memory = createMemoryStore({filePath:path.join(dir, 'memory-' + change + '.json'), now:() => now});
    const fact = memory.save(actor, {text:'PRIVATE_CONTEXT_' + change, scope:'global', expiresAt:2000}).fact;
    const input = {actor,text,memoryStore:memory,memoryRefs:[{factId:fact.factId,version:fact.version}]};
    const pending = acceptRun(store, {...input,operationId:'pending-' + change});
    const finished = acceptRun(store, {...input,operationId:'finished-' + change});
    assert.equal(pending.ok,true);
    const done = await confirmRun(store, {actor,runId:finished.run.id,draftVersion:1,memoryStore:memory});
    assert.equal(done.ok,true);

    if (change === 'delete') assert.equal(memory.remove(actor,fact.factId,fact.version).ok,true);
    if (change === 'expire') now = 2000;
    if (change === 'revise') assert.equal(memory.save(actor,{...fact,text:'updated context'}).ok,true);

    const rejected = await confirmRun(store, {actor,runId:pending.run.id,draftVersion:1,memoryStore:memory});
    assert.equal(rejected.status,409);
    assert.equal(store.runs.get(pending.run.id).taskId,null);
    const history = readbackRun(store, {actor,runId:finished.run.id,memoryStore:memory});
    assert.equal(history.ok,true);
    assert.equal(history.run.resultRef,done.task.id);
    assert.equal(history.draft.memoryContext,undefined);
    assert.equal(JSON.stringify(history).includes(fact.text),false);
    assert.deepEqual(store.tasks.get(done.task.id).result,done.task.result);
    const replay = await confirmRun(store,{actor,runId:finished.run.id,draftVersion:1,memoryStore:memory});
    assert.equal(replay.duplicate,true);
    assert.equal(replay.task.id,done.task.id);
  });
}
test('interrupted concurrent streams leave a clean frozen draft for readback',async()=>{
  const preview=rule('stream-interrupted-concurrent');
  const {run,draft}=preview;
  const older=streamRun(run,{draft});
  const newer=streamRun(run,{draft});
  await older.next();
  await newer.next();
  await older.next();
  const first=await newer.next();
  await older.return();
  const read=()=>readbackRun(store,{actor,runId:run.id,memoryStore});
  assert.equal(read().stream.text,first.value.text);
  assert.equal(read().stream.chunks,1);
  await newer.return();
  assert.equal(read().stream.replayed,true);
  assert.equal(read().stream.text,fullTextOf(run,draft));
});
test('JSON recovery reuses the exact committed result without re-executing',async()=>{
  const {recoverRun}=await import('./runService.js');
  const preview=acceptRun(jsonStore,args('json-completed-recovery'));
  const runId=preview.run.id;
  const finished=await confirmRun(jsonStore,{actor,runId,draftVersion:1,memoryStore});
  assert.equal(finished.ok,true);
  jsonStore.runs.updateStatus({id:runId,status:'executing',resultRef:null});
  const recovered=recoverRun(jsonStore,{actor,runId});
  assert.equal(recovered.reconciled,true);
  assert.equal(recovered.run.resultRef,finished.task.id);
  assert.equal(recovered.task.attempt,finished.task.attempt);
  assert.equal(recovered.task.result_json,finished.task.result_json);
});
test('SQLite rolls back confirmation when the queued task cannot be inserted',()=>{
  const preview=rule('atomic-confirm-rollback');
  const id=preview.run.id;
  const taskId='atomic-confirm-test-task';
  assert.throws(()=>store.runs.claimDraft({id,draftVersion:1,taskId,queuedTask:{name:null,description:''}}),/NOT NULL/);
  assert.equal(store.runs.get(id).status,'previewing');
  assert.equal(store.runs.get(id).taskId,null);
  assert.equal(store.tasks.get(taskId),null);
  assert.equal(store.runs.claimDraft({id,draftVersion:1,taskId,queuedTask:{name:'atomic task',description:''}}).ok,true);
  assert.equal(store.runs.get(id).taskId,taskId);
  assert.equal(store.tasks.get(taskId).status,'queued');
});