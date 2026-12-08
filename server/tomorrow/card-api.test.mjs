// TEST SCOPE: unit-level re-host with injected ports; not evidence of CSRF/session/rate-limit enforcement. See audit-entry-security.test.mjs.
import vm from 'node:vm';
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';
import {generateCardJson} from './generate/service.js';
import {presentTask} from './presentation/feed.js';
import {validateCardV2} from './generate/schemaV2.js';
test('actual POST handles off/auth/owner feed and returns direct renderer-shaped v2 JSON',async()=>{
 let actor='a',reads=0;const item=presentTask({id:'task-a',title:'Task',decision:'give_now',feedbackItems:[],brief:{conclusion:'Result',evidence:['用户原文'],uncertainties:[],sourceText:'任务原文',taskId:'task-a',url:'https://example.org/source'}});
 globalThis.__cardApi={storeForOwner:owner=>({tasks:{get:id=>owner==='a'&&id==='task-a'?{id,version:7}:null}}),ownerWriteSession:()=>actor?{ok:true,actor,headers:{}}:{ok:false,response:new Response(null,{status:401})},parseJsonObject:async r=>({ok:true,body:await r.json()}),readTodayFeed:async owner=>{reads++;return {status:200,body:{items:owner==='a'?[item]:[]}};},generateCardJson};
 const code=fs.readFileSync(new URL('../../app/api/generate/v1/card/route.js',import.meta.url),'utf8').replace(/^import .*;$/mg,'');const api=await import('data:text/javascript;base64,'+Buffer.from('const {storeForOwner,ownerWriteSession,parseJsonObject,readTodayFeed,generateCardJson}=globalThis.__cardApi;'+code).toString('base64'));
 const old=process.env.CARD_SCHEMA_V2;const send=body=>api.POST(new Request('https://fixture/api/generate/v1/card',{method:'POST',body:JSON.stringify(body)}));
 try{delete process.env.CARD_SCHEMA_V2;assert.equal((await send({taskId:'task-a'})).status,404);assert.equal(reads,0);process.env.CARD_SCHEMA_V2='1';actor=null;assert.equal((await send({taskId:'task-a'})).status,401);actor='b';assert.equal((await send({taskId:'task-a'})).status,404);actor='a';const r=await send({taskId:'task-a'});const envelope=await r.json();const card=envelope.card;assert.equal(envelope.taskVersion,7);assert.equal(card.version,1);assert.equal(r.status,200,JSON.stringify(card));assert.equal(validateCardV2(card).ok,true);assert.equal(card.schemaVersion,2);assert.equal(card.actions[0].payload.text,'Task');assert.equal(card.actions[1].payload.url,'https://example.org/source');assert.equal(card.evidence.sources[0].type,'user_input');assert.equal(r.headers.get('cache-control'),'private, no-store');assert.equal((await send({taskId:'task-a',owner:'b'})).status,400);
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
 for(const source of [{bad:NaN},{bad:[undefined]},{oversized:'x'.repeat(262145)}]){const card=structuredClone(base);card.elements.sources=source;assert.equal(generateCardJson(card,{env:{CARD_SCHEMA_V2:'1'},dialect:'feed/v1',kind:'task',actionPayloads:{reply:{text:'任务'}}}).ok,false);}
 const cyclic=structuredClone(base);cyclic.elements.sources=cyclic;assert.equal(generateCardJson(cyclic,{env:{CARD_SCHEMA_V2:'1'},dialect:'feed/v1',kind:'task'}).ok,false);
});

test('Feed mounts registered actions and keeps brief content expandable without losing full text',()=>{
 const full='这是第一句。这里还有完整正文。';
 const item=presentTask({id:'task-brief-mount',title:'任务',decision:'give_brief',feedbackItems:[],brief:{conclusion:full,evidence:[],uncertainties:[],sourceText:'原文'}});
 const r=generateCardJson(item.card,{env:{CARD_SCHEMA_V2:'1'},dialect:'feed/v1',kind:'task',actionPayloads:{reply:{text:'任务'}}});assert.equal(r.ok,true,JSON.stringify(r));assert.equal(r.card.slots.actions.defaultValue[0].id,'reply');const block=r.card.sections[1].children[0];assert.equal(block.type,'expandable');assert.equal(block.initialExpanded,false);assert.ok(Array.from(block.summary).length<=60);assert.equal(block.children[0].text,full);
});

test('actual renderer code mounts Feed reply button and collapsed details in a structural DOM harness',()=>{
 class Element{constructor(tag){this.tagName=tag;this.children=[];this.dataset={};this.style={setProperty(){}};this.attributes={};this.classList={add(){}};}appendChild(child){this.children.push(child);return child;}setAttribute(k,v){this.attributes[k]=v;}addEventListener(){} }
 const document={createElement:t=>new Element(t),getElementById:()=>({}),head:new Element('head'),createTextNode:t=>({textContent:t}),createDocumentFragment:()=>new Element('fragment')};
 const sandbox={document,console,URL,TextEncoder,TextDecoder,setTimeout,clearTimeout};sandbox.window=sandbox;
 vm.runInNewContext(fs.readFileSync(new URL('../../public/card-v2-renderer.js',import.meta.url),'utf8'),sandbox);
 const item=presentTask({id:'task-render',title:'任务',decision:'give_brief',feedbackItems:[],brief:{conclusion:'完整内容。',evidence:[],uncertainties:[],sourceText:'原文'}});
 const r=generateCardJson(item.card,{env:{CARD_SCHEMA_V2:'1'},dialect:'feed/v1',kind:'task',actionPayloads:{reply:{text:'任务'}}});assert.equal(r.ok,true);
 const root=sandbox.CardV2Renderer.renderCard(r.card);const all=[];const visit=n=>{all.push(n);for(const child of n.children??[])visit(child);};visit(root);
 assert.ok(all.some(n=>n.tagName==='button'&&n.textContent==='回应这件事'));assert.ok(all.some(n=>n.tagName==='details'&&!n.open));assert.deepEqual(Array.from(root.unknownBlocks??[]),[]);
});

test('taskVersion equals the authoritative task version; no version fails explicit; read races detected',async()=>{
 let row={id:'task-version',version:9},reads=0,drift=false;
 const item=presentTask({id:row.id,title:'版本',decision:'give_now',feedbackItems:[],brief:{conclusion:'安排',evidence:[],uncertainties:[]}});
 const storeForOwner=()=>({tasks:{get:()=>{reads++;return drift&&reads>1?{...row,version:10}:row;}}});
 globalThis.__versionApi={storeForOwner,ownerWriteSession:()=>({ok:true,actor:'a',headers:{}}),parseJsonObject:async r=>({ok:true,body:await r.json()}),readTodayFeed:()=>({status:200,body:{items:[item]}}),generateCardJson};
 const source=fs.readFileSync(new URL('../../app/api/generate/v1/card/route.js',import.meta.url),'utf8').replace(/^import .*;$/mg,'');const api=await import('data:text/javascript;base64,'+Buffer.from('const {storeForOwner,ownerWriteSession,parseJsonObject,readTodayFeed,generateCardJson}=globalThis.__versionApi;'+source).toString('base64'));
 const taskCode=fs.readFileSync(new URL('../../app/api/tasks/[taskId]/route.js',import.meta.url),'utf8').replace(/^import .*;$/mg,'');globalThis.__taskGet={storeForOwner,readForOwner:async(r,fn)=>{const result=fn('a');return result instanceof Response?result:Response.json(result);}};const taskApi=await import('data:text/javascript;base64,'+Buffer.from('const {storeForOwner,readForOwner}=globalThis.__taskGet;'+taskCode).toString('base64'));
 const old=process.env.CARD_SCHEMA_V2;process.env.CARD_SCHEMA_V2='1';try{
 // 权威版本：只认 task.version，number 类型保持
 row={id:row.id,version:9};reads=0;drift=false;
 const result=await api.POST(new Request('https://fixture',{method:'POST',body:JSON.stringify({taskId:row.id})}));assert.equal(result.status,200);const body=await result.json();const authoritative=(await(await taskApi.GET(new Request('https://fixture'),{params:{taskId:row.id}})).json()).data;
 assert.equal(body.taskVersion,authoritative.version);assert.equal(body.taskVersion,9);assert.equal(body.card.version,1);
 // 无 version：明确 409 task_version_unavailable——updatedAt/createdAt 不得冒充任务版本
 for(const noVersion of [{id:row.id,updatedAt:'2026-12-04T10:00:00Z'},{id:row.id,createdAt:'2026-12-01T10:00:00Z'},{id:row.id}]){row=noVersion;reads=0;const rejected=await api.POST(new Request('https://fixture',{method:'POST',body:JSON.stringify({taskId:row.id})}));assert.equal(rejected.status,409);assert.equal((await rejected.json()).code,'card_v2.task_version_unavailable');}
 // 读竞态：两次读取间版本变化 → 409 task_version_conflict
 row={id:row.id,version:9};reads=0;drift=true;const conflicted=await api.POST(new Request('https://fixture',{method:'POST',body:JSON.stringify({taskId:row.id})}));assert.equal(conflicted.status,409);assert.equal((await conflicted.json()).code,'card_v2.task_version_conflict');
 }finally{if(old===undefined)delete process.env.CARD_SCHEMA_V2;else process.env.CARD_SCHEMA_V2=old;delete globalThis.__versionApi;delete globalThis.__taskGet;}
});
