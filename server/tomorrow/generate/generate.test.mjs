// TEST SCOPE: unit-level re-host with injected ports; not evidence of CSRF/session/rate-limit enforcement. See audit-entry-security.test.mjs.
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {generateArtifact,readArtifact,contentHash,canonicalJson,validHash,validateBlocks,artifactLinks,TEMPLATES} from './service.js';
const root=fs.mkdtempSync(path.join(os.tmpdir(),'generate-light-'));const options={root,env:{GENERATE_BYPASS:'1'}};
const input={owner:'u1',source:'generate.card',turnId:null,nowMs:1000,labels:{kind:'news'},payload:{title:'title',summary:'summary',blocks:[{type:'text',text:'hello'}]}};
test.after(()=>fs.rmSync(root,{recursive:true,force:true}));
test('off zero access',async()=>assert.deepEqual(await generateArtifact(new Proxy({},{get(){throw Error('read');}}),{env:{}}),{enabled:false}));
test('canonical SHA384 order and invalid hashes',()=>{assert.equal(contentHash(canonicalJson({b:1,a:2})),contentHash(canonicalJson({a:2,b:1})));for(const h of ['', 'local_abc','judged_a','a'.repeat(64-1)])assert.equal(validHash(h),false);assert.throws(()=>canonicalJson({x:NaN}));});
test('idempotent atomic storage and owners',async()=>{const a=await generateArtifact(input,options),b=await generateArtifact({...input,nowMs:2000},options);assert.equal(a.ok,true,JSON.stringify(a));assert.equal(b.alreadyExists,true);assert.equal(a.artifact.hash,b.artifact.hash);assert.equal(b.meta.createdAt,a.meta.createdAt);assert.equal(readArtifact('u2',a.artifact.hash,{root}).ok,false);const c=await generateArtifact({...input,owner:'u2'},options);assert.equal(c.artifact.hash,a.artifact.hash);assert.equal(c.meta.owner,'u2');});
test('all templates and unknown/default',async()=>{for(const kind of Object.keys(TEMPLATES).filter(k=>k!=='default'))assert.equal((await generateArtifact({...input,labels:{kind}},options)).ok,true);assert.equal((await generateArtifact({...input,labels:{kind:'unknown'}},options)).ok,false);assert.equal((await generateArtifact({...input,labels:{kind:'unknown'}},{root,env:{GENERATE_BYPASS:'1',GENERATE_USE_DEFAULT:'1'}})).ok,true);});
test('six blocks valid, unknown and oversize fail',()=>{for(const b of [{type:'text',text:'x'},{type:'list',items:['x']},{type:'kv',items:[{k:'a',v:'b'}]},{type:'timeline',items:[{at:'bad',text:'x'}]},{type:'progress',label:'p',current:0,total:null},{type:'grid',columns:['a'],rows:[['b']]}])assert.equal(validateBlocks([b]).ok,true);assert.deepEqual(validateBlocks([{type:'code'}]).unknownBlocks,['code']);assert.equal(validateBlocks([{type:'text',text:'x'.repeat(2001)}]).ok,false);assert.equal(validateBlocks([{type:'timeline',items:[{at:'bad',text:'x'}]}]).blocks[0].items[0].at,null);});
test('download previews and unsafe actions',async()=>{for(const mime of ['application/vnd.openxmlformats-officedocument.wordprocessingml.document','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','application/vnd.openxmlformats-officedocument.presentationml.presentation','text/html'])assert.equal(artifactLinks({mime,hash:'a'.repeat(64)}).previewUrl,null);assert.equal(artifactLinks({mime:'text/html'}).mime,'application/octet-stream');assert.equal((await generateArtifact({...input,payload:{...input.payload,actions:[{id:'a',label:'go',action:'web.open',payload:{url:'javascript:alert(1)'}}]}},options)).ok,false);});
test('clock mandatory and SHA256 not substitutable',async()=>{assert.equal((await generateArtifact({...input,nowMs:undefined},options)).ok,false);assert.equal((await generateArtifact({...input,hash:'a'.repeat(64)},options)).ok,false);assert.equal((await generateArtifact({...input,hash:'a'.repeat(48)},options)).ok,false);});
test('four renderers reused, deterministic artifacts and Office download',async()=>{for(const format of ['pdf','docx','pptx','xlsx']){const x={...input,format,payload:{title:'Example',markdown:'# Hello\nworld'}};const a=await generateArtifact(x,options),b=await generateArtifact(x,options);assert.equal(a.ok,true,JSON.stringify(a));assert.equal(b.artifact.hash,a.artifact.hash);assert.equal(b.alreadyExists,true);if(format!=='pdf')assert.equal(a.artifact.previewUrl,null);}});
test('tampering is fail closed',async()=>{const a=await generateArtifact({...input,payload:{...input.payload,title:'tamper'}},options);const dir=path.join(root,Buffer.from('u1').toString('base64url'),a.artifact.hash);fs.writeFileSync(path.join(dir,'payload'),'corrupt');assert.equal(readArtifact('u1',a.artifact.hash,{root}).ok,false);});

test('corrupt metadata rejected before delivery',async()=>{const a=await generateArtifact({...input,payload:{...input.payload,title:'meta'}},options);const file=path.join(root,Buffer.from('u1').toString('base64url'),a.artifact.hash,'meta.json');const meta=JSON.parse(fs.readFileSync(file));meta.createdAt='bad';fs.writeFileSync(file,JSON.stringify(meta));assert.equal(readArtifact('u1',a.artifact.hash,{root}).ok,false);});

test('actual GET handler enforces owner gate and private download headers',async()=>{
 const source=fs.readFileSync(new URL('../../../app/api/generate/v1/artifacts/[hash]/route.js',import.meta.url),'utf8').replace(/import[^;]+;/g,'');
 const injected=`const verifyOwnerRequest=()=>({actor:'u1'});const gateOwnerRequest=()=>globalThis.__generateGate;const readArtifact=(owner,hash)=>{globalThis.__generateReadOwner=owner;return globalThis.__generateRead;};`;
 const {GET}=await import('data:text/javascript;base64,'+Buffer.from(injected+source).toString('base64'));
 const old=process.env.GENERATE_BYPASS;process.env.GENERATE_BYPASS='1';
 try{globalThis.__generateGate={ok:false,status:403,code:'forbidden'};assert.equal((await GET(new Request('https://example.test/a'),{params:{hash:'a'.repeat(64)}})).status,403);
 globalThis.__generateGate={ok:true};globalThis.__generateRead={ok:true,buffer:Buffer.from('x'),artifact:{mime:'application/pdf',previewUrl:'/a'},meta:{filename:'a.pdf'}};
 const res=await GET(new Request('https://example.test/a?dl=1'),{params:{hash:'a'.repeat(64)}});assert.equal(globalThis.__generateReadOwner,'u1');assert.equal(res.headers.get('cache-control'),'private, no-store');assert.match(res.headers.get('content-disposition'),/^attachment/);assert.equal(res.headers.get('x-content-type-options'),'nosniff');
 }finally{if(old===undefined)delete process.env.GENERATE_BYPASS;else process.env.GENERATE_BYPASS=old;delete globalThis.__generateGate;delete globalThis.__generateRead;delete globalThis.__generateReadOwner;}
});

test('route handler enforces owner boundary and no-store even at a content-addressed URL',async()=>{
 const a=await generateArtifact({...input,payload:{...input.payload,title:'route-check'}},options);
 let code=fs.readFileSync(new URL('../../../app/api/generate/v1/artifacts/[hash]/route.js',import.meta.url),'utf8');
 code=code.replace(/^import .*;$/mg,'');
 code='const {verifyOwnerRequest,gateOwnerRequest,readArtifact}=globalThis.__generateRouteTest;\n'+code;
 globalThis.__generateRouteTest={verifyOwnerRequest:r=>r.headers.get('x-test-owner')?{ok:true,actor:r.headers.get('x-test-owner')}:{ok:false,status:401,code:'unauthorized'},gateOwnerRequest:s=>s,readArtifact:(actor,hash)=>readArtifact(actor,hash,{root})};
 const previous=process.env.GENERATE_BYPASS;process.env.GENERATE_BYPASS='1';
 try{const {GET}=await import('data:text/javascript;base64,'+Buffer.from(code).toString('base64'));
 const invoke=owner=>GET(new Request('https://fixture/api/generate/v1/artifacts/'+a.artifact.hash,{headers:owner?{'x-test-owner':owner}:{}}),{params:Promise.resolve({hash:a.artifact.hash})});
 assert.equal((await invoke(null)).status,401);assert.equal((await invoke('u2')).status,404);
 const response=await invoke('u1');assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'private, no-store');assert.match(response.headers.get('vary'),/Cookie/);assert.match(response.headers.get('content-type'),/json/);
 }finally{if(previous===undefined)delete process.env.GENERATE_BYPASS;else process.env.GENERATE_BYPASS=previous;delete globalThis.__generateRouteTest;}
});
