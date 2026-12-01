import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tomorrow-t25-routing-'));
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.LEGACY_STORE_DIR = path.join(dir, 'legacy');
process.env.SCHEDULER_ENABLED = '0';
delete process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED;
const { publishCandidate, readRoutedTasks, getPublishedSource, candidatePipelineEnabled } = await import('./candidatePipeline.js');
const { ensureSqlite } = await import('../store/sqlite.js');
const { listCandidates } = await import('./admission.js');
const now = Date.parse('2035-01-01T12:00:00Z');
const authority = new Map();
const taskStore = { tasks: { get: id => authority.get(id) || null, list() { throw new Error('must not list tasks'); } } };
const make = (id, extra = {}) => ({ actor: 'owner-a', sourceKind: 'plan', sourceId: id, source: { id: 'run:' + id },
  target: { type: 'task', id: 'task-' + id }, now,
  payload: { fact: '原文 ' + id, evidences: [{ text: '证据原文', observedAt: new Date(now - 100).toISOString() }], freshUntil: new Date(now + 1000).toISOString() }, ...extra });
const remember = input => authority.set(input.target.id, { id: input.target.id, taskType: 'plan', status: 'succeeded', result: { title: input.payload.fact, runId: input.sourceId } });
const count = (table, actor) => ensureSqlite().prepare('SELECT COUNT(*) AS n FROM ' + table + ' WHERE actor=?').get(actor).n;

after(() => { globalThis.__todaySqlite?.close(); delete globalThis.__todaySqlite; fs.rmSync(dir, { recursive: true, force: true }); });

test('default disabled and explicit 0 perform no new storage IO', () => {
  assert.equal(candidatePipelineEnabled(), false);
  assert.deepEqual(publishCandidate(make('off')), { ok: true, enabled: false });
  assert.deepEqual(readRoutedTasks({ actor: 'owner-a', taskStore }), { ok: true, enabled: false, tasks: [] });
  assert.equal(fs.existsSync(process.env.STORE_DATA_DIR), false);
  process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED = '0';
  assert.deepEqual(getPublishedSource({ actor: 'a', sourceKind: 'plan', sourceId: 'x' }), { ok: true, enabled: false, publication: null });
  assert.equal(fs.existsSync(process.env.STORE_DATA_DIR), false);
  process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED = '1';
});

test('admission rejection writes no candidate, receipt or queue; explicit reasons survive', () => {
  for (const [change, reason] of [[{ fact: '' }, 'empty_fact'], [{ evidences: [] }, 'no_evidence'], [{ freshUntil: 'bad' }, 'no_freshness']]) {
    const input = make(reason, { actor: 'invalid-input' });
    input.payload = { ...input.payload, ...change };
    const result = publishCandidate(input);
    assert.equal(result.ok, false); assert.equal(result.reasonCode, reason);
  }
  for (const table of ['tomorrow_admission_candidates','tomorrow_candidate_routes','tomorrow_route_queue']) assert.equal(count(table,'invalid-input'),0);
});

test('atomic publication rolls back admission if queue insert fails; retry does not duplicate', () => {
  const input = make('write-failure', { actor: 'write-failure' });
  const db = ensureSqlite();
  db.exec("CREATE TEMP TRIGGER fail_queue BEFORE INSERT ON tomorrow_route_queue BEGIN SELECT RAISE(ABORT,'injected'); END");
  assert.equal(publishCandidate(input).code, 'candidate_queue.storage_error');
  for (const table of ['tomorrow_admission_candidates','tomorrow_candidate_routes','tomorrow_route_queue']) assert.equal(count(table,input.actor),0);
  db.exec('DROP TRIGGER fail_queue');
  const a = publishCandidate(input), b = publishCandidate(input);
  assert.equal(a.ok,true); assert.equal(b.candidateId,a.candidateId); assert.equal(b.duplicate,true);
  for (const table of ['tomorrow_admission_candidates','tomorrow_candidate_routes','tomorrow_route_queue']) assert.equal(count(table,input.actor),1);
  assert.equal(publishCandidate({ ...input, payload: { ...input.payload, fact: '改写原文' } }).code, 'candidate.conflict');
  const read = getPublishedSource(input);
  assert.deepEqual(read.publication.payload, input.payload);
});

test('refused records never enter delivery queue and replay cannot promote them', () => {
  for (const routeHints of [{ taboo:true },{ suppressed:true },{ duplicateOf:'another' },{ score:0 }]) {
    const input=make(JSON.stringify(routeHints),{actor:'refused',routeHints});
    const first=publishCandidate(input);
    assert.equal(first.ok,false); assert.equal(first.lane,'refuse');
    assert.equal(publishCandidate(input).duplicate,true);
    assert.equal(publishCandidate({...input,routeHints:{score:100}}).code,'candidate.conflict');
  }
  assert.equal(count('tomorrow_route_queue','refused'),0);
  assert.equal(listCandidates({actor:'refused'}).items.length,4); // admitted evidence is audit history, not delivery eligibility
});

test('fast precedes queue, scoped before limit, durable restart, expiry and missing authoritative object fail closed', () => {
  const normal=make('normal'), fast=make('fast',{routeHints:{score:90}}), other=make('foreign',{actor:'owner-b',routeHints:{score:100}});
  for(const input of [normal,fast,other]){remember(input);assert.equal(publishCandidate(input).ok,true);}
  assert.deepEqual(readRoutedTasks({actor:'owner-a',taskStore,now,limit:1}).tasks.map(t=>t.id),[fast.target.id]);
  assert.deepEqual(readRoutedTasks({actor:'owner-b',taskStore,now}).tasks.map(t=>t.id),[other.target.id]);
  globalThis.__todaySqlite.close(); delete globalThis.__todaySqlite; delete globalThis.__todaySqliteReady;
  assert.deepEqual(readRoutedTasks({actor:'owner-a',taskStore,now}).tasks.map(t=>t.id),[fast.target.id,normal.target.id]);
  assert.deepEqual(readRoutedTasks({actor:'owner-a',taskStore,now:now+1000}).tasks,[]);
  authority.delete(fast.target.id);
  authority.get(normal.target.id).result.runId='wrong-run';
  assert.deepEqual(readRoutedTasks({actor:'owner-a',taskStore,now}).tasks,[]);
  assert.deepEqual(readRoutedTasks({actor:'owner-b',taskStore,taskId:normal.target.id,now}).tasks,[]);
});

test('unavailable queue returns explicit failure, never falls back to tasks', () => {
  const db=ensureSqlite();
  db.exec('ALTER TABLE tomorrow_route_queue RENAME TO unavailable_route_queue');
  try { assert.equal(readRoutedTasks({actor:'owner-a',taskStore,now}).code,'candidate_queue.storage_error'); }
  finally { db.exec('ALTER TABLE unavailable_route_queue RENAME TO tomorrow_route_queue'); }
});
