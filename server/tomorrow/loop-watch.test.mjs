// 基座补全 #4（2026-12-11）：回路看门（停摆/连败）+ 夜间重建补跑。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { beatLoop, loopSnapshot } from './loopHeartbeat.js';
const loopWatch = createRequire(import.meta.url)('./loopWatch.cjs');

process.env.TZ = 'Asia/Shanghai';
const at = (h, m = 0, d = 11) => new Date(2026, 11, d, h, m).getTime();

test('停摆：超过节拍上限没打点 → stale；连败 ≥3 → failing；从没跑过不报', () => {
  const ledger = { loops: {
    brief_jobs: { lastRunAt: new Date(at(10, 0)).toISOString(), consecutiveFailures: 0 },
    tck_pregen: { lastRunAt: new Date(at(10, 25)).toISOString(), consecutiveFailures: 0 },
    routines: { lastRunAt: new Date(at(10, 29)).toISOString(), consecutiveFailures: 3, note: 'boom' },
    nightly_rebuild: { lastRunAt: new Date(at(3, 0)).toISOString(), consecutiveFailures: 0 },
  } };
  const bad = loopWatch.staleLoops({ now: at(10, 30), ledger });
  assert.deepEqual(bad.map((b) => b.name + ':' + b.status).sort(), ['brief_jobs:stale', 'routines:failing']);
  // 夜间按天：今天 3 点跑过，10:30 不算停摆；到明天 10:30 还没新的一次就算
  assert.equal(loopWatch.staleLoops({ now: at(10, 30, 12), ledger }).some((b) => b.name === 'nightly_rebuild'), true);
  assert.equal(loopWatch.loopHealth('x', null).status, 'never');
});

test('夜间补跑：3~9 点今天没成功过就跑；今天已成功 / 本进程已发起 / 窗口外都不跑', () => {
  const none = { loops: {} };
  assert.equal(loopWatch.nightlyDue({ now: at(2, 59), ledger: none }), false);
  assert.equal(loopWatch.nightlyDue({ now: at(3, 0), ledger: none }), true);
  assert.equal(loopWatch.nightlyDue({ now: at(5, 40), ledger: none }), true, '3 点那会儿宕机，5 点重启后补跑');
  assert.equal(loopWatch.nightlyDue({ now: at(9, 0), ledger: none }), false);
  assert.equal(loopWatch.nightlyDue({ now: at(4, 0), lastAttemptDay: loopWatch.dayKeyOf(at(4, 0)), ledger: none }), false);
  const okToday = { loops: { nightly_rebuild: { lastRunAt: new Date(at(3, 1)).toISOString(), lastOkAt: new Date(at(3, 1)).toISOString() } } };
  assert.equal(loopWatch.nightlyDue({ now: at(3, 20), ledger: okToday }), false, '3:10 重启不重复跑');
  const okYesterday = { loops: { nightly_rebuild: { lastOkAt: new Date(at(3, 1, 10)).toISOString() } } };
  assert.equal(loopWatch.nightlyDue({ now: at(3, 5), ledger: okYesterday }), true);
});

test('台账快照：太久没打点标 stale；两个服务入口都接了补跑与看门', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loopwatch-'));
  const env = { LOOP_HEARTBEAT_PATH: path.join(dir, 'hb.json') };
  beatLoop('brief_jobs', { ok: true, now: at(10, 0), env });
  const snap = loopSnapshot({ now: at(11, 0), env });
  assert.equal(snap.find((x) => x.name === 'brief_jobs').status, 'stale');
  assert.equal(loopSnapshot({ now: at(10, 5), env }).find((x) => x.name === 'brief_jobs').status, 'ok');
  fs.rmSync(dir, { recursive: true, force: true });
  for (const f of ['server.js', 'server-3803.js']) {
    const src = fs.readFileSync(new URL('../../' + f, import.meta.url), 'utf8');
    assert.match(src, /loopWatch\.nightlyDue\(/, f);
    assert.match(src, /loopWatch\.staleLoops\(\)/, f);
    assert.doesNotMatch(src, /getHours\(\) === 3/, f);
  }
});
