// TEST SCOPE: unit-level re-host with injected ports; not evidence of CSRF/session/rate-limit enforcement. See audit-entry-security.test.mjs.
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'manage-v2-'));process.env.STORE_DATA_DIR=dir;process.env.TOMORROW_AUTHN_ENABLED='0';process.env.MANAGE_JSON_ISOLATED_TEST='1';
const {createFeedbackStore}=await import('./feedback.js');const {createManageService}=await import('./application/manage.js');
const {sqliteStore,jsonStore}=await import('../store/index.js');const {managementPartition,manageHash}=await import('../store/managementPreferences.js');
const {resolveManagedBriefs}=await import('./application/managedBriefs.js');const {composeBriefs}=await import('./application/taskBriefs.js');
const {ensureSqlite}=await import('../store/sqlite.js');
const feedback=createFeedbackStore({filePath:path.join(dir,'feedback.json'),now:()=>1000});
function cas(store,actor,operationId,payload,snapshot=store.managementPreferences.read(actor).snapshot){return store.managementPreferences.compareAndSet({actor,operationId,payload,expectedVersion:snapshot.version,expectedHash:snapshot.contentHash,nowMs:1000});}
function grant(store,actor,id,capabilityId){return cas(store,actor,id,{type:'grant',capabilityId,state:'granted',expectedCapabilityVersion:0});}
for(const [name,store] of [['sqlite',sqliteStore],['json',jsonStore]]){
 test(name+': new CAS keeps version, full payload receipt and owner isolation; old writer does not become authority',()=>{
 const actor=name+'-owner',empty=store.managementPreferences.read(actor);assert.equal(empty.snapshot.version,0);
 assert.equal(grant(store,actor,'grant','preferences.edit').ok,true);
 const current=store.managementPreferences.read(actor).snapshot,request={type:'preferences',text:'简洁'};
 const first=cas(store,actor,'update',request,current);assert.equal(first.ok,true,JSON.stringify(first));assert.equal(first.snapshot.version,2);
 assert.equal(cas(store,actor,'race',{type:'preferences',text:'other'},current).code,'version_conflict');
 const replay=cas(store,actor,'update',request,current);assert.equal(replay.replayed,true);assert.deepEqual(replay.snapshot,first.snapshot);
 assert.equal(cas(store,actor,'update',{type:'preferences',text:'different'},current).code,'operation_conflict');
 assert.equal(store.managementPreferences.read(actor+'-other').snapshot.version,0);
 store.explicitPrefs.create({ownerId:actor,id:'old-'+name,text:'legacy writes stay legacy'});
 assert.equal(store.managementPreferences.read(actor).snapshot.content.text,'简洁');
 });
 test(name+': owner briefs enabled/schedule apply, fallback global and disabled bypass preserves original',()=>{
 const actor=name+'-briefs';grant(store,actor,'grant-enabled','briefs.enabled');grant(store,actor,'grant-schedule','briefs.schedule');
 const disabled=cas(store,actor,'disable',{type:'brief',briefId:'morning',enabled:false});assert.equal(disabled.ok,true);
 const scheduled=cas(store,actor,'schedule',{type:'brief',briefId:'evening',enabled:true,schedule:{cadence:'daily',weekday:null,time:'10:30',timezone:'UTC'}});assert.equal(scheduled.ok,true,JSON.stringify(scheduled));
 const legacy=()=>[{id:'morning',kind:'morning_brief',enabled:true,schedule:{cadence:'daily',time:'08:00',timezone:'UTC'}},{id:'evening',kind:'evening_brief',enabled:false,schedule:{cadence:'daily',time:'20:00',timezone:'UTC'}}];
 const options={env:{MANAGE_BYPASS:'1'},port:store.managementPreferences,legacy,nowMs:Date.parse('2026-12-04T10:30:00Z')};
 const policy=resolveManagedBriefs(actor,{...options,trigger:'scheduled'});assert.equal(policy.allowed.morning,false);assert.equal(policy.allowed.evening,true);assert.equal(resolveManagedBriefs(actor,{...options,trigger:'scheduled',nowMs:Date.parse('2026-12-04T10:31:00Z')}).allowed.evening,false);assert.equal(resolveManagedBriefs(actor,{...options,trigger:'manual',nowMs:Date.parse('2026-12-04T10:31:00Z')}).allowed.evening,true);
 assert.equal(resolveManagedBriefs(actor+'-other',options).allowed.evening,false);assert.deepEqual(resolveManagedBriefs(new Proxy({},{get(){throw Error('read');}}),{env:{}}),{enabled:false});
 const text=composeBriefs({tasks:[],dayState:{},enabled:policy.allowed});assert.equal(text.morning,'');
 // Schedule and enabled each require their own grant, both are already present; enabled grant is not a schedule grant.
 assert.equal(store.managementPreferences.read(actor).state.capabilities['briefs.schedule'].state,'granted');
 const current=store.managementPreferences.read(actor).snapshot;assert.equal(cas(store,actor,'revoke-schedule',{type:'grant',capabilityId:'briefs.schedule',state:'revoked',expectedCapabilityVersion:1},current).ok,true);assert.equal(resolveManagedBriefs(actor,{...options,trigger:'scheduled'}).allowed.evening,false);assert.equal(resolveManagedBriefs(actor,{...options,trigger:'manual'}).allowed.morning,false);
 });
}

test('management uses new CAS only; adjust202 recovery trusts exact receipt rather than equal content',()=>{
 const actor='service-owner',target={id:'task-a',version:1};const ownerStore=who=>({managementPreferences:sqliteStore.managementPreferences,tasks:{get:id=>who===actor&&id===target.id?target:null},explicitPrefs:new Proxy({},{get(){throw Error('old preference port used');}})});
 const api=createManageService({feedback:()=>feedback,ownerStore,project:()=>({ok:true}),env:{MANAGE_BYPASS:'1'},now:()=>1000,briefCatalog:()=>[{id:'morning'}]});
 assert.equal(api.write(actor,{type:'grant',operationId:'ignored',capabilityId:'preferences.edit',state:'granted',content:{text:'not an authorized grant field'},expectedVersion:0,expectedHash:'x',expectedCapabilityVersion:0}).code,'unknown_field');assert.equal(grant(sqliteStore,actor,'grant','preferences.edit').ok,true);const before=api.read(actor).snapshot;
 const input={action:'adjust',operationId:'adjust',targetType:'task',targetId:'task-a',targetVersion:1,content:{text:'brief'},expectedVersion:before.version,expectedHash:before.contentHash};
 assert.equal(api.write(actor,input).status,202);assert.equal(api.read(actor).snapshot.content.text,'');assert.equal(api.process(actor,'adjust').result.status,'applied');assert.equal(api.process(actor,'adjust').result.status,'applied');
 const snapshot=api.read(actor).snapshot;assert.equal(api.write(actor,{type:'brief',briefId:'missing',operationId:'missing',expectedVersion:snapshot.version,expectedHash:snapshot.contentHash,enabled:true}).code,'brief_not_found');
 const second={...input,operationId:'crash',content:{text:'new'},expectedVersion:snapshot.version,expectedHash:snapshot.contentHash};api.write(actor,second);
 const committed=sqliteStore.managementPreferences.compareAndSet({actor,operationId:'crash',payload:{type:'preferences',text:'new'},expectedVersion:snapshot.version,expectedHash:snapshot.contentHash,receiptContext:{sourceDigest:manageHash(second)},nowMs:1000});assert.equal(committed.ok,true);target.version=2;assert.equal(api.process(actor,'crash').result.status,'applied');assert.equal(api.read(actor).snapshot.version,committed.snapshot.version);
});
test('report remains negative evidence, not invented threshold self tuning',()=>{
 const actor='feedback-owner',api=createManageService({feedback:()=>feedback,ownerStore:who=>({managementPreferences:sqliteStore.managementPreferences,tasks:{get:id=>who===actor&&id==='task'?{id,version:1}:null}}),project:()=>({ok:true}),env:{MANAGE_BYPASS:'1'},now:()=>1000});
 for(const action of ['useful','not-interested','report']){const r=api.write(actor,{action,operationId:action,targetType:'task',targetId:'task',targetVersion:1});assert.equal(r.status,202);const done=api.process(actor,action);assert.equal(done.result.status,'applied');if(action==='report')assert.equal(done.result.thresholdChanged,false);}
 assert.ok(feedback.listFeedback({actor}).every(row=>row.theme===null));
});
test('JSON production mutation fails closed; present empty metadata does not reset receipts',()=>{
 delete process.env.MANAGE_JSON_ISOLATED_TEST;assert.equal(jsonStore.managementPreferences.compareAndSet({actor:'json-owner'}).code,'manage.sqlite_required');process.env.MANAGE_JSON_ISOLATED_TEST='1';
 const file=path.join(dir,'app.db.json'),raw=fs.readFileSync(file,'utf8'),db=JSON.parse(raw);const row=db.owner_preferences.find(r=>r.owner_id===managementPartition('json-owner'));row.management_state_json='';fs.writeFileSync(file,JSON.stringify(db));assert.equal(jsonStore.managementPreferences.read('json-owner').code,'storage_error');fs.writeFileSync(file,raw);
 const sql=ensureSqlite();sql.prepare('UPDATE owner_preferences SET management_state_json=? WHERE owner_id=? AND id=?').run('',managementPartition('sqlite-owner'),'state');assert.equal(sqliteStore.managementPreferences.read('sqlite-owner').code,'storage_error');
});
test('actual handler returns 202 before deferred merge, disabled path calls no session',async()=>{
 const source=fs.readFileSync(new URL('../../app/api/tomorrow/manage/route.js',import.meta.url),'utf8').replace(/^import .*;$/mg,'');let processed=0,sessions=0;
 globalThis.__manageRoute={ownerSession:()=>{sessions++;return {ok:true,actor:'a',headers:{}};},ownerWriteSession:()=>{sessions++;return {ok:true,actor:'a',headers:{}};},parseJsonObject:async()=>({ok:true,body:{operationId:'async'}}),createManageService:()=>({write:()=>({ok:true,status:202,operation:{status:'queued'}}),process:()=>{processed++;},read:()=>({ok:true})})};
 const old=process.env.MANAGE_BYPASS;try{
 const route=await import('data:text/javascript;base64,'+Buffer.from('const {ownerSession,ownerWriteSession,parseJsonObject,createManageService}=globalThis.__manageRoute;'+source).toString('base64'));
 delete process.env.MANAGE_BYPASS;assert.equal((await route.POST(new Request('https://fixture'))).status,404);assert.equal(sessions,0);
 process.env.MANAGE_BYPASS='1';const response=await route.POST(new Request('https://fixture'));assert.equal(response.status,202);assert.equal(processed,0);await new Promise(resolve=>setImmediate(resolve));assert.equal(processed,1);
 }finally{if(old===undefined)delete process.env.MANAGE_BYPASS;else process.env.MANAGE_BYPASS=old;delete globalThis.__manageRoute;}
});
