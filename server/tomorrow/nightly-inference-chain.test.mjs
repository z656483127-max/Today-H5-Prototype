import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
const root = fileURLToPath(new URL('../../', import.meta.url));
registerHooks({resolve(specifier, context, next) {
  if (specifier.startsWith('@/')) {
    const base = path.join(root,specifier.slice(2));
    for(const file of [base+'.js',path.join(base,'index.js')])
      if(fs.existsSync(file)) return {url:pathToFileURL(file).href,shortCircuit:true};
  }
  return next(specifier,context);
}});
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nightly-chain-'));
Object.assign(process.env, {
  STORE_BACKEND:'json', STORE_DATA_DIR:dir, LEGACY_STORE_DIR:path.join(dir,'legacy'),
  TOMORROW_MEMORY_PATH:path.join(dir,'memory.json'),
  TOMORROW_NIGHTLY_RUNS_PATH:path.join(dir,'runs.json'),
  PUSH_SUBSCRIPTIONS_PATH:path.join(dir,'push.json'), TOMORROW_AUTHN_ENABLED:'0',
  TOMORROW_AUTHN_DB:path.join(dir,'authn.sqlite'),
});
const { listActors } = await import('./pushGuardian.js');
const { withAuthDatabase } = await import('./authn/store.js');
const { createMemoryStore } = await import('./memory.js');
const { scheduleNightlyReflection, rollbackNightly } = await import('./nightlyRunner.js');
const { POST } = await import('../../app/api/tomorrow/nightly/run/route.js');
const { POST: rebuild } = await import('../../app/api/tomorrow/nightly/rebuild/route.js');
process.env.GUARDIAN_TOKEN='nightly-fixture-token';
const request = token => new Request('http://fixture/api/tomorrow/nightly/run',{
  method:'POST',headers:{'x-guardian-token':token},
  body:JSON.stringify({now:at(23)}),
});
after(() => { globalThis.__todaySqlite?.close(); delete globalThis.__todaySqlite; fs.rmSync(dir,{recursive:true,force:true}); });
const at = hour => new Date(2026,10,30,hour,0,0,0).getTime();
const owner='own-nightly-fixture';
function seed(text,hour,actor=owner) {
  const r = createMemoryStore({now:()=>at(hour)}).save(actor,{text,scope:'global',subject:'self',certainty:'stated'});
  assert.ok(r.ok,JSON.stringify(r)); return r.fact.factId;
}
function reset() {
  fs.rmSync(process.env.TOMORROW_MEMORY_PATH,{force:true});
  fs.rmSync(process.env.TOMORROW_NIGHTLY_RUNS_PATH,{force:true});
}

test('nightly actor discovery includes active accounts without web-push subscription and excludes disabled/deleted', async () => {
  withAuthDatabase(process.env, db => {
    for(const [id,status] of [[owner,'active'],['own-disabled','disabled'],['own-deleted','deleted']])
      db.prepare('INSERT INTO accounts(owner_id,username,password_hash,status) VALUES (?,?,?,?)').run(id,id,'fixture',status);
  },{create:true});
  fs.writeFileSync(process.env.PUSH_SUBSCRIPTIONS_PATH,JSON.stringify({subs:[{actor:'own-disabled'},{actor:'ghost'}]}));
  process.env.TOMORROW_AUTHN_ENABLED='1';
  assert.deepEqual(listActors(),['own-disabled','ghost'], 'default push enumeration is unchanged');
  assert.deepEqual(listActors(process.env,{scope:'nightly'}),[owner]);
  const morning=seed('我很累。我很难过',8);
  const evening=seed('我还是很累。我还是很难过',20);
  const before=fs.readFileSync(process.env.TOMORROW_MEMORY_PATH,'utf8');
  assert.equal((await POST(request('wrong'))).status,403);
  assert.equal(fs.readFileSync(process.env.TOMORROW_MEMORY_PATH,'utf8'),before);
  const plan=await rebuild(request(process.env.GUARDIAN_TOKEN));
  assert.equal(plan.status,200);
  assert.equal((await plan.json()).actors,1);
  assert.equal(fs.readFileSync(process.env.TOMORROW_MEMORY_PATH,'utf8'),before, 'rebuild remains read-only');
  const response=await POST(request(process.env.GUARDIAN_TOKEN));
  assert.equal(response.status,200);
  const {results}=await response.json();
  assert.equal(results.length,1);
  assert.equal(results[0].ok,true,JSON.stringify(results[0]));
  const memory=createMemoryStore({now:()=>at(23)}).list({actor:owner,scope:'global'});
  const inferred=memory.items.filter(f=>f.certainty==='inferred');
  assert.equal(inferred.length,1);
  assert.match(inferred[0].text,/我猜.*待核对/u);
  assert.deepEqual(inferred[0].inferenceBasis.sourceIds,[morning,evening]);
  assert.equal(scheduleNightlyReflection({actor:owner,now:at(23)}).duplicate,true);
  assert.equal(createMemoryStore({now:()=>at(23)}).list({actor:'other',scope:'global'}).items.length,0);
  const undone=rollbackNightly({actor:owner,rollbackToken:results[0].run.rollbackToken});
  assert.equal(undone.ok,true);
  assert.equal(createMemoryStore({now:()=>at(23)}).list({actor:owner,scope:'global'}).items.some(f=>f.certainty==='inferred'),false);
  process.env.TOMORROW_AUTHN_ENABLED='0';
});

test('missing, one-dimensional, quoted and cross-owner observations do not manufacture an inference', () => {
  for(const samples of [
    [['我很累。我很难过',8,owner]],
    [['我很累',8,owner],['我还是很累',20,owner]],
    [['我不累。我很难过',8,owner],['我不累。我还是很难过',20,owner]],
    [['明天我很累。我很难过',8,owner],['明天我很累。我还是很难过',20,owner]],
    [['我很累吗？我很难过',8,owner],['我还是很累吗？我还是很难过',20,owner]],
    [['他说：“我很累。我很难过”',8,owner],['我很累。我很难过',20,owner]],
    [['我很累。我很难过',8,owner],['我很累。我很难过',20,'other']],
  ]) {
    reset(); for(const sample of samples) seed(...sample);
    const r=scheduleNightlyReflection({actor:owner,now:at(23)});
    assert.equal(r.ok,true,JSON.stringify(r));
    assert.equal(createMemoryStore({now:()=>at(23)}).list({actor:owner,scope:'global'}).items.some(f=>f.certainty==='inferred'),false);
  }
});

test('legacy non-auth discovery remains subscription-only; authenticated unreadable database fails explicitly', () => {
  process.env.TOMORROW_AUTHN_ENABLED='0';
  assert.deepEqual(listActors(),['own-disabled','ghost']);
  process.env.TOMORROW_AUTHN_ENABLED='1';
  const previous=process.env.TOMORROW_AUTHN_DB;
  process.env.TOMORROW_AUTHN_DB=path.join(dir,'missing.sqlite');
  assert.throws(()=>listActors(process.env,{scope:'nightly'}),/authn|ENOENT|database/u);
  process.env.TOMORROW_AUTHN_DB=previous;
  process.env.TOMORROW_AUTHN_ENABLED='0';
});
