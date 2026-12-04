import {spawnSync} from 'node:child_process';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeCollected, normalizeEntities, runCollectTypes} from './index.js';
import {computeFourHashes} from '../fourHashes.js';
import {eventIdOf} from '../events/identity.js';
const input=(type='Event')=>({type,owner:'u1',source:'chat',occurredAt:'2026-12-04T09:00:00Z',recordedAt:'2026-12-04T09:01:00Z',payload:{text:'same'}});
test('three envelopes and counterexample 1: health numeric sample stays Sample',()=>{
 for(const type of ['Event','Sample','Document']){const e=normalizeCollected(input(type));assert.equal(e.type,type);assert.equal(e.owner,'u1');assert.equal(e.id,eventIdOf(e.owner,e.identityKey));assert.equal(e.contentHash,e.hashes.contentHash);}
 const e=normalizeCollected({...input(),type:undefined,metric:'heart_rate',value:70});assert.equal(e.type,'Sample');
 assert.equal(normalizeCollected({text:'hi'}).type,'unknown');
});
test('counterexamples 2/3/4: aliases need owner/source and explicit evidence, ambiguous preserves raw',()=>{
 const aliases=[{owner:'u1',source:'chat',alias:'我',entityId:'self',basis:'user_explicit'}, {owner:'u1',source:'file',alias:'我',entityId:'author',basis:'memory_fixed'}];
 const refs=source=>normalizeEntities(['我','王总'],{owner:'u1',source,aliases});
 assert.equal(refs('chat')[0].entityId,'self');assert.equal(refs('file')[0].entityId,'author');
 assert.equal(refs('chat')[1].status,'unknown');assert.equal(refs('chat')[1].raw,'王总');
 assert.equal(normalizeEntities(['我'],{owner:'u2',source:'chat',aliases})[0].status,'unknown');
 assert.equal(normalizeEntities(['我'],{owner:'u1',source:'chat',aliases:[{...aliases[0],basis:'guessed'}]})[0].status,'unknown');
 assert.equal(normalizeEntities(['我'],{owner:'u1',source:'chat',aliases:[...aliases,{...aliases[0],entityId:'other'}]})[0].status,'unknown');
});
test('role aliases merge only when dictionary explicitly shares entity id',()=>{
 const aliases=['我妈','妈妈'].map(alias=>({owner:'u1',source:'chat',alias,entityId:'mother',basis:'user_explicit'}));
 assert.deepEqual(normalizeEntities(['我妈','妈妈'],{owner:'u1',source:'chat',aliases}).map(x=>x.entityId),['mother','mother']);
});
test('counterexample 5: invalid time null, no wall clock fallback',()=>{
 const e=normalizeCollected({...input(),occurredAt:'nonsense'});assert.equal(e.occurredAt,null);assert.ok(e.unknown.includes('occurredAt'));assert.deepEqual(e.payload,input().payload);
});
test('counterexample 6: identity uses existing derivation, type/source/owner separate',()=>{
 const a=normalizeCollected(input('Sample')),b=normalizeCollected(input('Document'));
 assert.notEqual(a.identityKey,b.identityKey);assert.notEqual(a.contentHash,b.contentHash);
 assert.deepEqual(a,normalizeCollected(input('Sample')));
 assert.notEqual(a.id,normalizeCollected({...input('Sample'),owner:'u2'}).id);
 assert.notEqual(a.id,normalizeCollected({...input('Sample'),source:'file'}).id);
});
test('four hashes reuse exact existing implementation with typed content',()=>{
 const e=normalizeCollected(input('Sample'));assert.deepEqual(e.hashes,computeFourHashes({content:e.recordInput.text,parentContent:null,version:1,actor:'u1',at:input().occurredAt}).hashes); // 契约：内容哈希用发生时间 occurredAt（不是记录时刻 recordedAt）
});
test('existing Event projection preserves journal identity and hashes',()=>{
 const record={event_id:'evt-existing',actor:'u1',channel:'chat',identity_key:'old-key',occurred_at:input().occurredAt,text:'old',hashes_json:JSON.stringify(computeFourHashes({content:'old',version:1,actor:'u1',at:input().recordedAt}).hashes)};
 const e=normalizeCollected({record});assert.equal(e.type,'Event');assert.equal(e.id,record.event_id);assert.equal(e.identityKey,'old-key');assert.equal(e.payload.text,'old');assert.equal(e.recordInput,null);
});
test('off switch never inspects input, missing hash metadata is explicit unknown',()=>{
 assert.deepEqual(runCollectTypes(new Proxy({},{get(){throw Error('read');}}),{env:{}}),{enabled:false});
 const e=normalizeCollected({type:'Document',owner:'u1',source:'file',payload:{text:'hi'}});assert.equal(e.contentHash,null);assert.ok(e.unknown.includes('hashes'));
 assert.equal(runCollectTypes(input(),{env:{COLLECT_TYPES:'1'}}).enabled,true);
});

test('ambiguous type, invalid explicit type and inherited type do not guess',()=>{
 assert.equal(normalizeCollected({metric:'heart_rate',value:70,filename:'a.pdf'}).type,'unknown');
 assert.equal(normalizeCollected({type:'garbage',metric:'heart_rate',value:70}).type,'unknown');
 assert.equal(normalizeCollected(Object.create({type:'Event',owner:'u1'})).type,'unknown');
 assert.equal(normalizeEntities(['我'],{aliases:[{owner:undefined,source:undefined,alias:'我',entityId:'guess',basis:'user_explicit'}]})[0].status,'unknown');
});
test('unknown dates do not create a record handoff that would silently fill time',()=>{
 assert.equal(normalizeCollected({...input(),occurredAt:'bad'}).recordInput,null);
 assert.ok(normalizeCollected({...input(),recordedAt:'bad'}).contentHash); // recordedAt 是元数据：坏不影响内容哈希
 assert.equal(normalizeCollected({...input(),occurredAt:1e30}).occurredAt,null);
});
test('owner mismatch on existing journal projection is explicit rejection',()=>{
 assert.deepEqual(normalizeCollected({owner:'u2',record:{event_id:'evt-x',actor:'u1'}}),{ok:false,code:'collect.owner_mismatch'});
});

test('existing recordEvent/eventJournal deduplicates same type but not different types',()=>{
 const dir=mkdtempSync(path.join(tmpdir(),'collect-journal-'));
 try {
 const code=`
  import assert from 'node:assert/strict';
  import {normalizeCollected} from './server/tomorrow/collect/index.js';
  const {recordEvent}=await import('./server/tomorrow/events/record.js');
  const {ensureSqlite}=await import('./server/store/sqlite.js');
  const base={owner:'collect-fixture',source:'fixture',occurredAt:'2026-12-04T09:00:00Z',recordedAt:'2026-12-04T09:01:00Z',payload:{text:'same'}};
  for(const type of ['Event','Sample','Document']){
   const e=normalizeCollected({...base,type});
   for(let i=0;i<2;i++){const r=recordEvent(e.recordInput);assert.equal(r.ok,true,JSON.stringify(r));assert.equal(r.eventId,e.id);assert.deepEqual(r.hashes,e.hashes);}
  }
  const rows=ensureSqlite().prepare('SELECT event_id FROM tomorrow_events WHERE actor=?').all('collect-fixture');assert.equal(rows.length,3);
 `;
 const result=spawnSync(process.execPath,['--input-type=module','-e',code],{cwd:new URL('../../../',import.meta.url),encoding:'utf8',env:{...process.env,STORE_DATA_DIR:dir,LEGACY_STORE_DIR:dir,TOMORROW_STATE_PATH:path.join(dir,'state.json'),TOMORROW_MEMORY_PATH:path.join(dir,'memory.json'),TOMORROW_AUTHN_ENABLED:'0',TOMORROW_CANDIDATE_PIPELINE_ENABLED:'0'}});
 assert.equal(result.status,0,result.stdout+result.stderr);
 }finally{rmSync(dir,{recursive:true,force:true});}
});

test('non-JSON payloads cannot collapse into a different content identity',()=>{
 for(const payload of [{value:NaN},{value:undefined},{value:Infinity},{date:new Date()},[undefined]])assert.equal(normalizeCollected({...input(),payload}).contentHash,null);
 const payload={};payload.self=payload;assert.equal(normalizeCollected({...input(),payload}).contentHash,null);
});
test('record adapter does not claim versioned write support absent in recordEvent',()=>{
 const e=normalizeCollected({...input('Document'),version:2,parentContent:'old'});assert.ok(e.hashes);assert.equal(e.recordInput,null);
});
