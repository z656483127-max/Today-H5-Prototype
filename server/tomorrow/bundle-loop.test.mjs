// G1 分钟级打捆回路（2026-12-11）：pending 事件 → bundlePlan → 只写建议台账（不推送）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.TZ = 'Asia/Shanghai';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'g1-bundle-'));
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = dir;
process.env.LOOP_HEARTBEAT_PATH = path.join(dir, 'hb.json');
process.env.TOMORROW_RUN_LEDGER_PATH = path.join(dir, 'run-ledger.json');

const { ensureSqlite } = await import('../store/sqlite.js');
const { store } = await import('../store/index.js');
const { runBundleLoop } = await import('./bundleLoop.js');
const { bundlePlan } = await import('./midLoop.js');
const { loopSnapshot } = await import('./loopHeartbeat.js');

const NOW = new Date(2026, 11, 11, 10, 0).getTime();
const recent = new Date(NOW - 60 * 60 * 1000).toISOString();
let seq = 0;

function insertEvent(actor, identityKey, { channel = 'memory', recordedAt = recent } = {}) {
  seq += 1;
  const eventId = 'evt-g1-' + seq;
  ensureSqlite().prepare(`INSERT INTO tomorrow_events
    (event_id, actor, identity_key, channel, occurred_at, recorded_at, text, tags_json, depth)
    VALUES (?,?,?,?,?,?,?,?,?)`).run(eventId, actor, identityKey, channel, recordedAt, recordedAt, '原文', '{}', 'mid');
  return eventId;
}

test.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ } });

test('打捆落盘：同 identity_key 两条 → 一捆建议（含事件 id），pending 被消费；再跑不重复', async () => {
  const a1 = insertEvent('bundle-a1', '和王总开会|王总|task');
  const a2 = insertEvent('bundle-a1', '和王总开会|王总|task');

  const first = await runBundleLoop({ now: NOW, env: process.env });
  assert.equal(first.ok, true);
  assert.equal(first.inserted, 1);
  const rows = store.loopArtifacts.listBundles({ actor: 'bundle-a1' });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].key, '王总');
  assert.equal(rows[0].person, '王总');
  assert.equal(rows[0].eventCount, 2);
  assert.deepEqual(rows[0].eventIds.sort(), [a1, a2].sort());
  assert.equal(rows[0].mode, 'suggestion');
  assert.match(rows[0].note, /候选捆/);
  assert.equal(rows[0].runId.startsWith('loop:bundle:'), true);

  assert.deepEqual(store.loopArtifacts.pendingEvents('bundle-a1', { sinceIso: new Date(NOW - 24 * 3600e3).toISOString() }), [], '已建议事件不再 pending');
  const second = await runBundleLoop({ now: NOW + 5 * 60 * 1000, env: process.env });
  assert.equal(second.inserted, 0, '重复巡检不重复写');
  const hb = loopSnapshot({ now: NOW, env: process.env }).find((row) => row.name === 'bundle_loop');
  assert.equal(hb.status, 'ok');
  assert.equal(hb.runs, 2);
  assert.match(fs.readFileSync(process.env.TOMORROW_RUN_LEDGER_PATH, 'utf8'), /loop\.bundle/);
});

test('按人物聚合：不同 identity_key 同一人物 → 一捆（跨事件族）；channels 去重排序', async () => {
  insertEvent('bundle-b2', '和王总开会|王总|task', { channel: 'plan' });
  insertEvent('bundle-b2', '和王总开会|王总|task', { channel: 'memory' });
  insertEvent('bundle-b2', '和王总确认安排|王总|task', { channel: 'memory' });
  insertEvent('bundle-b2', '和王总确认安排|王总|task', { channel: 'chat' });
  const run = await runBundleLoop({ now: NOW + 60 * 1000, env: process.env });
  assert.equal(run.inserted, 1);
  const rows = store.loopArtifacts.listBundles({ actor: 'bundle-b2' });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].eventCount, 4);
  assert.equal(rows[0].key, '王总');
  assert.deepEqual(rows[0].channels, ['chat', 'memory', 'plan']);
  assert.match(rows[0].relationReason, /共同人物/);
});

test('bundlePlan 加性开关：默认输出无 eventIds（读时接口不变）；withEventIds 才带且不改输入', () => {
  const events = [
    { event_id: 'x1', identity_key: '主题|某人', channel: 'memory', recorded_at: recent },
    { event_id: 'x2', identity_key: '主题|某人', channel: 'memory', recorded_at: recent },
  ];
  const snapshot = JSON.stringify(events);
  const plain = bundlePlan({ events, now: NOW });
  assert.equal(plain.bundles.length, 1);
  assert.equal(Object.hasOwn(plain.bundles[0], 'eventIds'), false, '默认输出保持原形状');
  const withIds = bundlePlan({ events, now: NOW, withEventIds: true });
  assert.deepEqual(withIds.bundles[0].eventIds, ['x1', 'x2']);
  assert.equal(JSON.stringify(events), snapshot, '纯函数不得改写入参');
});

test('存储失败收口：ok:false + 心跳连败，不抛给节拍器；不打推送给任何通道', async () => {
  const broken = { loopArtifacts: { eventActors() { throw new Error('db down'); } } };
  const r = await runBundleLoop({ now: NOW, env: process.env, storeImpl: broken });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'bundle_loop.storage_error');
  const hb = loopSnapshot({ now: NOW, env: process.env }).find((row) => row.name === 'bundle_loop');
  assert.equal(hb.status, 'failing');
  assert.ok(hb.consecutiveFailures >= 1);
  const source = fs.readFileSync(new URL('./bundleLoop.js', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /\bfetch\s*\(/, '只写建议，不推送');
  assert.doesNotMatch(source, /pushGuardian|pushService/, '不接推送通道');
});
