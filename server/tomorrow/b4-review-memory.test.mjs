import assert from 'node:assert/strict';
import fs from 'node:fs';
import {registerHooks} from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {createMemoryStore, currentAffirmedFacts} from './memory.js';
import {refresh} from './memoryRefresh.js';
import {correctFact, restoreFact, tabooize} from './memoryTaboo.js';

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'b4-review-memory-'));
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
  const filePath = path.join(dir, 'memory.json');
  let clock = 1000;
  const store = createMemoryStore({filePath, now:() => clock});
  const save = (attrs = {}) => {
    const result = store.save('owner', {scope:'global', text:'本人旧说法', ...attrs});
    assert.equal(result.ok, true, JSON.stringify(result));
    return result.fact;
  };
  return {store, save, filePath, tick:at => { clock = at; },
    bytes:() => fs.readFileSync(filePath, 'utf8'),
    read:() => JSON.parse(fs.readFileSync(filePath, 'utf8')),
    write:state => fs.writeFileSync(filePath, JSON.stringify(state)),
    history:fact => store.getMemoryHistory({actor:'owner', factId:fact.factId})};
}

test('reference read pins a PID lock until its asynchronous consumer finishes', async t => {
  const f = fixture(t), lock = f.filePath + '.lock';
  let finish;
  const waiting = new Promise(resolve => { finish = resolve; });
  const result = f.store.withReferences('owner', ['fact'], async () => {
    await waiting;
    return 'finished';
  });
  try {
    assert.equal(fs.readFileSync(lock, 'utf8'), String(process.pid));
    assert.equal(f.store.save('owner', { scope: 'global', text: '尚在使用中' }).code, 'storage_error');
  } finally { finish(); }
  assert.equal(await result, 'finished');
  assert.equal(fs.existsSync(lock), false);
});

test('insert cannot make a suppressed affirmative visible by changing its text', t => {
  const f = fixture(t);
  const positive = f.save({certainty:'confirmed'});
  f.save({certainty:'denied'});
  const before = f.bytes();
  assert.equal(f.store.insertIntoMemory({actor:'owner', factId:positive.factId, version:1, text:'补充'}).code, 'conflict');
  assert.equal(f.bytes(), before);
  assert.deepEqual(currentAffirmedFacts(f.store.list({actor:'owner', scope:'global'}).items), []);
});

test('an expired denial cannot stand in for the active denial during insert', t => {
  const f = fixture(t);
  f.save({certainty:'confirmed'});
  f.save({certainty:'denied', expiresAt:1100});
  f.tick(1200);
  const active = f.save({certainty:'denied'});
  const before = f.bytes();
  assert.equal(f.store.insertIntoMemory({actor:'owner', factId:active.factId, version:1, text:'补充'}).code, 'conflict');
  assert.equal(f.bytes(), before);
});

for (const [label, damage] of [
  ['empty stored history', state => { state.histories[0].complete = false; state.histories[0].versions = []; }],
  ['history with the wrong owner', state => { state.histories[0].actor = 'other'; }],
  ['out-of-range fact version', state => { delete state.histories; state.facts[0].version = 0; }],
  ['numeric history timestamp', state => { state.histories[0].versions[0].changedAt = 2025; }],
]) {
  test(label + ' fails closed on history read and edit', t => {
    const f = fixture(t), fact = f.save(), state = f.read();
    damage(state);
    f.write(state);
    const before = f.bytes();
    assert.equal(f.history(fact).code, 'storage_error');
    assert.equal(f.store.renameMemory({actor:'owner', factId:fact.factId, title:'新标题'}).code, 'storage_error');
    assert.equal(f.bytes(), before);
  });
}

test('legacy version without an update time never borrows the creation time for a later version', t => {
  const f = fixture(t), fact = f.save(), state = f.read();
  delete state.histories;
  state.facts[0].version = 4;
  delete state.facts[0].updatedAt;
  f.write(state);
  const before = f.bytes(), recovered = f.history(fact);
  assert.equal(recovered.ok, true);
  assert.equal(recovered.complete, false);
  assert.deepEqual(recovered.versions, []);
  assert.equal(f.bytes(), before);
  assert.equal(f.store.renameMemory({actor:'owner', factId:fact.factId, version:4, title:'新标题'}).ok, true);
  assert.deepEqual(f.history(fact).versions.map(entry => entry.version), [5]);
});

test('a denied filesystem read cannot be mistaken for a new store', t => {
  const f = fixture(t), fact = f.save(), before = f.bytes();
  const exists = fs.existsSync, read = fs.readFileSync;
  const existsMock = t.mock.method(fs, 'existsSync', file => file === f.filePath ? false : exists(file));
  const readMock = t.mock.method(fs, 'readFileSync', (file, ...args) => {
    if (file === f.filePath) throw Object.assign(Error('read denied'), {code:'EACCES'});
    return read(file, ...args);
  });
  try {
    assert.equal(f.history(fact).code, 'storage_error');
    assert.equal(f.store.save('owner', {scope:'global', text:'新记录'}).code, 'storage_error');
  } finally {
    readMock.mock.restore();
    existsMock.mock.restore();
  }
  assert.equal(f.bytes(), before);
});

test('refresh, taboo, restore, correction and deletion share the persisted history and CAS', t => {
  const f = fixture(t), first = f.save();
  const {store} = f, id = first.factId, actor = 'owner';
  assert.equal(refresh(store, actor, id, 1, {evidence:'证据', now:1100}).ok, true);
  assert.equal(tabooize(store, actor, id, 2).ok, true);
  assert.equal(restoreFact(store, actor, id, 3).ok, true);
  assert.equal(correctFact(store, actor, id, 4, '已经更正').ok, true);
  const persisted = createMemoryStore({filePath:f.filePath}).getMemoryHistory({actor, factId:id});
  assert.equal(persisted.complete, true);
  assert.deepEqual(persisted.versions.map(v => [v.version, v.op, v.text]), [
    [1,'create',first.text], [2,'update',first.text], [3,'update',first.text],
    [4,'update',first.text], [5,'update','已经更正'],
  ]);
  const before = f.bytes();
  assert.equal(refresh(store, actor, id, 4).code, 'conflict');
  assert.equal(store.remove(actor, id, 4).code, 'conflict');
  assert.equal(f.bytes(), before);
  assert.equal(store.remove(actor, id, 5).ok, true);
  assert.equal(f.history(first).code, 'not_found');
  assert.equal(f.bytes().includes(first.text), false);
});

test('day-state uses the time of the self report across nightly refresh, metadata edits and a real correction', async t => {
  const f = fixture(t);
  const {runNightlyReflection} = await import('./nightlyRunner.js');
  const {readDayState} = await import('./events/state.js');
  const {DatabaseSync} = await import('node:sqlite');
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE tomorrow_day_state(actor,day_key,field,value_json,updated_at); CREATE TABLE tomorrow_events(actor,recorded_at,text,channel,deleted_at)');
  globalThis.__todaySqlite = db;
  const keys = ['TOMORROW_MEMORY_PATH','TOMORROW_NIGHTLY_RUNS_PATH'];
  const saved = keys.map(key => process.env[key]);
  process.env.TOMORROW_MEMORY_PATH = f.filePath;
  process.env.TOMORROW_NIGHTLY_RUNS_PATH = path.join(path.dirname(f.filePath), 'nightly.json');
  t.after(() => {
    db.close(); delete globalThis.__todaySqlite;
    keys.forEach((key,i) => { if (saved[i] === undefined) delete process.env[key]; else process.env[key] = saved[i]; });
  });
  const days = ['2026-11-26','2026-12-01'];
  const original = new Date(days[0] + 'T12:00:00').getTime();
  const tonight = new Date(days[1] + 'T23:00:00').getTime();
  const body = day => {
    const state = readDayState({actor:'owner', dayKey:day, fields:['bodyState']});
    assert.equal(state.ok, true);
    return state.values.bodyState;
  };
  f.tick(original);
  const first = f.save({text:'我头疼', decay:1});
  f.tick(tonight);
  assert.equal(runNightlyReflection({actor:'owner', now:tonight, window:'night'}).ok, true);
  assert.equal(body(days[1]), undefined);
  assert.deepEqual(body(days[0]), {value:'头疼', at:new Date(original).toISOString()});

  // A persisted authority from before evidenceAt shipped has the same version history.
  const old = f.read();
  delete old.facts[0].evidenceAt;
  f.write(old);
  assert.equal(body(days[1]), undefined);
  assert.deepEqual(body(days[0]), {value:'头疼', at:new Date(original).toISOString()});
  assert.equal(f.store.renameMemory({actor:'owner', factId:first.factId, title:'旧自述', version:2}).ok, true);
  assert.equal(refresh(f.store,'owner',first.factId,3,{now:tonight}).ok, true);
  assert.equal(body(days[1]), undefined);
  assert.deepEqual(body(days[0]), {value:'头疼', at:new Date(original).toISOString()});
  const later = new Date(original + 3600000).toISOString();
  db.prepare('INSERT INTO tomorrow_events VALUES (?,?,?,?,?)').run('owner', later, '我没睡好', 'chat', null);
  assert.deepEqual(body(days[0]), {value:'没睡好', at:later});
  db.prepare('DELETE FROM tomorrow_events').run();
  assert.equal(correctFact(f.store,'owner',first.factId,4,'我发烧').ok, true);
  assert.equal(body(days[0]), undefined);
  assert.deepEqual(body(days[1]), {value:'发烧', at:new Date(tonight).toISOString()});
});

test('legacy reports keep their recorded time and an undated compression stays undated until a text edit', t => {
  const f = fixture(t), first = f.save({text:'我头疼'}), state = f.read();
  delete state.facts[0].evidenceAt;
  delete state.histories;
  f.write(state);
  const reports = () => f.store.selfReports('owner', 0, 10000).map(fact => fact.evidenceAt);
  assert.deepEqual(reports(), [first.createdAt]);

  const merged = '我头疼。还有别的记录。';
  const at = new Date(2000).toISOString();
  state.histories = [{actor:'owner', factId:first.factId, complete:true, versions:[
    {version:1, text:first.text, changedAt:first.createdAt, op:'create'},
    {version:2, text:merged, changedAt:at, op:'nightly_compress'},
  ]}];
  Object.assign(state.facts[0], {version:2, text:merged, updatedAt:at});
  f.write(state);
  assert.deepEqual(reports(), []);
  f.tick(3000);
  assert.equal(f.store.renameMemory({actor:'owner', factId:first.factId, title:'旧记录'}).fact.evidenceAt, null);
  assert.deepEqual(reports(), []);
  f.tick(4000);
  assert.equal(f.store.insertIntoMemory({actor:'owner', factId:first.factId, text:'我发烧。'}).ok, true);
  assert.deepEqual(reports(), [new Date(4000).toISOString()]);
});

test('HTTP PATCH requires a readable previous fact at the requested version before recording a change', async t => {
  const f = fixture(t), first = f.save();
  Object.assign(process.env, {
    TOMORROW_AUTHN_ENABLED:'0', TOMORROW_DEMO_ACTOR:'owner', P5_SESSION_SECRET:'b4-review-test',
    TOMORROW_MEMORY_PATH:f.filePath, TOMORROW_CANDIDATE_PIPELINE_ENABLED:'0',
    STORE_DATA_DIR:path.dirname(f.filePath), LEGACY_STORE_DIR:path.dirname(f.filePath),
  });
  const hook = registerHooks({resolve(specifier, context, next) {
    return next(specifier === 'next/server' ? 'next/server.js' : specifier, context);
  }});
  t.after(() => hook.deregister());
  const {memoryRequest} = await import('./memoryHttp.js');
  const {issueSession} = await import('../p5/auth.js');
  const headers = {'x-p5-session':issueSession('owner'), 'content-type':'application/json'};
  const version1 = f.bytes();
  assert.equal(f.store.save('owner', {...first, text:'版本二'}).ok, true);
  const before = f.bytes();
  for (const [label, firstRead, status] of [
    ['transient EIO', () => { throw Object.assign(Error('unavailable'), {code:'EIO'}); }, 503],
    ['changed version', () => version1, 409],
  ]) {
    await t.test(label, async sub => {
      const read = fs.readFileSync;
      let intercepted = false;
      const mock = sub.mock.method(fs, 'readFileSync', (file, ...args) => {
        if (!intercepted && file === f.filePath) {
          intercepted = true;
          return firstRead();
        }
        return read(file, ...args);
      });
      const request = new Request('http://test.local/memory/' + first.factId, {
        method:'PATCH', headers, body:JSON.stringify({mode:'insert', text:'不应追加', version:2}),
      });
      const response = await memoryRequest(request, 'PATCH', first.factId);
      mock.mock.restore();
      assert.equal(intercepted, true);
      assert.equal(response.status, status);
      assert.equal(f.bytes(), before);
    });
    // Each fault injection starts from the same committed version.
    fs.writeFileSync(f.filePath, before);
  }
  globalThis.__todaySqlite?.close?.();
  delete globalThis.__todaySqlite;
});
