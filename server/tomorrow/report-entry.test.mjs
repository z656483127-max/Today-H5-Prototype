// TEST SCOPE: unit-level re-host with injected ports; not evidence of CSRF/session/rate-limit enforcement. See audit-entry-security.test.mjs.
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'report-entry-'));process.env.STORE_DATA_DIR=dir;process.env.TOMORROW_STATE_PATH=path.join(dir,'state.json');process.env.MANAGE_BYPASS='1';
const {createFeedbackStore}=await import('./feedback.js');const {createManageService}=await import('./application/manage.js');const {decideTask}=await import('./judge/decide.js');
test('documented report POST produces actual object-version narrowing and withdrawal restores it',async()=>{
 const actor='demo-operator',text='整理供应商报价',task={id:'plan-entry',version:7,name:text,description:text,taskType:'plan',status:'succeeded',disposition:'pending',createdAt:new Date().toISOString(),result:{title:text,items:[{what:text}],evidence:{sourceText:text,quotes:[text]},uncertainties:[]}};
 const fb=createFeedbackStore({filePath:path.join(dir,'feedback.json')});const service=createManageService({feedback:()=>fb,ownerStore:a=>({tasks:{get:id=>a===actor&&id===task.id?task:null}}),project:()=>({ok:true}),env:process.env});
 globalThis.__reportEntry={ownerSession:()=>({ok:true,actor,headers:{}}),ownerWriteSession:()=>({ok:true,actor,headers:{}}),parseJsonObject:async r=>({ok:true,body:await r.json()}),createManageService:()=>service};
 const source=fs.readFileSync(new URL('../../app/api/tomorrow/manage/route.js',import.meta.url),'utf8').replace(/^import .*;$/mg,'');const api=await import('data:text/javascript;base64,'+Buffer.from('const {ownerSession,ownerWriteSession,parseJsonObject,createManageService}=globalThis.__reportEntry;'+source).toString('base64'));
 const ctx={actor,now:Date.now(),fbS:{...fb,feedbackKindsFor:()=>[],shadowSource:()=>[]},suppressionRules:[],concise:false,state:{params:{capacity:'ok',context:'work',relation:null,timing:'yes'},source:{capacity:'explicit',context:'explicit',relation:'default',timing:'default'},samples:{}},wakes:new Map()};
 assert.equal(decideTask(task,ctx).decision,'give_now');
 const response=await api.POST(new Request('https://fixture/api/tomorrow/manage',{method:'POST',body:JSON.stringify({action:'report',operationId:'report-entry',targetType:'task',targetId:task.id,targetVersion:7})}));assert.equal(response.status,202);await new Promise(resolve=>setImmediate(resolve));
 assert.equal(decideTask(task,ctx).decision,'give_brief');assert.equal(decideTask({...task,version:8},ctx).decision,'give_now');
 const row=fb.listFeedback({actor,taskId:task.id})[0];assert.equal(fb.revokeFeedback({actor,feedbackId:row.feedbackId}).ok,true);assert.equal(decideTask(task,ctx).decision,'give_now');delete globalThis.__reportEntry;
});
