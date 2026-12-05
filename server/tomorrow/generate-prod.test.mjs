// TEST SCOPE: unit-level re-host with injected ports; not evidence of CSRF/session/rate-limit enforcement. See audit-entry-security.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {generateArtifact,readArtifact} from './generate/service.js';
import {renderDocument} from './documents/service.js';
test('production POST: disabled preserves attachment; enabled persists all formats and returns owner-bound references',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'generate-prod-'));const previous=process.env.GENERATE_BYPASS;
 let calls=0,owner='fixture';
 globalThis.__prod={ownerWriteSession:()=>owner?{ok:true,actor:owner,headers:{'Cache-Control':'private, no-store'}}:{ok:false,response:new Response(null,{status:401})},parseJsonObject:async r=>({ok:true,body:await r.json()}),renderDocument,generateArtifact:async x=>{calls++;return generateArtifact(x,{root});},readArtifact:(o,h)=>readArtifact(o,h,{root})};
 const source=fs.readFileSync(new URL('../../app/api/tomorrow/documents/route.js',import.meta.url),'utf8').replace(/^import .*;$/mg,'');
 const module=await import('data:text/javascript;base64,'+Buffer.from('const {ownerWriteSession,parseJsonObject,renderDocument,generateArtifact,readArtifact}=globalThis.__prod;'+source).toString('base64'));
 const send=format=>module.POST(new Request('https://fixture/api/tomorrow/documents',{method:'POST',body:JSON.stringify({format,title:'Example',markdown:'# Example\nHello'})}));
 try{
 delete process.env.GENERATE_BYPASS;let r=await send('pdf');assert.equal(r.status,200);assert.equal(r.headers.get('X-Artifact-Hash'),null);assert.equal(calls,0);
 process.env.GENERATE_BYPASS='1';for(const format of ['pptx','docx','pdf','xlsx']){r=await send(format);assert.equal(r.status,200);const h=r.headers.get('X-Artifact-Hash');assert.match(h,/^[A-Za-z0-9_-]{64}$/);assert.equal(r.headers.get('X-Artifact-Id'),h);const stored=readArtifact(owner,h,{root});assert.equal(stored.ok,true);assert.deepEqual(Buffer.from(await r.arrayBuffer()),stored.buffer);assert.equal(readArtifact('other',h,{root}).ok,false);}
 const before=calls;owner=null;assert.equal((await send('pdf')).status,401);assert.equal(calls,before);
 }finally{if(previous===undefined)delete process.env.GENERATE_BYPASS;else process.env.GENERATE_BYPASS=previous;delete globalThis.__prod;fs.rmSync(root,{recursive:true,force:true});}
});
