import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';
import {generateCardJson} from './generate/service.js';
import {validateCardV2} from './generate/schemaV2.js';
test('actual POST handles off/auth/owner feed and returns direct renderer-shaped v2 JSON',async()=>{
 let actor='a',reads=0;const item={id:'task-a',decision:'give_now',card:{version:1,taskId:'task-a',elements:{title:'Task',conclusion:'Result',basis:[],uncertainty:{recorded:false,items:[]},sources:[],timing:null,actions:[{id:'reply',type:'chat.composer.fill',label:'Respond',enabled:true}]}},brief:{}};
 globalThis.__cardApi={ownerWriteSession:()=>actor?{ok:true,actor,headers:{}}:{ok:false,response:new Response(null,{status:401})},parseJsonObject:async r=>({ok:true,body:await r.json()}),readTodayFeed:async owner=>{reads++;return {status:200,body:{items:owner==='a'?[item]:[]}};},generateCardJson};
 const code=fs.readFileSync(new URL('../../app/api/generate/v1/card/route.js',import.meta.url),'utf8').replace(/^import .*;$/mg,'');const api=await import('data:text/javascript;base64,'+Buffer.from('const {ownerWriteSession,parseJsonObject,readTodayFeed,generateCardJson}=globalThis.__cardApi;'+code).toString('base64'));
 const old=process.env.CARD_SCHEMA_V2;const send=body=>api.POST(new Request('https://fixture/api/generate/v1/card',{method:'POST',body:JSON.stringify(body)}));
 try{delete process.env.CARD_SCHEMA_V2;assert.equal((await send({taskId:'task-a'})).status,404);assert.equal(reads,0);process.env.CARD_SCHEMA_V2='1';actor=null;assert.equal((await send({taskId:'task-a'})).status,401);actor='b';assert.equal((await send({taskId:'task-a'})).status,404);actor='a';const r=await send({taskId:'task-a'});const card=await r.json();assert.equal(r.status,200,JSON.stringify(card));assert.equal(validateCardV2(card).ok,true);assert.equal(card.schemaVersion,2);assert.equal(card.actions[0].payload.text,'Task');assert.equal(r.headers.get('cache-control'),'private, no-store');assert.equal((await send({taskId:'task-a',owner:'b'})).status,400);
 }finally{if(old===undefined)delete process.env.CARD_SCHEMA_V2;else process.env.CARD_SCHEMA_V2=old;delete globalThis.__cardApi;}
});
