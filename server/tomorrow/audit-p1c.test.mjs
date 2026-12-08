import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import module from 'node:module';import {fileURLToPath,pathToFileURL} from 'node:url';
const root=fileURLToPath(new URL('../../',import.meta.url)),dir=fs.mkdtempSync(path.join(os.tmpdir(),'p1c-'));
Object.assign(process.env,{STORE_DATA_DIR:dir,LEGACY_STORE_DIR:path.join(dir,'legacy'),STORE_BACKEND:'sqlite',TOMORROW_AUTHN_ENABLED:'0',TOMORROW_DEMO_SESSION:'1',TOMORROW_DEMO_ACTOR:'demo-operator',P5_SESSION_SECRET:'synthetic-p1c-secret',TOMORROW_MEMORY_PATH:path.join(dir,'memory.json'),TOMORROW_STATE_PATH:path.join(dir,'state.json'),TOMORROW_CALENDAR_PATH:path.join(dir,'calendar.json'),MANAGE_BYPASS:'0'});
module.registerHooks({resolve(s,c,n){if(s==='next/server')return {url:pathToFileURL(path.join(root,'node_modules/next/server.js')).href,shortCircuit:true};if(s.startsWith('@/')){const p=path.join(root,s.slice(2));for(const f of [p+'.js',path.join(p,'index.js'),p])if(fs.existsSync(f))return {url:pathToFileURL(f).href,shortCircuit:true};}return n(s,c);}});
const {personsOf}=await import('./judge/eventDimensions.js');const {judge4,importanceOf}=await import('./judge/judge4.js');const D=await import('./judge/decide.js');const {normalizeCollected,runCollectTypes}=await import('./collect/index.js');const {ensureSqlite}=await import('../store/sqlite.js');const {issueSession}=await import('../p5/auth.js');const calendar=await import('../../app/api/tomorrow/calendar/route.js');
test.after(()=>{try{globalThis.__todaySqlite?.close();}catch{}try{fs.rmSync(dir,{recursive:true,force:true});}catch{}});
const P={capacity:'ok',context:'work',relation:'core',timing:'yes'},item={imp:'low',cap:'low',ctx:['工作'],rel:'core'},tri={importanceMode:'tristate'};

test('JD-01: 刘阿姨/王大叔/王总/妈妈 parse safely, unresolved stays unresolved, bad lists do not throw',()=>{
 for(const name of ['刘阿姨','王大叔','王总','妈妈']){const result=personsOf('明天见'+name);assert.ok(result.some(p=>p.name===name));assert.equal(result.find(p=>p.name===name).resolved,false);assert.equal(personsOf(name,[name]).find(p=>p.name===name).resolved,true);}
 for(const text of ['刘阿','王大','王大叔','王在姨','刘某姨','王',null,undefined,123])for(const known of [undefined,null,'bad',{},[]])assert.doesNotThrow(()=>personsOf(text,known));
});
test('JD-01: actual calendar route persists and records all four titles without partial-success 503',async()=>{
 for(const name of ['刘阿姨','王大叔','王总','妈妈']){const r=await calendar.POST(new Request('https://fixture.test/api/tomorrow/calendar',{method:'POST',headers:{'content-type':'application/json','x-p5-session':issueSession('demo-operator')},body:JSON.stringify({title:'见'+name,startAt:'2026-12-05T09:00:00Z'})}));assert.equal(r.status,200,JSON.stringify(await r.clone().json()));}
 const rows=ensureSqlite().prepare("SELECT tags_json FROM tomorrow_events WHERE actor=? AND channel='calendar'").all('demo-operator');assert.equal(rows.length,4);for(const r of rows)assert.ok(JSON.parse(r.tags_json).T2.value.length);
});
test('JD-02: semantic mapping is opt-in; default frozen binary contract preserved',()=>{
 assert.deepEqual(['high','mid','low'].map(imp=>importanceOf({imp},tri)),['important','unknown','unknown']);assert.equal(importanceOf({},tri),'unknown');assert.equal(importanceOf(null,tri),'unknown');assert.equal(importanceOf({imp:'garbage'},tri),'unknown');
 assert.equal(importanceOf(item,{...tri,text:'这件事不重要'}),'not_important');assert.equal(importanceOf(item,{...tri,text:'他说“无所谓”'}),'unknown');assert.equal(importanceOf(item,{...tri,text:'重要也不重要'}),'unknown');
 assert.deepEqual(['high','mid','low',undefined].map(imp=>importanceOf({imp})),['important','not_important','not_important','not_important']);
});
test('JD-02: full branch truth table preserves independent gates, unknown has no importance bonus/penalty',()=>{
 const run=(p,more={})=>judge4({...item,...more},{...P,...p},tri);
 assert.equal(run({relation:'core'},{rel:'low'}).code,'REL_TOO_FAR');assert.equal(run({timing:'no'}).code,'TIMING_NO');assert.equal(run({capacity:'full'},{cap:'high'}).code,'CAP_OVER');assert.equal(run({context:'home'}).code,'CTX_MISMATCH');assert.equal(run({capacity:'tight'}).verdict,'keep');assert.equal(run({timing:'later'}).verdict,'keep');
 for(const capacity of ['ok','tight','full'])for(const context of ['work','home','rest','commute'])for(const relation of ['core','mid','low'])for(const timing of ['yes','later','no'])for(const cap of ['low','mid','high']){
 const results=['high','mid','low',undefined].map(imp=>judge4({...item,imp,cap},{capacity,context,relation,timing},{...tri,text:'待核对'}));assert.ok(results.every(r=>r.importance==='unknown'));assert.ok(results.every(r=>r.verdict===results[0].verdict));
 }
 assert.equal(judge4(item,{...P,capacity:'tight'},{...tri,text:'不重要'}).code,'CAP_TIGHT');assert.equal(judge4(item,{...P,timing:'later'},{...tri,text:'不重要'}).code,'TIMING_LATER');
});
const fb={getTaskState:()=>null,feedbackKindsFor:()=>[],listFeedback:()=>[],listFeedbackS:()=>[],shadowSource:()=>[]};
const task={id:'synthetic-task',name:'整理便签',taskType:'plan',status:'succeeded',disposition:'pending',createdAt:'2026-12-04T00:00:00Z',result:{title:'整理便签',items:[]}};
const context=env=>D.buildDecideContext({actor:'demo-operator',tasks:[task],prefs:[],fbSnapshot:fb,suppressionRules:[],now:Date.parse('2026-12-04T08:00:00Z'),header:{capacity:'tight',context:'work',relation:'core',timing:'yes'},wakeStore:{activeFor:()=>new Map()},env});
test('JD-02: production context/adapter/projection uses explicit opt-in; bypass branches retain unknown; rollback restores old output',()=>{
 const old=D.decideTask(task,context({})),active=D.decideTask(task,context({JUDGE_IMPORTANCE_V2:'1'}));assert.equal(old.judgment.importance,'not_important');assert.equal(active.judgment.importance,'unknown');assert.equal(D.decideTask({...task,status:'failed'},context({JUDGE_IMPORTANCE_V2:'1'})).judgment.importance,'unknown');assert.equal(D.decideTask(task,context({JUDGE_IMPORTANCE_V2:'0'})).judgment.importance,old.judgment.importance);
});
const base={owner:'collect-audit',source:'fixture',type:'Event',payload:{text:'synthetic'},occurredAt:'2026-12-04T08:00:00Z',recordedAt:'2026-12-04T08:01:00Z'};
test('CO: types, source/owner-scoped explicit aliases, unknown and bad time follow contract',()=>{
 for(const type of ['Event','Sample','Document'])assert.equal(normalizeCollected({...base,type}).type,type);assert.equal(normalizeCollected({owner:'x',source:'chat',text:'hello'}).type,'unknown');assert.equal(normalizeCollected({...base,occurredAt:'bad'}).occurredAt,null);
 const aliases=[{owner:base.owner,source:base.source,alias:'我爸',entityId:'father',basis:'user_explicit'}];assert.equal(normalizeCollected({...base,entities:['我爸']},{aliases}).entityRefs[0].status,'resolved');assert.equal(normalizeCollected({...base,source:'other',entities:['我爸']},{aliases}).entityRefs[0].status,'unknown');assert.equal(normalizeCollected({...base,owner:'other',entities:['我爸']},{aliases}).entityRefs[0].raw,'我爸');
 const record={event_id:'existing',actor:base.owner,channel:'chat',text:'raw'};assert.equal(normalizeCollected({record,type:'Document'}).code,'collect.type_mismatch');
});
test('CO: same-day sampling retains distinct instants; unknown occurrence never receives a guessed sample id',()=>{
 const a=normalizeCollected({...base,type:'Sample'}),b=normalizeCollected({...base,type:'Sample',occurredAt:'2026-12-04T08:00:01Z'});assert.notEqual(a.id,b.id);assert.equal(a.contentHash,b.contentHash);assert.equal(normalizeCollected({...base,type:'Sample',occurredAt:'bad'}).id,null);assert.equal(a.id,normalizeCollected({...base,type:'Sample',recordedAt:'2026-12-05T00:00:00Z'}).id);
});
test('CO: typed Event reuses journal; conflicting identity cannot update any row or state; disabled zero input read',()=>{
 const env={COLLECT_TYPES:'1'},a=runCollectTypes({...base,identityKey:'source-event'},{env});assert.ok(a.ok,JSON.stringify(a));const db=ensureSqlite(),before=db.prepare('SELECT * FROM tomorrow_events WHERE event_id=?').get(a.eventId);const conflict=runCollectTypes({...base,identityKey:'source-event',payload:{text:'changed'}},{env});assert.equal(conflict.code,'collect.event_conflict');assert.deepEqual(db.prepare('SELECT * FROM tomorrow_events WHERE event_id=?').get(a.eventId),before);assert.equal(JSON.parse(before.tags_json).collection.type,'Event');
 assert.deepEqual(runCollectTypes(new Proxy({},{get(){throw Error('read');}}),{env:{}}),{enabled:false});const count=db.prepare('SELECT count(*) n FROM tomorrow_events').get().n;for(const type of ['Sample','Document'])runCollectTypes({...base,type},{env});assert.equal(db.prepare('SELECT count(*) n FROM tomorrow_events').get().n,count);
});

test('CO: journal projection round-trip preserves typed payload, source and entity references',()=>{
 const input={...base,owner:'round-trip',entities:['我爸']},aliases=[{owner:'round-trip',source:'fixture',alias:'我爸',entityId:'father',basis:'user_explicit'}];const written=runCollectTypes(input,{env:{COLLECT_TYPES:'1'},aliases});assert.ok(written.ok);const row=ensureSqlite().prepare('SELECT * FROM tomorrow_events WHERE event_id=?').get(written.eventId);const read=normalizeCollected({record:row});assert.equal(read.source,input.source);assert.deepEqual(read.payload,input.payload);assert.deepEqual(read.entityRefs,written.envelope.entityRefs);assert.deepEqual(read.hashes,written.envelope.hashes);
});
test('CO: prototype fields do not become explicit journal records or aliases',()=>{
 assert.equal(normalizeCollected({record:Object.create({event_id:'forged',actor:'other'})}).type,'unknown');
 const alias=Object.create({owner:base.owner,source:base.source,alias:'王总',entityId:'guessed',basis:'user_explicit'});assert.equal(normalizeCollected({...base,entities:['王总']},{aliases:[alias]}).entityRefs[0].status,'unknown');
});
