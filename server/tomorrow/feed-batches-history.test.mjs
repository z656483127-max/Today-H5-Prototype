// TEST SCOPE: unit-level re-host with injected ports; not evidence of CSRF/session/rate-limit enforcement. See audit-entry-security.test.mjs.
// 第4轮最小闭环验收：① batchId 按 dayKey 派生（内容变化不改已发布批次身份）；
// ② GET /feed/batches?dayKey=YYYY-MM-DD 可读指定历史日（含日内容器翻页、空日不编造、非法日期 400）；
// ③ 历史日里被撤回/禁提的卡保留并复用现有 suppressed 标记；同时 off 路径（默认当前分组）行为不变。
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
process.env.STORE_DATA_DIR=fs.mkdtempSync(path.join(os.tmpdir(),'feed-batches-history-'));process.env.TOMORROW_AUTHN_ENABLED='0';process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED='0';
const {readFeedBatches,readFeedBatch}=await import('./application/feedBatches.js');
const nowMs=Date.parse('2026-12-04T10:00:00Z'),env={FEED_BATCHES:'1',FEED_BATCHES_CURSOR_SECRET:'fixture-secret-at-least-thirty-two-characters'};
let rows=[],tasks=new Map();
const seed=(counts)=>{rows=[];tasks=new Map();for(const [day,count]of counts)for(let i=0;i<count;i++){const id='plan-secret-'+day+'-'+i;rows.push({id,decision:'give_now',card:{version:1,taskId:id,elements:{}},suppressed:false});tasks.set(id,{id,version:1,createdAt:day+'T01:00:00Z'});}};
const opts=extra=>({env,nowMs,feed:async(actor,header,options)=>{assert.equal(options.history,true);return {status:200,body:{items:actor==='a'?rows:[]}};},ownerStore:()=>({tasks:{get:id=>tasks.get(id)}}),...extra});

test('batchId is derived from dayKey, so content changes never change a published batch identity',async()=>{
 seed([['2026-12-04',4]]);
 const first=await readFeedBatches('a',null,opts({limit:2}));assert.equal(first.status,200);
 assert.equal(first.body.batches[0].batchId,'day-2026-12-04','first page of a day is exactly day-YYYY-MM-DD');
 assert.equal(first.body.batches[0].dayKey,'2026-12-04');
 const page2=await readFeedBatches('a',null,opts({cursor:first.body.nextCursor,limit:2}));
 assert.equal(page2.body.batches[0].batchId,'day-2026-12-04-2','same-day pagination keeps a stable day-derived identity');
 // 内容变化：同日新增一张卡 + 修改既有卡——batchId 必须不变（身份与内容解耦）
 rows.unshift({id:'plan-secret-2026-12-04-new',decision:'give_now',card:{version:1,elements:{}},suppressed:false});
 tasks.set('plan-secret-2026-12-04-new',{id:'plan-secret-2026-12-04-new',version:1,createdAt:'2026-12-04T00:30:00Z'});
 rows[2].card={version:1,elements:{title:'changed-live'}};
 const again=await readFeedBatches('a',null,opts({limit:2}));
 assert.equal(again.status,200);
 assert.equal(again.body.batches[0].batchId,'day-2026-12-04','content changes must not change the published batch identity');
 const again2=await readFeedBatches('a',null,opts({cursor:again.body.nextCursor,limit:2}));
 assert.equal(again2.body.batches[0].batchId,'day-2026-12-04-2');
 assert.equal(again2.body.batches[0].items.length,2);
 seed([['2026-12-04',1],['2026-12-03',1]]);
 const twoDays=await readFeedBatches('a',null,opts());
 assert.deepEqual(twoDays.body.batches.map(b=>b.batchId),['day-2026-12-04','day-2026-12-03']);
});

test('dayKey query reads one specified historical day only, with day-scoped pagination and honest empty/invalid results',async()=>{
 seed([['2026-12-03',2],['2026-12-04',1]]);
 const hist=await readFeedBatches('a',null,opts({dayKey:'2026-12-03'}));assert.equal(hist.status,200);
 assert.equal(hist.body.batches.length,1,'only the requested day is served');
 const batch=hist.body.batches[0];
 assert.equal(batch.batchId,'day-2026-12-03');assert.equal(batch.dayKey,'2026-12-03');assert.equal(batch.label,'昨天');
 assert.deepEqual(batch.items.map(item=>item.id),['plan-secret-2026-12-03-0','plan-secret-2026-12-03-1']);
 assert.equal(hist.body.hasMore,false);assert.equal(hist.body.nextCursor,null);
 assert.equal((await readFeedBatches('a',null,opts({dayKey:'2026-12-04'}))).body.batches[0].label,'今天');
 const p1=await readFeedBatches('a',null,opts({dayKey:'2026-12-03',limit:1}));
 assert.equal(p1.body.batches[0].batchId,'day-2026-12-03');assert.equal(p1.body.hasMore,true);
 const p2=await readFeedBatches('a',null,opts({dayKey:'2026-12-03',limit:1,cursor:p1.body.nextCursor}));
 assert.equal(p2.body.batches[0].batchId,'day-2026-12-03-1');assert.equal(p2.body.hasMore,false);
 assert.deepEqual(p2.body.batches[0].items.map(item=>item.id),['plan-secret-2026-12-03-1']);
 const empty=await readFeedBatches('a',null,opts({dayKey:'2026-11-30'}));
 assert.equal(empty.status,200);assert.deepEqual(empty.body.batches,[]);assert.equal(empty.body.hasMore,false);assert.equal(empty.body.nextCursor,null);
 for(const bad of ['2026-13-40','2026-12-4','2026-12-04x','unknown',''])assert.equal((await readFeedBatches('a',null,opts({dayKey:bad}))).status,400,'malformed dayKey fails explicitly');
 assert.equal((await readFeedBatches('a',null,opts({dayKey:'2026-12-04',cursor:p1.body.nextCursor}))).status,400,'a cursor issued for one historical day cannot page another day');
});

test('historical day keeps withdrawn/banned cards visible with the existing suppressed mark; live grouping uses the today browsing view',async()=>{
 seed([['2026-12-04',4]]);
 rows[1].suppressed=true;rows[1].suppression={ruleId:'sup-1',scope:'task',reason:'不想看',expiresAt:'2099-01-01T00:00:00Z',revocable:{kind:'suppression',id:'sup-1',method:'DELETE',path:'/api/tomorrow/suppression/sup-1'}};
 rows[2].decision='skip';
 rows[3].decision='later';
 const hist=await readFeedBatches('a',null,opts({dayKey:'2026-12-04'}));assert.equal(hist.status,200);
 const batch=hist.body.batches[0],byId=new Map(batch.items.map(item=>[item.id,item]));
 assert.equal(batch.count,3,'withdrawn/banned cards stay in history; a merely deferred card is not invented as withdrawn');
 assert.equal(byId.get(rows[1].id).suppressed,true,'banned card keeps the existing suppressed field');
 assert.equal(byId.get(rows[1].id).suppression.ruleId,'sup-1','suppression details are passed through, not rewritten');
 assert.equal(byId.get(rows[1].id).card.version,1);
 assert.equal(byId.get(rows[2].id).suppressed,true,'a withdrawn (no longer given) card is marked via the existing suppressed field');
 assert.equal(byId.get(rows[0].id).suppressed,false);
 assert.ok(!byId.has(rows[3].id));
 assert.equal(hist.body.batches[0].items.filter(item=>item.suppressed).length,2);
 // 当前分组=用户主动看今日页（今日浏览视图）：今天相关的卡（撤回收起与延后也）如实进今天批次、判定保留；禁提仍被排除。
 const live=await readFeedBatches('a',null,opts());
 assert.equal(live.body.batches.length,1);
 assert.deepEqual(live.body.batches[0].items.map(item=>item.id),[rows[0].id,rows[2].id,rows[3].id]);
 assert.deepEqual(live.body.batches[0].items.map(item=>item.decision),['give_now','skip','later'],'defer/drop decisions stay truthful in the browsing view');
 assert.equal(live.body.batches[0].items.filter(item=>item.suppressed).length,0,'banned card stays out of the live today grouping');
});

test('permanent-link compatibility read resolves day-derived ids and rejects malformed/unknown ones',async()=>{
 seed([['2026-12-04',2]]);
 const list=await readFeedBatches('a',null,opts({limit:2}));const batchId=list.body.batches[0].batchId;
 const detail=await readFeedBatch('a',batchId,opts());
 assert.equal(detail.status,200);assert.equal(detail.body.object,'feed-batch');
 assert.equal(detail.body.batch.batchId,batchId);
 assert.deepEqual(detail.body.batch.items.map(item=>item.id),list.body.batches[0].items.map(item=>item.id));
 assert.equal((await readFeedBatch('a','batch-abc123',opts())).status,400);
 assert.equal((await readFeedBatch('a','day-2026-11-01',opts())).status,404);
 assert.equal((await readFeedBatch(null,batchId,{env:{},feed(){throw Error('called');}})).status,404,'disabled before any port call');
});

test('actual GET handler forwards dayKey (and keeps off404-before-auth plus no-store)',async()=>{
 let calls=0,authorized=true,seen=null;
 globalThis.__batchesHistory={ownerSession:()=>{calls++;return authorized?{ok:true,actor:'a',headers:{}}:{ok:false,response:new Response(null,{status:401})};},readFeedBatches:async(actor,header,options)=>{seen={actor,header,options};return {status:200,body:{object:'feed-batches',batches:[],nextCursor:null,hasMore:false}};}};
 const code=fs.readFileSync(new URL('../../app/api/tomorrow/feed/batches/route.js',import.meta.url),'utf8').replace(/^import .*;$/mg,'');
 const api=await import('data:text/javascript;base64,'+Buffer.from('const {ownerSession,readFeedBatches}=globalThis.__batchesHistory;'+code).toString('base64'));
 const old=process.env.FEED_BATCHES;
 try{
  delete process.env.FEED_BATCHES;
  assert.equal((await api.GET(new Request('https://fixture/api/tomorrow/feed/batches?dayKey=2026-12-03'))).status,404);
  assert.equal(calls,0);
  process.env.FEED_BATCHES='1';authorized=false;
  assert.equal((await api.GET(new Request('https://fixture/api/tomorrow/feed/batches?dayKey=2026-12-03'))).status,401);
  authorized=true;
  const r=await api.GET(new Request('https://fixture/api/tomorrow/feed/batches?dayKey=2026-12-03&limit=2&timeZone=Asia/Shanghai'));
  assert.equal(r.status,200);assert.equal(seen.options.dayKey,'2026-12-03');assert.equal(seen.options.limit,'2');assert.equal(seen.options.timeZone,'Asia/Shanghai');
  assert.equal(r.headers.get('cache-control'),'private, no-store');
 }finally{if(old===undefined)delete process.env.FEED_BATCHES;else process.env.FEED_BATCHES=old;delete globalThis.__batchesHistory;}
});
