import test from 'node:test';import assert from 'node:assert/strict';import {createRequire} from 'node:module';const require=createRequire(import.meta.url);const {snapshot,verify,environment}=require('../../scripts/p5-integrity.cjs');
test('integrity rejects removed or edited tests, including contents with same file count',()=>{const a={patterns:['a'],files:{a:'hash'}};assert.ok(verify(a,a));for(const b of [{patterns:[],files:{}},{patterns:['a'],files:{a:'edited'}}])assert.throws(()=>verify(a,b));});
test('host deployment flags and keys never leak into default test process',()=>{const e=environment({PATH:'keep',TOMORROW_AUTHN_ENABLED:'1',CARD_SCHEMA_V2:'1',STORE_DATA_DIR:'live',DEEPSEEK_API_KEY:'never',MANAGE_JSON_ISOLATED_TEST:'1'});assert.equal(e.PATH,'keep');assert.equal(e.TOMORROW_AUTHN_ENABLED,'0');assert.equal(e.CARD_SCHEMA_V2,'0');assert.ok(!e.STORE_DATA_DIR||/\.p5-store-|p5-store-/.test(e.STORE_DATA_DIR),'STORE_DATA_DIR 只允许指向 p5 临时隔离目录，不得泄漏 live 值');assert.equal(e.DEEPSEEK_API_KEY,undefined);assert.equal(e.MANAGE_JSON_ISOLATED_TEST,undefined);});

test('repository regression CLI exits 1 on failure, validates readback/idempotency and cleans test data',async()=>{
 const {createServer}=await import('node:http');const {execFile}=await import('node:child_process');const {promisify}=await import('node:util');const run=promisify(execFile);const path=await import('node:path');const fs=await import('node:fs');const fileURLToPath=(await import('node:url')).fileURLToPath;
 const root=fileURLToPath(new URL('../../',import.meta.url)),rows=new Map();let fail=false;
 const server=createServer(async(req,res)=>{const parts=[];for await(const part of req)parts.push(part);const body=parts.length?JSON.parse(Buffer.concat(parts)):{};let out={object:'list',items:[]};res.setHeader('content-type','application/json');
 if(req.url==='/api/auth/login/password'){res.setHeader('set-cookie','tomorrow_session=fixture; Path=/');out={ok:true,ownerId:'fixture'};}
 else if(req.url==='/api/tomorrow/authn/logout'){res.setHeader('set-cookie','tomorrow_session=; Max-Age=0; Path=/');out={ok:true};}
 else if(!req.headers.cookie){res.statusCode=401;out={object:'error'};}
 else if(req.url==='/api/tomorrow/manage'){res.statusCode=404;}
 else if(fail&&req.url==='/api/tomorrow/feed'){res.statusCode=500;}
 else if(req.url==='/api/tomorrow/preferences'){if(req.method==='POST'){rows.set(body.id,{id:body.id,text:body.text});out={object:'preference',preference:rows.get(body.id)};}else out={object:'list',items:[...rows.values()]};}
 else if(req.method==='DELETE'&&req.url.startsWith('/api/tomorrow/preferences/')){rows.delete(req.url.split('/').at(-1));out={ok:true};}
 res.end(JSON.stringify(out));});await new Promise(r=>server.listen(0,'127.0.0.1',r));
 try{const args=[path.join(root,'scripts/regress-global.py'),'--base','http://127.0.0.1:'+server.address().port,'--user','synthetic','--password','synthetic'];const ok=await run('python',args,{encoding:'utf8'});assert.match(ok.stdout,/PASS=13 FAIL=0/);assert.equal(rows.size,0);fail=true;await assert.rejects(run('python',args,{encoding:'utf8'}),e=>e.code===1&&e.stdout.includes('FAIL=1'));assert.equal(rows.size,0);}finally{await new Promise(r=>server.close(r));}
});
