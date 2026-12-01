// 批次 3 补充反例；冻结 DSH 文件保持原样。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rewriteRecipe } from './recipeRewrite.js';
import { SCENES } from './sceneContext.js';
import { FORMS } from './briefForm.js';
import { bundlePlan } from './midLoop.js';

const NOW = Date.parse('2026-12-01T12:00:00.000Z');
const event = (identity_key, extra = {}) => ({ identity_key, channel: 'memory', recorded_at: NOW - 1000, ...extra });

test('B3 recipe: all scenes accept id-only candidates without inventing text or normalizing ids', () => {
  for (const scene of SCENES) {
    const result = rewriteRecipe({ actor: 'owner', scene, candidates: [{ id: ' original-id ' }], now: NOW });
    assert.equal(result.ok, true);
    assert.equal(result.recipe.slots[0].candidateId, ' original-id ');
    assert.ok(FORMS.includes(result.recipe.slots[0].form));
    assert.equal(result.recipe.slots[0].text, undefined);
    assert.equal(result.recipe.fallback, undefined);
  }
});

test('B3 recipe: invalid entries and duplicate conflicts retain independent valid candidates with reasons', () => {
  for (const args of [null, undefined, false, []]) {
    assert.equal(rewriteRecipe(args).code, 'recipe.invalid_scene');
  }
  const result = rewriteRecipe({ scene: 'work', now: NOW, candidates: [
    { id: 'same', fact: '第一条事实' }, false, { id: 42 }, [],
    { id: 'same', fact: '冲突事实' }, { id: 'other', fact: '' },
  ] });
  assert.deepEqual(result.recipe.slots, [
    { candidateId: 'same', form: 'full', order: 0, text: '第一条事实' },
    { candidateId: 'other', form: 'full', order: 1 },
  ]);
  assert.match(result.recipe.fallback.reason, /3 条候选缺少合法 id/);
  assert.match(result.recipe.fallback.reason, /1 条候选 id 重复/);
  for (const candidates of ['unexpected', 42, {}]) {
    const malformed = rewriteRecipe({ scene: 'work', candidates, now: NOW });
    assert.deepEqual(malformed.recipe.slots, []);
    assert.equal(malformed.recipe.fallback.code, 'invalid_candidates');
    assert.ok(malformed.recipe.fallback.reason);
  }
});

test('B3 recipe: frozen input works and invoking it never consults clock or randomness', () => {
  const args = Object.freeze({ actor: 'owner', scene: 'commute', now: NOW,
    candidates: Object.freeze([Object.freeze({ id: 'frozen', fact: ' 保留事实 ' })]) });
  const originalNow = Date.now;
  const originalRandom = Math.random;
  try {
    Date.now = () => { throw new Error('clock read'); };
    Math.random = () => { throw new Error('random read'); };
    assert.deepEqual(rewriteRecipe(args), rewriteRecipe(args));
    assert.equal(rewriteRecipe(args).recipe.slots[0].form, 'conclusion');
    assert.equal(rewriteRecipe(args).recipe.slots[0].text, '保留事实');
  } finally {
    Date.now = originalNow;
    Math.random = originalRandom;
  }
  assert.equal(args.candidates[0].fact, ' 保留事实 ');
});

test('B3 bundle: absent, placeholder, internal and opaque keys cannot manufacture a relation', () => {
  const keys = ['misc|2026-12-01|1', ' MISC |2026-12-01', '||||feedback:xyz',
    'feedback:abc123|2026-12-01', 'evt-0123456789abcdef|2026-12-01', '0123456789abcdef|2026-12-01',
    '93e938bd-a8d3-4097-bc43-d60900b62e6c|2026-12-01'];
  const plan = bundlePlan({ now: NOW, events: keys.flatMap((key) => [event(key), event(key)]) });
  assert.deepEqual(plan.bundles, []);
});

test('B3 bundle: a topic matching a person name is not evidence for merging two groups', () => {
  const plan = bundlePlan({ now: NOW, events: [
    event('面谈安排|王总'), event('面谈安排|王总'),
    event('王总|2026-12-01'), event('王总|2026-12-01'),
  ] });
  assert.equal(plan.bundles.length, 2);
  assert.ok(plan.bundles.every((bundle) => bundle.count === 2));
  assert.equal(plan.bundles.filter((bundle) => bundle.person === '王总').length, 1);
  assert.equal(plan.bundles.filter((bundle) => bundle.person === '').length, 1);
});

test('B3 bundle: contradictory person tags use their common topic, never the first person as a shared fact', () => {
  const plan = bundlePlan({ now: NOW, events: [
    event('会议安排|2026-12-01', { tags: { T2: { value: [{ name: '王总' }] } } }),
    event('会议安排|2026-12-01', { tags: { T2: { value: [{ name: '李总' }] } } }),
  ] });
  assert.equal(plan.bundles.length, 1);
  assert.equal(plan.bundles[0].person, '');
  assert.match(plan.bundles[0].relationReason, /会议安排/);
  assert.doesNotMatch(plan.bundles[0].relationReason, /王总|李总/);
});

test('B3 bundle: machine groups do not displace valid multilingual themes and inputs remain frozen', () => {
  const events = Object.freeze([
    Object.freeze(event('Product launch|2026-12-01')),
    Object.freeze(event('Product launch|2026-12-01')),
    Object.freeze(event('task-planning|2026-12-01')),
    Object.freeze(event('task-planning|2026-12-01')),
    Object.freeze(event('misc|2026-12-01|1')),
    Object.freeze(event('misc|2026-12-01|1')),
  ]);
  const plan = bundlePlan({ now: NOW, events });
  assert.equal(plan.bundles.length, 2);
  assert.match(plan.bundles[0].relationReason, /Product launch/);
  assert.match(plan.bundles[1].relationReason, /task-planning/);
  assert.deepEqual(bundlePlan({ now: NOW, events }), plan);
});
