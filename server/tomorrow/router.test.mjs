import test from 'node:test';
import assert from 'node:assert/strict';
import { createRouteQueue, routeCandidate, routeCandidates } from './router.js';

const NOW = Date.parse('2026-12-01T09:00:00Z');
const candidate = (fields = {}) => ({ id: 'candidate-1', fact: '原文', freshUntil: NOW + 1, ...fields });

test('routing requires an explicit clock and rejects invalid rules without consulting the wall clock', (t) => {
  t.mock.method(Date, 'now', () => { throw new Error('wall clock accessed'); });
  for (const now of [undefined, null, false, NaN, Infinity, 'garbage', 8.64e15 + 1]) {
    assert.equal(routeCandidate(candidate(), { now }).reasonCode, 'refused_invalid_context');
  }
  for (const rules of [{ fastScore: NaN }, { queueScore: -1 }, { fastScore: 101 }, { queueScore: 90, fastScore: 80 }]) {
    assert.equal(routeCandidate(candidate({ score: 99 }), { now: NOW, rules }).lane, 'refuse');
  }
  assert.equal(routeCandidate(candidate(), { now: NOW }).lane, 'queue');
  assert.equal(routeCandidate(candidate(), { now: new Date(NOW).toISOString() }).lane, 'queue');
});

test('all hard refusal flags obey the complete reason ordering and normalization limits', () => {
  const input = candidate({ taboo: true, suppressed: true, duplicateOf: 'earlier', freshUntil: NOW, score: 1, quality: 'high' });
  const route = () => routeCandidate(input, { now: NOW }).reasonCode;
  assert.equal(route(), 'refused_taboo');
  input.taboo = false;
  assert.equal(route(), 'refused_suppressed');
  input.suppressed = false;
  assert.equal(route(), 'refused_duplicate');
  input.duplicateOf = '';
  assert.equal(route(), 'refused_stale');
  input.freshUntil = NOW + 1;
  assert.equal(route(), 'refused_low_quality');
  assert.equal(routeCandidate(candidate({ fact: '字'.repeat(32768) }), { now: NOW }).lane, 'queue');
  assert.equal(routeCandidate(candidate({ fact: '字'.repeat(32769) }), { now: NOW }).reasonCode, 'refused_invalid');
  for (const freshUntil of [null, false, [], {}, NaN, Infinity, '']) {
    assert.equal(routeCandidate(candidate({ freshUntil }), { now: NOW }).reasonCode, 'refused_invalid');
  }
});

test('queue ingress and read snapshots cannot be mutated into refused work', () => {
  const queue = createRouteQueue();
  const result = routeCandidate(candidate(), { now: NOW });
  assert.equal(queue.enqueue(result), true);
  result.lane = 'refuse';
  result.candidateId = 'injected';
  const copy = queue.list();
  copy[0].lane = 'fast';
  copy[0].confidence = NaN;
  assert.deepEqual(queue.list(), [{ candidateId: 'candidate-1', lane: 'queue', reasonCode: 'queue_normal', confidence: 0 }]);
  for (const value of [null, { lane: 'queue', candidateId: 'bad' }, { ...copy[0], lane: 'refuse' }]) {
    assert.equal(queue.enqueue(value), false);
  }
  const results = routeCandidates([candidate()], { now: NOW, queue: { enqueue: (r) => { r.lane = 'refuse'; } } });
  assert.equal(results[0].lane, 'queue', 'downstream writes cannot overwrite the decision');
});

test('sparse batches retain explicit rejected entries and frozen inputs stay unchanged', () => {
  const valid = Object.freeze(candidate());
  const input = Object.freeze([, valid]);
  const rules = Object.freeze({ fastScore: 80 });
  const results = routeCandidates(input, { now: NOW, rules });
  assert.equal(results.length, 2);
  assert.equal(results[0].reasonCode, 'refused_invalid');
  assert.equal(results[1].lane, 'queue');
});
