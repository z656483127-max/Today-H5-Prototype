import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'batch4-nightly-extra-'));
Object.assign(process.env, { STORE_DATA_DIR: path.join(root, 'store'), LEGACY_STORE_DIR: path.join(root, 'legacy'),
  TOMORROW_STATE_PATH: path.join(root, 'feedback.json'), SCHEDULER_ENABLED: '0' });
const { createMemoryStore } = await import('./memory.js');
const { runNightlyReflection: run, rollbackNightly: rollback } = await import('./nightlyRunner.js');
const NOW = new Date(2026, 11, 1, 23, 0).getTime();
const DAY = 24 * 3600 * 1000;
const actor = 'owner-a';
let seq = 0;
function fixture() {
  const dir = path.join(root, String(++seq)); fs.mkdirSync(dir);
  const memory = path.join(dir, 'memory.json'), journal = path.join(dir, 'runs.json');
  process.env.TOMORROW_MEMORY_PATH = memory;
  process.env.TOMORROW_NIGHTLY_RUNS_PATH = journal;
  const store = createMemoryStore({ filePath: memory, now: () => NOW });
  const add = (text, fields = {}, owner = actor) => {
    const result = store.save(owner, { text, scope: 'global', ...fields });
    assert.equal(result.ok, true, JSON.stringify(result)); return result.fact;
  };
  return { dir, memory, journal, store, add };
}
const bytes = file => fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
const state = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const weak = { decay: Math.log(2), lastRefreshedAt: NOW - DAY * 2 };
const runNow = () => run({ actor, now: NOW, window: 'night' });
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

test('T4 nightly extra: exact local window boundaries and invalid timestamps perform no forbidden writes', () => {
  const f = fixture(); f.add('不应被窗口外操作修改', weak);
  const before = bytes(f.memory);
  for (const [hour, minute, window, allowed] of [[5,59,'night',true],[6,0,'night',false],[6,0,'morning',true],
    [11,59,'morning',true],[12,0,'morning',false],[17,59,'evening',false],[18,0,'evening',true],
    [21,59,'evening',true],[22,0,'evening',false],[22,0,'night',true]]) {
    const now = new Date(2026, 11, 2, hour, minute).getTime();
    const current = bytes(f.memory);
    const result = run({ actor: 'boundary-' + hour + minute + window, now, window });
    assert.equal(result.ok, allowed);
    if (!allowed) { assert.equal(result.code, 'nightly.out_of_window'); assert.equal(bytes(f.memory), current); }
  }
  for (const now of [NaN, Infinity, 9e15, '0', null]) {
    const current = bytes(f.memory);
    assert.equal(run({ actor, now, window: 'night' }).code, 'nightly.invalid_input');
    assert.equal(bytes(f.memory), current);
  }
  assert.deepEqual(state(f.memory).facts, JSON.parse(before).facts);
});

test('T4 nightly extra: history and facts commit together and rollback restores both prior images', () => {
  const f = fixture();
  const fact = f.add('真实原文', weak);
  const before = state(f.memory);
  const result = runNow(); assert.equal(result.ok, true, JSON.stringify(result));
  const after = state(f.memory);
  assert.equal(after.facts[0].version, fact.version + 1);
  const history = f.store.getMemoryHistory({ actor, factId: fact.factId });
  assert.equal(history.ok, true);
  assert.deepEqual(history.versions.map(row => row.op), ['create', 'nightly_refresh']);
  assert.equal(after.nightlyRuns[0].status, 'committed');
  const log = state(f.journal);
  assert.equal(log.prepared.length, 1);
  assert.equal(bytes(f.journal).includes('真实原文'), false, 'WAL is metadata, not a second copy of memory text');
  assert.equal(rollback({ actor, rollbackToken: result.run.rollbackToken }).reverted, 1);
  assert.deepEqual(state(f.memory).facts, before.facts);
  assert.deepEqual(state(f.memory).histories, before.histories);
  assert.deepEqual(f.store.getMemoryHistory({ actor, factId: fact.factId }).versions.map(row => row.op), ['create']);
});

test('T4 nightly extra: failed prepared journal write cannot change any fact or history', () => {
  const f = fixture(); f.add('准备日志失败时不改', weak);
  const before = bytes(f.memory), rename = fs.renameSync;
  fs.renameSync = (source, target) => { if (target === f.journal) throw Error('injected journal rename'); return rename(source, target); };
  try { assert.equal(runNow().code, 'nightly.storage_error'); }
  finally { fs.renameSync = rename; }
  assert.equal(bytes(f.memory), before); assert.equal(bytes(f.journal), null);
  assert.equal(fs.readdirSync(f.dir).some(name => name.includes('.tmp-') || name.endsWith('.lock')), false);
});

test('T4 nightly extra: failed final commit leaves only non-authoritative prepared intent and retry is safe', () => {
  const f = fixture(); f.add('最终提交失败不能算执行', weak);
  const before = bytes(f.memory), rename = fs.renameSync;
  fs.renameSync = (source, target) => { if (target === f.memory) throw Error('injected memory rename'); return rename(source, target); };
  try { assert.equal(runNow().code, 'nightly.storage_error'); }
  finally { fs.renameSync = rename; }
  assert.equal(bytes(f.memory), before);
  const prepared = state(f.journal).prepared[0]; assert.ok(prepared);
  assert.equal(rollback({ actor, rollbackToken: prepared.rollbackToken }).code, 'nightly.rollback_not_found');
  assert.equal(bytes(f.memory), before);
  const result = runNow(); assert.equal(result.ok, true);
  const after = bytes(f.memory), afterJournal = bytes(f.journal);
  const again = runNow(); assert.equal(again.ok, true); assert.deepEqual(again.run.built, []);
  assert.equal(bytes(f.memory), after); assert.equal(bytes(f.journal), afterJournal);
  assert.equal(state(f.memory).nightlyRuns.length, 1, 'prepared-but-uncommitted intent is not a second successful run');
});

test('T4 nightly extra: corrupt state and either active lock fail closed without stealing or rewriting evidence', () => {
  const f = fixture(); f.add('锁冲突不丢历史', weak);
  const original = bytes(f.memory);
  for (const file of [f.memory, f.journal]) {
    fs.writeFileSync(file + '.lock', '');
    assert.equal(runNow().code, 'nightly.storage_error');
    assert.equal(bytes(file + '.lock'), ''); assert.equal(bytes(f.memory), original);
    fs.unlinkSync(file + '.lock');
  }
  fs.writeFileSync(f.journal, '{corrupt');
  assert.equal(runNow().code, 'nightly.storage_error'); assert.equal(bytes(f.memory), original);
  assert.equal(bytes(f.journal), '{corrupt');
  fs.unlinkSync(f.journal); fs.writeFileSync(f.memory, '{corrupt');
  assert.equal(runNow().code, 'nightly.storage_error'); assert.equal(bytes(f.memory), '{corrupt');
});

test('T4 nightly extra: later edits prevent rollback; explicit deletion erases rollback text and cannot revive', () => {
  const f = fixture(); const fact = f.add('必须真删的独有原文', weak);
  const result = runNow(); assert.equal(result.ok, true);
  const inserted = f.store.insertIntoMemory({ actor, factId: fact.factId, text: '新的用户修正' });
  assert.equal(inserted.ok, true);
  const afterEdit = bytes(f.memory);
  assert.equal(rollback({ actor, rollbackToken: result.run.rollbackToken }).code, 'nightly.rollback_conflict');
  assert.equal(bytes(f.memory), afterEdit);
  assert.equal(f.store.removeForce(actor, fact.factId).ok, true);
  const afterDelete = bytes(f.memory);
  assert.equal(afterDelete.includes('必须真删的独有原文'), false, 'true deletion must also invalidate retained rollback images');
  assert.equal(rollback({ actor, rollbackToken: result.run.rollbackToken }).code, 'nightly.rollback_not_found');
  assert.equal(bytes(f.memory), afterDelete);
  assert.equal(f.store.getMemoryHistory({ actor, factId: fact.factId }).code, 'not_found');
});

test('T4 nightly extra: denied and incompatible subject/scope compression skip the unsafe group without laundering evidence (Today: run continues)', () => {
  for (const fields of [{ certainty: 'denied' }, { subject: 'other' }, { scope: 'task', taskId: 'task-other' }]) {
    const f = fixture();
    for (let i=0;i<3;i++) f.add('已确认事项-' + i, { scope: 'theme', theme: 'same' });
    const fourth = f.add('不可拼成本人肯定事实', { scope: 'theme', theme: 'same', ...fields });
    if (fields.scope === 'task') {
      // The legacy plan also groups a domain. A task-scoped source must never cross into a theme-scoped target.
      const data = state(f.memory); data.facts.find(row => row.factId === fourth.factId).domain = 'same';
      fs.writeFileSync(f.memory, JSON.stringify(data));
    }
    const original = state(f.memory).facts.map(x => [x.factId, x.text, x.certainty]);
    // cc 2026-12-06 按 Today 原版机制改：不安全的组原样跳过、整轮照常，否定依据不被移除或并入
    const result = runNow();
    assert.equal(result.ok, true);
    assert.equal(result.run.build.truncated, true);
    assert.equal(result.run.build.skipped.some(row => row.reason === 'incompatible_group'), true);
    assert.deepEqual(state(f.memory).facts.map(x => [x.factId, x.text, x.certainty]), original, '不合并、不删、不洗白');
  }
});

test('T4 nightly extra: expired compression sources disappear without copying expired text into live memory', () => {
  const f = fixture();
  for (let i=0;i<3;i++) f.add('仍有效-' + i, { scope: 'theme', theme: 'work' });
  const expired = f.add('已过期禁止重新混入', { scope: 'theme', theme: 'work', expiresAt: NOW - 1 });
  const result = runNow(); assert.equal(result.ok, true); assert.deepEqual(result.run.built, []);
  assert.equal(state(f.memory).facts.some(row => row.factId === expired.factId), false);
  assert.equal(state(f.memory).facts.some(row => row.text.includes('已过期禁止重新混入')), false);
  assert.equal(rollback({ actor, rollbackToken: result.run.rollbackToken }).reverted, 1);
});

test('T4 nightly extra: compression cannot launder an affirmative duplicate already suppressed by a denial', () => {
  const f = fixture();
  f.add('我喜欢咖啡', { scope: 'theme', theme: 'preferences', certainty: 'confirmed' });
  f.add('我喜欢咖啡', { scope: 'theme', theme: 'preferences', certainty: 'denied' });
  f.add('第三条有效信息', { scope: 'theme', theme: 'preferences', certainty: 'confirmed' });
  f.add('第四条有效信息', { scope: 'theme', theme: 'preferences', certainty: 'confirmed' });
  const original = state(f.memory).facts.map(x => [x.factId, x.text, x.certainty]);
  // cc 2026-12-06 按 Today 原版机制改：不安全的组原样跳过、整轮照常，否定依据不被移除或并入
  const result = runNow();
  assert.equal(result.ok, true);
  assert.equal(result.run.build.truncated, true);
  assert.equal(result.run.build.skipped.some(row => row.reason === 'incompatible_group'), true);
  assert.deepEqual(state(f.memory).facts.map(x => [x.factId, x.text, x.certainty]), original, '不合并、不删、不洗白');
});

test('T4 nightly extra: no-op run has a durable token and configuration paths resolve at call time', () => {
  const first = fixture(); first.add('新鲜无需变更');
  const before = state(first.memory);
  const result = runNow(); assert.equal(result.ok, true); assert.deepEqual(result.run.built, []);
  assert.deepEqual(state(first.memory).facts, before.facts);
  assert.deepEqual(state(first.memory).histories, before.histories);
  assert.equal(rollback({ actor, rollbackToken: result.run.rollbackToken }).reverted, 0);
  const saved = bytes(first.memory);
  const second = fixture(); second.add('第二目录才应刷新', weak);
  assert.equal(runNow().run.built.length, 1);
  assert.equal(bytes(first.memory), saved);
  process.env.TOMORROW_NIGHTLY_RUNS_PATH = second.memory;
  const current = bytes(second.memory);
  assert.equal(runNow().code, 'nightly.storage_error'); assert.equal(bytes(second.memory), current);
});

test('T4 nightly extra: even an empty plan rejects corrupt history instead of committing a successful run', () => {
  const f = fixture(); f.add('新鲜事实不需要加工');
  const original = state(f.memory); original.histories[0].versions[0].version = 'broken';
  fs.writeFileSync(f.memory, JSON.stringify(original));
  const corrupted = bytes(f.memory);
  assert.equal(runNow().code, 'nightly.storage_error');
  assert.equal(bytes(f.memory), corrupted); assert.equal(bytes(f.journal), null);
});

test('T4 nightly extra: corrupt rollback history images are never restored or silently dropped', () => {
  const f = fixture(); f.add('回滚不能恢复坏历史', weak);
  const result = runNow(); assert.equal(result.ok, true);
  const committed = state(f.memory);
  committed.nightlyRuns[0].beforeHistories[0].versions[0].text = '被篡改的旧原文';
  fs.writeFileSync(f.memory, JSON.stringify(committed));
  const corrupted = bytes(f.memory);
  assert.equal(rollback({ actor, rollbackToken: result.run.rollbackToken }).code, 'nightly.storage_error');
  assert.equal(bytes(f.memory), corrupted);
});
