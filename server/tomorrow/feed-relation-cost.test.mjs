import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'feed-relations-'));
Object.assign(process.env, {
  STORE_BACKEND: 'json', STORE_DATA_DIR: dir, LEGACY_STORE_DIR: path.join(dir, 'legacy'),
  TOMORROW_RELATIONS_PATH: path.join(dir, 'relations.json'),
  TOMORROW_STATE_PATH: path.join(dir, 'state.json'), TOMORROW_AUTHN_ENABLED: '0',
});
const { after } = await import('node:test');
after(() => { globalThis.__todaySqlite?.close(); delete globalThis.__todaySqlite; fs.rmSync(dir, { recursive: true, force: true }); });
const { createRelationStore } = await import('./relationGraph.js');
const { readJudgedFeed } = await import('./readModels/feed.js');
const { createFeedbackStore } = await import('./feedback.js');
const { feedRelationAdvice, relationCostOf, relationCostNodes } = await import('./application/relationCost.js');
const actor = 'beta01';
const task = { id: 'relation-task', name: '与小周沟通安排', description: '小周的安排', status: 'succeeded',
  disposition: 'pending', taskType: 'plan', result: { title: '小周沟通事项', items: [] } };
const graph = createRelationStore();
const feedback = createFeedbackStore();
function add(role, depth, owner = actor) {
  const r = graph.upsert(owner, { from: role, to: '小周', kind: 'fact', depth });
  assert.ok(r.ok, JSON.stringify(r));
}
function clear() { fs.rmSync(process.env.TOMORROW_RELATIONS_PATH, { force: true }); }
function read(owner = actor, overrides = {}) {
  return readJudgedFeed({ actor: owner, all: [task], tasks: [task], scene: 'work',
    suppressionRules: [], explicitState: { capacity: 'ok', context: 'work', timing: 'yes' },
    fbSnapshot: feedback.fresh(), ...overrides }, new Map()).items[0];
}

test('production feed reads actor relations: core, peripheral and missing have visible differences', () => {
  clear(); const none = read(); assert.ok(none);
  add('爸爸', 'core'); const core = read();
  assert.match(core.reason, /关系=爸爸（小周） \/ 深度=core/);
  assert.equal(core.judgment.form, 'full');
  clear(); add('爸爸', 'peripheral'); const peripheral = read();
  assert.equal(peripheral.judgment.form, 'one');
  assert.notEqual(core.reason, none.reason);
  assert.notEqual(peripheral.reason, none.reason);
  assert.match(peripheral.reason, /深度=peripheral/);
});

test('another account graph cannot affect the same feed task', () => {
  clear(); const before = read('beta05');
  add('爸爸', 'core');
  assert.deepEqual(read('beta05'), before);
});

test('conflicting categories are unknown and narrow presentation', () => {
  clear(); add('爸爸', 'core'); add('客户', 'core');
  const card = read();
  assert.equal(card.judgment.form, 'one');
  const reason = card.judgment.reasons.find(r => r.code === 'RELATION_EVIDENCE');
  assert.equal(reason.basis, 'conflicting_evidence');
  assert.match(reason.text, /待核对/);
  const advice = feedRelationAdvice({ text: task.name, edges: Object.values(graph.grouped(actor).groups).flat() });
  assert.equal(advice.category, 'unknown');
});

test('core business stays concise and existing push semantics remain identical', () => {
  clear(); add('客户', 'core');
  assert.equal(read().judgment.form, 'one');
  assert.match(read().reason, /商务信息需谨慎/);
  const edges = [{ from: '客户', to: '小周', kind: 'fact', depth: 'core' }];
  assert.deepEqual(relationCostNodes(edges), [{ name: '小周', category: 'business' }]);
  assert.deepEqual(relationCostOf({ text: task.name, relations: relationCostNodes(edges) }),
    relationCostOf({ text: task.name, relations: relationCostNodes(edges.map(e => ({...e, depth:'peripheral'}))) }));
});

test('explicit mute, suppression, defer and completed disposition remain authoritative', () => {
  clear(); add('爸爸', 'core');
  const muted = { ...feedback.fresh(), getTaskState: () => ({ state: 'muted' }) };
  assert.equal(read(actor, { fbSnapshot: muted }), undefined);
  const rule = { id:'block-fixture', actor, scope:'task', taskId:task.id, reason:'用户禁提',
    createdAt:new Date().toISOString(), expiresAt:new Date(Date.now()+60000).toISOString(), revokedAt:null };
  const suppressed = read(actor, { suppressionRules:[rule] });
  assert.equal(suppressed.decision, 'skip');
  assert.equal(suppressed.suppressed, true);
  assert.doesNotMatch(suppressed.reason, /核心家庭/);
  const deferredTask = { ...task, disposition: 'deferred' };
  const deferred = read(actor, { all:[deferredTask], tasks:[deferredTask] });
  assert.equal(deferred.decision, 'later');
  assert.doesNotMatch(deferred.reason, /RELATION|核心家庭/);
  const doneTask = { ...task, disposition: 'done' };
  assert.equal(read(actor, { all:[doneTask], tasks:[doneTask] }).judgment.form, 'one');
});

test('user-facing role aliases retain their original relationship evidence', () => {
  clear(); add('我爸', 'core');
  const card = read();
  assert.equal(card.judgment.form, 'full');
  assert.ok(card.reason.includes('关系=我爸（小周） / 深度=core'));
});

test('a corrupt relationship graph fails explicitly instead of presenting unverified evidence', () => {
  fs.writeFileSync(process.env.TOMORROW_RELATIONS_PATH, 'broken');
  assert.throws(() => read(), /无法读取关系证据/);
  clear();
});

test('production actorId-to-name fact edges participate without inventing a role or exposing owner IDs', () => {
  clear();
  const owner = 'own-fixture-beta05';
  const edge = {from:owner, to:'王总', kind:'fact', depth:'core'};
  assert.ok(graph.upsert(owner, edge).ok);
  const meeting = {...task, name:'跟王总开会', description:'讨论王总的安排', result:{title:'王总会议事项', items:[]}};
  const card = read(owner, {all:[meeting], tasks:[meeting]});
  assert.equal(card.judgment.form, 'one');
  const evidence = card.judgment.reasons.find(row => row.code === 'RELATION_EVIDENCE');
  assert.ok(evidence);
  assert.match(evidence.text, /王总.*core/u);
  assert.doesNotMatch(evidence.text, /own-fixture|爸爸|客户/u);
  assert.equal(feedRelationAdvice({text:meeting.name, edges:[{...edge,kind:'intent'}]}), null);
  assert.equal(feedRelationAdvice({text:'无关安排', edges:[edge]}), null);
  assert.equal(read('beta-other', {all:[meeting],tasks:[meeting]}).judgment.reasons.some(r => r.code === 'RELATION_EVIDENCE'), false);
  assert.equal(relationCostNodes([edge]).length, 0, 'legacy push interpretation remains unchanged');
  clear();
});
