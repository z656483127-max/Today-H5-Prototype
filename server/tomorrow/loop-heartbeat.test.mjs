// L1 回路心跳台账（cc 2026-12-06）：定时回路被调用端打点 → 落盘台账 → 健康详情可见。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loop-hb-'));
const env = { LOOP_HEARTBEAT_PATH: path.join(dir, 'hb.json') };
const { beatLoop, loopSnapshot, KNOWN_LOOPS } = await import('./loopHeartbeat.js');

test('打点：成功清零连败；失败累加连败并保留上次成功时间', () => {
  const t0 = Date.parse('2026-12-06T03:00:00Z');
  assert.equal(beatLoop('nightly_rebuild', { ok: true, now: t0, env }).consecutiveFailures, 0);
  const f1 = beatLoop('nightly_rebuild', { ok: false, note: 'HTTP 401', now: t0 + 60000, env });
  const f2 = beatLoop('nightly_rebuild', { ok: false, now: t0 + 120000, env });
  assert.equal(f1.consecutiveFailures, 1);
  assert.equal(f2.consecutiveFailures, 2);
  assert.equal(f2.lastOkAt, new Date(t0).toISOString());
  assert.equal(f2.runs, 3);
  assert.equal(beatLoop('nightly_rebuild', { ok: true, now: t0 + 180000, env }).consecutiveFailures, 0);
});

test('快照：已知回路全列出，没跑过的标 never 并写明开关；失败的标 failing', () => {
  const now = Date.parse('2026-12-06T04:00:00Z');
  beatLoop('push_guardian', { ok: false, now, env });
  const snap = loopSnapshot({ now, env });
  assert.deepEqual(snap.map((r) => r.name).slice(0, Object.keys(KNOWN_LOOPS).length), Object.keys(KNOWN_LOOPS));
  const by = Object.fromEntries(snap.map((r) => [r.name, r]));
  assert.equal(by.routines.status, 'never');
  assert.match(by.routines.gate, /ROUTINES_TICK/);
  assert.equal(by.push_guardian.status, 'failing');
  assert.equal(by.nightly_rebuild.status, 'ok');
  assert.equal(by.nightly_rebuild.ageMinutes, 57);
});

test('打点永不抛错：路径不可写 / 关闭开关 / 非法名 → null，不影响回路', () => {
  const blocker = path.join(dir, 'a-file'); fs.writeFileSync(blocker, 'x');
  assert.equal(beatLoop('routines', { env: { LOOP_HEARTBEAT_PATH: path.join(blocker, 'sub', 'hb.json') } }), null);
  assert.equal(beatLoop('routines', { env: { ...env, LOOP_HEARTBEAT: '0' } }), null);
  assert.equal(beatLoop('../evil', { env }), null);
});

test('接线：四个直连回路的被调用端都在打点（包装导出，原逻辑在 *Core）', async () => {
  process.env.LOOP_HEARTBEAT_PATH = path.join(dir, 'wired.json');
  const { runReaperTick } = await import('./taskReaper.js');
  await runReaperTick({ now: Date.now(), store: { tasks: { reapExpiredLeases: () => ({ reaped: 0, taskIds: [] }) } } });
  await runReaperTick({ now: Date.now(), store: { tasks: { reapExpiredLeases: () => { throw new Error('db down'); } } } });
  const { runRoutinesTick } = await import('./routines/driver.js');
  runRoutinesTick({ now: Date.now(), tick: () => ({ body: { totals: { owners: 0 } } }), pregenerate: () => ({ ok: true }) });
  const by = Object.fromEntries(loopSnapshot().map((r) => [r.name, r]));
  assert.equal(by.task_reaper.runs, 2);
  assert.equal(by.task_reaper.status, 'failing', 'db down 被看见');
  assert.equal(by.routines.runs, 1);
  for (const f of ['application/briefJobs.js', 'application/tckPregen.js', '../../app/api/tomorrow/push/tick/route.js',
    '../../app/api/tomorrow/nightly/run/route.js', '../../app/api/tomorrow/manage/recover/route.js']) {
    assert.match(fs.readFileSync(new URL('./' + f, import.meta.url), 'utf8'), /beatLoop\('/, f);
  }
  delete process.env.LOOP_HEARTBEAT_PATH;
});
