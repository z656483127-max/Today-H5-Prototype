import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { registerHooks } from 'node:module';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createECDH } from 'node:crypto';
const root = process.cwd();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'five-blocks-'));
Object.assign(process.env, { STORE_BACKEND:'sqlite', STORE_DATA_DIR:dir, LEGACY_STORE_DIR:path.join(dir,'legacy'),
  TOMORROW_AUTHN_ENABLED:'1', TOMORROW_AUTHN_ALLOW_HTTP_LOOPBACK:'1', GUARDIAN_TOKEN:'fixture-guardian-secret',
  PUSH_VAPID_PRIVATE:Buffer.alloc(32,7).toString('base64url'), SCHEDULER_ENABLED:'0',
  TOMORROW_CANDIDATE_PIPELINE_ENABLED:'0', REAL_MODEL_ENABLED:'0', TOMORROW_EXTRACT_MODEL:'0' });
const hook = registerHooks({ resolve(specifier, context, next) {
  if (specifier === 'next/server') return { url:pathToFileURL(path.join(root,'node_modules/next/server.js')).href,shortCircuit:true };
  if (specifier.startsWith('@/')) {
    const base=path.join(root,specifier.slice(2));
    for(const file of [base,base+'.js',path.join(base,'index.js')]) if(fs.existsSync(file)&&fs.statSync(file).isFile()) return {url:pathToFileURL(file).href,shortCircuit:true};
  }
  return next(specifier,context);
}});
const { NextRequest } = await import('next/server');
const { middleware } = await import('../../middleware.js');

const tick = await import('../../app/api/tomorrow/push/tick/route.js');
const { provisionAccount, loginAccount } = await import('./authn/index.js');
const { storeForOwner } = await import('./authn/ownerStore.js');
const { acceptRun, confirmRun } = await import('./runService.js');
const { ensureSqlite } = await import('../store/sqlite.js');
after(()=>{hook.deregister();ensureSqlite().close();fs.rmSync(dir,{recursive:true,force:true,maxRetries:5});});

test('internal middleware admits only configured guardian POST endpoints', async t=>{
  for(const route of ['/api/tomorrow/push/tick','/api/tomorrow/nightly/rebuild']) {
    const req=new NextRequest('http://localhost'+route,{method:'POST',headers:{'x-guardian-token':process.env.GUARDIAN_TOKEN}});
    assert.equal((await middleware(req)).headers.get('x-middleware-next'),'1');
    const denied=await middleware(new NextRequest(req.url,{method:'POST'}));
    assert.equal(denied.status,403);
  }
  t.mock.method(globalThis,'fetch',async()=>Response.json({ok:false},{status:401}));
  assert.equal((await middleware(new NextRequest('http://localhost/tomorrow.html',{headers:{'x-guardian-token':process.env.GUARDIAN_TOKEN}}))).status,302);
});

test('HTTP account subscription reaches manual delivery and authenticated internal tick', async t=>{
  const originalFetch=globalThis.fetch;
  let delivered=0;
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    if(String(url).startsWith('https://push.fixture/')){delivered++;return new Response(null,{status:201});}
    if(String(url).includes('/api/tomorrow/authn/session')) return Response.json({ok:true});
    return originalFetch(url,init);
  });
  const push = await import('../../app/api/tomorrow/push/route.js');
  const server=createServer(async(req,res)=>{
    try {
      let body='';for await(const chunk of req) body+=chunk;
      const url='http://127.0.0.1:'+server.address().port+req.url;
      const request=new NextRequest(url,{method:req.method,headers:req.headers,...(body?{body}: {})});
      let response=await middleware(request);
      if(response.headers.get('x-middleware-next')) response=await (req.url==='/api/tomorrow/push/tick'?tick:push).POST(request);
      res.writeHead(response.status,Object.fromEntries(response.headers));res.end(await response.text());
    }catch(error){res.writeHead(500);res.end(String(error));}
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>server.close());
  const origin='http://127.0.0.1:'+server.address().port;
  process.env.TOMORROW_AUTHN_ORIGIN=origin;
  for(const suffix of ['manual','auto']) {
    await provisionAccount({username:'push-'+suffix,password:'test-password'});
    const login=await loginAccount({username:'push-'+suffix,password:'test-password'});
    const actor=login.actor;
    const key=createECDH('prime256v1');key.generateKeys();
    const headers={'content-type':'application/json',origin,'x-requested-with':'fetch',cookie:'tomorrow_session='+login.token};
    const subscription=await originalFetch(origin+'/api/tomorrow/push',{method:'POST',headers,body:JSON.stringify({endpoint:'https://push.fixture/'+suffix,keys:{p256dh:key.getPublicKey('base64url'),auth:Buffer.alloc(16,5).toString('base64url')}})});
    assert.equal(subscription.status,200,await subscription.clone().text());
    const store=storeForOwner(actor);
    const run=acceptRun(store,{actor,operationId:'push-'+suffix,text:'整理项目方案'});
    const completed=await confirmRun(store,{actor,runId:run.run.id,draftVersion:run.draftVersion});assert.equal(completed.ok,true);
    store.tasks.update(completed.task.id,{dueAt:Date.now()-1000});
    const result=await originalFetch(origin+(suffix==='manual'?'/api/tomorrow/push':'/api/tomorrow/push/tick'),{method:'POST',headers:suffix==='manual'?headers:{'x-guardian-token':process.env.GUARDIAN_TOKEN},body:suffix==='manual'?JSON.stringify({action:'send'}):undefined});
    assert.equal(result.status,200);
    const payload=await result.json();
    assert.ok(suffix==='manual'?payload.sent.length===1:payload.results.some(item=>item.actor===actor&&item.sent?.length===1),JSON.stringify(payload));
  }
  assert.equal(delivered,2);
});