// E4 12 维度自评汇总：映射、未测不算零、主观不打分、覆盖率标签。
import test from 'node:test';
import assert from 'node:assert/strict';
import { score, DIMENSIONS, SCENE_DIM } from './bench12.mjs';

test('12 维度齐全；场景映射只指向已知维度', () => {
  assert.equal(DIMENSIONS.length, 12);
  const ids = new Set(DIMENSIONS.map((d) => d.id));
  for (const dim of Object.values(SCENE_DIM)) assert.ok(ids.has(dim), dim);
});

test('打分：未测为 null 不计入平均；主观维度不打分；总分带覆盖率', () => {
  const out = score({
    evalReport: { cases: [{ scene: 'task_create', pass: true }, { scene: 'task_create', pass: false }, { scene: 'card_trap_taboo', pass: true }, { scene: 'weather', pass: false }] },
    memx: { out: [{ id: 'pref', pass: true }, { id: 'task', pass: true }] },
  });
  const by = Object.fromEntries(out.dims.map((d) => [d.id, d]));
  assert.equal(by.task_execution.score, 66.7);
  assert.equal(by.task_execution.total, 3);
  assert.equal(by.memory.score, 100);
  assert.equal(by.proactive.score, 100);
  assert.equal(by.email.score, null);
  assert.equal(by.email.status, '未测');
  assert.equal(by.published_metrics.status, '主观维度不打分');
  assert.equal(out.coverage, '3/12');
  assert.equal(out.mean, 88.9);
  assert.match(out.label, /^已测 12 个中的 3 个/);
  assert.equal(score({}).mean, null);
});
