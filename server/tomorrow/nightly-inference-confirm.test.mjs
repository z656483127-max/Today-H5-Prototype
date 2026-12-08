// 夜间"我猜的"推断：醒来能看到、能点对/不对（cc 2026-12-07，按 Today：确认是唯一升级路径，否认即撤下）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nightly-infer-'));
process.env.STORE_DATA_DIR = dir;
process.env.TOMORROW_MEMORY_PATH = path.join(dir, 'memory.json');
process.env.TOMORROW_NIGHTLY_RUNS_PATH = path.join(dir, 'journal.json');

const { createMemoryStore } = await import('./memory.js');
const { scheduleNightlyReflection, nightlyDigest } = await import('./nightlyRunner.js');
const { resolveInference, confirmedTextOf, CONFIRMED_SOURCE } = await import('./application/nightlyInference.js');
const { tierOf } = await import('./memory/tier.js');

const hr = (hour, day = 2) => new Date(2026, 11, day, hour).getTime();
const storeAt = (now) => createMemoryStore({ now: () => now });
function seedDay(actor) {
  storeAt(hr(8)).save(actor, { text: '我太累。今天我心烦。', scope: 'global' });
  storeAt(hr(20)).save(actor, { text: '我休息充分。今天我开心。', scope: 'global' });
  const r = scheduleNightlyReflection({ actor, now: hr(3, 3) });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.run.built.length, 1, '前提：凌晨生成了一条推断');
  return r.run.built[0].factId;
}

test('醒来（早 9 点）记忆页摘要里能看到这条"我猜的"', () => {
  const id = seedDay('wake-owner');
  const d = nightlyDigest({ actor: 'wake-owner', now: hr(9, 3) }).digest;
  assert.deepEqual(d.inferred.map((x) => x.factId), [id]);
  assert.match(d.line, /新想到 1 条，等你确认/);
  assert.equal(nightlyDigest({ actor: 'wake-owner', now: hr(1, 4) }).digest.inferred.length, 0, '过了次日 24 点不再列出');
});

test('点「对」：另存为本人确认的事实（去掉我猜/待核对），推断撤下；确认的可以常驻', () => {
  const actor = 'yes-owner';
  const id = seedDay(actor);
  const store = storeAt(hr(9, 3));
  const r = resolveInference(actor, id, 'confirm', { store });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.doesNotMatch(r.fact.text, /我猜|待核对/);
  assert.equal(store.get(actor, id).ok, false, '推断撤下');
  const kept = store.get(actor, r.fact.factId).fact;
  assert.equal(kept.certainty, 'confirmed');
  assert.equal(kept.source, CONFIRMED_SOURCE);
  assert.notEqual(tierOf(kept, hr(9, 3)), 'never');
});

test('点「不对」：推断撤下，不另存；同一晚重跑不再生成', () => {
  const actor = 'no-owner';
  const id = seedDay(actor);
  const store = storeAt(hr(9, 3));
  assert.equal(resolveInference(actor, id, 'deny', { store }).ok, true);
  assert.equal(store.get(actor, id).ok, false);
  assert.equal(store.list({ actor, scope: 'global' }).items.filter((f) => /可能/.test(f.text)).length, 0);
  const again = scheduleNightlyReflection({ actor, now: hr(3, 3) + 1000 });
  assert.deepEqual(again.ok ? again.run.built : [], []);
});

test('只认本人的夜间推断：别人的、普通记忆、乱填的 verdict 都拒', () => {
  const id = seedDay('mine');
  const store = storeAt(hr(9, 3));
  assert.equal(resolveInference('intruder', id, 'confirm', { store }).ok, false);
  const plain = store.save('mine', { text: '我对花生过敏', scope: 'global' }).fact;
  assert.equal(resolveInference('mine', plain.factId, 'deny', { store }).code, 'not_inference');
  assert.equal(resolveInference('mine', id, 'maybe', { store }).code, 'invalid_input');
  assert.equal(confirmedTextOf('（我猜）2026-12-02早晚自述提示当天可能压力有所缓解，中间过程待核对。'), '2026-12-02早晚自述提示当天可能压力有所缓解');
});

test('处理完推断后，摘要仍在（只按条数交代，不再列出已处理的那条）；删记忆擦掉的回滚副本不含内容', () => {
  const actor = 'after-owner';
  const id = seedDay(actor);
  assert.equal(resolveInference(actor, id, 'deny', { store: storeAt(hr(9, 3)) }).ok, true);
  const d = nightlyDigest({ actor, now: hr(10, 3) }).digest;
  assert.ok(d, '摘要不因处理推断而消失');
  assert.equal(d.inferred.length, 0);
  assert.match(d.line, /新想到的 1 条你已经处理过了/);
  const raw = JSON.parse(fs.readFileSync(process.env.TOMORROW_MEMORY_PATH, 'utf8'));
  const rec = raw.nightlyRuns.find((r) => r.actor === actor);
  assert.equal(rec.status, 'invalidated');
  assert.ok(!/太累|心烦|开心|缓解/.test(JSON.stringify(rec)), '作废记录里没有记忆内容');
});
