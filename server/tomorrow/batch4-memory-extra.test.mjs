import {test, after} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import {fileURLToPath, pathToFileURL} from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'batch4-memory-extra-'));
Object.assign(process.env, {
  STORE_BACKEND:'sqlite',STORE_DATA_DIR:path.join(dir,'store'),LEGACY_STORE_DIR:path.join(dir,'legacy'),
  P5_STORE_PATH:path.join(dir,'p5.sqlite'),TOMORROW_AUTHN_DB:path.join(dir,'authn.sqlite'),
  TOMORROW_AUTHN_ENABLED:'1',TOMORROW_AUTHN_ALLOW_HTTP_LOOPBACK:'1',
  TOMORROW_MEMORY_PATH:path.join(dir,'http-memory.json'),TOMORROW_STATE_PATH:path.join(dir,'feedback.json'),
  TOMORROW_CANDIDATE_PIPELINE_ENABLED:'0',SCHEDULER_ENABLED:'0',REAL_MODEL_ENABLED:'0',RATE_LIMIT_MAX:'200',
});
module.registerHooks({resolve(specifier, context, next) {
  const location = specifier === 'next/server' ? path.join(root,'node_modules/next/server.js') :
    specifier.startsWith('@/') ? path.join(root,specifier.slice(2)) : null;
  if (!location) return next(specifier,context);
  const file = [location,location+'.js',path.join(location,'index.js')].find(f => fs.statSync(f,{throwIfNoEntry:false})?.isFile());
  return {url:pathToFileURL(file).href,shortCircuit:true};
}});
const {createMemoryStore,currentAffirmedFacts} = await import('./memory.js');
const {injectableFacts} = await import('./memory/extractConfirmation.js');
const {provisionAccount,loginAccount} = await import('./authn/index.js');
const collection = await import('../../app/api/tomorrow/memory/route.js');
const detail = await import('../../app/api/tomorrow/memory/[id]/route.js');
let sequence = 0;
const setup = (clock=()=>Date.now()) => {
  const filePath=path.join(dir,'local-'+(++sequence)+'.json');
  return {filePath,store:createMemoryStore({filePath,now:clock})};
};
const save = (store,actor='a',body={}) => {
  const r=store.save(actor,{text:'原文',scope:'global',...body});assert.equal(r.ok,true,JSON.stringify(r));return r.fact;
};
const bytes = filePath => fs.readFileSync(filePath,'utf8');

after(()=>{
  try{globalThis.__todaySqlite?.close?.();}catch{}
  delete globalThis.__todaySqlite;
  fs.rmSync(dir,{recursive:true,force:true});
});

test('memory commands preserve denial, taboo, binding and metadata without reintroducing injectable facts',()=>{
  const {store}=setup();
  for(const attrs of [{certainty:'denied'},{type:'taboo',certainty:'confirmed'}]){
    const before=save(store,'a',{scope:'theme',theme:'专属主题',text:'未确认旧文',source:'本人原话',subject:'other',decay:0.2,...attrs});
    const inserted=store.insertIntoMemory({actor:'a',factId:before.factId,text:'·追加',position:2});
    assert.equal(inserted.ok,true);
    const renamed=store.renameMemory({actor:'a',factId:before.factId,title:' 标题保留 ',version:2});
    assert.equal(renamed.ok,true);
    for(const key of ['factId','actor','scope','theme','taskId','type','certainty','subject','decay','createdAt','source','lastRefreshedAt']) assert.deepEqual(renamed.fact[key],before[key],key);
    assert.equal(renamed.fact.title,' 标题保留 ');
    assert.deepEqual(currentAffirmedFacts([renamed.fact]),[]);
    assert.deepEqual(injectableFacts('a',[renamed.fact]),[]);
  }
});

test('memory commands enforce optional CAS and reject invalid positions/oversize text without writing',()=>{
  const {store,filePath}=setup();const fact=save(store);
  const original=bytes(filePath);
  for(const position of [-1,1.5,NaN,Infinity,null,'0',9]) assert.equal(store.insertIntoMemory({actor:'a',factId:fact.factId,text:'x',position}).code,'invalid_input');
  for(const input of [{},null,{actor:' ',factId:fact.factId},{actor:'a',factId:fact.factId,title:' '},{actor:'a',factId:fact.factId,title:'x'.repeat(257)}]) assert.equal(store.renameMemory(input).code,'invalid_input');
  assert.equal(store.insertIntoMemory({actor:'a',factId:fact.factId,text:'x'.repeat(1000)}).code,'invalid_input');
  assert.equal(store.insertIntoMemory({actor:'a',factId:fact.factId,text:'x',version:99}).code,'conflict');
  assert.equal(bytes(filePath),original);
  const first=store.insertIntoMemory({actor:'a',factId:fact.factId,text:'x',version:1});assert.equal(first.ok,true);
  const committed=bytes(filePath);
  assert.equal(store.insertIntoMemory({actor:'a',factId:fact.factId,text:'x',version:1}).code,'conflict');
  assert.equal(bytes(filePath),committed);
});

test('inserting into a denial cannot revive a distinct previously denied affirmative fact',()=>{
  const {store,filePath}=setup();
  const positive=save(store,'a',{text:'我喜欢咖啡',certainty:'confirmed'});
  const denial=save(store,'a',{text:'我喜欢咖啡',certainty:'denied'});
  assert.deepEqual(currentAffirmedFacts(store.list({actor:'a',scope:'global'}).items),[]);
  const before=bytes(filePath);
  const rejected=store.insertIntoMemory({actor:'a',factId:denial.factId,text:'（已否认）'});
  assert.equal(rejected.code,'conflict');assert.match(rejected.message,/恢复被否定/);
  assert.equal(bytes(filePath),before);
  assert.deepEqual(injectableFacts('a',store.list({actor:'a',scope:'global'}).items),[]);
  assert.equal(store.renameMemory({actor:'a',factId:denial.factId,title:'否定记录'}).ok,true);
  assert.deepEqual(currentAffirmedFacts(store.list({actor:'a',scope:'global'}).items),[]);
  assert.equal(store.get('a',positive.factId).fact.certainty,'confirmed');
});

test('history is durable, read only, monotonic across clock rollback and preserves rename through ordinary save',()=>{
  let clock=1000;const {store,filePath}=setup(()=>clock);const f=save(store);
  const renamed=store.renameMemory({actor:'a',factId:f.factId,title:'名称'});assert.equal(renamed.ok,true);
  clock=900;
  const updated=store.save('a',{...renamed.fact,text:'已更新'});assert.equal(updated.ok,true);assert.equal(updated.fact.title,'名称');
  const before=bytes(filePath);
  const fresh=createMemoryStore({filePath});const h=fresh.getMemoryHistory({actor:'a',factId:f.factId});
  assert.equal(h.ok,true);assert.equal(h.complete,true);
  assert.deepEqual(h.versions.map(v=>v.op),['create','rename','update']);
  assert.deepEqual(h.versions.map(v=>v.version),[1,2,3]);
  assert.ok(h.versions.every((v,i)=>!i||Date.parse(v.changedAt)>=Date.parse(h.versions[i-1].changedAt)));
  h.versions[0].text='tampered response';
  assert.equal(fresh.getMemoryHistory({actor:'a',factId:f.factId}).versions[0].text,'原文');
  assert.equal(bytes(filePath),before);
});

test('legacy history explicitly reports missing versions and never invents prior text',()=>{
  const {store,filePath}=setup();const current=save(store);
  const raw=JSON.parse(bytes(filePath));raw.facts[0].version=4;delete raw.histories;fs.writeFileSync(filePath,JSON.stringify(raw));
  const before=bytes(filePath);
  const h=store.getMemoryHistory({actor:'a',factId:current.factId});
  assert.equal(h.ok,true);assert.equal(h.complete,false);assert.match(h.note,/无法恢复/);
  assert.deepEqual(h.versions.map(v=>[v.version,v.op,v.text]),[[4,'snapshot','原文']]);
  assert.equal(bytes(filePath),before);
  assert.equal(store.insertIntoMemory({actor:'a',factId:current.factId,text:'·新'}).ok,true);
  const later=createMemoryStore({filePath}).getMemoryHistory({actor:'a',factId:current.factId});
  assert.equal(later.complete,false);assert.deepEqual(later.versions.map(v=>v.version),[4,5]);
  assert.deepEqual(later.versions.map(v=>v.text),['原文','原文·新']);
});

test('explicit CAS and force deletion erase all stored version text while retaining another owner',()=>{
  const {store,filePath}=setup();const b=save(store,'b',{text:'乙方保留'});
  for(const force of [false,true]){
    const f=save(store,'a',{text:'甲方待清空'});
    const updated=store.insertIntoMemory({actor:'a',factId:f.factId,text:'甲方新追加'}).fact;
    const result=force?store.removeForce('a',f.factId):store.remove('a',f.factId,updated.version);
    assert.equal(result.ok,true);
    assert.equal(bytes(filePath).includes('甲方待清空'),false);assert.equal(bytes(filePath).includes('甲方新追加'),false);
    assert.equal(store.getMemoryHistory({actor:'a',factId:f.factId}).code,'not_found');
    assert.equal(store.get('b',b.factId).fact.text,'乙方保留');
  }
});

test('expired or foreign facts cannot be edited/read as history and failures leave exact bytes intact',()=>{
  let clock=100;const {store,filePath}=setup(()=>clock);const f=save(store,'a',{expiresAt:200});
  const before=bytes(filePath);
  for(const actor of ['b',' ']){
    const expected=actor==='b'?'forbidden':'invalid_input';
    assert.equal(store.insertIntoMemory({actor,factId:f.factId,text:'x'}).code,expected);
    assert.equal(store.renameMemory({actor,factId:f.factId,title:'x'}).code,expected);
    assert.equal(store.getMemoryHistory({actor,factId:f.factId}).code,expected);
  }
  clock=200;
  assert.equal(store.insertIntoMemory({actor:'a',factId:f.factId,text:'x'}).code,'not_found');
  assert.equal(store.renameMemory({actor:'a',factId:f.factId,title:'x'}).code,'not_found');
  assert.equal(store.getMemoryHistory({actor:'a',factId:f.factId}).code,'not_found');
  assert.equal(bytes(filePath),before);
});

test('lock contention, failed atomic rename and corrupt history never commit a partial fact/version',()=>{
  const {store,filePath}=setup();const f=save(store);const before=bytes(filePath);
  fs.writeFileSync(filePath+'.lock','');
  try{assert.equal(store.insertIntoMemory({actor:'a',factId:f.factId,text:'x'}).code,'storage_error');assert.equal(fs.existsSync(filePath+'.lock'),true);}
  finally{fs.unlinkSync(filePath+'.lock');}
  const rename=fs.renameSync;
  fs.renameSync=function(source,dest){if(dest===filePath)throw Error('synthetic rename failure');return rename.call(this,source,dest);};
  try{assert.equal(store.renameMemory({actor:'a',factId:f.factId,title:'x'}).code,'storage_error');}
  finally{fs.renameSync=rename;}
  assert.equal(bytes(filePath),before);assert.equal(fs.existsSync(filePath+'.lock'),false);
  const corrupted=JSON.parse(before);corrupted.histories[0].versions[0].version=3;fs.writeFileSync(filePath,JSON.stringify(corrupted));
  const badBytes=bytes(filePath);
  assert.equal(store.getMemoryHistory({actor:'a',factId:f.factId}).code,'storage_error');
  assert.equal(store.insertIntoMemory({actor:'a',factId:f.factId,text:'x'}).code,'storage_error');
  assert.equal(bytes(filePath),badBytes);
});

async function account(username){
  const password='fixture-memory-batch4';assert.equal((await provisionAccount({username,password})).ok,true);
  const r=await loginAccount({username,password});assert.equal(r.ok,true);return {actor:r.actor,cookie:'tomorrow_session='+r.token};
}
const A=await account('memory-command-a'),B=await account('memory-command-b');
async function call(method, id, body, owner=A, query=''){
  const url='http://127.0.0.1:3912/api/tomorrow/memory'+(id?'/'+encodeURIComponent(id):'')+query;
  const request=new Request(url,{method,headers:{...(owner?{cookie:owner.cookie}:{}),...(method==='GET'?{}:{'content-type':'application/json','x-requested-with':'fetch',origin:'http://127.0.0.1:3912'})},...(body?{body:JSON.stringify(body)}:{})});
  const response=await (id?detail:collection)[method](request,{params:Promise.resolve({id})});
  const data=await response.json();return {status:response.status,data};
}

test('HTTP create → insert → rename → history uses session owner, persisted versions and explicit CAS',async()=>{
  const created=await call('POST',null,{scope:'global',text:'本人文稿'});assert.equal(created.status,200);
  const id=created.data.fact.factId;
  assert.equal((await call('PATCH',id,{mode:'insert',text:'补充'})).status,400);
  const insert=await call('PATCH',id,{mode:'insert',text:'补充',position:2,version:1,actor:B.actor});
  assert.equal(insert.status,200);assert.equal(insert.data.fact.text,'本人补充文稿');assert.equal(insert.data.fact.actor,A.actor);
  assert.equal((await call('PATCH',id,{mode:'insert',text:'补充',version:1})).status,409);
  const renamed=await call('PATCH',id,{mode:'rename',title:'本人标题',version:2});assert.equal(renamed.status,200);
  const snapshot=bytes(process.env.TOMORROW_MEMORY_PATH);
  const h=await call('GET',id,undefined,A,'?view=history');assert.equal(h.status,200);assert.equal(h.data.complete,true);
  assert.deepEqual(h.data.versions.map(v=>v.op),['create','insert','rename']);
  assert.equal(h.data.versions.at(-1).title,'本人标题');
  assert.equal(bytes(process.env.TOMORROW_MEMORY_PATH),snapshot);
  const read=await call('GET',id);assert.equal(read.data.fact.version,3);assert.equal(read.data.fact.title,'本人标题');
  for(const [method,body,query] of [['GET',undefined,'?view=history'],['PATCH',{mode:'insert',version:3,text:'越权'},''],['PATCH',{mode:'rename',version:3,title:'越权'},'']]){
    const denied=await call(method,id,body,B,query);assert.equal(denied.status,403);assert.equal(bytes(process.env.TOMORROW_MEMORY_PATH),snapshot);
  }
  assert.equal((await call('GET',id,undefined,null,'?view=history')).status,401);
  assert.equal((await call('GET','missing-id',undefined,A,'?view=history')).status,404);
});
