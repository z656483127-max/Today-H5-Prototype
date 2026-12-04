import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {createFeedbackStore} from './feedback.js';import {createManageService} from './application/manage.js';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'manage-impl-'));const feedback=createFeedbackStore({filePath:path.join(dir,'state.json'),now:()=>1000});
const prefs=new Map(),tasks=new Map([['task-a',{id:'task-a',ownerId:'a',version:1}],['task-b',{id:'task-b',ownerId:'b',version:1}]]);
const ownerStore=actor=>({tasks:{get:id=>tasks.get(id)?.ownerId===actor?tasks.get(id):null},explicitPrefs:{get:id=>prefs.get(actor+id)??null,create:({id,text})=>{prefs.set(actor+id,{id,text,ownerId:actor});return {ok:true};},updateText:({id,text})=>{prefs.set(actor+id,{id,text,ownerId:actor});return {ok:true};}}});
const api=createManageService({feedback:()=>feedback,ownerStore,project:()=>({ok:true}),now:()=>1000,env:{MANAGE_BYPASS:'1'}});
const grant=(actor,state='granted',expectedVersion=0,operationId='grant')=>api.write(actor,{type:'grant',operationId,capabilityId:'preferences.edit',state,expectedVersion});
test('off returns without touching dependency or actor',()=>{const off=createManageService({feedback:()=>{throw Error('read');},env:{}});assert.deepEqual(off.read(null),{enabled:false});assert.deepEqual(off.write(null,null),{enabled:false});});
test('unknown/revoked capability blocks and other owner grants cannot substitute',()=>{assert.equal(api.read('a').capabilities[0].state,'unknown');assert.equal(grant('a').ok,true);assert.equal(api.read('a').capabilities.find(c=>c.capabilityId==='preferences.edit').basis,'user_explicit');const b=api.read('b').snapshot;assert.equal(api.write('b',{type:'preferences',operationId:'denied',content:{text:'brief'},expectedVersion:b.version,expectedHash:b.contentHash}).code,'capability_denied');assert.equal(api.write('a',{type:'grant',operationId:'unknown',capabilityId:'x',state:'granted',expectedVersion:0}).code,'unknown_capability');});
test('preference CAS, adjust202 durable idempotence, conflict and revoked queued jobs',()=>{
 const s=api.read('a').snapshot;const input={action:'adjust',operationId:'adjust-1',targetType:'task',targetId:'task-a',targetVersion:1,content:{text:'简洁'},expectedVersion:s.version,expectedHash:s.contentHash};
 assert.equal(api.write('a',input).status,202);assert.equal(api.read('a').snapshot.content.text,'');assert.equal(api.write('a',input).operation.replayed,true);assert.equal(api.process('a','adjust-1').result.status,'applied');assert.equal(api.process('a','adjust-1').result.status,'applied');assert.equal(api.read('a').snapshot.version,1);
 assert.equal(api.write('a',{...input,operationId:'stale'}).code,'version_conflict');
 const current=api.read('a').snapshot;assert.equal(api.write('a',{...input,operationId:'queued',content:{text:'more'},expectedVersion:current.version,expectedHash:current.contentHash}).status,202);assert.equal(grant('a','revoked',1,'revoke').ok,true);assert.equal(api.process('a','queued').result.status,'capability_denied');
});
test('four feedback paths isolate target owner and do not invent theme suppression or threshold scores',()=>{
 assert.equal(api.write('a',{action:'report',operationId:'cross',targetType:'task',targetId:'task-b',targetVersion:1}).status,404);
 for(const action of ['useful','not-interested','report']){const id='fb-'+action;const r=api.write('a',{action,operationId:id,targetType:'task',targetId:'task-a',targetVersion:1});assert.equal(r.status,202);const p=api.process('a',id);assert.equal(p.ok,true,JSON.stringify(p));assert.equal(p.result.status,'applied');assert.equal(api.process('a',id).result.status,'applied');}
 const rows=feedback.listFeedback({actor:'a'});assert.equal(rows.length,3);assert.ok(rows.every(r=>r.theme===null));assert.equal(rows.filter(r=>r.rating==='down').length,1);
 assert.equal(api.write('a',{action:'bad',operationId:'bad'}).code,'unsupported_action');
});
test('unrelated legacy feedback writes preserve management state',()=>{feedback.setTaskState({actor:'a',taskId:'task-a',state:'muted'});assert.equal(api.read('a').snapshot.version,1);assert.equal(api.read('a').capabilities.find(c=>c.capabilityId==='preferences.edit').state,'revoked');});

test('actual handler returns 202 before deferred merge, disabled path calls no session',async()=>{
 const source=fs.readFileSync(new URL('../../app/api/tomorrow/manage/route.js',import.meta.url),'utf8').replace(/^import .*;$/mg,'');let processed=0,sessions=0;
 globalThis.__manageRoute={ownerSession:()=>{sessions++;return {ok:true,actor:'a',headers:{}};},ownerWriteSession:()=>{sessions++;return {ok:true,actor:'a',headers:{}};},parseJsonObject:async()=>({ok:true,body:{operationId:'async'}}),createManageService:()=>({write:()=>({ok:true,status:202,operation:{status:'queued'}}),process:()=>{processed++;},read:()=>({ok:true})})};
 const old=process.env.MANAGE_BYPASS;try{
 const route=await import('data:text/javascript;base64,'+Buffer.from('const {ownerSession,ownerWriteSession,parseJsonObject,createManageService}=globalThis.__manageRoute;'+source).toString('base64'));
 delete process.env.MANAGE_BYPASS;assert.equal((await route.POST(new Request('https://fixture'))).status,404);assert.equal(sessions,0);
 process.env.MANAGE_BYPASS='1';const response=await route.POST(new Request('https://fixture'));assert.equal(response.status,202);assert.equal(processed,0);await new Promise(resolve=>setImmediate(resolve));assert.equal(processed,1);
 }finally{if(old===undefined)delete process.env.MANAGE_BYPASS;else process.env.MANAGE_BYPASS=old;delete globalThis.__manageRoute;}
});
