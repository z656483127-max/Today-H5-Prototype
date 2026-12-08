import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import {fileURLToPath,pathToFileURL} from 'node:url';
const ROOT=fileURLToPath(new URL('../../',import.meta.url));
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'audit-p1a-'));
Object.assign(process.env,{STORE_BACKEND:'sqlite',STORE_DATA_DIR:path.join(dir,'data'),LEGACY_STORE_DIR:path.join(dir,'legacy'),TOMORROW_MEMORY_PATH:path.join(dir,'data/memory.json'),TOMORROW_AUTHN_DB:path.join(dir,'authn.sqlite'),TOMORROW_AUTHN_ENABLED:'0',MANAGE_BYPASS:'1',GENERATE_BYPASS:'1',TOMORROW_CANDIDATE_PIPELINE_ENABLED:'0',P5_SESSION_SECRET:'audit-fixture-session-secret',TOMORROW_DEMO_SESSION:'1',TOMORROW_DEMO_ACTOR:'demo-operator'});
module.registerHooks({resolve(specifier,context,next){
 if(specifier==='next/server')return {url:pathToFileURL(path.join(ROOT,'node_modules/next/server.js')).href,shortCircuit:true};
 if(specifier.startsWith('@/')){const base=path.join(ROOT,specifier.slice(2));for(const p of [base+'.js',path.join(base,'index.js'),base])if(fs.existsSync(p))return {url:pathToFileURL(p).href,shortCircuit:true};}
 return next(specifier,context);
}});
const {store}=await import('../store/index.js');
const {ensureSqlite}=await import('../store/sqlite.js');
const {managementPartition}=await import('../store/managementPreferences.js');
const {purgeUser}=await import('./application/admin.js');
const {purgeAdditionalDomains}=await import('./application/ownerPurge.js');
const {provisionAccount}=await import('./authn/index.js');
const {withAuthDatabase,updateAccountRole}=await import('./authn/store.js');
const {generateArtifact,readArtifact,artifactRoot}=await import('./generate/service.js');
const {recordEvent}=await import('./events/record.js');
const {beginUsageDispatch}=await import('./billingLedger.js');
const {normalizeCollected,runCollectTypes}=await import('./collect/index.js');
const {computeFourHashes}=await import('./fourHashes.js');
const {ownerMemory}=await import('./application/memory.js');
const {acknowledgeCandidate}=await import('./application/insightCandidates.js');
const {graduateCandidate}=await import('./discovery/graduate.js');
const {issueSession}=await import('../p5/auth.js');
const settings=await import('../../app/api/tomorrow/settings/route.js');
const candidateRoute=await import('../../app/api/tomorrow/insight/candidates/route.js');
const write=(file,state)=>{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,JSON.stringify(state));};
const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
const cas=(actor,operationId,payload)=>{const s=store.managementPreferences.read(actor).snapshot;return store.managementPreferences.compareAndSet({actor,operationId,expectedVersion:s.version,expectedHash:s.contentHash,payload,nowMs:Date.now()});};
const grant=(actor,id)=>cas(actor,'grant-'+id,{type:'grant',capabilityId:id,state:'granted',expectedCapabilityVersion:0});
const artifact=owner=>generateArtifact({owner,source:'synthetic-audit',turnId:null,nowMs:Date.now(),labels:{kind:'task'},payload:{title:'Synthetic',summary:'fixture',blocks:[{type:'text',text:'fixture'}]}});
const request=(url,body)=>new Request('https://audit.test'+url,{method:'POST',headers:{'content-type':'application/json','x-p5-session':issueSession('demo-operator')},body:JSON.stringify(body)});
test.after(()=>{try{globalThis.__todaySqlite?.close();}catch{}try{fs.rmSync(dir,{recursive:true,force:true});}catch{}});

test('S1: purge erases profiles, CAS receipts, feedback queues, event children and artifacts; keeps other owner',async()=>{
 const env={...process.env,TOMORROW_AUTHN_ENABLED:'1'};
 const admin=await provisionAccount({username:'auditor',password:'synthetic-audit-password'},{env});assert.ok(admin.ok);
 withAuthDatabase(env,db=>updateAccountRole(db,admin.ownerId,'admin'));
 const a=await provisionAccount({username:'erase',password:'synthetic-audit-password'},{env});
 const b=await provisionAccount({username:'keep',password:'synthetic-audit-password'},{env});assert.ok(a.ok&&b.ok);
 for(const owner of [a.ownerId,b.ownerId]){
  assert.ok(grant(owner,'memory.edit').ok);
  assert.ok(beginUsageDispatch({actor:owner,requestId:'synthetic-purge',dimension:'chat_runs',units:1,env:{...env,TOMORROW_BILLING_ENABLED:'1',TOMORROW_BILLING_CHAT_RUNS_LIMIT:'10'}}).ok);
  const event=recordEvent({actor:owner,channel:'system',text:'synthetic owner event',occurredAt:'2026-12-04T00:00:00Z',recordedAt:'2026-12-04T00:01:00Z'});assert.ok(event.ok,JSON.stringify(event));
  ensureSqlite().prepare("INSERT INTO tomorrow_projections(event_id,target,target_id,created_at) VALUES (?,'memory',?,?)").run(event.eventId,'fixture-'+owner,new Date().toISOString());
 }
 const aa=await artifact(a.ownerId),bb=await artifact(b.ownerId);assert.ok(aa.ok&&bb.ok);
 write(process.env.TOMORROW_MEMORY_PATH,{version:1,facts:[],profiles:[{actor:a.ownerId,profileId:'a'},{actor:b.ownerId,profileId:'b'}]});
 for(const file of ['tomorrow-state.json','tomorrow-state.authn.json'])write(path.join(process.env.STORE_DATA_DIR,file),{version:1,feedbacks:[{actor:a.ownerId},{actor:b.ownerId}],pendingFeedbacks:[{feedback:{actor:a.ownerId}},{feedback:{actor:b.ownerId}}],management:{[a.ownerId]:{operations:{secret:{status:'queued'}}},[b.ownerId]:{operations:{keep:{status:'queued'}}}},qualityLogs:{[a.ownerId]:{value:1},[b.ownerId]:{value:2}}});
 for(const file of ['routines.json','calendar.json','proactive-queue.json','push-subscriptions.json','extract-pending.json','card-actions.json','usage.json'])write(path.join(process.env.STORE_DATA_DIR,file),{version:1,items:[{ownerId:a.ownerId},{ownerId:b.ownerId}]});
 for(const file of ['voice-notes.json','video-frames.json'])write(path.join(process.env.STORE_DATA_DIR,file),{version:1,actors:{[a.ownerId]:[{text:'private'}],[b.ownerId]:[{text:'keep'}]}});
 const result=purgeUser({actor:admin.ownerId,ownerId:a.ownerId},{env});assert.ok(result.ok,JSON.stringify(result));
 assert.deepEqual(read(process.env.TOMORROW_MEMORY_PATH).profiles.map(x=>x.actor),[b.ownerId]);
 for(const file of ['tomorrow-state.json','tomorrow-state.authn.json']){
 const s=read(path.join(process.env.STORE_DATA_DIR,file));assert.deepEqual(s.feedbacks,[{actor:b.ownerId}]);assert.deepEqual(s.pendingFeedbacks,[{feedback:{actor:b.ownerId}}]);assert.ok(!Object.hasOwn(s.management,a.ownerId));assert.ok(s.management[b.ownerId]);assert.ok(!Object.hasOwn(s.qualityLogs,a.ownerId));
 }
 for(const file of ['routines.json','calendar.json','proactive-queue.json','push-subscriptions.json','extract-pending.json','card-actions.json','usage.json'])assert.deepEqual(read(path.join(process.env.STORE_DATA_DIR,file)).items,[{ownerId:b.ownerId}],file);
 for(const file of ['voice-notes.json','video-frames.json'])assert.deepEqual(Object.keys(read(path.join(process.env.STORE_DATA_DIR,file)).actors),[b.ownerId]);
 const db=ensureSqlite();assert.equal(db.prepare('SELECT count(*) n FROM owner_preferences WHERE owner_id=?').get(managementPartition(a.ownerId)).n,0);assert.ok(db.prepare('SELECT count(*) n FROM owner_preferences WHERE owner_id=?').get(managementPartition(b.ownerId)).n>0);
 assert.equal(db.prepare('SELECT count(*) n FROM tomorrow_events WHERE actor=?').get(a.ownerId).n,0);
 assert.equal(db.prepare('SELECT count(*) n FROM tomorrow_projections p LEFT JOIN tomorrow_events e USING(event_id) WHERE e.event_id IS NULL').get().n,0);
 assert.ok(db.prepare('SELECT count(*) n FROM tomorrow_events WHERE actor=?').get(b.ownerId).n>0);
 const {DatabaseSync}=process.getBuiltinModule('node:sqlite');const billing=new DatabaseSync(path.join(env.STORE_DATA_DIR,'billing.sqlite'));for(const table of ['billing_periods','billing_dispatches']){assert.equal(billing.prepare('SELECT count(*) n FROM '+table+' WHERE actor=?').get(a.ownerId).n,0);assert.equal(billing.prepare('SELECT count(*) n FROM '+table+' WHERE actor=?').get(b.ownerId).n,1);}billing.close();
 assert.equal(readArtifact(a.ownerId,aa.artifact.hash).ok,false);assert.equal(readArtifact(b.ownerId,bb.artifact.hash).ok,true);
 assert.ok(purgeUser({actor:admin.ownerId,ownerId:a.ownerId},{env}).ok,'idempotent purge');
});

test('S1: corrupt added domain is explicit partial failure; never report purged',()=>{
 const isolated=path.join(dir,'corrupt');fs.mkdirSync(isolated,{recursive:true});fs.writeFileSync(path.join(isolated,'tomorrow-state.json'),'{broken');
 const result=purgeAdditionalDomains('fixture-owner',{STORE_DATA_DIR:isolated});assert.equal(result.find(x=>x.name==='feedback').failed,true);
});

test('S2: revoked/unknown capability denies application ack, graduation and all manual memory operations before side effects',async()=>{
 const actor='demo-operator',file=process.env.TOMORROW_MEMORY_PATH,before=fs.readFileSync(file,'utf8');
 assert.equal(acknowledgeCandidate({actor,candidateId:'fixture'}).status,403);
 ensureSqlite().prepare("INSERT INTO insight_candidates(candidate_id,actor,kind,category,text,basis_json,status,created_at) VALUES (?,?, 'repeat','understand','synthetic','[]','pending',?)").run('fixture',actor,new Date().toISOString());
 let called=0;assert.equal(graduateCandidate({actor,candidateId:'fixture',store:{decideCandidate(){called++;throw Error('must not run');}}}).status,403);assert.equal(called,0);
 const memory=ownerMemory(actor);
 for(const run of [()=>memory.save(null,{text:'x'}),()=>memory.correct('x',{version:1,text:'x'}),()=>memory.insertIntoMemory('x',{version:1,text:'x'}),()=>memory.renameMemory('x',{version:1,title:'x'}),()=>memory.remove('x',{version:1}),()=>memory.clear('x'),()=>memory.setMode('x',{mode:'taboo',version:1}),()=>memory.setMode('x',{mode:'correct',version:1,text:'x'}),()=>memory.refresh('x',{version:1,evidence:[]})])assert.equal(run().status,403);
 const response=await candidateRoute.POST(request('/api/tomorrow/insight/candidates',{candidateId:'fixture',decision:'ack'}));assert.equal(response.status,403);
 assert.equal(fs.readFileSync(file,'utf8'),before);assert.equal(ensureSqlite().prepare('SELECT status FROM insight_candidates WHERE candidate_id=?').get('fixture').status,'pending');
 assert.ok(grant(actor,'memory.edit').ok);const allowed=graduateCandidate({actor,candidateId:'fixture',store:{decideCandidate(){called++;return {ok:false,code:'fixture-stop'};}}});assert.equal(called,1);assert.equal(allowed.code,'fixture-stop');
 assert.ok(cas(actor,'revoke-memory',{type:'grant',capabilityId:'memory.edit',state:'revoked',expectedCapabilityVersion:1}).ok);assert.equal(acknowledgeCandidate({actor,candidateId:'fixture'}).status,403);assert.equal(graduateCandidate({actor,candidateId:'fixture',store:{decideCandidate(){called++;}}}).status,403);assert.equal(called,1);
});

test('S3: settings missing CAS metadata is non-200; atomic multi-setting CAS succeeds and stale CAS fails without changes',async()=>{
 const missing=await settings.POST(request('/api/tomorrow/settings',{theme:'dark'}));assert.ok(missing.status>=400);assert.ok((await missing.json()).code);
 assert.ok(grant('demo-operator','preferences.edit').ok);const s=store.managementPreferences.read('demo-operator').snapshot;
 const body={theme:'dark',fontSize:'large',voice:{asr:true},operationId:'settings-batch',expectedVersion:s.version,expectedHash:s.contentHash};
 const success=await settings.POST(request('/api/tomorrow/settings',body));assert.equal(success.status,200);const saved=await success.json();assert.equal(saved.theme,'dark');assert.equal(saved.fontSize,'large');assert.equal(saved.voice.asr,true);
 const conflict=await settings.POST(request('/api/tomorrow/settings',{...body,theme:'light',operationId:'stale'}));assert.equal(conflict.status,409);assert.equal((await conflict.json()).code,'version_conflict');assert.equal(store.managementPreferences.read('demo-operator').snapshot.version,saved.version);
 const replay=await settings.POST(request('/api/tomorrow/settings',body));assert.equal(replay.status,200);assert.equal((await replay.json()).version,saved.version);
});

test('S4: default artifact writer/reader use runtime data dir, not server source; repeated content is idempotent',async()=>{
 assert.equal(artifactRoot(),path.join(process.env.STORE_DATA_DIR,'artifacts'));assert.equal(artifactRoot({env:{STORE_DATA_DIR:process.env.STORE_DATA_DIR,GENERATE_ARTIFACTS_DIR:''}}),artifactRoot());
 const source=path.join(ROOT,'server/tomorrow/generate/artifacts'),before=fs.existsSync(source)?fs.readdirSync(source):null;
 const a=await artifact('path-owner'),b=await artifact('path-owner');assert.ok(a.ok&&b.ok);assert.equal(a.artifact.hash,b.artifact.hash);assert.ok(b.alreadyExists);assert.ok(readArtifact('path-owner',a.artifact.hash).ok);
 assert.deepEqual(fs.existsSync(source)?fs.readdirSync(source):null,before);
});

test('S1: every additional runtime JSON domain, JSON CAS partition, nested pending feedback and owner SQL table zero out',()=>{
 const runtime=path.join(dir,'inventory'),owner='erase-inventory',other='keep-inventory',env={STORE_DATA_DIR:runtime};
 const files=['tomorrow-state.json','tomorrow-state.authn.json','calendar.json','routines.json','proactive-queue.json','push-subscriptions.json','voice-notes.json','video-frames.json','automations.json','brake.json','capacity-log.json','delivery-states.json','engagement-quota.json','dynamics-state.json','extract-pending.json','x9.json','ask-log.json','scene-state.json','x9feed.json','suppression-rules.json','card-actions.json','usage.json','judge-wake.json','person-profile.json','nightly-runs.json'];
 for(const file of files)write(path.join(runtime,file),{version:1,items:[{actor:owner,value:'private'},{actor:other,value:'keep'}],actors:{[owner]:['private'],[other]:['keep']}});
 write(path.join(runtime,'app.db.json'),{owner_preferences:[{owner_id:managementPartition(owner),id:'state',management_state_json:'private'},{owner_id:managementPartition(other),id:'state',management_state_json:'keep'}],runs:[{actor:owner},{actor:other}]});
 const result=purgeAdditionalDomains(owner,env);assert.deepEqual(result.filter(r=>r.failed),[]);
 for(const file of files){const state=read(path.join(runtime,file));assert.deepEqual(state.items,[{actor:other,value:'keep'}],file);assert.deepEqual(state.actors,{[other]:['keep']},file);}
 const json=read(path.join(runtime,'app.db.json'));assert.deepEqual(json.owner_preferences,[{owner_id:managementPartition(other),id:'state',management_state_json:'keep'}]);assert.deepEqual(json.runs,[{actor:other}]);
});

test('S1/S4: legacy private artifacts remain readable until migrated; purge removes legacy owner only',async()=>{
 const owner='legacy-audit-owner',other='legacy-audit-keeper',a=await artifact(owner),b=await artifact(other);assert.ok(a.ok&&b.ok);
 const previous=process.cwd(),isolated=path.join(dir,'legacy-process');fs.mkdirSync(isolated,{recursive:true});
 try{
 process.chdir(isolated);
 const legacy=path.join(isolated,'server/tomorrow/generate/artifacts');fs.mkdirSync(legacy,{recursive:true});
 for(const actor of [owner,other])fs.renameSync(path.join(artifactRoot(),Buffer.from(actor).toString('base64url')),path.join(legacy,Buffer.from(actor).toString('base64url')));
 assert.ok(readArtifact(owner,a.artifact.hash).ok);assert.ok(readArtifact(other,b.artifact.hash).ok);
 const results=purgeAdditionalDomains(owner,{STORE_DATA_DIR:path.join(isolated,'data')});assert.deepEqual(results.filter(x=>x.failed),[]);assert.equal(readArtifact(owner,a.artifact.hash).ok,false);assert.ok(readArtifact(other,b.artifact.hash).ok);
 }finally{process.chdir(previous);}
});

test('S1: artifact owner junction is refused without traversing external data',t=>{
 const runtime=path.join(dir,'junction-runtime'),root=path.join(runtime,'artifacts'),external=path.join(dir,'external');fs.mkdirSync(root,{recursive:true});fs.mkdirSync(external,{recursive:true});fs.writeFileSync(path.join(external,'sentinel'),'keep');
 const target=path.join(root,Buffer.from('junction-owner').toString('base64url'));
 try{fs.symlinkSync(external,target,process.platform==='win32'?'junction':'dir');}catch(e){if(['EPERM','EACCES'].includes(e.code)){t.skip('host cannot create symlink');return;}throw e;}
 const result=purgeAdditionalDomains('junction-owner',{STORE_DATA_DIR:runtime});assert.equal(result.find(x=>x.name==='artifacts').failed,true);assert.equal(fs.readFileSync(path.join(external,'sentinel'),'utf8'),'keep');
});

test('CO-01: recordedAt controls audit only; occurrence time controls Sample day identity independently',()=>{
 const input={owner:'collect-owner',source:'fixture',type:'Sample',payload:{metric:'x',value:1},occurredAt:'2026-12-01T08:00:00Z',recordedAt:'2026-12-04T08:00:00Z'};
 const a=normalizeCollected(input),b=normalizeCollected({...input,recordedAt:'2026-12-05T08:00:00Z'}),c=normalizeCollected({...input,occurredAt:'2026-12-02T08:00:00Z'});
 assert.equal(a.hashes.auditHash,computeFourHashes({content:a.recordInput.text,version:1,actor:input.owner,at:input.recordedAt}).hashes.auditHash);
 assert.equal(a.contentHash,b.contentHash);assert.equal(a.identityKey,b.identityKey);assert.notEqual(a.hashes.auditHash,b.hashes.auditHash);assert.notEqual(a.identityKey,c.identityKey);
 assert.equal(normalizeCollected({...input,recordedAt:'invalid'}).hashes,null);
});

test('CO-02: enabled Event routes through actual journal with type; duplicate idempotent; Sample/Document do not write; disabled never reads input',()=>{
 const base={owner:'typed-owner',source:'fixture',payload:{text:'synthetic collection'},occurredAt:'2026-12-03T00:00:00Z',recordedAt:'2026-12-04T00:00:00Z'};
 const env={COLLECT_TYPES:'1'};const a=runCollectTypes({...base,type:'Event'},{env});assert.ok(a.ok,JSON.stringify(a));
 const b=runCollectTypes({...base,type:'Event',recordedAt:'2026-12-05T00:00:00Z'},{env});assert.equal(a.eventId,b.eventId);assert.deepEqual(a.envelope.hashes,b.envelope.hashes);
 const rows=ensureSqlite().prepare('SELECT * FROM tomorrow_events WHERE actor=?').all(base.owner);assert.equal(rows.length,1);assert.equal(JSON.parse(rows[0].tags_json).collection.type,'Event');assert.equal(rows[0].recorded_at,base.recordedAt.replace('Z','.000Z'));assert.deepEqual(JSON.parse(rows[0].hashes_json),a.envelope.hashes);
 for(const type of ['Sample','Document'])assert.equal(runCollectTypes({...base,type},{env}).envelope.type,type);
 assert.equal(ensureSqlite().prepare('SELECT count(*) n FROM tomorrow_events WHERE actor=?').get(base.owner).n,1);
 assert.equal(runCollectTypes({...base,type:'Event',occurredAt:'bad'},{env}).ok,false);
 assert.deepEqual(runCollectTypes(new Proxy({},{get(){throw Error('off input read');}}),{env:{}}),{enabled:false});
});

test('S1: cross-owner event reference never authorizes deleting the other owner row',()=>{
 const runtime=path.join(dir,'cross-ref');fs.mkdirSync(runtime,{recursive:true});
 const {DatabaseSync}=process.getBuiltinModule('node:sqlite');const db=new DatabaseSync(path.join(runtime,'app.sqlite'));
 db.exec("CREATE TABLE tomorrow_events(event_id TEXT PRIMARY KEY,actor TEXT); CREATE TABLE owned_reference(id TEXT,actor TEXT,event_id TEXT); INSERT INTO tomorrow_events VALUES('a-event','erase'); INSERT INTO owned_reference VALUES('a','erase','a-event'),('b','keep','a-event')");db.close();
 // Use the same SQLite authority invoked by purgeUser, not a test-only deletion helper.
 return import('./application/ownerPurge.js').then(({purgeSqlite})=>{const result=purgeSqlite(path.join(runtime,'app.sqlite'),'erase');assert.ok(!result.failed,JSON.stringify(result));const check=new DatabaseSync(path.join(runtime,'app.sqlite'));assert.deepEqual(check.prepare('SELECT id,actor FROM owned_reference').all().map(x=>({...x})),[{id:'b',actor:'keep'}]);assert.equal(check.prepare('SELECT count(*) n FROM tomorrow_events').get().n,0);check.close();});
});

test('S3: storage throws are explicit errors and disabled mode retains the legacy setting write',async()=>{
 const original=store.managementPreferences.compareAndSet;store.managementPreferences.compareAndSet=()=>{throw Error('synthetic disk failure');};
 try{const r=await settings.POST(request('/api/tomorrow/settings',{theme:'dark'}));assert.equal(r.status,503);assert.equal((await r.json()).code,'settings.storage_error');}finally{store.managementPreferences.compareAndSet=original;}
 process.env.MANAGE_BYPASS='0';try{const r=await settings.POST(request('/api/tomorrow/settings',{theme:'light'}));assert.equal(r.status,200);assert.equal((await r.json()).theme,'light');}finally{process.env.MANAGE_BYPASS='1';}
});

test('S2: explicit grant still permits real ack memory write and graduation correction',async()=>{
 const actor='granted-memory-owner',previous=process.env.TOMORROW_MEMORY_PATH;process.env.TOMORROW_MEMORY_PATH=path.join(dir,'granted-memory.json');
 try{
 assert.ok(grant(actor,'memory.edit').ok);
 ensureSqlite().prepare("INSERT INTO insight_candidates(candidate_id,actor,kind,category,text,basis_json,status,created_at) VALUES (?,?, 'repeat','understand','synthetic','[]','pending',?)").run('granted-candidate',actor,new Date().toISOString());
 const ack=acknowledgeCandidate({actor,candidateId:'granted-candidate'});assert.ok(ack.ok&&ack.memoryWritten,JSON.stringify(ack));
 const graduated=graduateCandidate({actor,candidateId:'granted-candidate'});assert.ok(graduated.ok&&graduated.memoryCorrected,JSON.stringify(graduated));
 assert.equal(read(process.env.TOMORROW_MEMORY_PATH).facts[0].certainty,'confirmed');
 }finally{process.env.TOMORROW_MEMORY_PATH=previous;}
});
