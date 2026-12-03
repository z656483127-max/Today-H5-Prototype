import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inferSpan } from './application/gapInfer.js';
import { createMemoryStore } from './memory.js';
import { scheduleNightlyReflection, rollbackNightly } from './nightlyRunner.js';
import { tierOf } from './memory/tier.js';
import { retrieveMemory } from './memory/retrieve.js';

const hr = (hour, day = 2) => new Date(2026, 11, day, hour).getTime();
const point = (at, signals) => ({ at, signals });
const infer = (first, last) => inferSpan({ before: point(hr(8), first), after: point(hr(20), last) });

test('持续的跨维度压力支持硬撑假设', () => {
  const result = infer({ body: 1, emotion: 1 }, { body: 1, emotion: 1 });
  assert.equal(result.trajectory, 'straining');
  assert.equal(result.basis.signals.length, 2);
  assert.ok(result.confidence > 0 && result.confidence < 1);
});
test('一致下降支持恢复假设', () => {
  assert.equal(infer({ body: 1, task: 1 }, { body: 0, task: 0 }).trajectory, 'recovering');
});
test('一致升高支持恶化假设', () => {
  assert.equal(infer({ activity: 0, emotion: 0 }, { activity: 1, emotion: 1 }).trajectory, 'worsening');
});
test('相反方向不合成轨迹', () => {
  const result = infer({ body: 1, emotion: 0 }, { body: 0, emotion: 1 });
  assert.equal(result.trajectory, 'unclear');
  assert.equal(result.basis.reason, 'conflicting_signals');
});
test('跨日、倒序、单维、无变化的轻松状态均不推断', () => {
  for (const [beforeAt, afterAt, first, last] of [
    [hr(8), hr(20, 3), { body: 1, task: 1 }, { body: 0, task: 0 }],
    [hr(8), hr(7), { body: 1, task: 1 }, { body: 0, task: 0 }],
    [hr(8), hr(20), { body: 1 }, { body: 0 }],
    [hr(8), hr(20), { body: 0, task: 0 }, { body: 0, task: 0 }],
  ]) assert.equal(inferSpan({ before: point(beforeAt, first), after: point(afterAt, last) }).trajectory, 'unclear');
});

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tomorrow-judgment-span-'));
  const oldMemory = process.env.TOMORROW_MEMORY_PATH;
  const oldJournal = process.env.TOMORROW_NIGHTLY_RUNS_PATH;
  process.env.TOMORROW_MEMORY_PATH = path.join(dir, 'memory.json');
  process.env.TOMORROW_NIGHTLY_RUNS_PATH = path.join(dir, 'journal.json');
  t.after(() => {
    if (oldMemory === undefined) delete process.env.TOMORROW_MEMORY_PATH;
    else process.env.TOMORROW_MEMORY_PATH = oldMemory;
    if (oldJournal === undefined) delete process.env.TOMORROW_NIGHTLY_RUNS_PATH;
    else process.env.TOMORROW_NIGHTLY_RUNS_PATH = oldJournal;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const storeAt = now => createMemoryStore({ now: () => now });
  const save = (at, text, actor = 'owner-a', extra = {}) => {
    const result = storeAt(at).save(actor, { scope: 'global', text, ...extra });
    assert.equal(result.ok, true);
    return result.fact;
  };
  return { storeAt, save };
}

test('夜间真实写入一条带证据索引的 inferred，重复运行及回滚有据', t => {
  const { storeAt, save } = fixture(t);
  const before = save(hr(8), '我太累。今天我心烦。');
  const after = save(hr(20), '我没睡好。现在我有点焦虑。');
  const store = storeAt(hr(21));
  const input = { actor: 'owner-a', now: hr(21) };
  const result = scheduleNightlyReflection(input);
  assert.equal(result.ok, true, JSON.stringify(result));
  const [built] = result.run.built;
  assert.equal(result.run.built.length, 1);
  const { fact } = store.get(input.actor, built.factId);
  assert.equal(fact.certainty, 'inferred');
  assert.match(fact.text, /^（我猜）.*待核对/u);
  assert.deepEqual(fact.inferenceBasis.sourceIds, [before.factId, after.factId]);
  assert.equal(tierOf(fact), 'index');
  assert.equal(retrieveMemory({ facts: [fact], userText: '今天状态复盘' }).items[0].factId, fact.factId);
  assert.equal(store.get('owner-b', fact.factId).ok, false);
  assert.equal(scheduleNightlyReflection(input).duplicate, true);
  assert.deepEqual(scheduleNightlyReflection({ ...input, now: input.now + 1000 }).run.built, []);
  assert.equal(rollbackNightly({ actor: input.actor, rollbackToken: result.run.rollbackToken }).ok, true);
  assert.equal(store.get(input.actor, fact.factId).ok, false);
  assert.equal(store.get(input.actor, before.factId).ok, true);
});

test('夜间不会把过期、别人的点或语义矛盾的两个点入库', t => {
  const { save } = fixture(t);
  save(hr(8), '我太累。今天我心烦。', 'owner-a', { expiresAt: hr(19) });
  save(hr(8), '我太累。今天我心烦。', 'owner-b');
  save(hr(19), '我太累。今天我心烦。', 'owner-a', { certainty: 'inferred' });
  save(hr(20), '我休息充分。今天我更烦躁。');
  assert.deepEqual(scheduleNightlyReflection({ actor: 'owner-a', now: hr(21) }).run.built, []);
});

test('夜间早晚两端方向冲突时不建记忆', t => {
  const { save } = fixture(t);
  save(hr(8), '我太累。今天我开心。');
  save(hr(20), '我休息充分。今天我心烦。');
  assert.deepEqual(scheduleNightlyReflection({ actor: 'owner-a', now: hr(21) }).run.built, []);
});

test('凌晨只复盘昨日同一自然日的早晚，晨窗后推断过期', t => {
  const { save, storeAt } = fixture(t);
  save(hr(8), '我太累。今天我心烦。');
  save(hr(20), '我休息充分。今天我开心。');
  const now = hr(3, 3);
  const result = scheduleNightlyReflection({ actor: 'owner-a', now });
  const [built] = result.run.built;
  const { fact } = storeAt(now).get('owner-a', built.factId);
  assert.equal(fact.inferenceBasis.trajectory, 'recovering');
  assert.equal(fact.expiresAt, hr(6, 3));
  assert.equal(storeAt(hr(6, 3)).get('owner-a', built.factId).ok, false);
});
