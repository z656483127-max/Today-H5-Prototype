// ds-post-nightly-schedule.test.mjs —— 收敛后第一批反例（TDD 红灯）：C3 夜间反思接真实调度
// 基线：48bf227（全量 1794 绿；23 组冻结反例 210/210 绿）。
// 用途：TDD 红灯——现在应失败（runNightlyReflection 已有实现与测试，但没有调度接线：
//       scheduleNightlyReflection 不存在；dueAutomations/fireAutomation 不认识 nightly 类任务；
//       预留端口 nightly-runner 恒 unavailable）；Codex 按本文件头契约接线后，同一命令应转绿。
//       本文件只冻结验收口径：只写测试文件，不改产品代码、不改 package.json。
//
// 【目标行为（C3 夜间反思接真实调度）】
//   三时间窗（morning[6,12) / evening[18,22) / night ≥22 或 <6，服务器本地时间）自动触发批量重建；
//   窗口外不执行；产物可读回；rollbackNightly 可回滚；重复触发幂等 / 版本递增可追溯。
//
// 【现状（只读确认 @48bf227）——为什么本文件现在应红】
//   · server/tomorrow/nightlyRunner.js 已有 runNightlyReflection / rollbackNightly（窗口门禁、幂等、
//     回滚，ds-batch4-nightly.test.mjs 已全绿）——但全仓不存在 scheduleNightlyReflection；
//   · server/tomorrow/automationScheduler.js 的 dueAutomations / fireAutomation 只处理 once/daily
//     自动化（notifyPolicy 派发候选），不认识夜间反思任务；
//   · server/tomorrow/capabilities/nightly-runner/index.js 是 enabled:false 的预留端口，自述
//     「尚未接入自动调度；不会触发反思或生成重建产物」。
//   因此 0/a/b/c/d/e/f 红（缺调度接线），g 绿（既有 runner + 预留端口护栏，接线后必须保持绿）。
//
// 【冻结契约（Codex 按此接线；本文件是 C3 的唯一验收口径）】
// 0) 入口与导出：导出 scheduleNightlyReflection({ actor, now })（同步或异步均可，测试统一 await）：
//      · 首选位置 server/tomorrow/nightlyRunner.js；备选 server/tomorrow/automationScheduler.js
//        （即「自动化调度集成」路径也须暴露该入口作为本文件探测点）；
//      · 不得靠启用 capabilities/nightly-runner 预留端口冒充调度（g 组护栏冻结 enabled:false）；
//      · 既有 runNightlyReflection / rollbackNightly / dueAutomations / fireAutomation 的导出与行为不变。
// 1) 时间窗自动推导（服务器本地时间，与 nightlyRunner 的 inWindow 口径一致；不得读墙钟，必须用入参 now）：
//      morning 06:00–11:59（hour ∈ [6,12)） / evening 18:00–21:59（hour ∈ [18,22)）
//      / night 22:00–05:59（hour ≥ 22 或 hour < 6）；12:00–17:59 不属于任何窗口。
//      调用方不传 window：窗口必须由实现按 now 自动推导。
// 2) 窗口内 → 自动触发执行（直接执行；仅返回排期对象不算接绿）：
//      { ok:true, run:{ id, window, startedAt, finishedAt, built:[{factId}], rollbackToken } }
//      · run.window 必须等于自动推导出的窗口（三窗之一）；
//      · built = 本次实际写入且可读回的事实（与 runNightlyReflection 同口径：createMemoryStore().get
//        必须 ok:true；被清理/被压缩删除的条目不得进 built）；
//      · rollbackToken 非空（即使 built 为空也要给，供回滚）；
//      · 允许附带 scheduled 元数据；若存在，scheduled.window 必须等于 run.window，scheduled.at 必须为
//        有限数字且 <= now（自洽，不得矛盾）。
// 3) 窗口外（如 12:00）→ { ok:false, code:'nightly.out_of_window', message:<非空> }：
//      不得执行任何写入（memory.json 与 nightly-runs.json 字节不变）、不得返回 run。
// 4) 回滚：窗口内触发返回的 run.rollbackToken 交给既有 rollbackNightly({ actor, rollbackToken })
//      → { ok:true, reverted }：该 actor 事实恢复运行前镜像（字段级），reverted = 被恢复条数；
//      重复回滚 → nightly.rollback_not_found（token 单次有效，沿用 runner 冻结口径）。
// 5) 幂等 / 版本递增：
//      · 同 actor、同 now 重复触发 → ok:true，不得新增 run 收据、不得重复叠加（duplicate:true 或
//        built:[]，事实与第一次运行后完全一致）；
//      · 同窗口不同 now（如 23:30 后再 23:45）→ ok:true，计划为空 built:[]，事实不再变化；
//      · 版本可追溯：首次重建后事实 version 恰好 +1，且 history 出现 op='nightly_refresh' 的该版本
//        快照；重复触发不得再次递增。
// 6) 失败码表（fail-closed，显式、不静默、不抛异常）：
//      nightly.invalid_actor    actor 缺失/空白
//      nightly.invalid_input    now 缺失/非有限数字（NaN / Infinity / 字符串）
//      nightly.out_of_window    窗口外（见 3）
//      校验顺序：actor → now → 窗口推导（非法 now 必须是 invalid_input，不得误报 out_of_window）。
// 7) 边界（本文件不验收 / 不冻结）：
//    · HTTP 路由、前端按钮、真实定时器（setInterval/cron）等「何时 tick 调用」不冻结；SCHEDULER_ENABLED='0'；
//    · 不冻结 run 的附加字段、不冻结 scheduled 附加字段（除自洽约束）、不冻结日志文件格式；
//    · 不启动服务、不联网、不读写仓库 data/（本文件已把存储指向临时目录）。
//
// 【反例断言（8 组；接线前预期 7 红 + 1 绿，接线后 8/8 绿）】
//   0) 契约存在性：scheduleNightlyReflection 在冻结候选模块导出为函数           —— 现在红
//   a) 夜间窗口自动触发：23:30 → 自动推导 night → 重建执行（built 非空、产物可读回、
//      lastRefreshedAt=now、version+1、他 actor 不动）                          —— 现在红
//   b) 三窗口推导与边界：morning/evening/night 各自动执行；5:59/6:00/11:59/18:00/
//      21:59/22:00/0:30 边界口径                                                —— 现在红
//   c) 窗口外不执行：12:00/15:00/17:59 → 显式 nightly.out_of_window、无 run、
//      记忆与日志字节不变                                                        —— 现在红
//   d) 回滚：run.rollbackToken → rollbackNightly → 产物还原 + reverted 计数       —— 现在红
//   e) 重复触发幂等 + 版本递增：同 now 重复不叠加、不收据；同窗口不同 now built 空、
//      事实不变；version 只 +1 且 history 可追溯                                 —— 现在红
//   f) 失败显式：非法 actor/now → 显式 nightly.* 码、不写盘                       —— 现在红
//   g) 回归护栏（应恒绿）：runNightlyReflection/rollbackNightly 既有行为不变；
//      nightly-runner 预留端口仍 enabled:false；automationScheduler 既有导出保留    —— 现在绿
//
// 运行（仓库根）：node --test server/tomorrow/ds-post-nightly-schedule.test.mjs
// 接绿要求（Codex）：实现后把本文件挂进 package.json 的 test:p5 列表（本文件不改 package.json）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-post-nightly-sched-'));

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
const { runNightlyReflection, rollbackNightly } = await import(toUrl('server/tomorrow/nightlyRunner.js'));

// ---------------- 模块探测（C3 调度接线未实现时，每个用例给「❌ 待接线」红字，而不是文件级崩溃） ----------------
const SCHEDULE_CANDIDATES = [
  'server/tomorrow/nightlyRunner.js', // 首选：夜间执行器模块内扩展
  'server/tomorrow/automationScheduler.js', // 备选：自动化调度模块（自动化集成路径的探测入口）
];
let schedule = null;
let scheduleSource = null;
let scheduleLoadDone = false;
let scheduleAttempts = [];

async function loadSchedule() {
  if (scheduleLoadDone) return;
  scheduleLoadDone = true;
  const attempts = [];
  for (const rel of SCHEDULE_CANDIDATES) {
    const abs = path.join(ROOT, rel);
    if (!fs.existsSync(abs)) {
      attempts.push(rel + '（文件不存在）');
      continue;
    }
    let source = '';
    try {
      source = fs.readFileSync(abs, 'utf8');
    } catch (error) {
      attempts.push(rel + '（不可读：' + firstLine(error) + '）');
      continue;
    }
    if (!/\bscheduleNightlyReflection\b/.test(source)) {
      attempts.push(rel + '（未出现 scheduleNightlyReflection）');
      continue;
    }
    try {
      const mod = await import(pathToFileURL(abs).href);
      if (typeof mod.scheduleNightlyReflection === 'function') {
        schedule = mod.scheduleNightlyReflection;
        scheduleSource = rel;
        return;
      }
      attempts.push(rel + '（未导出函数 scheduleNightlyReflection；导出=' + Object.keys(mod).join(',') + '）');
    } catch (error) {
      attempts.push(rel + '（加载失败：' + firstLine(error) + '）');
    }
  }
  scheduleAttempts = attempts;
}

function requireSchedule() {
  assert.ok(
    schedule && typeof schedule === 'function',
    '❌ 待接线：未找到 scheduleNightlyReflection（C3 夜间反思调度接线未实现）。探测结果：' +
      scheduleAttempts.join('；') +
      '。契约：在 server/tomorrow/nightlyRunner.js（首选）或 server/tomorrow/automationScheduler.js（备选）导出 ' +
      "scheduleNightlyReflection({ actor, now }) —— 按 now 自动推导三时间窗（morning[6,12)/evening[18,22)/night≥22 或 <6，服务器本地时间）；" +
      '窗口内直接执行重建 { ok:true, run:{ id, window, startedAt, finishedAt, built:[{factId}], rollbackToken } }；' +
      "窗口外显式 { ok:false, code:'nightly.out_of_window', message }（不得静默执行、不得写盘）。",
  );
  return schedule;
}

async function callSchedule(args) {
  const fn = requireSchedule();
  try {
    return await fn(args);
  } catch (error) {
    assert.fail('❌ scheduleNightlyReflection 不得抛异常，必须显式返回结果；实际抛出：' + firstLine(error));
  }
}

async function callRunnerRun(args) {
  try {
    return await runNightlyReflection(args);
  } catch (error) {
    assert.fail('❌ runNightlyReflection 不得抛异常，必须显式返回结果；实际抛出：' + firstLine(error));
  }
}

async function callRollback(args) {
  try {
    return await rollbackNightly(args);
  } catch (error) {
    assert.fail('❌ rollbackNightly 不得抛异常，必须显式返回结果；实际抛出：' + firstLine(error));
  }
}

// ---------------- 时间夹具（三时间窗按服务器本地时间判定，用本地分量构造 → 不依赖运行机器时区） ----------------
const DAY = 24 * 3600 * 1000;
const atLocal = (year, month, day, hh, mm = 0) => new Date(year, month - 1, day, hh, mm, 0, 0).getTime();
const NIGHT_NOW = atLocal(2026, 3, 5, 23, 30); // night（22:00–05:59）
const EVENING_NOW = atLocal(2026, 3, 6, 20, 15); // evening（18:00–21:59）
const MORNING_NOW = atLocal(2026, 3, 6, 8, 0); // morning（06:00–11:59）
const AFTERNOON_NOW = atLocal(2026, 3, 6, 12, 0); // 12:00 不属于任何反思窗口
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
const journalBytes = () => (fs.existsSync(RUNS_PATH) ? fs.readFileSync(RUNS_PATH) : null);
const nightlyRunCount = () => (readStoreState().nightlyRuns || []).length;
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
  assert.equal(run.window, expectedWindow, where + 'run.window 必须等于自动推导的窗口 ' + expectedWindow + '，实际=' + preview(run.window));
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

// =====================================================================================
// 0) 契约存在性
// =====================================================================================
test('C3-0｜契约存在性：scheduleNightlyReflection 在冻结候选模块导出为函数', async () => {
  await loadSchedule();
  requireSchedule();
  assert.equal(typeof schedule, 'function', 'scheduleNightlyReflection 必须导出为函数；来源=' + String(scheduleSource));
  assert.ok(
    SCHEDULE_CANDIDATES.includes(scheduleSource),
    '调度入口必须位于冻结候选路径之一：' + SCHEDULE_CANDIDATES.join(' / ') + '；实际来源=' + String(scheduleSource),
  );
});

// =====================================================================================
// a) 夜间窗口自动触发 → 重建执行 + 产物可读回 + 他 actor 不动
// =====================================================================================
test('C3-a｜夜间窗口自动触发：23:30 → 自动推导 night → 重建执行，产物可读回、他 actor 不动', async () => {
  await loadSchedule();
  const actor = 'c3-night-a';
  const other = 'c3-night-a-other';
  const saved = seed(actor, NIGHT_NOW, [{ key: 'weak', text: '夜间窗口应自动重建的弱记忆', ...weakAt(NIGHT_NOW) }]);
  seed(other, NIGHT_NOW, [{ key: 'weak', text: '他人记忆不应被调度触碰', ...weakAt(NIGHT_NOW) }]);
  const beforeOther = factsById(other);

  const result = await callSchedule({ actor, now: NIGHT_NOW });
  assert.equal(result.ok, true, '夜间窗口（23:30）内应自动触发执行，实际=' + preview(result));
  if (result.window !== undefined) {
    assert.equal(result.window, 'night', '顶层 window（若提供）必须等于自动推导的 night，实际=' + preview(result.window));
  }
  const run = assertRunOk(result, 'night', '夜间自动触发');
  assert.deepEqual(factIdsOf(run), [saved.get('weak').factId], 'built 必须为本次刷新写入的弱记忆，实际=' + preview(factIdsOf(run)));

  const store = activeStore();
  const got = store.get(actor, saved.get('weak').factId);
  assert.equal(got.ok, true, '调度产物必须可读回，实际=' + preview(got));
  assert.equal(got.fact.lastRefreshedAt, NIGHT_NOW, '刷新后 lastRefreshedAt 必须 = 入参 now');
  assert.equal(got.fact.text, '夜间窗口应自动重建的弱记忆', '刷新不得改写事实文本');
  assert.equal(got.fact.version, 2, '首次重建 version 必须恰好 +1（版本递增可追溯），实际=' + preview(got.fact.version));
  assert.deepEqual(factsById(other), beforeOther, '调度不得改动他 actor 的事实');

  if (result.scheduled !== undefined) {
    assert.ok(
      result.scheduled && typeof result.scheduled === 'object' && !Array.isArray(result.scheduled),
      'scheduled（若提供）必须是对象，实际=' + preview(result.scheduled),
    );
    assert.equal(result.scheduled.window, 'night', 'scheduled.window 必须与推导窗口一致，实际=' + preview(result.scheduled.window));
    assert.ok(
      Number.isFinite(result.scheduled.at) && result.scheduled.at <= NIGHT_NOW,
      'scheduled.at 必须是有限数字且 <= now，实际=' + preview(result.scheduled.at),
    );
  }
});

// =====================================================================================
// b) 三时间窗自动推导与边界
// =====================================================================================
test('C3-b｜三时间窗自动推导与边界：morning/evening/night 各自动执行；边界时刻口径正确', async () => {
  await loadSchedule();
  const cases = [
    { actor: 'c3-win-morning', now: MORNING_NOW, window: 'morning' },
    { actor: 'c3-win-evening', now: EVENING_NOW, window: 'evening' },
    { actor: 'c3-win-night', now: NIGHT_NOW, window: 'night' },
  ];
  for (const item of cases) {
    const saved = seed(item.actor, item.now, [{ key: 'weak', text: item.window + ' 窗口应自动触发的弱记忆', ...weakAt(item.now) }]);
    const result = await callSchedule({ actor: item.actor, now: item.now });
    assert.equal(result?.ok, true, item.window + ' 窗口内应自动触发，实际=' + preview(result));
    const run = assertRunOk(result, item.window, item.window + ' 窗口自动触发');
    assert.deepEqual(factIdsOf(run), [saved.get('weak').factId], item.window + '：built 应为刷新的弱记忆，实际=' + preview(factIdsOf(run)));
    const got = activeStore().get(item.actor, saved.get('weak').factId);
    assert.equal(got.ok, true, item.window + '：产物必须可读回，实际=' + preview(got));
    assert.equal(got.fact.lastRefreshedAt, item.now, item.window + '：lastRefreshedAt 必须 = now');
  }

  const boundaries = [
    { label: '05:59 → night', now: atLocal(2026, 3, 7, 5, 59), window: 'night' },
    { label: '06:00 → morning', now: atLocal(2026, 3, 7, 6, 0), window: 'morning' },
    { label: '11:59 → morning', now: atLocal(2026, 3, 7, 11, 59), window: 'morning' },
    { label: '18:00 → evening', now: atLocal(2026, 3, 7, 18, 0), window: 'evening' },
    { label: '21:59 → evening', now: atLocal(2026, 3, 7, 21, 59), window: 'evening' },
    { label: '22:00 → night', now: atLocal(2026, 3, 7, 22, 0), window: 'night' },
    { label: '00:30 → night', now: atLocal(2026, 3, 8, 0, 30), window: 'night' },
  ];
  boundaries.forEach((item, i) => {
    item.actor = 'c3-boundary-' + i;
  });
  for (const item of boundaries) {
    const result = await callSchedule({ actor: item.actor, now: item.now });
    assert.equal(result?.ok, true, item.label + '：边界时刻应在窗口内自动执行，实际=' + preview(result));
    const run = assertRunOk(result, item.window, item.label);
    assert.deepEqual(run.built, [], item.label + '：空 actor 计划为空，built 必须为 []，实际=' + preview(run.built));
  }
});

// =====================================================================================
// c) 窗口外不执行 → 显式 out_of_window（不得静默执行）
// =====================================================================================
test("C3-c｜窗口外不执行：12:00/15:00/17:59 → 显式 nightly.out_of_window，记忆与日志字节不变", async () => {
  await loadSchedule();
  const actor = 'c3-out-a';
  seed(actor, AFTERNOON_NOW, [{ key: 'weak', text: '下午不该被自动重建的弱记忆', ...weakAt(AFTERNOON_NOW) }]);
  const beforeFacts = factsById(actor);
  const memoryBefore = memoryBytes();
  const journalBefore = journalBytes();

  const cases = [
    { label: '12:00（正午）', now: atLocal(2026, 3, 7, 12, 0) },
    { label: '15:00（下午）', now: atLocal(2026, 3, 7, 15, 0) },
    { label: '17:59（傍晚前）', now: atLocal(2026, 3, 7, 17, 59) },
  ];
  for (const item of cases) {
    const result = await callSchedule({ actor, now: item.now });
    assertRunFail(result, 'nightly.out_of_window', item.label);
    assert.deepEqual(factsById(actor), beforeFacts, item.label + '：窗口外不得改动任何记忆事实');
    assert.ok(memoryBytes().equals(memoryBefore), item.label + '：窗口外不得改写记忆文件（不得静默执行）');
    const afterJournal = journalBytes();
    assert.ok(
      (journalBefore === null && afterJournal === null) ||
        (journalBefore !== null && afterJournal !== null && journalBefore.equals(afterJournal)),
      item.label + '：窗口外不得改写运行日志',
    );
  }
});

// =====================================================================================
// d) 回滚 → 恢复运行前镜像 + reverted 计数
// =====================================================================================
test('C3-d｜回滚：调度触发返回的 rollbackToken → rollbackNightly → 产物还原 + reverted 计数', async () => {
  await loadSchedule();
  const actor = 'c3-roll-a';
  const saved = seed(actor, NIGHT_NOW, nightFactSpecs(NIGHT_NOW));
  const pre = factsById(actor);

  const result = await callSchedule({ actor, now: NIGHT_NOW });
  const run = assertRunOk(result, 'night', '回滚前自动触发');
  assert.ok(run.built.length > 0, '夹具：本轮必须真的写入事实（否则回滚无意义），built=' + preview(run.built));
  const post = factsById(actor);
  const changed = changedFactIds(pre, post);
  assert.ok(changed.length >= 1, '夹具：本轮必须真的改动/删除事实（否则回滚无意义）');

  const rollback = await callRollback({ actor, rollbackToken: run.rollbackToken });
  const rollbackOk = assertRollbackOk(rollback, '调度运行回滚');
  assert.equal(
    rollbackOk.reverted,
    changed.length,
    'reverted 必须 = 被恢复的事实条数（改动的 + 被删除的，按 factId 去重）；实际=' + preview(rollbackOk.reverted) + '，期望=' + changed.length,
  );

  assert.deepEqual(
    sortFacts(actorFacts(actor)),
    sortFacts([...pre.values()]),
    '回滚必须把该 actor 的事实恢复为运行前镜像（字段级完全一致，含 version/updatedAt）',
  );
  const restored = factsById(actor);
  assert.equal(restored.has(saved.get('weak').factId), true, '刷新过的弱记忆必须还在');
  assert.equal(restored.get(saved.get('weak').factId).lastRefreshedAt, NIGHT_NOW - 2 * DAY, '回滚必须撤销刷新');
  assert.equal(restored.has(saved.get('expired').factId), true, '回滚必须恢复被清理的过期事实');
  assert.equal(restored.has(saved.get('w4').factId), true, '回滚必须恢复被压缩移除的多余条');
  assert.equal(restored.get(saved.get('w1').factId).text, '工作主题记忆一', '回滚必须撤销压缩合并（保留条文本恢复）');

  const again = await callRollback({ actor, rollbackToken: run.rollbackToken });
  assertRunFail(again, 'nightly.rollback_not_found', '同一 token 二次回滚');
});

// =====================================================================================
// e) 重复触发幂等 + 版本递增可追溯
// =====================================================================================
test('C3-e｜重复触发幂等 + 版本递增可追溯：同 now 不叠加、同窗口不重复、version 只 +1', async () => {
  await loadSchedule();
  const actor = 'c3-idem-a';
  const saved = seed(actor, NIGHT_NOW, [{ key: 'weak', text: '只应被调度刷新一次的弱记忆', ...weakAt(NIGHT_NOW) }]);
  const weakId = saved.get('weak').factId;

  const first = await callSchedule({ actor, now: NIGHT_NOW });
  const run = assertRunOk(first, 'night', '第 1 次自动触发');
  assert.deepEqual(factIdsOf(run), [weakId], '第 1 次触发必须刷新弱记忆并进 built');
  const stateAfterFirst = factsById(actor);
  assert.equal(stateAfterFirst.get(weakId).version, 2, '第 1 次重建 version 必须 +1');
  const receiptsAfterFirst = nightlyRunCount();

  // d1：同 actor、同 now 重复 → 不新增收据、不重复叠加
  const dup = await callSchedule({ actor, now: NIGHT_NOW });
  assert.equal(dup?.ok, true, '同 now 重复触发必须显式 ok:true，实际=' + preview(dup));
  assert.ok(
    dup.duplicate === true || (Array.isArray(dup.run?.built) && dup.run.built.length === 0),
    '同 now 重复触发必须显式幂等（duplicate:true 或 built:[]），实际=' + preview(dup),
  );
  assert.deepEqual(factsById(actor), stateAfterFirst, '同 now 重复触发不得重复叠加事实');
  assert.equal(nightlyRunCount(), receiptsAfterFirst, '同 now 重复触发不得新增 run 收据');

  // d2：同窗口不同 now（23:45 仍 night）→ 计划为空，built:[]，事实不再变化
  const later = await callSchedule({ actor, now: atLocal(2026, 3, 5, 23, 45) });
  assert.equal(later?.ok, true, '同窗口不同 now 触发必须 ok:true，实际=' + preview(later));
  const laterRun = assertRunOk(later, 'night', '同窗口二次触发');
  assert.deepEqual(laterRun.built, [], '同窗口二次触发计划为空，built 必须为 []，实际=' + preview(laterRun.built));
  assert.deepEqual(factsById(actor), stateAfterFirst, '同窗口二次触发不得改写任何事实');
  assert.equal(factsById(actor).get(weakId).version, 2, '重复触发 version 不得再次递增');

  // 版本可追溯：history 必须出现 op='nightly_refresh' 的 v2 快照
  const historyRow = readStoreState().histories?.find((row) => row.actor === actor && row.factId === weakId);
  assert.ok(historyRow, '必须保留该事实的版本历史，实际=' + preview(readStoreState().histories));
  assert.equal(historyRow.versions.at(-1).version, 2, '历史最新版本必须 = 2');
  assert.equal(historyRow.versions.at(-1).op, 'nightly_refresh', '重建版本快照 op 必须可追溯为 nightly_refresh');
});

// =====================================================================================
// f) 失败显式（不静默、不写盘）
// =====================================================================================
test('C3-f｜失败显式：非法 actor/now → 显式 nightly.* 码、不写盘', async () => {
  await loadSchedule();
  const actor = 'c3-err-a';
  seed(actor, NIGHT_NOW, [{ key: 'weak', text: '错误路径不该被改写的记忆', ...weakAt(NIGHT_NOW) }]);
  const beforeFacts = factsById(actor);
  const memoryBefore = memoryBytes();
  const journalBefore = journalBytes();

  const cases = [
    { label: '缺失 actor', args: { now: NIGHT_NOW }, code: 'nightly.invalid_actor' },
    { label: '空白 actor', args: { actor: '   ', now: NIGHT_NOW }, code: 'nightly.invalid_actor' },
    { label: '缺失 now', args: { actor }, code: 'nightly.invalid_input' },
    { label: 'now=NaN', args: { actor, now: NaN }, code: 'nightly.invalid_input' },
    { label: 'now=Infinity', args: { actor, now: Infinity }, code: 'nightly.invalid_input' },
    { label: 'now=字符串', args: { actor, now: '2026-03-05T23:30:00Z' }, code: 'nightly.invalid_input' },
  ];
  for (const item of cases) {
    const result = await callSchedule(item.args);
    assertRunFail(result, item.code, item.label);
    assert.deepEqual(factsById(actor), beforeFacts, item.label + '：失败不得改动任何事实');
    assert.ok(memoryBytes().equals(memoryBefore), item.label + '：失败不得改写记忆文件');
    const afterJournal = journalBytes();
    assert.ok(
      (journalBefore === null && afterJournal === null) ||
        (journalBefore !== null && afterJournal !== null && journalBefore.equals(afterJournal)),
      item.label + '：失败不得改写运行日志',
    );
  }
});

// =====================================================================================
// g) 回归护栏（现在应绿；接线后必须仍绿）
// =====================================================================================
test('C3-g｜回归护栏：runner 既有行为 + 预留端口恒 unavailable + automationScheduler 既有导出保留', async () => {
  // 既有 runner 直接调用仍按三窗口门禁执行
  const guardA = 'c3-guard-a';
  const saved = seed(guardA, NIGHT_NOW, [{ key: 'weak', text: 'runner 直接调用护栏记忆', ...weakAt(NIGHT_NOW) }]);
  const direct = await callRunnerRun({ actor: guardA, now: NIGHT_NOW, window: 'night' });
  const run = assertRunOk(direct, 'night', 'runNightlyReflection 直接调用');
  assert.deepEqual(factIdsOf(run), [saved.get('weak').factId], 'runNightlyReflection 既有执行语义不得被接线改写');
  const out = await callRunnerRun({ actor: 'c3-guard-b', now: AFTERNOON_NOW, window: 'night' });
  assertRunFail(out, 'nightly.out_of_window', 'runNightlyReflection 既有窗口门禁');
  assert.equal(typeof rollbackNightly, 'function', 'rollbackNightly 既有导出不得删除');

  // 预留端口不得被打开冒充调度
  const { nightlyRunnerCapability } = await import(toUrl('server/tomorrow/capabilities/nightly-runner/index.js'));
  assert.equal(
    nightlyRunnerCapability.meta.enabled,
    false,
    '预留 nightly-runner 端口必须保持 enabled:false（不得靠启用预留端口冒充调度）',
  );
  const probe = await nightlyRunnerCapability.probe();
  assert.equal(probe.ok, false, '预留端口 probe 必须仍 unavailable');
  assert.equal(probe.code, 'unavailable', '预留端口 code 必须仍 unavailable');
  const portRun = await nightlyRunnerCapability.run({ action: 'tick' });
  assert.equal(portRun.ok, false, '预留端口 run 不得因本次接线被打开');

  // automationScheduler 既有导出保留（自动化集成路径不得删除既有入口）
  const schedulerMod = await import(toUrl('server/tomorrow/automationScheduler.js'));
  assert.equal(typeof schedulerMod.dueAutomations, 'function', 'dueAutomations 既有导出不得删除');
  assert.equal(typeof schedulerMod.fireAutomation, 'function', 'fireAutomation 既有导出不得删除');
});
