// ds-batch4-nightly.test.mjs —— 批次 4 反例（TDD 红灯）：T4.1 夜间反思执行（M-08 三时间窗）DSH 冻结契约
// 基线：d5076af（全量 1493 绿；12 组绿反例 + 批次 3 五组红反例）。
// 用途：TDD 红灯——现在应失败（夜间重建只有只读计划，无执行、无回滚、无窗口门禁；属「缺功能/半实现」，
//       不是夹具/语法错误）；Codex 按本文件头契约接线后，同一命令应转绿。
//       本文件只冻结验收口径：只写测试文件，不改产品代码、不改 package.json。
//
// 【目标行为（M-08 夜间批量重建记忆 · build_up_memory 语义）】
//   夜间窗口触发 → 执行重建（刷新 / 压缩 / 过期清理）→ 产物可读回 + 可回滚。
//
// 【现状（只读确认 @d5076af）——为什么本文件现在应红/部分红】
//   · server/tomorrow/nightlyRebuild.js 只有纯计划：nightlyRebuildPlan({ facts, now }) 算出
//     refresh / compress / expire 三个 factId 列表与 counts，rebuildSummary 出一行文案；
//     文件头自述「不读盘、不写盘、不注册定时器；调度（何时跑、跑完谁执行计划）由调用方负责」——执行层不存在。
//   · app/api/tomorrow/nightly/rebuild/route.js 是只读计划端点（POST，guardian token fail-closed）：
//     只 list → plan → 返回 counts/summary，NOTE 明写「只读计划，不自动改记忆」，不落任何写。
//   · 不存在 runNightlyReflection / rollbackNightly 导出，不存在时间窗门禁、执行、回滚 token。
//   · 因此 0/a–f/h 红（缺执行接线），g 绿（既有纯计划护栏，接线后必须保持绿）→ 部分红。
//
// 【冻结契约（Codex 按此接线；本文件是 T4.1 的唯一验收口径）】
// 0) 模块与导出（同一模块同时导出两个函数；同步或异步均可，测试统一 await）：
//    优先新建 server/tomorrow/nightlyRunner.js；也允许在 server/tomorrow/nightlyRebuild.js 内扩展。
//      runNightlyReflection({ actor, now, window })   —— 执行一次夜间/傍晚/清晨反思重建
//      rollbackNightly({ actor, rollbackToken })      —— 回滚一次运行
//    既有 nightlyRebuildPlan / rebuildSummary / MAX_PER_TOPIC 的导出与行为必须保持不变（g 组护栏）。
//
// 1) M-08 三时间窗（按服务器本地时间 new Date(now).getHours() 判定；与 patternL2 的五时段桶相互独立，
//    不得复用/修改 patternL2.TIME_SLOTS）：
//      morning  06:00–11:59（hour ∈ [6,12)）
//      evening  18:00–21:59（hour ∈ [18,22)）
//      night    22:00–05:59（hour ≥ 22 或 hour < 6）
//    12:00–17:59（下午）不属于任何反思窗口 → 显式 out_of_window。
//    `window` 必填，且只能是 'morning' | 'evening' | 'night' 之一；`now` 必填有限数字（epoch ms）。
//
// 2) runNightlyReflection 返回：
//    成功 { ok:true, run:{ id, window, startedAt, finishedAt, built, rollbackToken } }
//      · id：非空字符串；window：原样等于入参（三窗之一）；
//      · startedAt / finishedAt：有限数字 epoch ms，finishedAt >= startedAt（不强制等于入参 now）；
//      · built：数组，每项 { factId }（factId 非空字符串，数组内不重复）；
//      · rollbackToken：非空字符串（即使 built 为空也要给，供幂等运行回滚）。
//    失败 { ok:false, code, message }：code 为非空 snake_case 的 nightly.* 码，message 非空可读；
//      失败一律不抛异常、不带 run、不改任何记忆事实。
//
// 3) 执行语义（参数校验 + 窗口门禁通过之后；先算计划再执行，计划规则不得改写）：
//    a. 读取**本 actor** 的全部事实（含已过期条目；按存储顺序；其它 actor 不参与、不修改）；
//    b. 用运行前快照调用 nightlyRebuildPlan({ facts, now }) 得计划；
//    c. refresh：计划 refresh 中每条 → lastRefreshedAt = now（允许复用 memoryRefresh.refresh，允许 source 追加
//       刷新备注；未刷新的字段不得被改写）；
//    d. expire：计划 expire 中每条 → 从存储物理移除；
//    e. compress：按与计划相同的分组规则（theme 优先，其次 domain；无主题不分组）分组，组内按存储顺序保留前
//       MAX_PER_TOPIC 条；第 MAX_PER_TOPIC+1 条起（多余条）按计划顺序，把 text 用 '；'（U+FF1B）逐条追加到
//       该组「保留的第 1 条」：保留条.text = 保留条.text + '；' + 多余条.text；合并后删除多余条；
//    f. 不新增 fact；本 actor 计划外的事实一个字都不改；计划全空 → 仍 ok:true、built:[]、不改任何事实。
//
// 4) 产物可读回：built = 本次运行实际写入、且运行后仍可读回的事实（refresh 的 + compress 合并后的保留条），
//    按 factId 去重；必须能用 createMemoryStore().get(actor, factId) 读回 ok:true；被删除条目
//    （expire / compress 多余条）不得进 built，也不得可读回。
//
// 5) 回滚：rollbackNightly({ actor, rollbackToken })（无时间窗门禁，任何时间可回滚）→
//    { ok:true, reverted }：把该 actor 的事实恢复为**运行前镜像**（字段级完全一致，含 version / updatedAt；
//    与数组顺序无关），其它 actor 的事实不变；reverted = 被恢复的事实条数（按 factId 去重 =
//    运行前镜像与回滚时存储中本 actor 事实的差异条数：被改动的 + 被删除后恢复的）。
//    token 单次有效：重复回滚 → { ok:false, code:'nightly.rollback_not_found', message }；
//    actor 与运行记录不匹配 → { ok:false, code:'nightly.rollback_forbidden', message }，
//    且越权回滚不得改任何事实、不得消耗 token（合法 actor 之后仍可回滚）。
//    运行记录 / 回滚日志路径：process.env.TOMORROW_NIGHTLY_RUNS_PATH（缺省：与 memory 存储同目录
//    nightly-runs.json）；必须在调用时解析，不得写仓库 data/。
//
// 6) 幂等（不重复叠加）：同一 actor、同一 now、同一 window 的第二次调用 → 计划为空 →
//    { ok:true, run:{ ..., built:[] } }，且事实不再变化（version / 字段与第一次运行后完全一致）。
//
// 7) 失败码表（fail-closed，显式，不静默、不抛异常）：
//      nightly.invalid_actor     actor 不是非空字符串（'' / 空白串 / null / 缺失）
//      nightly.invalid_window    window 缺失或不是三窗之一（'afternoon' / 'Night' 等一律非法）
//      nightly.invalid_input     now 不是有限数字（NaN / 缺失 / 字符串等）
//      nightly.out_of_window     now 不在 window 对应时间窗内 → 不得执行任何写入（不得静默执行）
//      nightly.rollback_not_found / nightly.rollback_forbidden  见 5)
//      nightly.storage_error     存储读写失败（不得半写；本文件未构造该场景，仅冻结码位）
//    校验顺序：参数校验（actor → window → now）→ 窗口门禁 → 执行。
//
// 8) 边界（本文件不验收 / 不冻结）：
//    · HTTP 路由、custom server、定时调度、前端按钮等「谁来调用 runNightlyReflection」的接线不在本文件范围
//      （可在后续批次接线）；本文件只冻结 runner 模块契约与记忆存储可观察行为；
//    · 不冻结 run 的附加字段（如 summary/notes/version）、不冻结 refresh 的 source 备注、不冻结日志文件格式；
//    · 不启动服务、不联网、不读写仓库 data/（本文件已把存储指向临时目录）。
//
// 【反例断言（≥4；本文件冻结 0 + a–h 共 9 组）】
//   0) 契约存在性：runner 可加载且同时导出 runNightlyReflection / rollbackNightly（现在是红：模块不存在）。
//   a) 夜间窗口内执行 → ok:true；run.id/window/built/rollbackToken 形状合法；built = 本次写入且可读回
//      （refresh 弱记忆 + 压缩合并保留条）；lastRefreshedAt=now；过期条被清理；多余条并入保留条后删除；
//      计划外事实不动。
//   b) 非窗口调用（下午调 night / 下午调 morning / 夜间调 morning / 夜间调 evening）→ 显式
//      code='nightly.out_of_window'、无 run、记忆文件字节不变（不得静默执行）。
//   c) 回滚 → ok:true；reverted = 被恢复事实条数；事实字段级恢复运行前镜像（刷新被撤销、删除的回来）；
//      同一 token 再次回滚 → 显式 nightly.rollback_not_found。
//   d) 重复执行幂等 → 第二次 ok:true、built:[]、事实不再变化（不重复叠加）。
//   e) actor 隔离 → 只重建/回滚本 actor 的事实，built 不含他人；其它 actor 字节级不变。
//   f) 失败显式与回滚鉴权：非法 actor/window/now 各自显式码且不写盘；未知 token → rollback_not_found；
//      越权 actor 回滚 → rollback_forbidden 且不改状态、不消耗 token；合法 actor 之后仍可回滚。
//   g) 现状基线（应恒绿）：nightlyRebuildPlan / rebuildSummary / MAX_PER_TOPIC 纯计划行为不变。
//   h) 三时间窗均可执行：morning / evening / night 各自门禁通过、window 原样回传、产物可读回。
//
// 现状预测（@d5076af）：0/a/b/c/d/e/f/h 红（缺 runNightlyReflection / rollbackNightly / 门禁 / 执行 / 回滚），
//                       g 绿（既有纯计划护栏）→ 部分红。
// 运行（仓库根）：node --test server/tomorrow/ds-batch4-nightly.test.mjs
// 接绿要求（Codex）：实现后把本文件挂进 package.json 的 test:p5 列表（本文件不改 package.json）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-b4-nightly-'));

// ---- 隔离环境：必须在动态 import 产品模块之前设置（本文件不写仓库 data/）----
const MEMORY_PATH = path.join(dir, 'memory.json');
const RUNS_PATH = path.join(dir, 'nightly-runs.json');
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.TOMORROW_MEMORY_PATH = MEMORY_PATH;
process.env.TOMORROW_NIGHTLY_RUNS_PATH = RUNS_PATH;
process.env.TOMORROW_AUTHN_ENABLED = '0';
process.env.SCHEDULER_ENABLED = '0';
delete process.env.TOMORROW_DEMO_ACTOR;
fs.mkdirSync(path.join(dir, 'store'), { recursive: true });
// store 路径按 process.cwd() 解析：要求从仓库根执行 node --test（与既有反例一致）
if (process.cwd() !== ROOT) process.chdir(ROOT);

test.after(() => {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch (_) {
    /* ignore */
  }
});

const toUrl = (rel) => pathToFileURL(path.join(ROOT, rel)).href;
const firstLine = (error) => String((error && error.message) || error).split('\n')[0].slice(0, 300);
const preview = (value) => {
  try {
    const text = JSON.stringify(value);
    if (text === undefined) return String(value);
    return text.length > 400 ? text.slice(0, 400) + '…' : text;
  } catch (_) {
    return String(value);
  }
};

const { createMemoryStore } = await import(toUrl('server/tomorrow/memory.js'));
const REBUILD = await import(toUrl('server/tomorrow/nightlyRebuild.js'));

// ---------------- 模块探测（T4.1 执行层未实现时，每个用例给「❌ 待接线」红字，而不是文件级崩溃） ----------------
const RUNNER_CANDIDATES = [
  'server/tomorrow/nightlyRunner.js', // 首选：新建执行器模块
  'server/tomorrow/nightlyRebuild.js', // 备选：在既有计划模块内扩展
];
const loadAttempts = [];
let runner = null;
let runnerSource = null;
let loadDone = false;

async function loadRunner() {
  if (loadDone) return;
  loadDone = true;
  for (const rel of RUNNER_CANDIDATES) {
    const abs = path.join(ROOT, rel);
    if (!fs.existsSync(abs)) {
      loadAttempts.push(rel + '（文件不存在）');
      continue;
    }
    let source = '';
    try {
      source = fs.readFileSync(abs, 'utf8');
    } catch (error) {
      loadAttempts.push(rel + '（不可读：' + firstLine(error) + '）');
      continue;
    }
    if (!/\brunNightlyReflection\b/.test(source)) {
      loadAttempts.push(rel + '（未出现 runNightlyReflection）');
      continue;
    }
    try {
      const mod = await import(pathToFileURL(abs).href);
      if (typeof mod.runNightlyReflection === 'function') {
        runner = mod;
        runnerSource = rel;
        return;
      }
      loadAttempts.push(rel + '（未导出函数 runNightlyReflection；导出=' + Object.keys(mod).join(',') + '）');
    } catch (error) {
      loadAttempts.push(rel + '（加载失败：' + firstLine(error) + '）');
    }
  }
}

function requireRun() {
  assert.ok(
    runner && typeof runner.runNightlyReflection === 'function',
    '❌ 待接线：未找到 runNightlyReflection（T4.1 夜间反思执行未实现）。探测结果：' + loadAttempts.join('；') +
      '。契约：新建 server/tomorrow/nightlyRunner.js（或扩展 nightlyRebuild.js）并导出 ' +
      "runNightlyReflection({ actor, now, window }) → { ok:true, run:{ id, window, startedAt, finishedAt, built:[{factId}], rollbackToken } }；" +
      "失败显式 { ok:false, code, message }；窗口外调用 → code='nightly.out_of_window'（不得静默执行）。",
  );
  return runner.runNightlyReflection;
}

function requireRollback() {
  assert.ok(
    runner && typeof runner.rollbackNightly === 'function',
    '❌ 待接线：未找到 rollbackNightly（T4.1 回滚未实现）。探测结果：' + loadAttempts.join('；') +
      '。契约：同一模块导出 rollbackNightly({ actor, rollbackToken }) → { ok:true, reverted }（恢复运行前镜像；' +
      "重复回滚 → code='nightly.rollback_not_found'；actor 不匹配 → code='nightly.rollback_forbidden'）。",
  );
  return runner.rollbackNightly;
}

async function callRun(args) {
  const fn = requireRun();
  try {
    return await fn(args);
  } catch (error) {
    assert.fail('❌ runNightlyReflection 不得抛异常，必须显式返回结果；实际抛出：' + firstLine(error));
  }
}

async function callRollback(args) {
  const fn = requireRollback();
  try {
    return await fn(args);
  } catch (error) {
    assert.fail('❌ rollbackNightly 不得抛异常，必须显式返回结果；实际抛出：' + firstLine(error));
  }
}

// ---------------- 时间夹具（M-08 三时间窗按服务器本地时间判定，用本地分量构造 → 不依赖运行机器时区） ----------------
const DAY = 24 * 3600 * 1000;
const atLocal = (year, month, day, hh, mm = 0) => new Date(year, month - 1, day, hh, mm, 0, 0).getTime();
const NIGHT_NOW = atLocal(2026, 1, 15, 23, 30); // night（22:00–05:59）
const EVENING_NOW = atLocal(2026, 1, 16, 20, 15); // evening（18:00–21:59）
const MORNING_NOW = atLocal(2026, 1, 17, 8, 0); // morning（06:00–11:59）
const AFTERNOON_NOW = atLocal(2026, 1, 18, 14, 30); // 14:30 不属于任何反思窗口
const THEME = 'work';
// 弱记忆：衰减系数 ln2、最后一次刷新在 2 天前 → decayScore = exp(-ln2*2) = 0.25 < 0.5，进 refresh 计划。
const weakAt = (now) => ({ decay: Math.log(2), lastRefreshedAt: now - 2 * DAY });

// ---------------- 夹具：seed 事实（走真实 memory store，临时文件） ----------------
const seededActors = new Set();
function seed(actor, seedNow, specs) {
  assert.ok(!seededActors.has(actor), '夹具：actor ' + actor + ' 只能 seed 一次（避免二次叠加污染幂等/回滚断言）');
  seededActors.add(actor);
  const store = createMemoryStore({ filePath: MEMORY_PATH, now: () => seedNow });
  const saved = new Map();
  for (const spec of specs) {
    const body = {
      text: spec.text,
      scope: spec.scope || 'global',
      decay: spec.decay === undefined ? null : spec.decay,
      lastRefreshedAt: spec.lastRefreshedAt === undefined ? seedNow : spec.lastRefreshedAt,
      expiresAt: spec.expiresAt === undefined ? null : spec.expiresAt,
    };
    if (body.scope === 'theme') body.theme = spec.theme || THEME;
    const result = store.save(actor, body);
    assert.equal(result.ok, true, '夹具：seed 保存失败 ' + actor + '/' + spec.key + ' → ' + preview(result));
    saved.set(spec.key, result.fact);
  }
  return saved;
}

// 夜间夹具：弱记忆 + 新鲜记忆 + 过期记忆 + 同主题 4 条（第 4 条超 MAX_PER_TOPIC，进 compress）
function nightFactSpecs(now) {
  return [
    { key: 'weak', text: '夜间要刷新的弱记忆', ...weakAt(now) },
    { key: 'fresh', text: '夜间新鲜记忆' },
    { key: 'expired', text: '夜间过期记忆', expiresAt: now - 1000 },
    { key: 'w1', text: '工作主题记忆一', scope: 'theme', theme: THEME },
    { key: 'w2', text: '工作主题记忆二', scope: 'theme', theme: THEME },
    { key: 'w3', text: '工作主题记忆三', scope: 'theme', theme: THEME },
    { key: 'w4', text: '工作主题记忆四', scope: 'theme', theme: THEME },
  ];
}

// ---------------- 读回 helpers（解析临时 memory 文件；不依赖实现内部结构） ----------------
const readStoreState = () => JSON.parse(fs.readFileSync(MEMORY_PATH, 'utf8'));
const actorFacts = (actor) => readStoreState().facts.filter((fact) => fact && fact.actor === actor);
const factsById = (actor) => {
  const map = new Map();
  for (const fact of actorFacts(actor)) map.set(fact.factId, fact);
  return map;
};
const memoryBytes = () => fs.readFileSync(MEMORY_PATH);
const activeStore = () => createMemoryStore({ filePath: MEMORY_PATH });
const factIdsOf = (run) => run.built.map((item) => item.factId);
const sortFacts = (facts) => [...facts].sort((a, b) => String(a.factId).localeCompare(String(b.factId)));

// 与对象 key 顺序无关的稳定序列化：用于「运行前镜像 vs 回滚后」字段级比较
function stableStringify(value) {
  if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']';
  if (value && typeof value === 'object') {
    return (
      '{' +
      Object.keys(value)
        .sort()
        .map((key) => JSON.stringify(key) + ':' + stableStringify(value[key]))
        .join(',') +
      '}'
    );
  }
  return JSON.stringify(value);
}

// 两次快照之间「被改动 / 被删除 / 新增」的事实 id（按 factId 去重）
function changedFactIds(before, after) {
  const ids = new Set([...before.keys(), ...after.keys()]);
  const changed = [];
  for (const id of ids) {
    const a = before.get(id);
    const b = after.get(id);
    if (!a || !b || stableStringify(a) !== stableStringify(b)) changed.push(id);
  }
  return changed.sort();
}

// ---------------- 形状断言 helpers ----------------
function assertRunOk(result, expectedWindow, label = '') {
  const where = label ? label + '：' : '';
  assert.ok(result && typeof result === 'object' && !Array.isArray(result), where + '必须返回结果对象，实际=' + preview(result));
  assert.equal(result.ok, true, where + '期望 ok:true，实际=' + preview(result));
  const run = result.run;
  assert.ok(run && typeof run === 'object' && !Array.isArray(run), where + '成功必须带 run 对象，实际=' + preview(result));
  assert.equal(typeof run.id, 'string', where + 'run.id 必须是字符串，实际=' + preview(run.id));
  assert.ok(run.id.trim().length > 0, where + 'run.id 必须非空');
  assert.equal(run.window, expectedWindow, where + 'run.window 必须原样等于入参 window，实际=' + preview(run.window));
  for (const key of ['startedAt', 'finishedAt']) {
    assert.ok(Number.isFinite(run[key]), where + 'run.' + key + ' 必须是有限数字(epoch ms)，实际=' + preview(run[key]));
  }
  assert.ok(
    run.finishedAt >= run.startedAt,
    where + 'run.finishedAt 不得早于 run.startedAt，实际=' + preview({ startedAt: run.startedAt, finishedAt: run.finishedAt }),
  );
  assert.ok(Array.isArray(run.built), where + 'run.built 必须是数组，实际=' + preview(run.built));
  const seen = new Set();
  for (let i = 0; i < run.built.length; i += 1) {
    const item = run.built[i];
    const at = where + 'built[' + i + ']';
    assert.ok(item && typeof item === 'object' && !Array.isArray(item), at + ' 必须是对象，实际=' + preview(item));
    assert.equal(typeof item.factId, 'string', at + '.factId 必须是字符串，实际=' + preview(item.factId));
    assert.ok(item.factId.trim().length > 0, at + '.factId 必须非空');
    assert.ok(!seen.has(item.factId), at + '.factId 不得在 built 内重复：' + item.factId);
    seen.add(item.factId);
  }
  assert.equal(typeof run.rollbackToken, 'string', where + 'run.rollbackToken 必须是字符串，实际=' + preview(run.rollbackToken));
  assert.ok(run.rollbackToken.trim().length > 0, where + 'run.rollbackToken 必须非空');
  return run;
}

function assertRunFail(result, expectedCode, label = '') {
  const where = label ? label + '：' : '';
  assert.ok(result && typeof result === 'object' && !Array.isArray(result), where + '必须返回结果对象，实际=' + preview(result));
  assert.equal(result.ok, false, where + '期望显式 ok:false，实际=' + preview(result));
  assert.equal(result.code, expectedCode, where + 'code 应为 ' + expectedCode + '，实际=' + preview(result.code));
  assert.equal(typeof result.message, 'string', where + 'message 必须是字符串，实际=' + preview(result.message));
  assert.ok(result.message.trim().length > 0, where + 'message 必须非空可读');
  assert.equal(result.run, undefined, where + '失败不得返回 run（不得静默执行）');
  return result;
}

function assertRollbackOk(result, label = '') {
  const where = label ? label + '：' : '';
  assert.ok(result && typeof result === 'object' && !Array.isArray(result), where + '回滚必须返回结果对象，实际=' + preview(result));
  assert.equal(result.ok, true, where + '回滚应 ok:true，实际=' + preview(result));
  assert.ok(Number.isInteger(result.reverted), where + 'reverted 必须是整数，实际=' + preview(result.reverted));
  assert.ok(result.reverted >= 0, where + 'reverted 必须 >= 0，实际=' + preview(result.reverted));
  return result;
}

function assertRollbackFail(result, expectedCode, label = '') {
  const where = label ? label + '：' : '';
  assert.ok(result && typeof result === 'object' && !Array.isArray(result), where + '回滚必须返回结果对象，实际=' + preview(result));
  assert.equal(result.ok, false, where + '回滚失败应显式 ok:false，实际=' + preview(result));
  assert.equal(result.code, expectedCode, where + '回滚失败 code 应为 ' + expectedCode + '，实际=' + preview(result.code));
  assert.equal(typeof result.message, 'string', where + '回滚失败 message 必须是字符串，实际=' + preview(result.message));
  assert.ok(result.message.trim().length > 0, where + '回滚失败 message 必须非空可读');
  return result;
}

// =====================================================================================
// 0) 契约存在性
// =====================================================================================
test('T4.1-0 契约存在性：runner 可加载且同时导出 runNightlyReflection / rollbackNightly', async () => {
  await loadRunner();
  requireRun();
  requireRollback();
  assert.equal(typeof runner.runNightlyReflection, 'function', 'runNightlyReflection 必须导出为函数；来源=' + String(runnerSource));
  assert.equal(typeof runner.rollbackNightly, 'function', 'rollbackNightly 必须导出为函数；来源=' + String(runnerSource));
  assert.ok(
    RUNNER_CANDIDATES.includes(runnerSource),
    '执行器模块必须位于冻结候选路径之一：' + RUNNER_CANDIDATES.join(' / ') + '；实际来源=' + String(runnerSource),
  );
});

// =====================================================================================
// a) 夜间窗口内执行 → ok:true + 产物可读回 + rollbackToken 非空
// =====================================================================================
test('T4.1-a 夜间窗口内执行 → ok:true，刷新产品可读回，过期/多余条被清理，计划外事实不动', async () => {
  await loadRunner();
  const actor = 'night-a';
  const saved = seed(actor, NIGHT_NOW, nightFactSpecs(NIGHT_NOW));
  const before = factsById(actor);

  const result = await callRun({ actor, now: NIGHT_NOW, window: 'night' });
  const run = assertRunOk(result, 'night', '夜间执行');

  // ---- 产物可读回：built 必须恰为「本次实际写入且可读回」的事实 ----
  const expectedBuilt = [saved.get('weak').factId, saved.get('w1').factId].sort();
  assert.deepEqual(
    [...factIdsOf(run)].sort(),
    expectedBuilt,
    'built 必须 = refresh 的弱记忆 + 压缩合并后的保留条（仅实际写入的事实）；实际=' + preview(factIdsOf(run)),
  );
  const store = activeStore();
  for (const factId of factIdsOf(run)) {
    const got = store.get(actor, factId);
    assert.equal(got.ok, true, 'built 产物必须可读回：' + factId + '；实际=' + preview(got));
  }

  // ---- 刷新：lastRefreshedAt = now，文本不被改写 ----
  const weak = store.get(actor, saved.get('weak').factId);
  assert.equal(weak.ok, true, '刷新后的弱记忆必须可读回，实际=' + preview(weak));
  assert.equal(weak.fact.lastRefreshedAt, NIGHT_NOW, '刷新后 lastRefreshedAt 必须 = 入参 now');
  assert.equal(weak.fact.text, '夜间要刷新的弱记忆', '刷新不得改写事实文本');

  // ---- 压缩：同主题第 4 条起并入该组保留的第 1 条后删除 ----
  const stateAfter = readStoreState();
  const allIdsAfter = new Set(stateAfter.facts.map((fact) => fact.factId));
  assert.equal(allIdsAfter.has(saved.get('w4').factId), false, '压缩多余条必须从存储物理移除');
  const w1 = store.get(actor, saved.get('w1').factId);
  assert.equal(w1.ok, true, '压缩合并后的保留条必须可读回，实际=' + preview(w1));
  assert.equal(w1.fact.text, '工作主题记忆一；工作主题记忆四', "压缩合并格式必须为 保留条.text + '；' + 多余条.text");
  assert.equal(store.get(actor, saved.get('w2').factId).fact.text, '工作主题记忆二', '未参与合并的保留条不得被改写');
  assert.equal(store.get(actor, saved.get('w3').factId).fact.text, '工作主题记忆三', '未参与合并的保留条不得被改写');

  // ---- 过期清理：物理移除 ----
  assert.equal(allIdsAfter.has(saved.get('expired').factId), false, '过期事实必须从存储物理清理');
  assert.deepEqual(
    run.built.map((item) => item.factId).filter((id) => id === saved.get('expired').factId),
    [],
    '被清理的过期事实不得进 built（不可读回）',
  );

  // ---- 计划外事实一个字都不改 ----
  assert.deepEqual(
    store.get(actor, saved.get('fresh').factId).fact,
    before.get(saved.get('fresh').factId),
    '计划外（新鲜、不衰减）事实不得被改动',
  );
});

// =====================================================================================
// b) 非窗口调用 → 显式 out_of_window（不得静默执行）
// =====================================================================================
test("T4.1-b 非窗口调用 → 显式 code='nightly.out_of_window'，无 run、记忆文件字节不变", async () => {
  await loadRunner();
  const actor = 'out-a';
  seed(actor, AFTERNOON_NOW, [{ key: 'weak', text: '下午不该被夜间重建的弱记忆', ...weakAt(AFTERNOON_NOW) }]);
  const beforeFacts = factsById(actor);
  const beforeBytes = memoryBytes();

  const cases = [
    { label: '下午(14:30)调 night', now: AFTERNOON_NOW, window: 'night' },
    { label: '下午(14:30)调 morning', now: AFTERNOON_NOW, window: 'morning' },
    { label: '下午(14:30)调 evening', now: AFTERNOON_NOW, window: 'evening' },
    { label: '夜间(23:30)调 morning', now: NIGHT_NOW, window: 'morning' },
    { label: '夜间(23:30)调 evening', now: NIGHT_NOW, window: 'evening' },
  ];
  for (const item of cases) {
    const result = await callRun({ actor, now: item.now, window: item.window });
    assertRunFail(result, 'nightly.out_of_window', item.label);
    assert.deepEqual(factsById(actor), beforeFacts, item.label + '：窗口门禁失败不得改动任何记忆事实');
    assert.ok(memoryBytes().equals(beforeBytes), item.label + '：窗口门禁失败不得改写记忆文件（不得静默执行）');
  }
});

// =====================================================================================
// c) 回滚 → 恢复运行前镜像 + reverted 计数
// =====================================================================================
test('T4.1-c 回滚 → 字段级恢复运行前镜像，reverted=被恢复事实条数，token 单次有效', async () => {
  await loadRunner();
  const actor = 'roll-a';
  const saved = seed(actor, NIGHT_NOW, nightFactSpecs(NIGHT_NOW));
  const pre = factsById(actor);

  const run = assertRunOk(await callRun({ actor, now: NIGHT_NOW, window: 'night' }), 'night', '回滚前执行');
  assert.ok(run.built.length > 0, '夹具：本轮必须真的写入事实（否则回滚无意义），built=' + preview(run.built));
  const post = factsById(actor);
  const changed = changedFactIds(pre, post);
  assert.ok(changed.length >= 1, '夹具：本轮必须真的改动/删除事实（否则回滚无意义）');

  const rollback = await callRollback({ actor, rollbackToken: run.rollbackToken });
  const rollbackOk = assertRollbackOk(rollback, '回滚');
  assert.equal(
    rollbackOk.reverted,
    changed.length,
    'reverted 必须 = 被恢复的事实条数（改动的 + 被删除的，按 factId 去重）；实际=' + preview(rollbackOk.reverted) + '，期望=' + changed.length,
  );

  // 字段级完全恢复（与数组顺序、对象 key 顺序无关）
  assert.deepEqual(
    sortFacts(actorFacts(actor)),
    sortFacts([...pre.values()]),
    '回滚必须把该 actor 的事实恢复为运行前镜像（字段级完全一致，含 version/updatedAt）',
  );
  const restored = factsById(actor);
  assert.equal(restored.has(saved.get('weak').factId), true, '刷新过的弱记忆必须还在');
  assert.equal(
    restored.get(saved.get('weak').factId).lastRefreshedAt,
    NIGHT_NOW - 2 * DAY,
    '回滚必须撤销刷新（lastRefreshedAt 恢复运行前值）',
  );
  assert.equal(restored.has(saved.get('expired').factId), true, '回滚必须恢复被清理的过期事实');
  assert.equal(restored.get(saved.get('expired').factId).expiresAt, NIGHT_NOW - 1000, '恢复的过期事实字段必须与原值一致');
  assert.equal(restored.has(saved.get('w4').factId), true, '回滚必须恢复被压缩移除的多余条');
  assert.equal(restored.get(saved.get('w1').factId).text, '工作主题记忆一', '回滚必须撤销压缩合并（保留条文本恢复）');

  // token 单次有效：重复回滚显式失败，且不得再改状态
  const again = await callRollback({ actor, rollbackToken: run.rollbackToken });
  assertRollbackFail(again, 'nightly.rollback_not_found', '同一 token 二次回滚');
  assert.deepEqual(
    sortFacts(actorFacts(actor)),
    sortFacts([...pre.values()]),
    '重复回滚不得再改任何状态（不得静默成功）',
  );
});

// =====================================================================================
// d) 重复执行幂等（不重复叠加）
// =====================================================================================
test('T4.1-d 重复执行幂等：第二次 ok:true、built=[]、事实不再变化', async () => {
  await loadRunner();
  const actor = 'idem-a';
  const saved = seed(actor, NIGHT_NOW, [{ key: 'weak', text: '只应被刷新一次的弱记忆', ...weakAt(NIGHT_NOW) }]);

  const first = assertRunOk(await callRun({ actor, now: NIGHT_NOW, window: 'night' }), 'night', '第 1 次执行');
  assert.deepEqual(factIdsOf(first), [saved.get('weak').factId], '第 1 次执行必须刷新弱记忆并进 built');
  const stateAfterFirst = factsById(actor);
  const refreshed = activeStore().get(actor, saved.get('weak').factId);
  assert.equal(refreshed.ok, true, '第 1 次执行的产物必须可读回，实际=' + preview(refreshed));
  assert.equal(refreshed.fact.lastRefreshedAt, NIGHT_NOW, '第 1 次执行后 lastRefreshedAt 必须 = now');

  const second = assertRunOk(await callRun({ actor, now: NIGHT_NOW, window: 'night' }), 'night', '第 2 次执行');
  assert.deepEqual(second.built, [], '第 2 次计划为空 → built 必须为空数组（不得重复叠加产物）');
  assert.deepEqual(factsById(actor), stateAfterFirst, '第 2 次执行不得改写任何事实（version/字段不重复叠加）');
});

// =====================================================================================
// e) actor 隔离：只重建/回滚本 actor，不波及他人
// =====================================================================================
test('T4.1-e actor 隔离：本 actor 重建/回滚不波及他人事实', async () => {
  await loadRunner();
  const actorA = 'iso-a';
  const actorB = 'iso-b';
  const savedA = seed(actorA, NIGHT_NOW, [{ key: 'weak', text: 'A 的弱记忆', ...weakAt(NIGHT_NOW) }]);
  seed(actorB, NIGHT_NOW, [{ key: 'weak', text: 'B 的弱记忆', ...weakAt(NIGHT_NOW) }]);
  const beforeA = factsById(actorA);
  const beforeB = factsById(actorB);

  const run = assertRunOk(await callRun({ actor: actorA, now: NIGHT_NOW, window: 'night' }), 'night', 'A 执行');
  assert.deepEqual(factIdsOf(run), [savedA.get('weak').factId], 'built 只能含本 actor 的产物，不得含他人事实');
  assert.deepEqual(factsById(actorB), beforeB, 'A 的重建不得改动 B 的事实（actor 隔离）');

  const rollback = await callRollback({ actor: actorA, rollbackToken: run.rollbackToken });
  const rollbackOk = assertRollbackOk(rollback, 'A 回滚');
  assert.ok(rollbackOk.reverted >= 1, 'A 回滚应恢复至少 1 条事实，实际=' + preview(rollbackOk.reverted));
  assert.deepEqual(
    sortFacts(actorFacts(actorA)),
    sortFacts([...beforeA.values()]),
    'A 回滚必须恢复 A 的运行前镜像',
  );
  assert.deepEqual(factsById(actorB), beforeB, 'A 的回滚不得改动 B 的事实（actor 隔离）');
});

// =====================================================================================
// f) 失败显式（不静默、不写盘）与回滚鉴权
// =====================================================================================
test('T4.1-f 失败显式与回滚鉴权：非法入参/未知 token/越权 actor 均 fail-closed', async () => {
  await loadRunner();
  const actor = 'err-a';
  const saved = seed(actor, NIGHT_NOW, [{ key: 'weak', text: '错误路径不该被改写的记忆', ...weakAt(NIGHT_NOW) }]);
  const beforeFacts = factsById(actor);
  const beforeBytes = memoryBytes();

  const failCases = [
    { label: '非法 window（afternoon）', args: { actor, now: NIGHT_NOW, window: 'afternoon' }, code: 'nightly.invalid_window' },
    { label: '非法 window（大小写 Night）', args: { actor, now: NIGHT_NOW, window: 'Night' }, code: 'nightly.invalid_window' },
    { label: '缺失 window', args: { actor, now: NIGHT_NOW }, code: 'nightly.invalid_window' },
    { label: '非法 actor（空串）', args: { actor: '', now: NIGHT_NOW, window: 'night' }, code: 'nightly.invalid_actor' },
    { label: '非法 actor（空白串）', args: { actor: '   ', now: NIGHT_NOW, window: 'night' }, code: 'nightly.invalid_actor' },
    { label: '缺失 actor', args: { now: NIGHT_NOW, window: 'night' }, code: 'nightly.invalid_actor' },
    { label: '非法 now（NaN）', args: { actor, now: NaN, window: 'night' }, code: 'nightly.invalid_input' },
    { label: '缺失 now', args: { actor, window: 'night' }, code: 'nightly.invalid_input' },
    { label: '非法 now（字符串）', args: { actor, now: '2026-01-15T23:30:00Z', window: 'night' }, code: 'nightly.invalid_input' },
  ];
  for (const item of failCases) {
    const result = await callRun(item.args);
    assertRunFail(result, item.code, item.label);
    assert.equal(result.run, undefined, item.label + '：失败不得返回 run');
    assert.deepEqual(factsById(actor), beforeFacts, item.label + '：失败不得改动任何事实');
    assert.ok(memoryBytes().equals(beforeBytes), item.label + '：失败不得改写记忆文件');
  }

  // 成功一次拿到 token，再验证回滚鉴权
  const run = assertRunOk(await callRun({ actor, now: NIGHT_NOW, window: 'night' }), 'night', 'err-a 执行');
  assert.equal(
    factsById(actor).get(saved.get('weak').factId).lastRefreshedAt,
    NIGHT_NOW,
    'err-a 执行后弱记忆应被刷新（供回滚鉴权断言用）',
  );

  const unknown = await callRollback({ actor, rollbackToken: 'rollback-token-does-not-exist' });
  assertRollbackFail(unknown, 'nightly.rollback_not_found', '未知 rollbackToken');

  const forged = await callRollback({ actor: 'err-b', rollbackToken: run.rollbackToken });
  assertRollbackFail(forged, 'nightly.rollback_forbidden', '越权 actor 回滚');
  assert.equal(
    factsById(actor).get(saved.get('weak').factId).lastRefreshedAt,
    NIGHT_NOW,
    '越权回滚不得改动事实、不得消耗 token',
  );

  const legit = await callRollback({ actor, rollbackToken: run.rollbackToken });
  const legitOk = assertRollbackOk(legit, '合法 actor 回滚');
  assert.ok(legitOk.reverted >= 1, '越权回滚被拒后，合法 actor 必须仍能回滚（token 未被消耗），实际 reverted=' + preview(legitOk.reverted));
});

// =====================================================================================
// g) 现状基线（应恒绿）：既有纯计划导出与行为不变
// =====================================================================================
test('T4.1-g 现状基线（应恒绿）：nightlyRebuildPlan / rebuildSummary / MAX_PER_TOPIC 行为不变', () => {
  assert.equal(typeof REBUILD.nightlyRebuildPlan, 'function', '既有导出 nightlyRebuildPlan 不得删除/改名');
  assert.equal(typeof REBUILD.rebuildSummary, 'function', '既有导出 rebuildSummary 不得删除/改名');
  assert.equal(REBUILD.MAX_PER_TOPIC, 3, '既有常量 MAX_PER_TOPIC 必须保持 3');

  const now = atLocal(2026, 2, 1, 3, 0);
  const facts = [
    { factId: 'weak', type: 'fact', decay: Math.log(2), lastRefreshedAt: now - 2 * DAY, expiresAt: null, theme: null, domain: null },
    { factId: 'fresh', type: 'fact', decay: null, lastRefreshedAt: now, expiresAt: null, theme: null, domain: null },
    { factId: 'expired', type: 'fact', decay: null, lastRefreshedAt: now, expiresAt: now - 1000, theme: null, domain: null },
    { factId: 'w1', type: 'fact', decay: null, lastRefreshedAt: now, expiresAt: null, theme: 'work', domain: null },
    { factId: 'w2', type: 'fact', decay: null, lastRefreshedAt: now, expiresAt: null, theme: 'work', domain: null },
    { factId: 'w3', type: 'fact', decay: null, lastRefreshedAt: now, expiresAt: null, theme: 'work', domain: null },
    { factId: 'w4', type: 'fact', decay: null, lastRefreshedAt: now, expiresAt: null, theme: 'work', domain: null },
  ];
  const plan = REBUILD.nightlyRebuildPlan({ facts, now });
  assert.deepEqual(plan.refresh, ['weak'], 'refresh 口径：衰减 < 阈值 的弱记忆进计划');
  assert.deepEqual(plan.compress, ['w4'], 'compress 口径：同主题第 4 条起进计划');
  assert.deepEqual(plan.expire, ['expired'], 'expire 口径：expiresAt <= now 进计划');
  assert.deepEqual(plan.counts, { refresh: 1, compress: 1, expire: 1 }, 'counts 口径不变');
  assert.equal(REBUILD.rebuildSummary(plan), '今晚会刷新 1 条、压缩 1 条、清掉 1 条过期', 'summary 文案口径不变');

  // 纯函数：同输入同输出，不改写输入
  const copy = JSON.parse(JSON.stringify(facts));
  assert.deepEqual(REBUILD.nightlyRebuildPlan({ facts: copy, now }), plan, '纯计划函数同输入必须同输出');
  assert.deepEqual(copy, JSON.parse(JSON.stringify(facts)), '纯计划函数不得改写输入 facts');
  assert.deepEqual(
    REBUILD.nightlyRebuildPlan({ facts: [], now }),
    { refresh: [], compress: [], expire: [], counts: { refresh: 0, compress: 0, expire: 0 } },
    '空输入计划口径不变',
  );
});

// =====================================================================================
// h) 三时间窗均可执行
// =====================================================================================
test('T4.1-h 三时间窗均可执行：morning / evening / night 各自门禁通过、window 原样回传、产物可读回', async () => {
  await loadRunner();
  const cases = [
    { actor: 'window-morning', now: MORNING_NOW, window: 'morning' },
    { actor: 'window-evening', now: EVENING_NOW, window: 'evening' },
    { actor: 'window-night', now: NIGHT_NOW, window: 'night' },
  ];
  for (const item of cases) {
    const saved = seed(item.actor, item.now, [{ key: 'weak', text: item.window + ' 窗口的弱记忆', ...weakAt(item.now) }]);
    const run = assertRunOk(await callRun({ actor: item.actor, now: item.now, window: item.window }), item.window, item.window + ' 窗口执行');
    assert.deepEqual(factIdsOf(run), [saved.get('weak').factId], item.window + '：built 应为该窗口刷新的弱记忆');
    const got = activeStore().get(item.actor, saved.get('weak').factId);
    assert.equal(got.ok, true, item.window + '：刷新产物必须可读回，实际=' + preview(got));
    assert.equal(got.fact.lastRefreshedAt, item.now, item.window + '：刷新后 lastRefreshedAt 必须 = now');
  }
});
