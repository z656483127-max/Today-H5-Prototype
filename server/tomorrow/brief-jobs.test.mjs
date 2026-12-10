// 早晚简报定时任务最小闭环测试（DSH 2026-12-05 第4轮）：
//   1) 窗口判定：08:00 / 21:00 整点小时内 true，前后一小时 false（mock 本地时间，不依赖机器时区绝对值）；
//   2) 幂等：同一天同 kind 连续两次只生成一次（store.lastRunDay 命中 duplicate:true，jobs 只追加 1 条）；
//   3) 轮询入口：窗口外直接 skipped，不读不写；隔天 / 另一 kind 正常再生成。
// 依赖全部通过 deps 注入，测试不碰真实 SQLite / 任务存储。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  BRIEF_SCHEDULE_VERSION,
  briefSchedulePath,
  briefJobsEnabled,
  shouldRunMorning,
  shouldRunEvening,
  generateDailyBrief,
  runBriefJobsTick,
} from './application/briefJobs.js';

// 任务必须落在 now 的同一用户日历日才会被 composeBriefs 计入；这里直接用 now 的 ISO 时刻，
// 保证无论机器/服务器时区如何，`today` 与 createdAt/completedAt 的日历日始终一致。
function makeDeps(now) {
  const iso = new Date(now).toISOString();
  return {
    listTasks: () => [
      { id: 't1', name: '整理周报', disposition: 'pending', createdAt: iso },
      { id: 't2', name: '联系王总', disposition: 'done', createdAt: iso, completedAt: iso },
    ],
    listPrefs: () => [],
    readDayState: () => ({ ok: true, values: { bodyState: { value: '睡得好' } } }),
    resolveManagedBriefs: () => ({ enabled: false }),
  };
}

function tmpEnv(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'brief-jobs-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return {
    dir,
    env: {
      STORE_DATA_DIR: dir,
      TOMORROW_BRIEF_SCHEDULE_PATH: path.join(dir, 'brief-schedule.json'),
      TOMORROW_BRIEF_TIMEZONE: 'Asia/Shanghai',
      MANAGE_BYPASS: '0',
      BRIEF_JOBS: '0',
    },
  };
}

// 本地时间构造器：getHours() 恒等于给定小时，与机器时区无关。
const at = (hour, minute = 0, day = 5) => new Date(2026, 11, day, hour, minute, 0).getTime();

test('窗口判定：早报 08:00 整点小时内 true，07:59 / 09:00 false', () => {
  assert.equal(shouldRunMorning(at(8, 0)), true);
  assert.equal(shouldRunMorning(at(8, 59)), true);
  assert.equal(shouldRunMorning(at(7, 59)), false);
  assert.equal(shouldRunMorning(at(9, 0)), false);
  assert.equal(shouldRunMorning(at(21, 0)), false);
});

test('窗口判定：晚报 21:00 整点小时内 true，20:59 / 22:00 false', () => {
  assert.equal(shouldRunEvening(at(21, 0)), true);
  assert.equal(shouldRunEvening(at(21, 59)), true);
  assert.equal(shouldRunEvening(at(20, 59)), false);
  assert.equal(shouldRunEvening(at(22, 0)), false);
  assert.equal(shouldRunEvening(at(8, 0)), false);
});

test('窗口判定：非法时间 / 可覆盖小时', () => {
  assert.equal(shouldRunMorning(new Date('invalid')), false);
  assert.equal(shouldRunEvening(NaN), false);
  assert.equal(shouldRunMorning(at(7, 0), { hour: 7 }), true);
  assert.equal(shouldRunEvening(at(20, 0), { hour: 20 }), true);
});

test('默认窗口常量：早报 8 点 / 晚报 21 点，调度状态路径可覆盖', () => {
  assert.equal(briefSchedulePath({ TOMORROW_BRIEF_SCHEDULE_PATH: 'X/state.json' }), 'X/state.json');
  assert.equal(briefSchedulePath({ STORE_DATA_DIR: 'X' }), path.join('X', 'brief-schedule.json'));
  // 2026-12-10 稳定性线：默认开；BRIEF_JOBS=0 才关；MANAGE_BYPASS=1 兼容。
  assert.equal(briefJobsEnabled({}), true, '默认开');
  assert.equal(briefJobsEnabled({ BRIEF_JOBS: '0' }), false, 'BRIEF_JOBS=0 关闭');
  assert.equal(briefJobsEnabled({ BRIEF_JOBS: '0', MANAGE_BYPASS: '1' }), true, 'MANAGE_BYPASS=1 兼容启用');
  assert.equal(briefJobsEnabled({ BRIEF_JOBS: '1' }), true);
  assert.equal(briefJobsEnabled({ MANAGE_BYPASS: '1' }), true);
});

test('幂等：同一天同 kind 连续两次只生成一次（duplicate:true，不重复落盘）', (t) => {
  const { env } = tmpEnv(t);
  const now = at(8, 0);
  const deps = makeDeps(now);
  const first = generateDailyBrief('alice', 'morning', { now, env, deps });
  assert.equal(first.ok, true);
  assert.equal(first.duplicate, false);
  assert.equal(first.kind, 'morning');
  assert.ok(first.job.text.length > 0, '早报正文非空');
  assert.ok(first.job.text.length <= 200, '简报 ≤200 字');
  assert.equal(first.job.form, 'full');
  assert.match(first.job.runId, /^brief-job-/);

  const second = generateDailyBrief('alice', 'morning', { now: now + 30 * 60 * 1000, env, deps: makeDeps(now + 30 * 60 * 1000) });
  assert.equal(second.ok, true);
  assert.equal(second.duplicate, true, '同天同 kind 第二次命中幂等');
  assert.equal(second.job.runId, first.job.runId, '返回同一份 job');

  const state = JSON.parse(fs.readFileSync(env.TOMORROW_BRIEF_SCHEDULE_PATH, 'utf8'));
  assert.equal(state.version, BRIEF_SCHEDULE_VERSION);
  assert.equal(state.jobs.length, 1, '只落一份');
  assert.equal(Object.keys(state.lastRunDay).length, 1);
  assert.equal(state.lastRunDay['alice\u0000morning'], first.job.day);
});

test('幂等：隔天 / 不同 actor / 不同 kind 不受影响', (t) => {
  const { env } = tmpEnv(t);
  const now = at(8, 0);
  assert.equal(generateDailyBrief('alice', 'morning', { now, env, deps: makeDeps(now) }).duplicate, false);
  const nextDay = generateDailyBrief('alice', 'morning', { now: now + 24 * 60 * 60 * 1000, env, deps: makeDeps(now + 24 * 60 * 60 * 1000) });
  assert.equal(nextDay.ok, true);
  assert.equal(nextDay.duplicate, false, '隔天重新生成');
  const evening = generateDailyBrief('alice', 'evening', { now, env, deps: makeDeps(now) });
  assert.equal(evening.ok, true);
  assert.equal(evening.duplicate, false, '同一时刻的另一种 kind 独立生成');
  const bob = generateDailyBrief('bob', 'morning', { now, env, deps: makeDeps(now) });
  assert.equal(bob.duplicate, false, 'actor 之间不共享幂等位');
  const state = JSON.parse(fs.readFileSync(env.TOMORROW_BRIEF_SCHEDULE_PATH, 'utf8'));
  assert.equal(state.jobs.length, 4);
});

test('轮询入口：窗口外 skipped 不读不写；08:00 生成、再 tick 幂等、21:00 生成晚报', (t) => {
  const { env } = tmpEnv(t);
  const actors = ['alice'];

  const out = runBriefJobsTick({ now: at(10, 0), env, actors, deps: makeDeps(at(10, 0)) });
  assert.equal(out.ok, true);
  assert.equal(out.kind, null);
  assert.equal(out.skipped, 'out_of_window');
  assert.equal(out.results.length, 0);
  assert.equal(fs.existsSync(env.TOMORROW_BRIEF_SCHEDULE_PATH), false, '窗口外不落盘');

  const morning = runBriefJobsTick({ now: at(8, 0), env, actors, deps: makeDeps(at(8, 0)) });
  assert.equal(morning.kind, 'morning');
  assert.equal(morning.generated, 1);
  assert.equal(morning.duplicates, 0);

  const again = runBriefJobsTick({ now: at(8, 0) + 60 * 1000, env, actors, deps: makeDeps(at(8, 0) + 60 * 1000) });
  assert.equal(again.generated, 0, '同天第二次 tick 不再新生成');
  assert.equal(again.duplicates, 1);

  const evening = runBriefJobsTick({ now: at(21, 0), env, actors, deps: makeDeps(at(21, 0)) });
  assert.equal(evening.kind, 'evening');
  assert.equal(evening.generated, 1);

  const state = JSON.parse(fs.readFileSync(env.TOMORROW_BRIEF_SCHEDULE_PATH, 'utf8'));
  assert.equal(state.jobs.length, 2, '早报 1 份 + 晚报 1 份');
  assert.deepEqual(state.jobs.map((row) => row.kind).sort(), ['evening', 'morning']);
});

test('生成前置门：偏好关闭 / 无内容 → skipped，不占当天幂等位', (t) => {
  const { env } = tmpEnv(t);
  const now = at(8, 0);
  const deps = makeDeps(now);
  const disabled = generateDailyBrief('alice', 'morning', {
    now, env, deps: { ...deps, resolveManagedBriefs: () => ({ enabled: true, allowed: { morning: false } }) },
  });
  assert.equal(disabled.ok, true);
  assert.equal(disabled.skipped, 'preference_disabled');

  const empty = generateDailyBrief('alice', 'morning', { now, env, deps: { ...deps, listTasks: () => [] } });
  assert.equal(empty.ok, true);
  assert.equal(empty.skipped, 'no_content');
  assert.equal(fs.existsSync(env.TOMORROW_BRIEF_SCHEDULE_PATH), false, 'skip 不写调度状态');

  const ok = generateDailyBrief('alice', 'morning', { now, env, deps });
  assert.equal(ok.duplicate, false, 'skip 后同一窗口仍可正常生成');
});

test('参数校验：空 actor / 非法 kind / 非法 now 返回结构化错误', (t) => {
  const { env } = tmpEnv(t);
  const deps = makeDeps(at(8));
  assert.equal(generateDailyBrief('', 'morning', { now: at(8), env, deps }).code, 'brief.invalid_actor');
  assert.equal(generateDailyBrief('alice', 'noon', { now: at(8), env, deps }).code, 'brief.invalid_kind');
  assert.equal(generateDailyBrief('alice', 'morning', { now: 'bad', env, deps }).code, 'brief.invalid_input');
});
