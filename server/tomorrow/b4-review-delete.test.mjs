import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'b4-delete-review-'));
Object.assign(process.env, {STORE_BACKEND:'sqlite', STORE_DATA_DIR:dir, P5_STORE_PATH:path.join(dir,'app.sqlite'),
  LEGACY_STORE_DIR:path.join(dir,'legacy'), TOMORROW_CANDIDATE_PIPELINE_ENABLED:'0'});
const { createMemoryStore } = await import('./memory.js');
const { deleteMemory } = await import('./memory/delete.js');
const { recordMemorySaved } = await import('./events/ingest.js');
const { runNightlyReflection, rollbackNightly } = await import('./nightlyRunner.js');
const { ensureSqlite } = await import('../store/sqlite.js');
const db = ensureSqlite();
const now = new Date(2026, 11, 1, 23).getTime();
after(() => { db.close(); fs.rmSync(dir, {recursive:true,force:true}); });

function fixture(actor) {
  const memory = path.join(dir,actor+'.json');
  process.env.TOMORROW_MEMORY_PATH = memory;
  process.env.TOMORROW_NIGHTLY_RUNS_PATH = path.join(dir,actor+'.runs.json');
  const store = createMemoryStore({filePath:memory, now:()=>now});
  const add = (text, fields={}) => {
    const result = store.save(actor, {scope:'theme', theme:'topic', text, ...fields});
    assert.equal(result.ok, true);
    return result.fact;
  };
  return {store,add,memory,run:()=>runNightlyReflection({actor,now,window:'night'})};
}
function project(actor, fact) {
  const result = recordMemorySaved({actor,fact});
  assert.equal(result.ok, true);
  return result.eventId;
}
const event = (actor,id) => db.prepare('SELECT text,deleted_at FROM tomorrow_events WHERE actor=? AND event_id=?').get(actor,id);
const activeLinks = (actor,id) => db.prepare(`SELECT COUNT(*) AS n FROM tomorrow_projections p JOIN tomorrow_events e USING(event_id)
  WHERE e.actor=? AND p.target='memory' AND p.target_id=? AND p.removed_at IS NULL`).get(actor,id).n;

for (const force of [false,true]) {
  test('compressed source requires rollback before explicit deletion with '+(force?'clear':'version'), () => {
    const actor = 'compressed-'+force, {store,add,memory,run} = fixture(actor);
    const facts = ['one','two','three','unique-source-'+force].map(text => add(text));
    const fact = facts[3], eventId = project(actor,fact), first = run();
    assert.ok(first.ok);
    const before = fs.readFileSync(memory);
    const options = force ? {force:true} : {version:fact.version};
    const denied = deleteMemory(store,actor,fact.factId,options);
    assert.equal(denied.code, 'conflict', JSON.stringify(denied));
    assert.match(denied.message, /回滚/);
    assert.equal(activeLinks(actor,fact.factId), 1);
    assert.equal(event(actor,eventId).text, fact.text);
    assert.deepEqual(fs.readFileSync(memory), before);
    assert.equal(deleteMemory(store,'other-owner',fact.factId,options).code, 'not_found');
    db.exec("CREATE TEMP TRIGGER no_projection_changes BEFORE UPDATE ON tomorrow_events BEGIN SELECT RAISE(ABORT,'unexpected projection write'); END");
    try { assert.equal(deleteMemory(store,actor,fact.factId,options).code, 'conflict'); }
    finally { db.exec('DROP TRIGGER no_projection_changes'); }
    assert.ok(rollbackNightly({actor,rollbackToken:first.run.rollbackToken}).ok);
    assert.ok(deleteMemory(store,actor,fact.factId,options).ok);
    assert.equal(fs.readFileSync(memory,'utf8').includes(fact.text), false);
    assert.equal(activeLinks(actor,fact.factId), 0);
    assert.equal(event(actor,eventId).text, null);
    assert.equal(rollbackNightly({actor,rollbackToken:first.run.rollbackToken}).ok, false);
  });
}

test('expired source without a projection still has owner-specific recoverable content', () => {
  const actor = 'expired', {store,add,run} = fixture(actor);
  const source = add('expired source',{expiresAt:now-1});
  const first = run();
  assert.ok(first.ok);
  assert.equal(deleteMemory(store,actor,source.factId,{force:true}).code, 'conflict');
  assert.equal(deleteMemory(store,'other-owner',source.factId,{force:true}).code, 'not_found');
  assert.ok(rollbackNightly({actor,rollbackToken:first.run.rollbackToken}).ok);
  assert.ok(deleteMemory(store,actor,source.factId,{force:true}).ok);
});

test('an actual JSON deletion with a failed SQLite commit can still finish on retry', () => {
  const actor = 'sqlite-interruption', {store,add,memory} = fixture(actor);
  const fact = add('remove after database recovery'), eventId = project(actor,fact);
  const exec = db.exec;
  db.exec = function(sql) {
    if (sql === 'COMMIT') throw Error('injected SQLite commit failure');
    return exec.call(this,sql);
  };
  try { assert.equal(deleteMemory(store,actor,fact.factId,{force:true}).code, 'storage_error'); }
  finally { db.exec = exec; }
  assert.equal(store.get(actor,fact.factId).code, 'not_found');
  assert.deepEqual(JSON.parse(fs.readFileSync(memory)).pendingProjectionDeletes, [{actor,factId:fact.factId}]);
  assert.equal(deleteMemory(store,'other-owner',fact.factId,{force:true}).code, 'not_found');
  assert.equal(activeLinks(actor,fact.factId), 1);
  assert.ok(deleteMemory(store,actor,fact.factId,{force:true}).ok);
  assert.equal(activeLinks(actor,fact.factId), 0);
  assert.equal(event(actor,eventId).text, null);
  assert.equal(JSON.parse(fs.readFileSync(memory)).pendingProjectionDeletes, undefined);
});

test('an unrelated deletion invalidating the shared receipt cannot authorize deleting another compressed source', () => {
  const actor = 'two-topics', {store,add,memory,run} = fixture(actor);
  const topic = theme => [0,1,2,3].map(i => add(theme+'-'+i,{theme}));
  const first = topic('first'), second = topic('second'), source = second[3];
  const eventId = project(actor,source);
  assert.ok(run().ok);
  assert.ok(deleteMemory(store,actor,first[0].factId,{force:true}).ok);
  assert.match(store.get(actor,second[0].factId).fact.text, /second-3/);
  const bytes = fs.readFileSync(memory);
  assert.equal(JSON.parse(bytes).nightlyRuns[0].status, 'invalidated');
  assert.equal(deleteMemory(store,actor,source.factId,{force:true}).code, 'conflict');
  assert.deepEqual(fs.readFileSync(memory), bytes);
  assert.equal(activeLinks(actor,source.factId), 1);
  assert.equal(event(actor,eventId).text, source.text);
});

test('an interruption after SQLite commit can finish its JSON receipt without an active link', () => {
  const actor = 'cleanup-interruption', {store,add,memory} = fixture(actor);
  const fact = add('projected deletion'), eventId = project(actor,fact);
  const rename = fs.renameSync;
  let writes = 0;
  fs.renameSync = function(from,to) {
    if (to === memory && ++writes === 2) throw Error('injected receipt cleanup failure');
    return rename(from,to);
  };
  try { assert.equal(deleteMemory(store,actor,fact.factId,{version:fact.version}).code, 'storage_error'); }
  finally { fs.renameSync = rename; }
  assert.equal(activeLinks(actor,fact.factId), 0);
  assert.equal(event(actor,eventId).text, null);
  assert.deepEqual(JSON.parse(fs.readFileSync(memory)).pendingProjectionDeletes, [{actor,factId:fact.factId}]);
  assert.ok(deleteMemory(store,actor,fact.factId,{version:fact.version}).ok);
  assert.equal(JSON.parse(fs.readFileSync(memory)).pendingProjectionDeletes, undefined);
});
