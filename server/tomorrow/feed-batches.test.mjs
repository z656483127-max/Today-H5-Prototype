// TEST SCOPE: unit-level re-host with injected ports; not evidence of CSRF/session/rate-limit enforcement. See audit-entry-security.test.mjs.
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
process.env.STORE_DATA_DIR=fs.mkdtempSync(path.join(os.tmpdir(),'feed-batches-'));process.env.TOMORROW_AUTHN_ENABLED='0';process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED='0';
const {readFeedBatches}=await import('./application/feedBatches.js');
const nowMs=Date.parse('2026-12-04T10:00:00Z'),env={FEED_BATCHES:'1',FEED_BATCHES_CURSOR_SECRET:'fixture-secret-at-least-thirty-two-characters'};
let rows=[],tasks=new Map();
const seed=(counts)=>{rows=[];tasks=new Map();for(const [day,count]of counts)for(let i=0;i<count;i++){const id='plan-secret-'+day+'-'+i;rows.push({id,decision:'give_now',card:{version:1,taskId:id,elements:{}},suppressed:false});tasks.set(id,{id,version:1,createdAt:day+'T01:00:00Z'});}};
const opts=extra=>({env,nowMs,feed:async(actor,header,options)=>{assert.equal(options.history,true);return {status:200,body:{items:actor==='a'?rows:[]}};},ownerStore:()=>({tasks:{get:id=>tasks.get(id)}}),...extra});
test('cross-day grouping, labels and opaque owner-bound pagination have no repeated batch or task',async()=>{
 seed([['2026-12-04',8],['2026-12-03',6],['2026-12-02',2],['2026-11-30',1]]);let cursor;const ids=[],batches=[];
 do{const r=await readFeedBatches('a',null,opts({cursor,limit:3}));assert.equal(r.status,200);for(const b of r.body.batches){assert.ok(b.count<=3);assert.equal(b.count,b.items.length);if(b.dayKey==='2026-12-04')assert.equal(b.label,'今天');if(b.dayKey==='2026-12-03')assert.equal(b.label,'昨天');for(const item of b.items){assert.equal(item.taskVersion,1);ids.push(item.id);}batches.push(b.batchId);}cursor=r.body.nextCursor;if(cursor){assert.ok(!cursor.includes('plan-secret'));assert.equal((await readFeedBatches('b',null,opts({cursor,limit:3}))).status,400);}}
 while(cursor);assert.equal(ids.length,17);assert.equal(new Set(ids).size,17);assert.equal(new Set(batches).size,batches.length);
});
test('empty, single, sparse and invalid-date groups do not invent cards or dates',async()=>{
 seed([]);let r=await readFeedBatches('a',null,opts());assert.deepEqual(r.body.batches,[]);assert.equal(r.body.hasMore,false);assert.equal(r.body.nextCursor,null);
 seed([['2026-12-04',1]]);r=await readFeedBatches('a',null,opts());assert.equal(r.body.batches[0].count,1);assert.equal(r.body.hasMore,false);
 tasks.get(rows[0].id).createdAt='bad';r=await readFeedBatches('a',null,opts());assert.equal(r.body.batches[0].dayKey,'unknown');assert.equal(r.body.batches[0].label,'日期待确认');
});
test('invalid/tampered/expired/config-mismatched cursors and changed snapshots fail explicitly',async()=>{
 seed([['2026-12-04',12]]);const r=await readFeedBatches('a',null,opts({limit:3})),cursor=r.body.nextCursor;
 assert.equal((await readFeedBatches('a',null,opts({cursor:cursor.slice(0,-3)+'xxx'}))).status,400);
 assert.equal((await readFeedBatches('a',null,opts({cursor,limit:4}))).status,400);
 assert.equal((await readFeedBatches('a','capacity=ok',opts({cursor}))).status,400);
 assert.equal((await readFeedBatches('a',null,opts({cursor,nowMs:nowMs+16*60000}))).status,410);
 rows[0].decision='give_brief';assert.equal((await readFeedBatches('a',null,opts({cursor}))).status,409);
 rows[0].taskVersion=1;rows[0].createdAt=tasks.get(rows[0].id).createdAt;tasks.get(rows[0].id).version=2;assert.equal((await readFeedBatches('a',null,opts())).status,409,'do not pair an old Feed card with a newer task version');
 for(const limit of [0,11,'abc','3.5'])assert.equal((await readFeedBatches('a',null,opts({limit}))).status,400);
});
test('suppression gates remain authoritative and off path does not touch dependencies',async()=>{
 seed([['2026-12-04',2]]);rows[0].suppressed=true;rows[1].decision='skip';
 // 今日浏览视图：非禁提的卡（含 drop/skip）进今日批次；禁提仍被排除。
 const live=await readFeedBatches('a',null,opts());assert.equal(live.body.batches.length,1);
 assert.deepEqual(live.body.batches[0].items.map(item=>item.id),[rows[1].id]);
 assert.equal(live.body.batches[0].items[0].suppressed,false);
 assert.equal((await readFeedBatches(null,null,{env:{},feed(){throw Error('called');},ownerStore(){throw Error('called');}})).status,404);
});
test('actual GET handler returns off404 before auth and forwards owner/query with no-store',async()=>{
 let calls=0,authorized=true;globalThis.__batches={ownerSession:()=>{calls++;return authorized?{ok:true,actor:'a',headers:{}}:{ok:false,response:new Response(null,{status:401})};},readFeedBatches:async(actor,header,options)=>{assert.equal(actor,'a');assert.equal(options.limit,'3');return {status:200,body:{object:'feed-batches',batches:[]}};}};
 const code=fs.readFileSync(new URL('../../app/api/tomorrow/feed/batches/route.js',import.meta.url),'utf8').replace(/^import .*;$/mg,'');const api=await import('data:text/javascript;base64,'+Buffer.from('const {ownerSession,readFeedBatches}=globalThis.__batches;'+code).toString('base64'));const old=process.env.FEED_BATCHES;
 try{delete process.env.FEED_BATCHES;assert.equal((await api.GET(new Request('https://fixture/api/tomorrow/feed/batches?limit=3'))).status,404);assert.equal(calls,0);process.env.FEED_BATCHES='1';authorized=false;assert.equal((await api.GET(new Request('https://fixture/api/tomorrow/feed/batches?limit=3'))).status,401);authorized=true;const r=await api.GET(new Request('https://fixture/api/tomorrow/feed/batches?limit=3'));assert.equal(r.status,200);assert.equal(r.headers.get('cache-control'),'private, no-store');}finally{if(old===undefined)delete process.env.FEED_BATCHES;else process.env.FEED_BATCHES=old;delete globalThis.__batches;}
});

test('history opt-in removes the original 50-task cap without changing the old default',async()=>{
 const {store}=await import('../store/index.js');const {readFeedInputs}=await import('./readModels/feed.js');
 for(let i=0;i<55;i++)store.tasks.create({id:'batch-history-'+i,name:'fixture',taskType:'plan',createdAt:'2026-12-04T00:00:00Z'});
 const original=readFeedInputs('a',null),history=readFeedInputs('a',null,{history:true});assert.equal(original.ok,true,JSON.stringify(original.body));assert.equal(history.ok,true,JSON.stringify(history.body));assert.ok(original.all.length<=50);assert.equal(history.all.filter(t=>t.id.startsWith('batch-history-')).length,55);
 const {readTodayFeed}=await import('./application/feed.js');const before=await readTodayFeed('a',null,{});await readFeedBatches('a',null,{env:{}});const after=await readTodayFeed('a',null,{});assert.deepEqual(after,before,'off batches must not change old feed');
});
test('Beijing day boundary uses source creation time rather than UTC day',async()=>{
 seed([['2026-12-03',1]]);tasks.get(rows[0].id).createdAt='2026-12-03T17:30:00Z';const r=await readFeedBatches('a',null,opts({nowMs:Date.parse('2026-12-03T18:00:00Z')}));assert.equal(r.body.batches[0].dayKey,'2026-12-04');assert.equal(r.body.batches[0].label,'今天');
});

test('v2 opt-in returns renderer-ready cards by reusing the actual Feed producer and generator',async()=>{
 const {presentTask}=await import('./presentation/feed.js');const {validateCardV2}=await import('./generate/schemaV2.js');
 seed([['2026-12-04',1]]);const id=rows[0].id;rows=[presentTask({id,title:'任务',decision:'give_now',feedbackItems:[],brief:{conclusion:'有依据的结果',evidence:['原文'],uncertainties:[],taskId:id,sourceText:'原文'}})];
 const legacy=await readFeedBatches('a',null,opts());assert.equal(legacy.body.batches[0].items[0].card.version,1);
 const upgraded=await readFeedBatches('a',null,opts({env:{...env,CARD_SCHEMA_V2:'1'}}));assert.equal(upgraded.status,200,JSON.stringify(upgraded.body));assert.equal(validateCardV2(upgraded.body.batches[0].items[0].card).ok,true);assert.equal(upgraded.body.batches[0].items[0].taskVersion,1);
});
