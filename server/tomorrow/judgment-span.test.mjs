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
import { buildChatContext } from './memory/chatContext.js';
import { buildFactRetrospective } from './insightL1.js';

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

test('凌晨只复盘昨日同一自然日的早晚，推断活到次日 24:00（够用户醒来确认），之后过期', t => {
  const { save, storeAt } = fixture(t);
  save(hr(8), '我太累。今天我心烦。');
  save(hr(20), '我休息充分。今天我开心。');
  const now = hr(3, 3);
  const result = scheduleNightlyReflection({ actor: 'owner-a', now });
  const [built] = result.run.built;
  const { fact } = storeAt(now).get('owner-a', built.factId);
  assert.equal(fact.inferenceBasis.trajectory, 'recovering');
  // cc 2026-12-07 按 Today「我猜的，等你确认」：原 06:00 过期 = 凌晨 3 点生成、用户起床前就没了
  assert.equal(fact.expiresAt, hr(0, 4));
  assert.equal(storeAt(hr(9, 3)).get('owner-a', built.factId).ok, true, '早上醒来还在，能确认');
  assert.equal(storeAt(hr(0, 4)).get('owner-a', built.factId).ok, false);
});

function inferenceFixture(t) {
  const { storeAt, save } = fixture(t);
  const actor = 'owner-a';
  const before = save(hr(8), '我太累。今天我心烦。');
  save(hr(20), '我休息充分。今天我开心。');
  const result = scheduleNightlyReflection({ actor, now: hr(21) });
  const id = result.run.built[0].factId;
  const store = storeAt(hr(21) + 1000);
  return { actor, before, id, store, save, token: result.run.rollbackToken };
}

function assertInferenceHidden(store, actor, id) {
  assert.equal(store.get(actor, id).code, 'not_found');
  assert.equal(store.getMemoryHistory({ actor, factId: id }).code, 'not_found');
  assert.equal(store.list({ actor, scope: 'global' }).items.some(fact => fact.factId === id), false);
}

test('更正锚点立即撤下推断，回滚不能恢复旧依据', t => {
  const { actor, before, id, store, token } = inferenceFixture(t);
  assert.equal(store.save(actor, { ...before, text: '订正：早上未记录状态。' }).ok, true);
  assertInferenceHidden(store, actor, id);
  assert.equal(rollbackNightly({ actor, rollbackToken: token }).ok, false);
  assert.equal(store.get(actor, before.factId).fact.text, '订正：早上未记录状态。');
});

test('同文否定会永久撤下旧推断，删掉否定条目不恢复推断', t => {
  const { actor, before, id, store, save } = inferenceFixture(t);
  const denial = save(hr(21) + 1000, before.text, actor, { certainty: 'denied' });
  assertInferenceHidden(store, actor, id);
  assert.equal(store.remove(actor, denial.factId, denial.version).ok, true);
  assertInferenceHidden(store, actor, id);
});

test('删除源事实时撤下推断、历史和回滚镜像', t => {
  const { actor, before, id, store, token } = inferenceFixture(t);
  assert.equal(store.remove(actor, before.factId, before.version).ok, true);
  assertInferenceHidden(store, actor, id);
  const snapshot = JSON.parse(fs.readFileSync(process.env.TOMORROW_MEMORY_PATH, 'utf8'));
  assert.equal(snapshot.facts.some(row => row.factId === id), false);
  assert.equal(snapshot.histories.some(row => row.factId === id), false);
  assert.equal(snapshot.nightlyRuns.some(row => row.after.some(fact => fact.factId === id)), false);
  assert.equal(rollbackNightly({ actor, rollbackToken: token }).ok, false);
});

test('锚点标题变更保留证据，改到私有主题撤下全局推断', t => {
  const { actor, before, id, store } = inferenceFixture(t);
  const renamed = store.renameMemory({ actor, factId: before.factId, version: before.version, title: '早间记录' });
  assert.equal(renamed.ok, true);
  assert.equal(store.get(actor, id).ok, true);
  assert.equal(store.save(actor, { ...renamed.fact, scope: 'theme', theme: '仅日记' }).ok, true);
  assertInferenceHidden(store, actor, id);
});

test('通用写入口不能将系统推断变成用户事实，用户仍可撤下推断', t => {
  const { actor, id, store } = inferenceFixture(t);
  const { fact } = store.get(actor, id);
  assert.equal(store.save(actor, { ...fact, certainty: 'confirmed' }).code, 'conflict');
  assert.equal(store.insertIntoMemory({ actor, factId: id, text: '补一句' }).code, 'conflict');
  assert.equal(store.remove(actor, id, fact.version).ok, true);
  assertInferenceHidden(store, actor, id);
});

test('已撤下的系统推断不重新进入 Chat，推断不能计为事实回溯来源', t => {
  const { actor, before, id, store } = inferenceFixture(t);
  const { fact } = store.get(actor, id);
  assert.deepEqual(buildFactRetrospective({ memories: [fact, { ...fact, factId: 'another' }] }), []);
  assert.equal(store.remove(actor, before.factId, before.version).ok, true);
  // The Chat reader uses its real clock, so use an otherwise active isolated fixture.
  const state = JSON.parse(fs.readFileSync(process.env.TOMORROW_MEMORY_PATH, 'utf8'));
  for (const row of state.facts) {
    if (row.factId === id) row.expiresAt = Date.now() + 60_000;
  }
  fs.writeFileSync(process.env.TOMORROW_MEMORY_PATH, JSON.stringify(state));
  assert.equal(buildChatContext({ actor }).facts.some(row => row.factId === id), false);
});

for (const [label, morning] of [
  ['昨日回顾', '昨天我太累。昨天我心烦。'],
  ['多句转述', '小李说：「我还行。我太累。现在我心烦。明天再聊。」'],
]) {
  test('夜间复盘跳过' + label, t => {
    const { save } = fixture(t);
    save(hr(8), morning);
    save(hr(20), '我休息充分。今天我开心。');
    assert.deepEqual(scheduleNightlyReflection({ actor: 'owner-a', now: hr(21) }).run.built, []);
  });
}

test('手动撤下推断后换毫秒运行也不会恢复同日推断', t => {
  const { actor, id, store } = inferenceFixture(t);
  const { fact } = store.get(actor, id);
  assert.equal(store.remove(actor, id, fact.version).ok, true);
  assert.deepEqual(scheduleNightlyReflection({ actor, now: hr(22) }).run.built, []);
  assertInferenceHidden(store, actor, id);
});
