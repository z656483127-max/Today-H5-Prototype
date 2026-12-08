import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createMemoryStore } from './memory.js';
import { runNightlyReflection, rollbackNightly } from './nightlyRunner.js';

const actor = 'night-review-owner';
const now = new Date(2026, 11, 1, 23).getTime();
const weak = { decay: 1, lastRefreshedAt: now - 2 * 86400000 };
const originalPaths = [process.env.TOMORROW_MEMORY_PATH, process.env.TOMORROW_NIGHTLY_RUNS_PATH];

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'night-review-'));
  const memory = path.join(dir, 'memory.json'), journal = path.join(dir, 'runs.json');
  process.env.TOMORROW_MEMORY_PATH = memory;
  process.env.TOMORROW_NIGHTLY_RUNS_PATH = journal;
  t.after(() => {
    for (const [i, key] of ['TOMORROW_MEMORY_PATH', 'TOMORROW_NIGHTLY_RUNS_PATH'].entries()) {
      if (originalPaths[i] === undefined) delete process.env[key];
      else process.env[key] = originalPaths[i];
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const store = createMemoryStore({ filePath: memory, now: () => now });
  const add = (text, fields = {}, owner = actor) => {
    const result = store.save(owner, { scope: 'global', text, ...fields });
    assert.equal(result.ok, true); return result.fact;
  };
  return { add, store, memory, journal, state: () => JSON.parse(fs.readFileSync(memory)) };
}
const run = (at = now) => runNightlyReflection({ actor, now: at, window: 'night' });
const undo = result => rollbackNightly({ actor, rollbackToken: result.run.rollbackToken });

test('nightly compression preserves both source and target expiration boundaries', t => {
  for (const [first, fourth] of [[null, now + 1], [now + 1, null], [now + 1, now + 2]]) {
    const f = fixture(t);
    for (const [i, expiresAt] of [first, null, null, fourth].entries()) {
      f.add('term-' + i, { scope: 'theme', theme: 'travel', expiresAt });
    }
    const original = f.state().facts.map(x => [x.factId, x.text]);
    // cc 2026-12-06 按 Today 原版机制改：不安全的组原样跳过（不合并、不删、不洗白），其余照常，整轮不停摆；缺失诚实标 truncated
    const result = run();
    assert.equal(result.ok, true);
    assert.equal(result.run.build.truncated, true);
    assert.equal(result.run.build.skipped[0].reason, 'incompatible_group');
    assert.deepEqual(f.state().facts.map(x => [x.factId, x.text]), original, '不安全的组不合并、不删');
  }
});

test('rolled-back key cannot report a committed run or give out a spent token', t => {
  const f = fixture(t);
  const fact = f.add('requires refreshing', weak);
  const first = run();
  assert.ok(first.ok);
  assert.deepEqual(undo(first), { ok: true, reverted: 1 });
  const before = fs.readFileSync(f.memory);
  assert.equal(run().code, 'nightly.run_rolled_back');
  assert.deepEqual(fs.readFileSync(f.memory), before);
  assert.equal(f.store.get(actor, fact.factId).fact.version, 1);
  assert.ok(run(now + 1).ok, 'a new invocation can execute normally');
});

test('a missing or mismatched prepared receipt never produces a replayable success', t => {
  const f = fixture(t);
  f.add('needs processing', weak);
  const first = run();
  const original = fs.readFileSync(f.journal);
  const memoryBefore = fs.readFileSync(f.memory);
  fs.unlinkSync(f.journal);
  assert.equal(run().code, 'nightly.storage_error');
  const malformed = JSON.parse(original);
  malformed.prepared[0].key += 'wrong';
  fs.writeFileSync(f.journal, JSON.stringify(malformed));
  assert.equal(undo(first).code, 'nightly.storage_error');
  assert.deepEqual(fs.readFileSync(f.memory), memoryBefore);
  fs.writeFileSync(f.journal, original);
  assert.equal(undo(first).reverted, 1);
});

test('unchanged facts and histories do not multiply with successive nightly receipts', t => {
  const f = fixture(t);
  const marker = 'unchanged-private-text-' + 'z'.repeat(800);
  f.add(marker);
  f.add('weak fact', weak);
  const before = f.state();
  const runs = Array.from({ length: 12 }, (_, i) => run(now + i));
  assert.ok(runs.every(result => result.ok));
  assert.equal(JSON.stringify(f.state().nightlyRuns).includes(marker), false);
  for (const item of runs.reverse()) assert.ok(undo(item).ok);
  assert.deepEqual(f.state().facts, before.facts);
  assert.deepEqual(f.state().histories, before.histories);
  assert.equal(JSON.stringify(f.state().nightlyRuns).includes('weak fact'), false, 'spent tokens need no rollback bodies');
});

test('rollback retains topic order, older rollback tokens, and newer changes from another owner', t => {
  const f = fixture(t);
  f.add('expired first', { expiresAt: now - 1 });
  for (let i = 0; i < 4; ++i) f.add('travel-' + i, { scope: 'theme', theme: 'travel' });
  f.add('future expiry', { expiresAt: now + 2 });
  const before = f.state();
  const first = run();
  assert.ok(first.ok);
  const second = run(now + 3);
  assert.ok(second.ok);
  const other = f.add('other account', {}, 'other');
  assert.equal(undo(first).code, 'nightly.rollback_conflict');
  assert.equal(undo(second).reverted, 1);
  assert.equal(undo(first).reverted, 3);
  assert.deepEqual(f.state().facts.filter(row => row.actor === actor), before.facts);
  assert.deepEqual(f.state().histories.filter(row => row.actor === actor), before.histories);
  assert.deepEqual(f.store.get('other', other.factId).fact, other);
});

test('old full-image receipts still restore the original actor history', t => {
  const f = fixture(t);
  f.add('old storage', weak);
  const before = f.state(), first = run(), after = f.state();
  const { actor: owner, key, status, run: saved } = after.nightlyRuns[0];
  after.nightlyRuns = [{ actor: owner, key, status, run: saved, before: before.facts, beforeHistories: before.histories,
    after: after.facts, afterHistories: after.histories }];
  fs.writeFileSync(f.memory, JSON.stringify(after));
  assert.equal(undo(first).reverted, 1);
  assert.deepEqual(f.state().facts, before.facts);
  assert.deepEqual(f.state().histories, before.histories);
});

test('same-key retries keep only one prepared intent per memory file and never accept a failed token', t => {
  const a = fixture(t);
  a.add('unchanged across failures', weak);
  const original = fs.readFileSync(a.memory), originalRename = fs.renameSync;
  fs.renameSync = (from, to) => {
    if (to === a.memory) throw Error('injected final rename failure');
    return originalRename(from, to);
  };
  const tokens = [];
  try {
    for (let i = 0; i < 6; ++i) {
      assert.equal(run().code, 'nightly.storage_error');
      const log = JSON.parse(fs.readFileSync(a.journal));
      assert.equal(log.prepared.length, 1);
      tokens.push(log.prepared[0].rollbackToken);
    }
  } finally { fs.renameSync = originalRename; }
  assert.deepEqual(fs.readFileSync(a.memory), original);
  const first = run();
  const b = fixture(t);
  b.add('separate memory file', weak);
  process.env.TOMORROW_NIGHTLY_RUNS_PATH = a.journal;
  const second = run();
  assert.ok(second.ok);
  assert.equal(undo(second).reverted, 1);
  process.env.TOMORROW_MEMORY_PATH = a.memory;
  for (const token of tokens) assert.equal(rollbackNightly({ actor, rollbackToken: token }).code, 'nightly.rollback_not_found');
  assert.equal(undo(first).reverted, 1);
});

test('hard deletion erases receipt contents while retaining the consumed request key', t => {
  const f = fixture(t);
  const first = f.add('unique text explicitly erased', weak), prior = run();
  assert.ok(prior.ok);
  assert.ok(f.store.removeForce(actor, first.factId).ok);
  const newer = f.add('a new weak memory', weak);
  const before = fs.readFileSync(f.memory);
  assert.equal(before.toString().includes(first.text), false);
  assert.equal(fs.readFileSync(f.journal, 'utf8').includes(first.text), false);
  assert.equal(run().code, 'nightly.run_invalidated');
  assert.deepEqual(before, fs.readFileSync(f.memory));
  assert.equal(undo(prior).code, 'nightly.rollback_not_found');
  assert.equal(f.store.get(actor, newer.factId).fact.version, 1);
});

test('compression cannot attribute an independent source or domain to the retained fact', t => {
  for (const field of ['source', 'domain', 'provenance']) {
    const f = fixture(t);
    for (let i = 0; i < 4; ++i) {
      f.add('statement-' + i, { scope: 'theme', theme: 'travel', source: field === 'source' ? 'message-' + i : 'shared' });
    }
    if (field !== 'source') {
      const state = f.state();
      state.facts[3][field] = 'different';
      fs.writeFileSync(f.memory, JSON.stringify(state));
    }
    const original = f.state().facts.map(x => [x.factId, x.text]);
    // cc 2026-12-06 按 Today 原版机制改：不安全的组原样跳过（不合并、不删、不洗白），其余照常，整轮不停摆；缺失诚实标 truncated
    const result = run();
    assert.equal(result.ok, true);
    assert.equal(result.run.build.truncated, true);
    assert.equal(result.run.build.skipped[0].reason, 'incompatible_group');
    assert.deepEqual(f.state().facts.map(x => [x.factId, x.text]), original, '不安全的组不合并、不删');
  }
});

test('nightly compression reports a single evidence time only for equally dated statements', t => {
  for (const offset of [0, 86400000]) {
    const f = fixture(t), start = now - 3 * 86400000;
    const dates = [start, start, start, start + offset, start];
    for (const [i, at] of dates.entries()) {
      const saved = createMemoryStore({ filePath: f.memory, now: () => at }).save(actor,
        { text: 'statement-' + i, scope: 'theme', theme: 'travel', source: 'shared' });
      assert.ok(saved.ok);
    }
    assert.ok(run().ok);
    assert.equal(f.state().facts[0].evidenceAt, offset ? null : new Date(start).toISOString());
  }
});

test('nightly refresh preserves when the user made the statement', t => {
  const f = fixture(t), statedAt = now - 3 * 86400000;
  const oldStore = createMemoryStore({ filePath: f.memory, now: () => statedAt });
  const saved = oldStore.save(actor, { scope: 'global', text: 'original statement', decay: 1 });
  assert.ok(saved.ok);
  assert.deepEqual(run().run.built, [{ factId: saved.fact.factId }]);
  const refreshed = f.store.get(actor, saved.fact.factId).fact;
  assert.equal(refreshed.lastRefreshedAt, now);
  assert.equal(refreshed.evidenceAt, new Date(statedAt).toISOString());
  assert.deepEqual(f.store.selfReports(actor, now, now + 1), []);
  assert.deepEqual(f.store.selfReports(actor, statedAt, statedAt + 1).map(fact => fact.factId), [saved.fact.factId]);
});

test('older live and unidentifiable locks on either file retain ownership', t => {
  const f = fixture(t);
  f.add('needs a refresh', weak);
  const before = fs.readFileSync(f.memory);
  for (const file of [f.memory, f.journal]) {
    const lock = file + '.lock';
    for (const contents of [String(process.pid), '', 'unknown']) {
      fs.writeFileSync(lock, contents);
      const pastGrace = new Date(Date.now() - 31000);
      fs.utimesSync(lock, pastGrace, pastGrace);
      assert.equal(run().code, 'nightly.storage_error');
      assert.equal(fs.readFileSync(lock, 'utf8'), contents);
      assert.deepEqual(fs.readFileSync(f.memory), before);
      assert.equal(fs.existsSync(f.journal), false);
      fs.unlinkSync(lock);
    }
  }
});

test('a process killed after prepare leaves reclaimable owner locks and one retryable operation', t => {
  const f = fixture(t);
  f.add('must commit once', weak);
  const before = fs.readFileSync(f.memory);
  const moduleUrl = new URL('./nightlyRunner.js', import.meta.url).href;
  const code = `
    import fs from 'node:fs';
    import { runNightlyReflection } from ${JSON.stringify(moduleUrl)};
    const rename = fs.renameSync;
    fs.renameSync = (from, to) => {
      rename(from, to);
      if (to === process.env.TOMORROW_NIGHTLY_RUNS_PATH) process.exit(73);
    };
    runNightlyReflection(${JSON.stringify({ actor, now, window: 'night' })});
  `;
  const child = spawnSync(process.execPath, ['--input-type=module', '--eval', code], { encoding: 'utf8' });
  assert.equal(child.status, 73, child.stderr);
  assert.deepEqual(fs.readFileSync(f.memory), before);
  const aborted = JSON.parse(fs.readFileSync(f.journal)).prepared[0];
  assert.equal(run().code, 'nightly.storage_error', 'respect the ownership grace period');
  for (const file of [f.memory, f.journal]) {
    assert.equal(fs.readFileSync(file + '.lock', 'utf8'), String(child.pid));
    const pastGrace = new Date(Date.now() - 31000);
    fs.utimesSync(file + '.lock', pastGrace, pastGrace);
  }
  const recovered = run();
  assert.equal(recovered.ok, true, JSON.stringify(recovered));
  assert.equal(recovered.run.built.length, 1);
  assert.deepEqual(JSON.parse(fs.readFileSync(f.journal)).prepared.map(item => item.id), [recovered.run.id]);
  assert.notEqual(recovered.run.id, aborted.id);
  assert.equal(rollbackNightly({ actor, rollbackToken: aborted.rollbackToken }).code, 'nightly.rollback_not_found');
  assert.equal(run().duplicate, true);
  assert.equal(f.state().facts[0].version, 2);
  assert.equal(undo(recovered).reverted, 1);
});
