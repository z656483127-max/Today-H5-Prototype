// push-judge-dryrun.test.mjs —— M1 观察期（影子模式，2026-12-07）
//
// 断点：真实推送路径（guardianTick）只走自有规则 + brakePolicy.judgeSpeakForSend，
//      没有经过 judge/decide.js 的 J1 四态裁决；Today 9 态（push/no_delivery/deferred_dnd/suppressed…）
//      在推送路径不产生。
// 本文件锁定观察期接线：
//   ① 开关 PUSH_JUDGE_DRYRUN 默认开（未设/空/未知 = 开；0/false/off/no = 关）；
//   ② 默认开时：候选逐条跑 decideTask，把「推/不推 + reasonCode」写 <dir>\<本地日期>.jsonl，
//      **不 claimGuardianDelivery、不调 fetch/deliver、不写 deliveredToday**；
//   ③ 同一天同一 actor+taskId 只记一条（dry-run 不 claim 额度，不能靠投递账本去重）；
//   ④ PUSH_JUDGE_DRYRUN=0 恢复原真推路径（真实走 fetch/投递，且不写影子日志）；
//   ⑤ 推/不推归一覆盖推送路径可达的 Today 9 态子集（push/deferred_dnd/no_delivery/suppressed/unknown）。
// 隔离数据目录（mkdtemp）+ fetch 替身，不联网、不启服务；日志目录用 PUSH_JUDGE_DRYRUN_DIR 指到临时目录。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createECDH } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'push-judge-dryrun-'));
const logDir = path.join(dir, 'dryrun-log');
Object.assign(process.env, {
  STORE_BACKEND: 'sqlite',
  STORE_DATA_DIR: dir,
  LEGACY_STORE_DIR: dir,
  P5_STORE_PATH: path.join(dir, 'p5.sqlite'),
  TOMORROW_AUTHN_ENABLED: '1',
  TOMORROW_STATE_PATH: path.join(dir, 'tomorrow-state.json'),
  TOMORROW_MEMORY_PATH: path.join(dir, 'memory.json'),
  TOMORROW_SCENE_PATH: path.join(dir, 'scene.json'),
  TOMORROW_SUPPRESSION_PATH: path.join(dir, 'suppression.json'),
  TOMORROW_CALENDAR_PATH: path.join(dir, 'calendar.json'),
  PUSH_SUBSCRIPTIONS_PATH: path.join(dir, 'push-subscriptions.json'),
  PUSH_VAPID_PRIVATE: Buffer.alloc(32, 7).toString('base64url'),
  TOMORROW_CANDIDATE_PIPELINE_ENABLED: '0',
  SCHEDULER_ENABLED: '0',
  // 与 p5 测试环境同口径：既有推送冻结测试断言真推路径；观察期用例自己按 env 打开。
  PUSH_JUDGE_DRYRUN: '0',
});
delete process.env.TOMORROW_DEMO_ACTOR;

const { guardianTick } = await import('./pushGuardian.js');
const { createPushService } = await import('./pushService.js');
const { storeForOwner } = await import('./authn/ownerStore.js');
const { acceptRun, confirmRun } = await import('./runService.js');
const { readDayState } = await import('./events/state.js');
const { localDayKey } = await import('./events/identity.js');
const {
  pushJudgeDryRunEnabled, pushDryRunDir, pushDryRunLogPath, pushStateOf, judgePushCandidate,
  buildPushDryRunTickRecord, PUSH_DRYRUN_DEFAULT_DIR,
} = await import('./readModels/pushJudge.js');

after(() => {
  try { globalThis.__todaySqlite?.close?.(); } catch { /* ignore */ }
  delete globalThis.__todaySqlite;
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
});

const at = (hour, minute = 0) => new Date(2026, 0, 8, hour, minute).getTime();
const dryEnv = (overrides = {}) => ({ ...process.env, PUSH_JUDGE_DRYRUN: '1', PUSH_JUDGE_DRYRUN_DIR: logDir, ...overrides });
const logFileOf = (nowMs) => path.join(logDir, localDayKey(nowMs) + '.jsonl');
const readLog = (nowMs) => fs.readFileSync(logFileOf(nowMs), 'utf8').split('\n').map((line) => line.trim()).filter(Boolean).map((line) => JSON.parse(line));
const dryRecords = (nowMs, kind = 'push_dry_run', actor = null) => readLog(nowMs)
  .filter((row) => row.kind === kind && (actor === null || row.actor === actor));
const deliveredTodayOf = (actor, nowMs) => Number((readDayState({ actor, dayKey: localDayKey(nowMs), fields: ['deliveredToday'] }).values?.deliveredToday?.count) || 0);

async function seed(actor, { count = 1, dueAt = null } = {}) {
  const key = createECDH('prime256v1');
  key.generateKeys();
  const subscribed = createPushService().upsertSubscription({ actor, subscription: {
    endpoint: 'https://push.example/' + actor,
    keys: { auth: Buffer.alloc(16, 5).toString('base64url'), p256dh: key.getPublicKey('base64url') },
  } });
  assert.equal(subscribed.ok, true, '夹具错误：订阅失败 ' + actor);
  const store = storeForOwner(actor);
  const tasks = [];
  for (let i = 0; i < count; i += 1) {
    const accepted = acceptRun(store, { actor, operationId: actor + '-' + i, text: '整理本周计划 ' + i });
    assert.equal(accepted.ok, true, '夹具错误：建 run 失败 ' + i);
    const confirmed = await confirmRun(store, { actor, runId: accepted.run.id, draftVersion: accepted.draftVersion });
    assert.equal(confirmed.ok, true, '夹具错误：确认 run 失败 ' + i);
    assert.ok(confirmed.task && confirmed.task.id, '夹具错误：确认后无任务');
    if (dueAt !== null) {
      assert.equal(store.tasks.update(confirmed.task.id, { dueAt }).ok, true, '夹具错误：写 dueAt 失败');
    }
    tasks.push(confirmed.task);
  }
  return tasks;
}

// ============ ① 开关：默认开，显式才关 ============

test('观察期开关：默认开；0/false/off/no 关；未知值按开（观察期宁可不推）', () => {
  assert.equal(pushJudgeDryRunEnabled({}), true, '未设置 → 默认观察期');
  assert.equal(pushJudgeDryRunEnabled({ PUSH_JUDGE_DRYRUN: '' }), true, '空串 → 观察期');
  assert.equal(pushJudgeDryRunEnabled({ PUSH_JUDGE_DRYRUN: '   ' }), true, '空白 → 观察期');
  for (const on of ['1', 'true', 'on', 'yes', 'TRUE', 'On']) {
    assert.equal(pushJudgeDryRunEnabled({ PUSH_JUDGE_DRYRUN: on }), true, on + ' → 观察期');
  }
  for (const off of ['0', 'false', 'off', 'no', '0 ', 'FALSE']) {
    assert.equal(pushJudgeDryRunEnabled({ PUSH_JUDGE_DRYRUN: off }), false, off + ' → 真推');
  }
  assert.equal(pushJudgeDryRunEnabled({ PUSH_JUDGE_DRYRUN: 'garbage' }), true, '未知值 → 安全侧观察期');
});

test('影子日志路径：默认 C:\\todaycap\\push-dryrun\\<本地日期>.jsonl；DIR 可覆盖', () => {
  const nowMs = at(12);
  assert.equal(localDayKey(nowMs), '2026-01-08');
  assert.equal(pushDryRunDir({}), process.platform === 'win32' ? PUSH_DRYRUN_DEFAULT_DIR : pushDryRunDir({}));
  if (process.platform === 'win32') assert.equal(PUSH_DRYRUN_DEFAULT_DIR, 'C:\\todaycap\\push-dryrun');
  const custom = path.join(dir, 'custom-log');
  assert.equal(pushDryRunLogPath({ env: { PUSH_JUDGE_DRYRUN_DIR: custom }, nowMs }), path.join(custom, '2026-01-08.jsonl'));
  assert.equal(pushDryRunLogPath({ env: { PUSH_JUDGE_DRYRUN_DIR: '  ' }, nowMs }).endsWith('2026-01-08.jsonl'), true, '空白 DIR 回默认');
});

// ============ ⑤ 推/不推归一：推送路径可达的 Today 9 态子集 ============

test('推/不推归一：keep/reform→push；defer→deferred_dnd；判断层 drop→no_delivery；用户约束→suppressed；静音→suppressed；异常→unknown', () => {
  assert.equal(pushStateOf({ judgment: { verdict: 'keep', code: 'IMPORTANT' } }), 'push');
  assert.equal(pushStateOf({ judgment: { verdict: 'reform', code: 'CAP_OVER_IMPORTANT' } }), 'push', 'give_brief 仍投递（Today: push_reform）');
  assert.equal(pushStateOf({ judgment: { verdict: 'defer', code: 'TIMING_NO' } }), 'deferred_dnd');
  assert.equal(pushStateOf({ judgment: { verdict: 'drop', code: 'CAP_OVER' } }), 'no_delivery', '判断层自己判不值得给');
  assert.equal(pushStateOf({ judgment: { verdict: 'drop', code: 'USER_DISMISS' } }), 'suppressed', '用户约束来源');
  assert.equal(pushStateOf({ judgment: { verdict: 'drop', code: 'SUPPRESSED' }, suppressed: true }), 'suppressed');
  assert.equal(pushStateOf({ judgment: { verdict: 'unexpected' } }), 'unknown');
  assert.equal(pushStateOf(null), 'suppressed', '静音/禁提无条目 → suppressed');
  assert.equal(judgePushCandidate({ ctx: null, task: null }).ok, false, '判断不可得时明确失败，不伪造结论');
  // 风险 d：routed 模式到点判据被候选管线旁路，tick 汇总必须显式标注覆盖口径（M2 报表不能把缺席算成判断层不给）。
  const legacyTick = buildPushDryRunTickRecord({ actor: 'a', nowMs: 1767873600000, routeMode: 'legacy' });
  assert.equal(legacyTick.routeMode, 'legacy');
  assert.equal(legacyTick.dueChannel, 'merged_due_push_targets');
  const routedTick = buildPushDryRunTickRecord({ actor: 'a', nowMs: 1767873600000, routeMode: 'routed' });
  assert.equal(routedTick.routeMode, 'routed');
  assert.equal(routedTick.dueChannel, 'bypassed_by_candidate_pipeline');
  assert.equal(buildPushDryRunTickRecord({ routeMode: 'garbage' }).routeMode, 'legacy', '未知模式按 legacy 兜底不丢字段');
});

// ============ ② 观察期默认开：记录但不推 ============

test('观察期默认开：候选跑判断层并写日志（推/不推+reasonCode），零投递副作用', async (t) => {
  const actor = 'dryrun-owner';
  const nowMs = at(12);
  const [task] = await seed(actor);
  let transportCalls = 0;
  t.mock.method(globalThis, 'fetch', async () => { transportCalls += 1; throw new Error('观察期不得调用推送通道'); });

  // 关键口径：**未设置**开关 → 默认观察期（不是只有显式 =1 才观察）。
  const env = { ...process.env, PUSH_JUDGE_DRYRUN_DIR: logDir };
  delete env.PUSH_JUDGE_DRYRUN;
  const result = await guardianTick({ actor, env, nowMs });
  assert.equal(result.ok, true);
  assert.equal(result.dryRun, true, '默认开 = 观察期');
  assert.equal(result.deliveryStatus, 'dry_run');
  assert.equal(result.mode, 'judge_dryrun', 'mode 标记');
  assert.deepEqual(result.sent, [], '观察期 sent 必须为空');
  assert.equal(transportCalls, 0, '观察期绝不调用推送通道');
  assert.equal(deliveredTodayOf(actor, nowMs), 0, '观察期不写 deliveredToday');

  assert.equal(result.observed.length, 1, '唯一候选被判断一次');
  const seen = result.observed[0];
  assert.equal(seen.taskId, task.id);
  assert.equal(seen.wouldPush, true, '新任务应判为推');
  assert.equal(seen.pushState, 'push');
  assert.ok(typeof seen.reasonCode === 'string' && seen.reasonCode.length > 0, '必须带 reasonCode');
  assert.equal(seen.pipelineWouldAttempt, true, '原推送路径此刻也会发（记录对照）');

  assert.ok(fs.existsSync(logFileOf(nowMs)), '影子日志文件已创建');
  const rows = readLog(nowMs).filter((row) => row.actor === actor);
  const candidates = rows.filter((row) => row.kind === 'push_dry_run');
  assert.equal(candidates.length, 1);
  const record = candidates[0];
  assert.equal(record.actor, actor);
  assert.equal(record.taskId, task.id);
  assert.equal(record.wouldPush, true);
  assert.equal(record.pushState, 'push');
  assert.equal(record.reasonCode, seen.reasonCode);
  assert.ok(record.judge && ['keep', 'reform'].includes(record.judge.verdict), 'judge.verdict 记录四态裁决');
  assert.ok(record.judge.params && record.judge.params.capacity, 'judge.params 记录判断输入参数');
  assert.ok(record.judge.tags, 'judge.tags 记录标签依据');
  assert.equal(record.pipeline.wouldAttempt, true);
  assert.equal(record.dueAt, null, '非到期候选 dueAt 记 null（不能被 Number(null) 变成 0）');
  const tick = rows.filter((row) => row.kind === 'push_dry_run_tick');
  assert.equal(tick.length, 1, '每 tick 一条汇总（心跳/打扰计数口径）');
  assert.equal(tick[0].entries, 1);
  assert.equal(tick[0].logged, 1);
  assert.equal(tick[0].decisions.push, 1);
  assert.equal(tick[0].day, '2026-01-08');
  assert.equal(tick[0].routeMode, 'legacy', '默认部署（候选管线关）= 到点通道合并，观察覆盖到点提醒');
  assert.equal(tick[0].dueChannel, 'merged_due_push_targets');
});

test('观察期同日去重：同一候选 5 分钟后再次 tick 不重复记录', async (t) => {
  const actor = 'dryrun-dedupe-owner';
  const nowMs = at(14);
  await seed(actor);
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('观察期不得调用推送通道'); });
  const first = await guardianTick({ actor, env: dryEnv(), nowMs });
  assert.equal(first.observed.length, 1);
  const second = await guardianTick({ actor, env: dryEnv(), nowMs: nowMs + 5 * 60 * 1000 });
  assert.equal(second.dryRun, true);
  assert.equal(second.observed.length, 1);
  assert.equal(second.observed[0].duplicate, true, '第二次标记为重复观察');
  assert.equal(second.dryRunLog.dedupedObserved, 1);
  assert.equal(dryRecords(nowMs, 'push_dry_run', actor).length, 1, '当天同一任务只留一条候选记录');
  assert.equal(dryRecords(nowMs, 'push_dry_run_tick', actor).length, 2, '汇总行每 tick 一条');
});

test('观察期：到点提醒（dueEntry）同样只记录不推', async (t) => {
  const actor = 'dryrun-due-owner';
  const nowMs = at(9);
  const [task] = await seed(actor, { dueAt: nowMs });
  let transportCalls = 0;
  t.mock.method(globalThis, 'fetch', async () => { transportCalls += 1; return new Response(null, { status: 201 }); });
  const result = await guardianTick({ actor, env: dryEnv(), nowMs });
  assert.equal(result.dryRun, true);
  assert.equal(transportCalls, 0);
  assert.equal(result.observed[0].wouldPush, true);
  const record = dryRecords(nowMs, 'push_dry_run', actor).find((row) => row.taskId === task.id);
  assert.ok(record, '到期候选写入了影子日志');
  assert.equal(record.taskId, task.id);
  assert.equal(record.dueEntry, true, '到点候选标记 dueEntry');
  assert.equal(record.dueAt, nowMs);
  assert.equal(record.pipeline.wouldAttempt, true);
});

// ============ ④ 真推模式开关：=0 恢复原路径 ============

test('真推模式开关：PUSH_JUDGE_DRYRUN=0 走原真推路径（真实投递、不写影子日志）', async (t) => {
  const actor = 'real-push-owner';
  const nowMs = at(10);
  await seed(actor);
  let transportCalls = 0;
  t.mock.method(globalThis, 'fetch', async () => { transportCalls += 1; return new Response(null, { status: 201 }); });
  const realLogDir = path.join(dir, 'real-mode-log');
  const env = { ...process.env, PUSH_JUDGE_DRYRUN: '0', PUSH_JUDGE_DRYRUN_DIR: realLogDir };
  const result = await guardianTick({ actor, env, nowMs });
  assert.equal(result.ok, true);
  assert.equal(result.dryRun, undefined, '=0 时不是观察期');
  assert.equal(result.sent.length, 1, '真推路径真实投递 1 条');
  assert.equal(transportCalls, 1);
  assert.equal(deliveredTodayOf(actor, nowMs), 1, '真推路径照旧记 deliveredToday');
  assert.equal(fs.existsSync(realLogDir), false, '真推模式不写影子日志');
});
