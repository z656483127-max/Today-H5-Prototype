import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'b4-review-automation-'));
const file = path.join(dir, 'automations.json');
Object.assign(process.env, { STORE_BACKEND:'sqlite', STORE_DATA_DIR:dir, P5_STORE_PATH:path.join(dir,'app.sqlite'),
  LEGACY_STORE_DIR:path.join(dir,'legacy'), TOMORROW_AUTHN_ENABLED:'1', TOMORROW_AUTOMATION_PATH:file,
  TOMORROW_CANDIDATE_PIPELINE_ENABLED:'1', SCHEDULER_ENABLED:'0' });
const { storeForOwner } = await import('./authn/ownerStore.js');
const { fireAutomation, dueAutomations } = await import('./automationScheduler.js');
const { readRoutedTasks, readCandidateReceipts } = await import('./candidatePipeline.js');
const { ensureSqlite } = await import('../store/sqlite.js');
const dayOne = new Date(2026, 11, 1, 12).getTime(), dayTwo = new Date(2026, 11, 2, 12).getTime();
const iso = time => new Date(time).toISOString();
const state = () => JSON.parse(fs.readFileSync(file, 'utf8')).automations[0];
const save = row => fs.writeFileSync(file, JSON.stringify({version:1, automations:[row]}));
const fire = (row, now = dayOne) => fireAutomation({actor:row.actor, id:row.id, now});
const routed = (row, now = dayOne) => readRoutedTasks({actor:row.actor, taskStore:storeForOwner(row.actor), now});
const receipts = row => readCandidateReceipts({actor:row.actor}).items;
function setup(name, result = {}) {
  const row = {id:name, actor:'owner-'+name, taskId:'task-'+name, enabled:true, notifyPolicy:'always',
    schedule:{type:'daily', time:'09:00'}, lastTriggeredAt:null};
  const tasks = storeForOwner(row.actor).tasks;
  assert.equal(tasks.create({id:row.taskId, name, taskType:'plan', status:'queued'}).ok, true);
  const lease = tasks.claimQueued({taskId:row.taskId, now:dayOne, leaseMs:60000, workerId:'review'});
  assert.equal(tasks.finishRun({taskId:row.taskId, leaseToken:lease.lease_token, status:'succeeded', now:dayOne,
    result:{title:name, items:[{what:name}], evidence:{occurredAt:iso(dayOne-1000), quotes:[name]},
      freshUntil:iso(dayTwo + 3600000), ...result}}).ok, true);
  save(row);
  return row;
}
function editResult(row, changes) {
  const task = storeForOwner(row.actor).tasks.get(row.taskId);
  assert.equal(ensureSqlite().prepare('UPDATE tasks SET result_json=? WHERE id=? AND owner_id=?')
    .run(JSON.stringify({...task.result,...changes}), row.taskId, row.actor).changes, 1);
}
function interruptFinalWrite(row) {
  const rename = fs.renameSync;
  let writes = 0;
  fs.renameSync = function (from, to) {
    if (to === file && ++writes === 2) throw Error('injected receipt rename failure');
    return rename.call(this, from, to);
  };
  try { assert.equal(fire(row).code, 'automation.storage_error'); } finally { fs.renameSync = rename; }
  assert.ok(state().pendingFire);
  assert.equal(receipts(row).length, 1);
}
after(() => { globalThis.__todaySqlite?.close(); fs.rmSync(dir, {recursive:true,force:true}); });

test('admission rejection releases an unpublished occurrence for corrected authoritative evidence', () => {
  const row = setup('repair-evidence', {evidence:null});
  assert.equal(fire(row).code, 'candidate.refused');
  assert.equal(receipts(row).length, 0);
  editResult(row, {evidence:{occurredAt:iso(dayOne-1000), quotes:[row.id]}});
  const retry = fire(row);
  assert.equal(retry.ok, true, JSON.stringify(retry));
  assert.equal(routed(row).tasks.length, 1);
});

test('a durable refusal for yesterday never blocks the next daily occurrence', () => {
  const row = setup('daily-refusal', {freshUntil:iso(dayOne)});
  assert.equal(fire(row).code, 'candidate.refused');
  assert.equal(fire(row).code, 'candidate.refused');
  editResult(row, {freshUntil:iso(dayTwo+3600000)});
  const next = fire(row, dayTwo);
  assert.equal(next.ok, true, JSON.stringify(next));
  assert.deepEqual(receipts(row).map(x => x.lane), ['queue','refuse']);
});

test('cross-day recovery commits today and leaves the interrupted previous occurrence unconfirmed', () => {
  const row = setup('daily-interrupted');
  interruptFinalWrite(row);
  assert.deepEqual(routed(row).tasks, []);
  assert.deepEqual(dueAutomations({actor:row.actor, now:dayTwo}).map(x=>x.id), [row.id]);
  const next = fire(row, dayTwo);
  assert.equal(next.ok, true, JSON.stringify(next));
  assert.equal(state().dispatches.length, 1);
  assert.equal(state().dispatches[0].candidateId, next.dispatched.candidateId);
  assert.equal(state().dispatches[0].sourceId, 'automation:'+row.id+':daily:2026-12-02');
  assert.equal(receipts(row).length, 2);
  assert.equal(fire(row, dayTwo).duplicate, true);
  assert.deepEqual(dueAutomations({actor:row.actor, now:dayOne}), []);
  assert.deepEqual(routed(row, dayTwo).tasks.map(x=>x.id), [row.taskId]);
  assert.deepEqual(routed(row, dayOne).tasks, [], 'a read before today’s commit cannot see either occurrence');
});

test('a damaged pending payload cannot publish different evidence, and restoring it recovers the original intent', () => {
  const row = setup('pending-damage');
  const db = ensureSqlite();
  db.exec("CREATE TEMP TRIGGER interrupted_queue BEFORE INSERT ON tomorrow_route_queue BEGIN SELECT RAISE(ABORT,'interruption'); END");
  try { assert.equal(fire(row).code, 'candidate_queue.storage_error'); } finally { db.exec('DROP TRIGGER interrupted_queue'); }
  const saved = state();
  const damaged = structuredClone(saved);
  damaged.pendingFire.payload.fact = 'different text from a damaged state file';
  save(damaged);
  assert.equal(fire(row).ok, false);
  assert.equal(receipts(row).length, 0);
  save(saved);
  assert.equal(fire(row).ok, true);
  assert.equal(routed(row).tasks.length, 1);
});

test('automation provenance takes precedence over a coincident current run ID', () => {
  const id = 'coincident-ids';
  const row = setup(id, {runId:'automation:'+id+':daily:2026-12-01'});
  interruptFinalWrite(row);
  assert.deepEqual(routed(row).tasks.map(x=>x.id), []);
  assert.equal(fire(row).duplicate, true);
  assert.deepEqual(routed(row).tasks.map(x=>x.id), [row.taskId]);
  save({...state(), enabled:false});
  assert.deepEqual(routed(row).tasks.map(x=>x.id), []);
});

test('a staged SQLite publication that expired during a write interruption stays unconfirmed', () => {
  const row = setup('expiry-after-interruption', {freshUntil:iso(dayOne+1000)});
  interruptFinalWrite(row);
  assert.equal(fire(row, dayOne+1000).code, 'candidate.refused');
  assert.equal(state().lastTriggeredAt, null);
  assert.equal(receipts(row).length, 1);
  assert.deepEqual(routed(row, dayOne+1000).tasks, []);
});

test('a malformed dispatch journal fails before a new SQLite publication can be created', () => {
  const row = setup('damaged-receipts');
  save({...row, dispatches:{}});
  assert.equal(fire(row).ok, false);
  assert.equal(receipts(row).length, 0);
  assert.equal(state().pendingFire, undefined);
});

test('a committed automation requires a matching lane and a receipt already effective at read time', () => {
  const row = setup('receipt-binding');
  const committed = fire(row);
  assert.equal(committed.ok, true);
  assert.deepEqual(routed(row, dayOne-1000).tasks.map(x=>x.id), []);
  const wrongLane = state();
  wrongLane.dispatches[0].lane = 'fast';
  save(wrongLane);
  assert.deepEqual(routed(row).tasks.map(x=>x.id), []);
});

test('a changed authoritative result can restart an unpublished intent and cannot rewrite a published intent', () => {
  const row = setup('changing-evidence');
  const db = ensureSqlite();
  db.exec("CREATE TEMP TRIGGER interrupted_queue BEFORE INSERT ON tomorrow_route_queue BEGIN SELECT RAISE(ABORT,'interruption'); END");
  try { assert.equal(fire(row).code, 'candidate_queue.storage_error'); } finally { db.exec('DROP TRIGGER interrupted_queue'); }
  editResult(row, {title:'corrected before any SQLite publication'});
  interruptFinalWrite(row);
  editResult(row, {title:'changed after the SQLite publication'});
  assert.equal(fire(row).code, 'automation.pending_conflict');
  assert.deepEqual(routed(row).tasks, []);
  assert.equal(receipts(row).length, 1);
  assert.equal(fire(row, dayTwo).ok, true);
  assert.equal(routed(row, dayTwo).tasks[0].result.title, 'changed after the SQLite publication');
});

test('an interrupted commit cannot confirm a durable route after its queue entry is lost', () => {
  const row = setup('interrupted-damaged-queue');
  interruptFinalWrite(row);
  const db = ensureSqlite();
  const saved = db.prepare('SELECT * FROM tomorrow_route_queue WHERE actor=?').get(row.actor);
  assert.equal(db.prepare('DELETE FROM tomorrow_route_queue WHERE actor=?').run(row.actor).changes, 1);
  assert.equal(fire(row).ok, false);
  assert.equal(state().lastTriggeredAt, null);
  assert.deepEqual(routed(row).tasks, []);
  db.prepare('INSERT INTO tomorrow_route_queue(candidate_id,actor,lane,target_type,target_id,queued_at) VALUES(?,?,?,?,?,?)')
    .run(saved.candidate_id,saved.actor,saved.lane,saved.target_type,saved.target_id,saved.queued_at);
  assert.equal(fire(row).dispatched.candidateId, saved.candidate_id);
  assert.equal(routed(row).tasks.length, 1);
});
