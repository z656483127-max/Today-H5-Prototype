// G1 天级调阈回路（2026-12-11）：每天一次按反馈更新各用户阈值快照；影子只算不生效，APPLY 打开才生效。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.TZ = 'Asia/Shanghai';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'g1-threshold-'));
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = dir;
process.env.LOOP_HEARTBEAT_PATH = path.join(dir, 'hb.json');
process.env.TOMORROW_RUN_LEDGER_PATH = path.join(dir, 'run-ledger.json');
process.env.TOMORROW_THRESHOLD_TUNE = '1';
process.env.TOMORROW_THRESHOLD_APPLY = '0';
process.env.TOMORROW_THRESHOLD_TUNE_HOUR = '4';

const { ensureSqlite } = await import('../store/sqlite.js');
const { store } = await import('../store/index.js');
const { runThresholdTune } = await import('./thresholdTune.js');
const { deriveThresholds, thresholdDayKey, appliedBudgetFor } = await import('./thresholds.js');
const { interruptBudgetFor } = await import('./readModels/pushInputs.js');
const { loopSnapshot } = await import('./loopHeartbeat.js');

const day1 = new Date(2026, 11, 11, 4, 10).getTime();
const day2 = new Date(2026, 11, 12, 4, 10).getTime();
const iso = new Date(2026, 11, 10, 10, 0).toISOString();
let seq = 0;
function insertEvent(actor) {
  seq += 1;
  ensureSqlite().prepare(`INSERT INTO tomorrow_events
    (event_id, actor, identity_key, channel, occurred_at, recorded_at, text, tags_json, depth)
    VALUES (?,?,?,?,?,?,?,?,?)`).run('thr-' + seq, actor, '主题|某人', 'memory', iso, iso, 'x', '{}', 'mid');
}
insertEvent('tune-a1');
insertEvent('tune-a2');

const budgets = {
  'tune-a1': { level: 'quiet', pushCap: 3, cardsPerBatch: 2, score: 2, why: ['回复被点过「太打扰」2 次'] },
  'tune-a2': { level: 'minimal', pushCap: 1, cardsPerBatch: 1, score: 4, why: ['卡片 80% 被划掉'] },
};
const deps = {
  interruptBudgetFor: (actor) => budgets[actor] || { level: 'normal', pushCap: 5, cardsPerBatch: 3, score: 0, why: [] },
  timingItems: (actor) => (actor === 'tune-a1' ? [
    { verdict: 'poor', reason: 'too_early', at: new Date(2026, 11, 10, 15, 0).toISOString() },
    { verdict: 'poor', reason: 'too_early', at: new Date(2026, 11, 10, 16, 0).toISOString() },
  ] : []),
  tasteProfile: (actor) => ({ ok: true, kinds: [{ value: 'task', shown: 5, pos: 3, neg: 1, idle: 0, score: 0.2 }], shapes: [] }),
};

test.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ } });

test('窗口外不跑、不落快照（每天一次，窗口默认 4 点起 5 小时）', async () => {
  const r = await runThresholdTune({ now: new Date(2026, 11, 11, 2, 30).getTime(), env: process.env, deps });
  assert.equal(r.skipped, 'out_of_window');
  assert.deepEqual(store.loopArtifacts.listThresholdSnapshots({ actor: 'tune-a1' }), []);
});

test('影子：按反馈（打扰预算/时机/口味）算阈值快照，shadow=1、applied=0，同一天不重复算', async () => {
  const r = await runThresholdTune({ now: day1, env: process.env, deps });
  assert.equal(r.ok, true);
  assert.equal(r.inserted, 2);
  assert.equal(r.shadow, true);
  const rows = store.loopArtifacts.listThresholdSnapshots({ actor: 'tune-a1' });
  assert.equal(rows.length, 1);
  const row = rows[0];
  assert.equal(row.day, '2026-12-11');
  assert.equal(row.shadow, true);
  assert.equal(row.applied, false);
  assert.equal(row.appliedAt, null);
  assert.equal(row.thresholds.pushCap, 3);
  assert.equal(row.thresholds.cardsPerBatch, 2);
  assert.equal(row.thresholds.budgetLevel, 'quiet');
  assert.deepEqual(row.thresholds.timing.avoidBuckets, ['下午'], '两次「时机不合适」的时段进入避开清单');
  assert.equal(row.thresholds.timing.leadShift, 'later');
  assert.equal(row.thresholds.taste.kinds[0].value, 'task');
  assert.equal(row.signals.budget.score, 2);
  assert.match(row.runId, /^loop:threshold:2026-12-11$/);

  const again = await runThresholdTune({ now: day1 + 60 * 60 * 1000, env: process.env, deps });
  assert.equal(again.skipped, 'done');
  assert.equal(store.loopArtifacts.listThresholdSnapshots({ actor: 'tune-a1' }).length, 1, '同一天不重复写');
  const hb = loopSnapshot({ now: day1, env: process.env }).find((x) => x.name === 'threshold_tune');
  assert.equal(hb.status, 'ok');
});

test('生效开关打开：次日快照 applied=1/appliedAt 有值；appliedBudgetFor 只在 APPLY=1 时返回', async () => {
  process.env.TOMORROW_THRESHOLD_APPLY = '1';
  const r = await runThresholdTune({ now: day2, env: process.env, deps });
  assert.equal(r.applied, true);
  const rows = store.loopArtifacts.listThresholdSnapshots({ actor: 'tune-a2' });
  const row = rows.find((x) => x.day === '2026-12-12');
  assert.equal(row.applied, true);
  assert.equal(row.shadow, false);
  assert.ok(row.appliedAt);

  assert.equal(appliedBudgetFor('tune-a2', { now: day2, env: process.env }).pushCap, 1);
  process.env.TOMORROW_THRESHOLD_APPLY = '0';
  assert.equal(appliedBudgetFor('tune-a2', { now: day2, env: process.env }), null, '开关关=完全回退');
});

test('生效读端接入：interruptBudgetFor 在 APPLY=1 时采用快照阈值，关时回到原打扰预算口径', () => {
  process.env.TOMORROW_THRESHOLD_APPLY = '1';
  const applied = interruptBudgetFor('tune-a1', { now: day2 });
  assert.equal(applied.pushCap, 3);
  assert.equal(applied.cardsPerBatch, 2);
  assert.equal(applied.level, 'quiet');
  assert.equal(applied.source, 'threshold_snapshot');
  assert.equal(applied.base.pushCap, 5, '保留原信号供复核');
  process.env.TOMORROW_THRESHOLD_APPLY = '0';
  const base = interruptBudgetFor('tune-a1', { now: day2 });
  assert.equal(base.pushCap, 5);
  assert.equal(base.source, undefined);
});

test('阈值派生：非法值回默认、时机/口味口径只留可执行字段（纯函数）', () => {
  const t = deriveThresholds({
    budget: { pushCap: 'x', cardsPerBatch: 99, level: 'minimal' },
    taste: { kinds: [{ value: 'task' }], shapes: null, ignored: true },
    timing: { avoid: ['晚上', '晚上', 3], leadShift: 'someday', active: ['上午'] },
  });
  assert.equal(t.pushCap, 5, '非法 pushCap 回默认');
  assert.equal(t.cardsPerBatch, 3, '越界 cardsPerBatch 回默认');
  assert.equal(t.budgetLevel, 'minimal');
  assert.deepEqual(t.timing.avoidBuckets, ['晚上']);
  assert.equal(t.timing.leadShift, null);
  assert.deepEqual(t.timing.activeBuckets, ['上午']);
  assert.equal(t.taste.ignored, undefined);
  assert.equal(thresholdDayKey(new Date(2026, 0, 2).getTime()), '2026-01-02');
});
