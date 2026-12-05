// TEST SCOPE: unit-level re-host with injected ports; not evidence of CSRF/session/rate-limit enforcement. See audit-entry-security.test.mjs.
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pref-delete-'));process.env.STORE_DATA_DIR=dir;process.env.MANAGE_BYPASS='1';
process.env.STORE_BACKEND='sqlite';process.env.TOMORROW_AUTHN_ENABLED='0';const {storeForOwner}=await import('./authn/ownerStore.js');const {store:sqliteStore}=await import('../store/index.js');const {deletePref,listPrefs}=await import('./preferences.js');
const port=actor=>storeForOwner(actor);
const write=(actor,operationId,payload)=>{const s=sqliteStore.managementPreferences.read(actor).snapshot;return sqliteStore.managementPreferences.compareAndSet({actor,operationId,payload,expectedVersion:s.version,expectedHash:s.contentHash,nowMs:1000});};
test('actual DELETE route uses owner CAS, rejects stale/cross-owner, reads back deletion and replays safely',async()=>{
 for(const actor of ['a','b']){assert.equal(write(actor,'grant',{type:'grant',capabilityId:'preferences.edit',state:'granted',expectedCapabilityVersion:0}).ok,true);assert.equal(write(actor,'create',{type:'preferenceEntry',id:'pref-'+actor,text:'简洁'}).ok,true);}
 let actor='a';globalThis.__prefDelete={NextResponse:{json:Response.json},ownerWriteSession:()=>actor?{ok:true,actor,headers:{'Cache-Control':'private, no-store'}}:{ok:false,response:new Response(null,{status:401})},storeForOwner:port,deletePref,parseJsonObject:async r=>{try{return {ok:true,body:await r.json()};}catch{return {ok:false,status:400,error:{code:'invalid_json'}};}}};
 const code=fs.readFileSync(new URL('../../app/api/tomorrow/preferences/[id]/route.js',import.meta.url),'utf8').replace(/^import .*;$/mg,'');const api=await import('data:text/javascript;base64,'+Buffer.from('const {NextResponse,ownerWriteSession,storeForOwner,deletePref,parseJsonObject}=globalThis.__prefDelete;'+code).toString('base64'));
 const snapshot=sqliteStore.managementPreferences.read('a').snapshot;const body={expectedVersion:snapshot.version,expectedHash:snapshot.contentHash,operationId:'delete-a'};const send=(id,payload=body)=>api.DELETE(new Request('https://fixture',{method:'DELETE',body:JSON.stringify(payload)}),{params:{id}});
 assert.equal((await send('pref-b')).status,404);assert.equal(listPrefs(port('b'),'b').length,1);
 assert.equal((await send('pref-a',{...body,expectedVersion:0})).status,409);assert.equal(listPrefs(port('a'),'a').length,1);
 const r=await send('pref-a');assert.equal(r.status,200);const result=await r.json();assert.equal(result.snapshot.version,snapshot.version+1);assert.equal(listPrefs(port('a'),'a').length,0);assert.equal((await send('pref-a')).status,200);assert.equal(sqliteStore.managementPreferences.read('a').snapshot.version,snapshot.version+1);
 actor=null;assert.equal((await send('pref-b')).status,401);delete globalThis.__prefDelete;
});
