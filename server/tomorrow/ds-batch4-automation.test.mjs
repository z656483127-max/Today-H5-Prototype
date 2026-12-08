// ds-batch4-automation.test.mjs —— 批次 4 反例（TDD 红灯）：T4.2 自动化调度 notifyPolicy 接线（M-10）
// 基线：d5076af（全量 1493 绿；批次 1/2 的 12 组冻结反例 + 批次 3 五组冻结反例）。
// 用途：TDD 红灯——现在应失败（自动化调度只有手动触发，没有 due/fire 执行入口；属「未实现」，
//       不是夹具/语法错误）；Codex 按本文件头契约接线后，同一命令应转绿。
//       本文件只写断言，不改产品代码、不改 package.json、不启服务、不联网、不写仓库 data/。
//
// 【目标行为】定时/周期自动化任务到点 → notifyPolicy（always | if_action）决定是否派发 →
//   走既有准入/路由（candidatePipeline.publishCandidate = admission + router）→ 候选；
//   并与推送日上限（day_state deliveredToday，G8 每日 5 条）联动。
//   本批次不实现真实推送发送：「派发」= 候选队列落库；真实发送仍由 pushGuardian / push tick 消费候选。
//   fireAutomation 不得外呼网络、不得伪造「已发送」。
//
// 【现状（为什么本文件现在应红，只读确认 @d5076af）】
//   · server/tomorrow/automationScheduler.js 不存在——没有 dueAutomations / fireAutomation 入口；
//   · proactiveScheduler.buildProactiveSnapshot 只是读时快照（注释自述「有卡片调度器、无 user_state 守护」），
//     没有到点触发、没有 notifyPolicy 概念；
//   · capabilities/scheduler 是恒 unavailable 的预留端口（批次 2 冻结：不得启用它冒充真实调度）；
//   · pushGuardian 只有手动/HTTP tick 消费既有路由候选，不驱动自动化、也没有 notifyPolicy 分支。
//   全仓 grep notifyPolicy / dueAutomations / automationScheduler 均无产品实现 → 本文件 0/a/b/c/c2/d/e 红。
//
// ============================== 冻结契约（Codex 按此接线） ==============================
// 0) 新文件 server/tomorrow/automationScheduler.js（ESM），导出：
//    · NOTIFY_POLICIES = Object.freeze(['always', 'if_action'])
//        与 Today 自动化模型一致（notifyPolicy 只有两个值，顺序冻结；不是 9 态推送管道）。
//    · AUTOMATION_DAILY_CAP = 5
//        与 pushGuardian 的 G8 日上限同一口径（每天最多推 5 条）。
//    · dueAutomations({ actor, now }) -> Array<{ id, taskId, notifyPolicy, ...可带额外字段 }>
//    · fireAutomation({ actor, id, now }) -> 见 3)
//    · 两个函数 now 都必须接受毫秒时间戳（必填、不得读墙钟）；不得抛异常，失败显式返回对象。
//    · 不要求改 proactiveScheduler.js / pushGuardian.js 的既有导出与语义（本文件不动它们）。
//
// 1) 自动化存储（JSON 域，actor 分区，版本 1）：
//    路径 = TOMORROW_AUTOMATION_PATH || path.join(STORE_DATA_DIR || <cwd>/data, 'automations.json')
//    结构：{ version: 1, automations: [ {
//        id: 非空字符串, actor: 非空字符串, taskId: 非空字符串,
//        notifyPolicy: 'always' | 'if_action',
//        enabled: 布尔（=== true 才参与调度；false/缺省不参与）,
//        schedule: { type: 'once', executeAt: <可解析时间> }
//                | { type: 'daily', time: 'HH:MM' },           // 服务器本地时区/本地日
//        lastTriggeredAt: null | <可解析时间>,
//        createdAt: <可解析时间>
//    } ] }
//    · 每次调用现场读文件（不缓存，便于接线/测试注入）；actor 严格隔离，不得返回他 actor 的记录；
//    · 存储损坏/不可读：不得静默编造——本文件不冻结其返回形状，但任何情况下都不得伪造 due 项或派发。
//
// 2) dueAutomations({ actor, now })：
//    · once ：now >= executeAt 且 lastTriggeredAt == null        → 到点；
//    · daily：本地 now 时刻 >= time，且 lastTriggeredAt 不在本地今天 → 到点（周期任务当天只到点一次）；
//    · now 早于触发时刻 → 不返回（不得提前触发）；enabled !== true / actor 不匹配 / 未知 schedule 类型 → 忽略；
//    · 返回数组（不是 {ok} 包装），按触发时刻升序（同刻按 id 稳定排序）；
//      每项至少 { id: 非空, taskId: 非空, notifyPolicy: 'always'|'if_action' }，额外字段允许；
//    · 纯读：不写文件、不派发、不外呼；不校验关联任务是否真实存在（任务可用性在 fire 时判定）。
//
// 3) fireAutomation({ actor, id, now })：
//    · 未知 id / 他 actor 的 id / 非法入参 → { ok:false, code:'automation.not_found', message:<非空> }
//      （不得抛异常；不得泄漏他 actor 记录的存在性或内容）；
//    · 每日上限联动：读 day_state 当日 deliveredToday（events/state.js 的 readDayState，
//      dayKey = events/identity.localDayKey(now)）：
//        count >= AUTOMATION_DAILY_CAP → { ok:false, code:'quota_exceeded', message:<非空，说明日上限> }
//        且不派发候选、不消耗本次触发（不写 lastTriggeredAt，额度恢复后仍可触发）；
//        读失败必须 fail-closed 显式失败（不得放行派发）。
//    · notifyPolicy === 'if_action' 且「无行动」→ { ok:true, skipped:true, reason:'if_action_no_action' }：
//        不派发、不产生候选。「有行动」判据（冻结）：关联 task 存在、status === 'succeeded'、
//        Array.isArray(task.result.items) 且 task.result.items.length > 0；任一不满足即「无行动」。
//    · 派发（always 无条件下；if_action 且有行动时）：
//        - 必须真实走既有准入/路由 candidatePipeline.publishCandidate（不得绕过 admission/router 伪造 candidateId，
//          也不得直接调推送服务/网络）；
//        - 候选内容必须来自关联任务成果（不得编造事实/证据）。冻结映射：
//            sourceKind: 'plan'
//            sourceId  : 稳定口径，同一 automation 同一触发时刻重放不产生第二条候选
//                        （建议 'automation:' + id + ':' + localDayKey(now)）
//            source    : { id: 'automation:' + id }
//            payload.fact     = task.result.title（缺则 task.name）
//            payload.evidences= [{ observedAt: task.result.evidence.occurredAt,
//                                  text: task.result.evidence.quotes?.[0] ?? task.result.evidence.sourceText }]
//            payload.freshUntil = task.result.freshUntil ?? task.result.evidence.freshUntil
//            target    = { type: 'task', id: automation.taskId }
//        - 成功 → { ok:true, dispatched:{ candidateId:<非空>, lane:'fast'|'queue' } }
//          （candidateId/lane 取 publishCandidate 的真实结果；lane==='refuse' 不算派发）；
//        - 候选被拒（refuse）→ { ok:false, code:'candidate.refused', ... }（显式，不静默）；
//          管线开关关闭（TOMORROW_CANDIDATE_PIPELINE_ENABLED !== '1'）→ { ok:false, code:'candidate.disabled', ... }；
//        - 成功派发后原子写 lastTriggeredAt = <now 的 ISO>，同一次触发不再出现在 dueAutomations；
//    · 重放（同一 automation 同一 now 第二次 fire）不得新增第二条候选收据；
//      必须显式返回对象（ok:true + duplicate/skipped 语义均可，或显式错误码），不得抛异常。
//
// 4) 回归护栏（现在应绿；接线后必须仍绿）：
//    · proactiveScheduler.buildProactiveSnapshot 既有读时快照语义不变
//      （muted 永不调度 / 屏蔽主题转 suppressed / tick.pending 计数口径）；
//    · capabilities/scheduler 预留端口仍恒 unavailable（meta.enabled === false；probe/run 不因本次接线被打开）——
//      本批次不得靠「启用预留调度端口」造假绿，真实自动化调度走新模块。
//
// 【冻结反例（本文件 8 组；接线前预期 1 绿 + 7 红，接线后 8/8 绿）】
//   0) 契约存在性：模块/4 个导出/两值策略冻结/日上限常量                     —— 现在红
//   a) due 列表按时间：到点才返回（不提前）、升序、enabled=false 与他 actor 不出现 —— 现在红
//   b) always 到点触发 → 派发（candidateId+lane 非空）且候选收据真实可见、绑定关联任务；
//      重放不重复、同一触发不再 due                                          —— 现在红
//   c) if_action 无行动（成果 items 为空 / 任务未成功）→ 显式 skipped+reason，不派发、无候选 —— 现在红
//   c2) 对照：if_action 有行动 → 正常派发（策略不阻断确有行动的通知）          —— 现在红
//   d) 超日上限 → 显式 quota_exceeded（不静默、不派发）；cap-1 边界仍放行     —— 现在红
//   e) 显式失败：未知/他 actor 的 id、非法入参 → ok:false+code，不抛、不泄漏  —— 现在红
//   f) 回归护栏：proactiveScheduler 语义 + 预留 scheduler 端口恒 unavailable  —— 现在应绿
//
// 运行（仓库根）：node --test server/tomorrow/ds-batch4-automation.test.mjs
// 接绿要求（Codex）：实现上述契约后把本文件挂进 package.json 的 test:p5 列表（本文件不改 package.json）。
// =========================================================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const MODULE_REL = 'server/tomorrow/automationScheduler.js';
const HOUR = 60 * 60 * 1000;

// 冻结时钟：本地 2026-12-01 12:00（daily 09:00 已到点；用于「不提前触发」的对照）。
const NOW = new Date(2026, 11, 1, 12, 0, 0, 0).getTime();
const iso = (ms) => new Date(ms).toISOString();
const onceAt = (ms) => ({ type: 'once', executeAt: iso(ms) });
const DAILY_MORNING = { type: 'daily', time: '09:00' };

// ---- 隔离环境：必须在动态 import 产品模块之前设置（store/sqlite 在模块加载期读 env）----
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-b4-automation-'));
const STORE_DIR = path.join(dir, 'store');
// 放在 STORE_DATA_DIR 下，使「env 覆盖路径」与「默认路径」一致，夹具不依赖实现细节；
// 但契约仍要求 TOMORROW_AUTOMATION_PATH 覆盖生效（实现需自行遵守）。
const AUTOMATION_PATH = path.join(STORE_DIR, 'automations.json');
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = STORE_DIR;
process.env.LEGACY_STORE_DIR = path.join(dir, 'legacy');
process.env.P5_STORE_PATH = path.join(dir, 'p5.sqlite');
process.env.TOMORROW_STATE_PATH = path.join(dir, 'tomorrow-state.json');
process.env.TOMORROW_AUTOMATION_PATH = AUTOMATION_PATH;
process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED = '1'; // 本文件验证真实「准入→路由→候选」接线
process.env.TOMORROW_AUTHN_ENABLED = '0'; // 演示单 owner 边界（非账号模式）
process.env.SCHEDULER_ENABLED = '0'; // 不得启动任何真实定时器
process.env.P5_SESSION_SECRET = 'ds-batch4-automation-secret';
process.env.TOMORROW_DEMO_SESSION = '1';
delete process.env.TOMORROW_DEMO_ACTOR;
delete process.env.RATE_LIMIT_MAX;
fs.mkdirSync(STORE_DIR, { recursive: true });
fs.mkdirSync(path.join(dir, 'legacy'), { recursive: true });
// server/store/sqlite.js 的迁移/夹具目录按 process.cwd() 解析：统一从仓库根执行。
if (process.cwd() !== ROOT) process.chdir(ROOT);

test.after(() => {
  try {
    globalThis.__todaySqlite?.close?.();
  } catch (_) {
    /* ignore */
  }
  delete globalThis.__todaySqlite;
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch (_) {
    /* ignore */
  }
});

// ---- 触发迁移（tomorrow_admission_candidates / tomorrow_candidate_routes / tomorrow_day_state 等）----
const { ensureSqlite } = await import(pathToFileURL(path.join(ROOT, 'server', 'store', 'sqlite.js')).href);
ensureSqlite();
const { store } = await import(pathToFileURL(path.join(ROOT, 'server', 'store', 'index.js')).href);
const { bumpDayState, readDayState } = await import(
  pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'events', 'state.js')).href,
);
const { localDayKey } = await import(
  pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'events', 'identity.js')).href,
);
const { readCandidateReceipts, candidatePipelineEnabled } = await import(
  pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'candidatePipeline.js')).href,
);
const { buildProactiveSnapshot } = await import(
  pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'proactiveScheduler.js')).href,
);

const preview = (value) => {
  try {
    const text = JSON.stringify(value);
    if (text === undefined) return String(value);
    return text.length > 300 ? text.slice(0, 300) + '…' : text;
  } catch (_) {
    return String(value);
  }
};

// ---------------- 待接线模块装载：缺失/加载失败给出「功能缺失」人话，而不是裸模块错误 ----------------
let apiCache = null;
async function schedulerApi() {
  if (apiCache) return apiCache;
  const abs = path.join(ROOT, MODULE_REL);
  assert.ok(
    fs.existsSync(abs),
    '❌ 待接线：' + MODULE_REL + ' 不存在——自动化调度执行入口未实现（本文件只冻结验收口径，不改产品代码）。\n' +
      '按文件头契约新增该模块，导出 NOTIFY_POLICIES / AUTOMATION_DAILY_CAP / dueAutomations / fireAutomation。',
  );
  let mod;
  try {
    mod = await import(pathToFileURL(abs).href);
  } catch (error) {
    assert.fail('❌ 待接线：' + MODULE_REL + ' 存在但加载失败：' + String((error && error.message) || error));
  }
  const missing = ['dueAutomations', 'fireAutomation', 'NOTIFY_POLICIES', 'AUTOMATION_DAILY_CAP']
    .filter((name) => mod[name] === undefined);
  assert.deepEqual(
    missing,
    [],
    '❌ 待接线：' + MODULE_REL + ' 缺少导出 ' + missing.join('/') +
      '（契约见文件头；当前导出=' + JSON.stringify(Object.keys(mod)) + '）',
  );
  assert.equal(typeof mod.dueAutomations, 'function', 'dueAutomations 必须是函数');
  assert.equal(typeof mod.fireAutomation, 'function', 'fireAutomation 必须是函数');
  apiCache = mod;
  return mod;
}

// ---------------- 夹具 helpers（临时库 + 公开 store API；不直接改表） ----------------
function automationRecord({ id, actor, taskId, notifyPolicy = 'always', enabled = true, schedule, lastTriggeredAt = null }) {
  return { id, actor, taskId, notifyPolicy, enabled, schedule, lastTriggeredAt, createdAt: iso(NOW - 30 * 24 * HOUR) };
}

function writeAutomations(automations) {
  fs.mkdirSync(path.dirname(AUTOMATION_PATH), { recursive: true });
  fs.writeFileSync(AUTOMATION_PATH, JSON.stringify({ version: 1, automations }), 'utf8');
}

function createTask(id) {
  const created = store.tasks.create({
    id,
    name: '自动化夹具-' + id,
    description: 'DSH 批次4 冻结反例夹具',
    status: 'queued',
    taskType: 'plan',
  });
  assert.equal(created.ok, true, '夹具：创建任务失败 ' + id + ' ' + preview(created));
  return id;
}

const FIXTURE_EVIDENCE = () => ({
  sourceText: 'DSH 批次4 夹具原文',
  quotes: ['DSH 批次4 夹具原文'],
  refs: [],
  url: null,
  occurredAt: iso(NOW - HOUR),
  freshUntil: iso(NOW + 24 * HOUR),
});

// 执行成功任务夹具：用公开 store API（create → claim → finishRun）写成果，shape 对齐 completedPlanResult。
function seedSucceededTask(id, { items = [{ what: '示例行动项' }], title = '成果-' + id } = {}) {
  createTask(id);
  const claimed = store.tasks.claimQueued({ taskId: id, now: NOW, leaseMs: 60_000, workerId: 'ds-b4-automation' });
  assert.ok(claimed && claimed.lease_token, '夹具：认领任务失败 ' + id + ' ' + preview(claimed));
  const evidence = FIXTURE_EVIDENCE();
  const finished = store.tasks.finishRun({
    taskId: id,
    leaseToken: claimed.lease_token,
    status: 'succeeded',
    result: { title, items, evidence, freshUntil: evidence.freshUntil, progress: 100, mode: 'rule', sourceText: evidence.sourceText },
    now: NOW,
  });
  assert.equal(finished.ok, true, '夹具：写入任务成果失败 ' + id + ' ' + preview(finished));
  return id;
}

function receiptsOf(actor) {
  const result = readCandidateReceipts({ actor, limit: 100 });
  assert.equal(result.ok, true, '夹具：候选收据读口失败（管线上报错）：' + preview(result));
  return result.items;
}

// ==================================================================================
// 0) 契约存在性
// ==================================================================================
test('T4.2-0｜契约存在性：automationScheduler 导出两值策略/日上限/两个执行入口', async () => {
  const mod = await schedulerApi();
  assert.ok(Array.isArray(mod.NOTIFY_POLICIES), 'NOTIFY_POLICIES 必须是数组，实际=' + preview(mod.NOTIFY_POLICIES));
  assert.deepEqual(
    [...mod.NOTIFY_POLICIES],
    ['always', 'if_action'],
    'notifyPolicy 冻结为两值 always / if_action（与 Today 自动化模型一致，顺序冻结），实际=' + preview(mod.NOTIFY_POLICIES),
  );
  assert.ok(Object.isFrozen(mod.NOTIFY_POLICIES), 'NOTIFY_POLICIES 必须 Object.freeze（策略单一真源，不得被调用方改写）');
  assert.ok(
    Number.isSafeInteger(mod.AUTOMATION_DAILY_CAP) && mod.AUTOMATION_DAILY_CAP > 0,
    'AUTOMATION_DAILY_CAP 必须是正整数，实际=' + preview(mod.AUTOMATION_DAILY_CAP),
  );
  assert.equal(
    mod.AUTOMATION_DAILY_CAP,
    5,
    'AUTOMATION_DAILY_CAP 必须与 pushGuardian 的 G8 日上限同一口径（每天最多推 5 条），实际=' + mod.AUTOMATION_DAILY_CAP,
  );
});

// ==================================================================================
// a) due 列表按时间返回（不提前触发）+ 升序 + enabled/actor 过滤
// ==================================================================================
test('T4.2-a｜due 列表按时间：到点才返回、按触发时刻升序、enabled=false 与他 actor 不出现', async () => {
  const { dueAutomations } = await schedulerApi();
  const A = 'ds-b4-due-owner';
  const OTHER = 'ds-b4-due-other';
  writeAutomations([
    automationRecord({ id: 'auto-daily', actor: A, taskId: 'task-due-daily', schedule: DAILY_MORNING }),
    automationRecord({ id: 'auto-early', actor: A, taskId: 'task-due-early', schedule: onceAt(NOW - 2 * HOUR) }),
    automationRecord({
      id: 'auto-late',
      actor: A,
      taskId: 'task-due-late',
      notifyPolicy: 'if_action',
      schedule: onceAt(NOW - 30 * 60 * 1000),
    }),
    automationRecord({ id: 'auto-future', actor: A, taskId: 'task-due-future', schedule: onceAt(NOW + HOUR) }),
    automationRecord({
      id: 'auto-disabled',
      actor: A,
      taskId: 'task-due-disabled',
      enabled: false,
      schedule: onceAt(NOW - HOUR),
    }),
    automationRecord({ id: 'auto-other-actor', actor: OTHER, taskId: 'task-due-other', schedule: onceAt(NOW - HOUR) }),
  ]);

  const due = await dueAutomations({ actor: A, now: NOW });
  assert.ok(Array.isArray(due), 'dueAutomations 必须返回数组（不是 {ok} 包装），实际=' + preview(due));
  const ids = due.map((item) => item && item.id);
  assert.deepEqual(
    ids,
    ['auto-daily', 'auto-early', 'auto-late'],
    '只返回本 actor 已到点且 enabled 的记录，并按触发时刻升序（daily 09:00 < once 10:00 < once 11:30）；实际=' + preview(ids),
  );
  assert.ok(!ids.includes('auto-future'), '未到点不得提前触发（now < executeAt）');
  assert.ok(!ids.includes('auto-disabled'), 'enabled=false 不得参与调度');
  assert.ok(!ids.includes('auto-other-actor'), 'actor 隔离：不得返回他 actor 的自动化');
  for (const item of due) {
    assert.equal(typeof item.id, 'string', 'due 项必须带非空 id，实际=' + preview(item));
    assert.ok(item.id.trim(), 'due 项 id 必须非空，实际=' + preview(item.id));
    assert.equal(typeof item.taskId, 'string', 'due 项必须带 taskId（触发后要派发的关联任务），实际=' + preview(item));
    assert.ok(item.taskId.trim(), 'due 项 taskId 必须非空，实际=' + preview(item.taskId));
    assert.ok(
      ['always', 'if_action'].includes(item.notifyPolicy),
      'due 项必须带各自 notifyPolicy（always|if_action），实际=' + preview(item.notifyPolicy),
    );
  }
  assert.equal(
    due.find((item) => item.id === 'auto-late')?.notifyPolicy,
    'if_action',
    '每项 notifyPolicy 必须取自该自动化自身（不得统一填 always）',
  );
});

// ==================================================================================
// b) always 到点触发 → 走准入/路由派发
// ==================================================================================
test('T4.2-b｜always 到点 → 派发（candidateId+lane 非空、收据真实可见、绑定关联任务、重放不重复）', async () => {
  const { dueAutomations, fireAutomation } = await schedulerApi();
  const A = 'ds-b4-always-owner';
  assert.equal(candidatePipelineEnabled(), true, '夹具：TOMORROW_CANDIDATE_PIPELINE_ENABLED 必须为 1（文件顶部已设）');
  const taskId = seedSucceededTask('task-b-always', { items: [{ what: '整理季度会议材料', when: '明天上午' }] });
  writeAutomations([
    automationRecord({ id: 'auto-b-always', actor: A, taskId, notifyPolicy: 'always', schedule: onceAt(NOW - HOUR) }),
  ]);

  const due = await dueAutomations({ actor: A, now: NOW });
  assert.deepEqual(due.map((item) => item.id), ['auto-b-always'], '前提：该自动化应到点（夹具自检）');

  const fired = await fireAutomation({ actor: A, id: 'auto-b-always', now: NOW });
  assert.equal(fired?.ok, true, 'always 策略到点应派发成功，实际=' + preview(fired));
  assert.ok(
    fired.dispatched && typeof fired.dispatched === 'object',
    '成功必须显式返回 dispatched:{candidateId, lane}，实际=' + preview(fired),
  );
  assert.equal(typeof fired.dispatched.candidateId, 'string', 'dispatched.candidateId 必须是字符串，实际=' + preview(fired.dispatched));
  assert.ok(fired.dispatched.candidateId.trim(), 'dispatched.candidateId 必须非空，实际=' + preview(fired.dispatched.candidateId));
  assert.ok(
    ['fast', 'queue'].includes(fired.dispatched.lane),
    'dispatched.lane 必须是可投递泳道 fast|queue（refuse 不算派发），实际=' + preview(fired.dispatched.lane),
  );

  // 真实落库：候选收据必须能查到（证明真的走了准入/路由，不是伪造返回值）
  const receipts = receiptsOf(A);
  const hits = receipts.filter((item) => item.candidateId === fired.dispatched.candidateId);
  assert.equal(
    hits.length,
    1,
    '派发的 candidateId 必须能在候选收据（candidatePipeline.readCandidateReceipts）里查到；实际收据=' + preview(receipts),
  );
  assert.equal(hits[0].lane, fired.dispatched.lane, '收据 lane 必须与 dispatched.lane 一致');
  assert.equal(hits[0].targetType, 'task', '自动化候选必须绑定任务对象，实际=' + preview(hits[0].targetType));
  assert.equal(hits[0].targetId, taskId, '候选必须绑定自动化关联任务 taskId=' + taskId);

  // 重放不重复：同一次触发不得产生第二条候选收据
  const before = receiptsOf(A).length;
  const replay = await fireAutomation({ actor: A, id: 'auto-b-always', now: NOW });
  assert.ok(
    replay && typeof replay === 'object' && typeof replay.ok === 'boolean',
    '同一触发重放必须显式返回对象（不得抛异常），实际=' + preview(replay),
  );
  assert.equal(receiptsOf(A).length, before, '同一次触发重放不得新增候选收据（sourceId 必须稳定 + lastTriggeredAt 落盘）');

  // 触发后 once 不再 due
  const later = await dueAutomations({ actor: A, now: NOW + HOUR });
  assert.ok(
    !later.some((item) => item.id === 'auto-b-always'),
    '成功派发后同一 once 触发不得再次出现在 due 列表（必须写 lastTriggeredAt），实际=' + preview(later.map((x) => x.id)),
  );
});

// ==================================================================================
// c) if_action 且无行动 → 显式 skipped + reason（不发送）
// ==================================================================================
test('T4.2-c｜if_action 无行动（items 为空 / 任务未成功）→ 显式 skipped+reason，不派发、无候选', async () => {
  const { fireAutomation } = await schedulerApi();
  const A = 'ds-b4-ifaction-owner';
  const emptyItemsTask = seedSucceededTask('task-c-empty-items', { items: [] });
  const queuedTask = createTask('task-c-not-succeeded'); // status='queued'：未成功 = 无行动
  writeAutomations([
    automationRecord({
      id: 'auto-c-no-items',
      actor: A,
      taskId: emptyItemsTask,
      notifyPolicy: 'if_action',
      schedule: onceAt(NOW - HOUR),
    }),
    automationRecord({
      id: 'auto-c-not-succeeded',
      actor: A,
      taskId: queuedTask,
      notifyPolicy: 'if_action',
      schedule: onceAt(NOW - 2 * HOUR),
    }),
  ]);

  for (const id of ['auto-c-no-items', 'auto-c-not-succeeded']) {
    const fired = await fireAutomation({ actor: A, id, now: NOW });
    assert.equal(
      fired?.ok,
      true,
      id + '：if_action 无行动不是错误，应 ok:true + skipped；实际=' + preview(fired),
    );
    assert.equal(fired.skipped, true, id + '：无行动必须显式 skipped:true（不得静默发送/静默忽略），实际=' + preview(fired));
    assert.equal(
      fired.reason,
      'if_action_no_action',
      id + '：reason 冻结为 if_action_no_action，实际=' + preview(fired.reason),
    );
    assert.ok(!fired.dispatched, id + '：无行动不得派发（dispatched 必须缺省），实际=' + preview(fired.dispatched));
  }
  assert.equal(receiptsOf(A).length, 0, 'if_action 无行动不得产生任何候选收据');
});

// ==================================================================================
// c2) 对照：if_action 且有行动 → 正常派发
// ==================================================================================
test('T4.2-c2｜对照：if_action 有行动 → 正常派发（策略不阻断确有行动的通知）', async () => {
  const { fireAutomation } = await schedulerApi();
  const A = 'ds-b4-ifaction-action-owner';
  const taskId = seedSucceededTask('task-c2-action', {
    items: [{ what: '给王总发报价单' }, { what: '确认会议室' }],
  });
  writeAutomations([
    automationRecord({
      id: 'auto-c2-action',
      actor: A,
      taskId,
      notifyPolicy: 'if_action',
      schedule: onceAt(NOW - HOUR),
    }),
  ]);

  const fired = await fireAutomation({ actor: A, id: 'auto-c2-action', now: NOW });
  assert.equal(fired?.ok, true, 'if_action 有行动应正常派发，实际=' + preview(fired));
  assert.ok(fired.dispatched && typeof fired.dispatched === 'object', '有行动必须返回 dispatched，实际=' + preview(fired));
  assert.ok(
    typeof fired.dispatched.candidateId === 'string' && fired.dispatched.candidateId.trim(),
    'dispatched.candidateId 必须非空，实际=' + preview(fired.dispatched),
  );
  assert.ok(
    ['fast', 'queue'].includes(fired.dispatched.lane),
    'dispatched.lane 必须是 fast|queue，实际=' + preview(fired.dispatched.lane),
  );
  const hits = receiptsOf(A).filter((item) => item.targetId === taskId);
  assert.equal(hits.length, 1, '有行动的 if_action 派发必须真实产生一条候选收据');
});

// ==================================================================================
// d) 超日上限 → 显式 quota_exceeded（不静默）
// ==================================================================================
test('T4.2-d｜推送日上限联动：超限 → 显式 quota_exceeded（不静默、不派发）；cap-1 边界仍放行', async () => {
  const { fireAutomation, AUTOMATION_DAILY_CAP } = await schedulerApi();
  const cap = AUTOMATION_DAILY_CAP;

  // d-1 已达上限 → 显式拒绝（不得静默派发）
  const A = 'ds-b4-quota-owner';
  const taskId = seedSucceededTask('task-d-quota', { items: [{ what: '整理周报' }] });
  writeAutomations([automationRecord({ id: 'auto-d-quota', actor: A, taskId, schedule: onceAt(NOW - HOUR) })]);
  const seeded = bumpDayState({
    actor: A,
    now: NOW,
    field: 'deliveredToday',
    value: { count: cap, at: iso(NOW - 10 * 60 * 1000) },
  });
  assert.equal(seeded.ok, true, '夹具：写入当日已推数量失败 ' + preview(seeded));
  assert.equal(localDayKey(NOW), seeded.dayKey, '夹具：日键必须是触发当日');

  const blocked = await fireAutomation({ actor: A, id: 'auto-d-quota', now: NOW });
  assert.equal(blocked?.ok, false, '当日已推满上限时触发必须显式失败（不得静默派发），实际=' + preview(blocked));
  assert.equal(
    blocked.code,
    'quota_exceeded',
    '超日上限 code 冻结为 quota_exceeded，实际=' + preview(blocked.code),
  );
  assert.equal(typeof blocked.message, 'string', 'quota_exceeded 必须带 message 说明，实际=' + preview(blocked.message));
  assert.ok(blocked.message.trim(), 'quota_exceeded message 必须非空（不静默），实际=' + preview(blocked.message));
  assert.ok(!blocked.dispatched, '超限不得派发候选，实际=' + preview(blocked.dispatched));
  assert.equal(receiptsOf(A).length, 0, '超限不得产生候选收据');
  const after = readDayState({ actor: A, dayKey: localDayKey(NOW), fields: ['deliveredToday'] });
  assert.equal(
    after.values?.deliveredToday?.count,
    cap,
    '超限拒绝不得静默改写当日已推计数，实际=' + preview(after.values),
  );

  // d-2 边界：cap-1 仍可派发（不得整点/整日误拦）
  const B = 'ds-b4-quota-edge-owner';
  const taskB = seedSucceededTask('task-d-quota-edge', { items: [{ what: '整理报价' }] });
  writeAutomations([automationRecord({ id: 'auto-d-edge', actor: B, taskId: taskB, schedule: onceAt(NOW - HOUR) })]);
  const seededB = bumpDayState({
    actor: B,
    now: NOW,
    field: 'deliveredToday',
    value: { count: cap - 1, at: iso(NOW - 10 * 60 * 1000) },
  });
  assert.equal(seededB.ok, true, '夹具：写入边界已推数量失败 ' + preview(seededB));
  const allowed = await fireAutomation({ actor: B, id: 'auto-d-edge', now: NOW });
  assert.equal(allowed?.ok, true, '当日已推 cap-1 条（<上限）时必须放行，实际=' + preview(allowed));
  assert.ok(allowed.dispatched && allowed.dispatched.candidateId, '边界放行必须真实派发候选，实际=' + preview(allowed));
});

// ==================================================================================
// e) 显式失败：未知/他 actor 的 id、非法入参
// ==================================================================================
test('T4.2-e｜显式失败：未知 id / 他 actor 的 id / 非法入参 → ok:false+code，不抛、不泄漏', async () => {
  const { fireAutomation } = await schedulerApi();
  const A = 'ds-b4-explicit-owner';
  writeAutomations([
    automationRecord({
      id: 'auto-e-foreign',
      actor: 'ds-b4-explicit-other',
      taskId: 'task-e',
      schedule: onceAt(NOW - HOUR),
    }),
  ]);

  const unknown = await fireAutomation({ actor: A, id: 'auto-e-missing', now: NOW });
  assert.equal(unknown?.ok, false, '未知 id 必须显式失败，实际=' + preview(unknown));
  assert.equal(unknown.code, 'automation.not_found', '未知 id code 冻结为 automation.not_found，实际=' + preview(unknown.code));
  assert.equal(typeof unknown.message, 'string', '失败必须带 message，实际=' + preview(unknown.message));
  assert.ok(unknown.message.trim(), 'message 必须非空，实际=' + preview(unknown.message));

  const foreign = await fireAutomation({ actor: A, id: 'auto-e-foreign', now: NOW });
  assert.equal(foreign?.ok, false, '不得触发他 actor 的自动化，实际=' + preview(foreign));
  assert.equal(
    foreign.code,
    'automation.not_found',
    '他 actor 的记录按 not_found 处理（不泄漏存在性/内容），实际=' + preview(foreign.code),
  );

  const invalid = await fireAutomation({});
  assert.equal(invalid?.ok, false, '非法入参必须显式失败（不得抛异常），实际=' + preview(invalid));
  assert.equal(typeof invalid.code, 'string', '非法入参失败必须带 code，实际=' + preview(invalid.code));
  assert.ok(invalid.code.trim(), '非法入参 code 必须非空，实际=' + preview(invalid.code));
});

// ==================================================================================
// f) 回归护栏（现在应绿；接线后必须仍绿）
// ==================================================================================
test('T4.2-f｜回归护栏：既有读时调度快照语义 + 预留 scheduler 端口恒 unavailable', async () => {
  const snap = buildProactiveSnapshot({
    tasks: [
      { id: 't1', topicKey: 'k1', state: 'pending', deferredUntil: null },
      { id: 't2', topicKey: 'k2', state: 'muted', deferredUntil: null },
    ],
    suppressions: ['k1'],
    now: () => NOW,
  });
  assert.deepEqual(snap.pushQueue, [], '既有语义不变：muted 永不调度 + 屏蔽主题不进入推送队列');
  assert.equal(snap.suppressed.length, 1, '既有语义不变：屏蔽主题转 suppressed（可查可改，不静默丢）');
  assert.deepEqual(snap.suppressed[0], {
    type: 'shielded',
    taskId: 't1',
    topicKey: 'k1',
    reason: '屏蔽链拦截（可查可改）',
  });
  assert.equal(snap.tick.pending, 0, '既有语义不变：tick.pending 计数');
  assert.equal(snap.tick.nextEligibleAt, null, '既有语义不变：无待推条目时 nextEligibleAt=null');

  const { schedulerCapability } = await import(
    pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'capabilities', 'scheduler', 'index.js')).href,
  );
  assert.equal(
    schedulerCapability.meta.enabled,
    false,
    '预留 scheduler 端口必须保持 enabled:false（批次 2 冻结；不得靠启用预留端口冒充自动化调度）',
  );
  const probe = await schedulerCapability.probe();
  assert.equal(probe.ok, false, '预留 scheduler 端口 probe 必须仍 unavailable');
  assert.equal(probe.code, 'unavailable', '预留 scheduler 端口 code 必须仍 unavailable');
  assert.match(
    String(probe.reason || ''),
    /scheduler disabled\/manual trigger only/,
    '预留 scheduler 端口 reason 冻结文案不得改写，实际=' + preview(probe.reason),
  );
  const run = await schedulerCapability.run({ action: 'tick' });
  assert.equal(run.ok, false, '预留 scheduler 端口 run 不得因本次接线被打开');
});
