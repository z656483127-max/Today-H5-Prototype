import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';
import {generateCardJson} from './generate/service.js';
import {presentTask} from './presentation/feed.js';
import {validateCardV2} from './generate/schemaV2.js';
test('actual POST handles off/auth/owner feed and returns direct renderer-shaped v2 JSON',async()=>{
 let actor='a',reads=0;const item=presentTask({id:'task-a',title:'Task',decision:'give_now',feedbackItems:[],brief:{conclusion:'Result',evidence:['用户原文'],uncertainties:[],sourceText:'任务原文',taskId:'task-a',url:'https://example.org/source'}});
 globalThis.__cardApi={ownerWriteSession:()=>actor?{ok:true,actor,headers:{}}:{ok:false,response:new Response(null,{status:401})},parseJsonObject:async r=>({ok:true,body:await r.json()}),readTodayFeed:async owner=>{reads++;return {status:200,body:{items:owner==='a'?[item]:[]}};},generateCardJson};
 const code=fs.readFileSync(new URL('../../app/api/generate/v1/card/route.js',import.meta.url),'utf8').replace(/^import .*;$/mg,'');const api=await import('data:text/javascript;base64,'+Buffer.from('const {ownerWriteSession,parseJsonObject,readTodayFeed,generateCardJson}=globalThis.__cardApi;'+code).toString('base64'));
 const old=process.env.CARD_SCHEMA_V2;const send=body=>api.POST(new Request('https://fixture/api/generate/v1/card',{method:'POST',body:JSON.stringify(body)}));
 try{delete process.env.CARD_SCHEMA_V2;assert.equal((await send({taskId:'task-a'})).status,404);assert.equal(reads,0);process.env.CARD_SCHEMA_V2='1';actor=null;assert.equal((await send({taskId:'task-a'})).status,401);actor='b';assert.equal((await send({taskId:'task-a'})).status,404);actor='a';const r=await send({taskId:'task-a'});const card=await r.json();assert.equal(r.status,200,JSON.stringify(card));assert.equal(validateCardV2(card).ok,true);assert.equal(card.schemaVersion,2);assert.equal(card.actions[0].payload.text,'Task');assert.equal(card.actions[1].payload.url,'https://example.org/source');assert.equal(card.evidence.sources[0].type,'user_input');assert.equal(r.headers.get('cache-control'),'private, no-store');assert.equal((await send({taskId:'task-a',owner:'b'})).status,400);
 }finally{if(old===undefined)delete process.env.CARD_SCHEMA_V2;else process.env.CARD_SCHEMA_V2=old;delete globalThis.__cardApi;}
});

test('actual presentTask source object survives both in-process and HTTP JSON shapes without losing evidence',()=>{
 for(const decision of ['give_now','give_brief']){
 const item=presentTask({id:'plan-real-shape',title:'与王总确认安排',decision,feedbackItems:[],brief:{conclusion:'确认安排',evidence:['原文依据'],uncertainties:[],sourceText:'与王总确认安排',taskId:'plan-real-shape'}});
 for(const payload of [item.card,JSON.parse(JSON.stringify(item.card))]){
 const r=generateCardJson(payload,{env:{CARD_SCHEMA_V2:'1'},dialect:'feed/v1',kind:'task',actionPayloads:{reply:{text:item.title}}});assert.equal(r.ok,true,JSON.stringify(r));assert.equal(r.card.evidence.sources[0].taskId,'plan-real-shape');assert.deepEqual(r.card.evidence.basis,['原文依据']);
 }
 }
});

test('wire normalization still rejects nonfinite values, undefined array entries and cyclic data',()=>{
 const base=presentTask({id:'task-invalid-wire',title:'任务',decision:'give_now',feedbackItems:[],brief:{conclusion:'安排',evidence:[],uncertainties:[],sourceText:'原文'}}).card;
 for(const source of [{bad:NaN},{bad:[undefined]}]){const card=structuredClone(base);card.elements.sources=source;assert.equal(generateCardJson(card,{env:{CARD_SCHEMA_V2:'1'},dialect:'feed/v1',kind:'task',actionPayloads:{reply:{text:'任务'}}}).ok,false);}
 const cyclic=structuredClone(base);cyclic.elements.sources=cyclic;assert.equal(generateCardJson(cyclic,{env:{CARD_SCHEMA_V2:'1'},dialect:'feed/v1',kind:'task'}).ok,false);
});
