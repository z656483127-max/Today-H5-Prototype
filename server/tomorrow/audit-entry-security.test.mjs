import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import os from 'node:os';import module from 'node:module';import {fileURLToPath,pathToFileURL} from 'node:url';import {spawnSync} from 'node:child_process';
const ROOT=fileURLToPath(new URL('../../',import.meta.url)),dir=fs.mkdtempSync(path.join(os.tmpdir(),'audit-entry-'));
Object.assign(process.env,{STORE_DATA_DIR:dir,LEGACY_STORE_DIR:path.join(dir,'legacy'),STORE_BACKEND:'sqlite',TOMORROW_AUTHN_ENABLED:'1',TOMORROW_AUTHN_DB:path.join(dir,'authn.sqlite'),TOMORROW_AUTHN_ORIGIN:'https://fixture.test',MANAGE_BYPASS:'0',RATE_LIMIT_MAX:'2'});
module.registerHooks({resolve(s,c,next){if(s==='next/server')return {url:pathToFileURL(path.join(ROOT,'node_modules/next/server.js')).href,shortCircuit:true};if(s.startsWith('@/')){let p=path.join(ROOT,s.slice(2));for(const f of [p+'.js',path.join(p,'index.js'),p])if(fs.existsSync(f))return {url:pathToFileURL(f).href,shortCircuit:true};}return next(s,c);}});
const {provisionAccount}=await import('./authn/index.js');const login=await import('../../app/api/auth/login/password/route.js');const settings=await import('../../app/api/tomorrow/settings/route.js');
const req=(path,body,cookie,origin='https://fixture.test')=>new Request('https://fixture.test'+path,{method:'POST',headers:{'content-type':'application/json','origin':origin,'x-requested-with':'fetch',...(cookie?{cookie}:{})},body:JSON.stringify(body)});
test.after(()=>{try{globalThis.__todaySqlite?.close();}catch{}try{fs.rmSync(dir,{recursive:true,force:true});}catch{}});
test('actual production imports enforce 401 / CSRF / real cookie / 429 without re-hosting guards',async()=>{
 const account=await provisionAccount({username:'audit-user',password:'synthetic-audit-password'});assert.ok(account.ok);
 assert.equal((await settings.POST(req('/api/tomorrow/settings',{theme:'dark'}))).status,401);
 const signed=await login.POST(req('/api/auth/login/password',{account:'audit-user',password:'synthetic-audit-password'}));assert.equal(signed.status,200);const cookie=signed.headers.get('set-cookie').split(';')[0];assert.ok(cookie.startsWith('tomorrow_session='));
 assert.equal((await settings.POST(req('/api/tomorrow/settings',{theme:'dark'},cookie,'https://evil.test'))).status,403);
 assert.equal((await settings.POST(req('/api/tomorrow/settings',{theme:'dark'},cookie))).status,200);
 assert.equal((await settings.POST(req('/api/tomorrow/settings',{theme:'light'},cookie))).status,200);
 assert.equal((await settings.POST(req('/api/tomorrow/settings',{theme:'dark'},cookie))).status,429);
});
test('JSON management production DELETE returns explicit 503 through real route',()=>{
 const isolated=path.join(dir,'json');fs.mkdirSync(isolated);fs.writeFileSync(path.join(isolated,'app.db.json'),JSON.stringify({seeded:true,preferences:[{id:'pref-json',owner_id:'demo-operator',text:'fixture'}]}));
 const script=`import module from 'node:module';import fs from 'node:fs';import path from 'node:path';import {pathToFileURL} from 'node:url';module.registerHooks({resolve(s,c,n){if(s==='next/server')return {url:pathToFileURL(path.resolve('node_modules/next/server.js')).href,shortCircuit:true};if(s.startsWith('@/'))return {url:pathToFileURL(path.resolve(s.slice(2)+'.js')).href,shortCircuit:true};return n(s,c);}});const {issueSession}=await import('./server/p5/auth.js');const {DELETE}=await import('./app/api/tomorrow/preferences/[id]/route.js');const r=await DELETE(new Request('https://fixture.test/api/tomorrow/preferences/pref-json',{method:'DELETE',headers:{'content-type':'application/json','x-p5-session':issueSession('demo-operator')},body:JSON.stringify({operationId:'delete',expectedVersion:0,expectedHash:'fixture'})}),{params:{id:'pref-json'}});const b=await r.json();if(r.status!==503||b.code!=='manage.sqlite_required')throw Error(JSON.stringify({status:r.status,body:b}));`;
 const env={...process.env,STORE_BACKEND:'json',STORE_DATA_DIR:isolated,TOMORROW_AUTHN_ENABLED:'0',MANAGE_BYPASS:'1',P5_SESSION_SECRET:'synthetic-json-secret',TOMORROW_DEMO_SESSION:'1'};delete env.MANAGE_JSON_ISOLATED_TEST;
 const result=spawnSync(process.execPath,['--input-type=module','-e',script],{cwd:ROOT,env,encoding:'utf8'});assert.equal(result.status,0,result.stdout+result.stderr);
});
