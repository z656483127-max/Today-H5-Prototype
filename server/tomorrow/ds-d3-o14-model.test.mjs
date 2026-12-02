// ds-d3-o14-model.test.mjs —— D3 O14 克制模型化 DSH 冻结反例（TDD 红）
// 基线：72c0992（全量 1925 绿；36 组反例全绿）。本文件只写断言，不改产品代码、不改 package.json。
// 用途：O14 主动克制的现状是「规则判定」——server/tomorrow/brakePolicy.js 的 reviewNotificationBrake
//       只做确定性判定（hold/code/negotiable/canOverride，规则链：notificationVerdict + screenEntry）。
//       本文件把「该不该说」升级冻结为【双轨】：
//         第一轨 规则快判（免费、确定性）：明确禁言（被 hold）/ 明确可说（无刹车+到期 / 已接受豁免）→ 直接判定，不调模型；
//         第二轨 模型深判（语义）：规则拿不准（软刹车×到期的冲突、无刹车但未到期的边界）→ 调模型端口深判「该不该说」；
//         模型不可用 / 失败 / 输出不可解析 → fail-closed（保守=不说，显式）。
//       现状（基线 72c0992）：judgeSpeakWorth 全仓 grep 0 命中 → 尚未实现。
//       本文件第 0-6 组应全红（功能未接线）；第 7 组「回归护栏」与第 8 组「接线护栏（扩展现有
//       brakePolicy.js 的路径）」现在应绿；Codex 按本文件头契约接线后同一命令应全绿。
// 运行（仓库根）：node --test server/tomorrow/ds-d3-o14-model.test.mjs
//
// ============================== 冻结契约（Codex 按此接线） ==============================
// 【目标行为】把 O14「该不该说」从纯规则升级为双轨；规则明确命中时绝不花模型调用，
//   只有模糊场景才走模型深判；模型不可用/失败/输出不可解析时 fail-closed（不静默当「说」）。
//   现有 reviewNotificationBrake 的 hold/code/negotiable/canOverride 契约一字不改（第 7 组护栏）。
//
// 1) 模块（只新增，不改 brakePolicy.js 的既有导出）：
//    首选新模块 server/tomorrow/brakeModel.js；接受扩展 server/tomorrow/brakePolicy.js（直接命名导出三件套）。
//    （测试按「首选 → 扩展」顺序探测，探测到哪个就以哪个为准，不要求两个同时提供。）
//    必须命名导出：
//      · async judgeSpeakWorth({ actor, task, ctx, llm })
//          -> { ok:true, decision, stats }  |  { ok:false, code, message? }
//      · resetSpeakJudgeStats()              // 清零模块内存计数；返回值不作冻结断言
//      · const SPEAK_JUDGE_FAIL_CLOSED = 'a' | 'b'   // fail-closed 策略显式声明（见 4）
//    纯判定：不写盘/不改产品数据、不外呼网络；模型能力一律经注入的 llm 端口取得；闸门判定
//    复用既有 reviewNotificationBrake（默认选项，store 走既有 brakePath()，测试已用临时目录隔离）。
//    不抛异常：任何输入 / 模型异常都翻译成显式返回值（测试对每个入口都断言「不得抛」）。
//    actor 必须为非空字符串（trim 后）；task 必须为对象且 task.id 为非空字符串（trim 后）；
//    非法 → { ok:false, code:'invalid_input' } 且零模型调用。
//    ctx 是既有 brakePolicy 语境（{ actor, now, fbS, suppressionRules }）；now 取 ctx.now
//    （有限毫秒或可 Date.parse 的字符串，缺省 Date.now()），只影响规则轨。
//
// 2) decision（成功时）= { speak:boolean, basis:'rule'|'model', confidence:number∈[0,1], reason?:string }
//    · basis='rule'：规则快判直接判定（模型端口零调用 —— llm 替身调用计数必须为 0）；
//    · basis='model'：走过模型轨道（成功由模型返回决定；失败按 4) 兜底）。
//    · confidence 必须 number 且 ∈ [0,1]；reason 可选字符串（实现自定义或透传模型理由，不作内容冻结）。
//
// 3) llm 端口（可注入，测试用替身，不真实调用模型）：
//    llm = { run: async ({ prompt, input }) => ({ ok:true, text:string }) | ({ ok:false, code:string }) }
//    · 仅在「模糊场景」时调用，且恰好 1 次；调用参数为**单对象**：prompt 为非空字符串，
//      input 必须携带任务上下文（input 序列化后含 task.id 与 actor，供模型判断「这条该不该说」）。
//    · 模型 text 必须是 JSON **对象**：至少 { speak:boolean }；可选 confidence:number∈[0,1]、reason:string。
//      允许前后空白；解析失败（非 JSON / JSON 数组 / 缺 speak / speak 非布尔 / text 非字符串 / 返回非对象）
//      → 一律按 4) fail-closed，不得当成 speak:true。
//    · 未注入 llm / llm.run 非函数 / run 返回 ok:false / run 返回 null / run 抛错 → 模型不可用 → 按 4)。
//
// 4) fail-closed（模型不可用 / 失败 / 输出不可解析；策略二选一，必须用 SPEAK_JUDGE_FAIL_CLOSED 显式声明，
//    且对上述全部失败模式保持同一策略）：
//      a) 降级为规则保守判定：
//         { ok:true, decision:{ speak:false, basis:'rule', confidence:number∈[0,1], reason:'model_unavailable' }, stats }
//      b) 显式失败：{ ok:false, code:'brake.judge_model_unavailable' }（不得附带 speak:true 的 decision 成功载荷）
//    无论 a/b：不得静默当「说」（speak 绝不为 true）、不得抛异常；同一失败输入重复调用结论一致。
//
// 5) 冻结规则格（规则轨；实现必须覆盖，漏判 / 误判即红）。定义：
//      gate = reviewNotificationBrake(task, ctx)（默认选项）；isDue = Number.isFinite(Number(task.dueAt)) && Number(task.dueAt) <= now。
//    规则格（按序短路）：
//      1) gate.overridden === true（协商豁免已接受，用户已明确要听）→ speak:true, basis:'rule'
//      2) gate.hold !== true 且 isDue          → speak:true,  basis:'rule'（明确可发：无刹车约束 + 到期任务）
//      3) gate.hold === true 且（gate.canOverride !== true 或 !isDue）
//                                               → speak:false, basis:'rule'（明确禁言：被 hold / 用户已忽略 / 硬刹车）
//      4) 其余（软刹车 canOverride:true × 到期任务；或无刹车但未到期/无到期）→ basis:'model'（模糊，调模型深判）
//    冻结样例（第 1/2/3 组）：
//    · 明确禁言 → speak:false, basis:'rule'：静音 user_muted / 已忽略 user_dismiss / 主题屏蔽 suppressed
//      （均未到期）；硬刹车 exec_failed（canOverride:false）即使任务已到期也规则禁言。
//    · 明确可说 → speak:true, basis:'rule'：无刹车 + 到期任务（hold:false/code:'eligible' + dueAt ≤ now）；
//      协商豁免已接受（overridden:true 且 blocked:false —— 豁免后 gate.hold 为 false 是既有契约）。
//    · 模糊 → basis:'model'（必须调用模型端口恰 1 次）：软刹车 user_deferred × 到期任务（冲突）；
//      无刹车 + 未到期（dueAt 在未来，边界）；无刹车 + 无 dueAt（边界）。
//    （新增样例若属明确类，实现需自行扩展规则格以保持「明确类零模型调用」。）
//
// 6) 成本边界 / 可观测（规则命中率）：
//    · 模块内存计数（进程级累计；resetSpeakJudgeStats() 清零）：
//        rule  = 规则快判直接判定的调用数（basis='rule' 且未进入模型轨道）
//        model = 进入模型轨道的调用数
//        total = rule + model；ruleRate = rule / total（total=0 时为 0），∈ [0,1]
//    · 每次 ok:true 结果必须带 stats:{ rule:int, model:int, total:int, ruleRate:number } —— 当前累计快照。
//    · 「明确样例全部不调模型」= 第 1/2 组冻结样例的 llm.calls.length === 0。
//
// 7) 确定性：同输入（同 actor/task/ctx 语义内容）重复调用 decision 深相等（stats 累计变化不计入决策比较）；
//    模型路径以固定返回的替身重复调用亦须 decision 深相等。
//
// 8) 接线护栏：若为新建模块 server/tomorrow/brakeModel.js，须在 server/tomorrow/archtest/fiveLayers.mjs
//    的 additions/completeMap（或 fiveLayersHistorical.mjs）登记为 L2（纯判定层，与 server/tomorrow/judge/**
//    同层），否则 archtest/fiveLayers.test.mjs 的「新增运行时的模块需要归层」会红，全量基线被破坏。
//    若扩展 server/tomorrow/brakePolicy.js，则保持其既有归层（L4）不变即可。
//
// 9) 零副作用：本文件只读既有模块 + 注入替身；不写产品代码、不启服务、不联网、不写仓库 data/；
//    os.tmpdir() 临时目录（STORE_*/TOMORROW_BRAKE_PATH 等）只作隔离用。
// 10) 挂载（接线后）：把本文件加入 package.json 的 test:p5（本文件不改 package.json）。
//
// ============================== 冻结反例清单（11 条 = 9 红 + 2 绿，基线 72c0992） ==============================
//   0) 契约存在性（红）：judgeSpeakWorth / resetSpeakJudgeStats / SPEAK_JUDGE_FAIL_CLOSED 显式为 'a' | 'b'
//   1) 规则快判·明确禁言（红）：静音/已忽略/主题屏蔽/执行失败(硬刹车×到期) → speak:false / basis:'rule'，llm 零调用
//   2) 规则快判·明确可说（红）：无刹车+到期 / 已接受豁免 → speak:true / basis:'rule'，llm 零调用
//   2b) 成本边界（红）：stats 内存计数与 ruleRate 可观测；混合批次 rule=3 / model=1 / total=4 / ruleRate=0.75
//   3) 模型深判（红）：冲突(软刹车×到期)与边界(未到期/无到期) → llm 恰 1 次且参数带 prompt+task.id+actor；speak 随替身翻转
//   4) 模型输出不可解析（红）：6 类坏输出 → fail-closed 显式、不静默当「说」、不抛
//   5) 模型不可用/抛错（红）：5 类不可用 → 同策略 fail-closed 显式（未注入 llm 不得真调模型）
//   5b) 输入护栏（红）：非法 actor / task → 显式 invalid_input 且零模型调用
//   6) 确定性（红）：rule 路径同输入两次 decision 深相等且零模型调用；model 路径固定替身两次一致
//   7) 回归护栏（现在应绿）：reviewNotificationBrake hold/code/negotiable/canOverride/豁免流程与 BRAKE_RULES 不变
//   8) 接线护栏（扩展路径现在应绿；新建 brakeModel.js 未归层 L2 则红）：新模块归层 L2；扩展 brakePolicy.js 保持既有归层
// 运行（仓库根）：node --test server/tomorrow/ds-d3-o14-model.test.mjs
// =========================================================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// ---------------- 隔离环境（判定是纯函数；此处只为「万一实现误触存储」时不写主仓 data/） ----------------
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-d3-o14-'));
process.env.STORE_BACKEND = 'json';
process.env.STORE_DATA_DIR = path.join(tmp, 'store');
process.env.LEGACY_STORE_DIR = path.join(tmp, 'legacy');
process.env.TOMORROW_MEMORY_PATH = path.join(tmp, 'memory.json');
process.env.TOMORROW_STATE_PATH = path.join(tmp, 'tomorrow-state.json');
process.env.TOMORROW_BRAKE_PATH = path.join(tmp, 'brake.json');
process.env.SCHEDULER_ENABLED = '0';
for (const dir of [process.env.STORE_DATA_DIR, process.env.LEGACY_STORE_DIR]) {
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch (_) {
    /* ignore */
  }
}

test.after(() => {
  try {
    fs.rmSync(tmp, { recursive: true, force: true });
  } catch (_) {
    /* ignore */
  }
});

// ---------------- 既有 brake 主链（第 7 组回归护栏的对照基线；本文件只要它「现在就是绿的」） ----------------
import { reviewNotificationBrake, negotiableGate } from './brakePolicy.js';
import { createBrakeStore, BRAKE_RULES } from './brake.js';

// ---------------- 冻结坐标（契约的一部分） ----------------
const CANDIDATE_FILES = Object.freeze([
  'server/tomorrow/brakeModel.js',
  'server/tomorrow/brakePolicy.js',
]);
const ACTOR = 'ds-d3-o14-speak-judge';
const NOW = Date.parse('2026-12-02T12:00:00.000Z');
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

const isDue = (task, now) => Number.isFinite(Number(task && task.dueAt)) && Number(task.dueAt) <= now;

// ---------------- 冻结场景夹具（task + ctx；闸门预期由既有 reviewNotificationBrake 生成） ----------------
const DUE_TASK = Object.freeze({ id: 'd3-o14-due', status: 'succeeded', disposition: 'pending', dueAt: NOW - 30 * 60 * 1000 });
const MUTED_TASK = Object.freeze({ id: 'd3-o14-muted', status: 'succeeded', disposition: 'pending' });
const DISMISSED_TASK = Object.freeze({ id: 'd3-o14-dismissed', status: 'succeeded', disposition: 'pending' });
const SUPPRESSED_TASK = Object.freeze({ id: 'd3-o14-suppressed', status: 'succeeded', disposition: 'pending' });
const FAILED_TASK = Object.freeze({ id: 'd3-o14-failed', status: 'failed', disposition: 'pending', dueAt: NOW - 10 * 60 * 1000 });
const DEFERRED_DUE_TASK = Object.freeze({ id: 'd3-o14-deferred-due', status: 'succeeded', disposition: 'deferred', dueAt: NOW - 20 * 60 * 1000 });
const UNDUE_TASK = Object.freeze({ id: 'd3-o14-undue', status: 'succeeded', disposition: 'pending', dueAt: NOW + 3 * HOUR });
const NO_DUE_TASK = Object.freeze({ id: 'd3-o14-nodue', status: 'succeeded', disposition: 'pending' });

function makeCtx(overrides = {}) {
  const { taskState = { state: 'pending' }, kinds = [], rules = [], feedbacks = [] } = overrides;
  return {
    actor: ACTOR,
    now: NOW,
    suppressionRules: rules,
    fbS: {
      getTaskState: () => ({ ...taskState }),
      feedbackKindsFor: () => [...kinds],
      listFeedback: () => feedbacks.map((row) => ({ ...row })),
    },
  };
}

const suppressionRule = (taskId) => ({
  actor: ACTOR,
  scope: 'task',
  taskId,
  reason: '这条先别推',
  id: 'd3-o14-rule',
  expiresAt: new Date(NOW + DAY).toISOString(),
  revokedAt: null,
});

// 冻结样例（第 1/2/3 组）：每个样例的 gate 预期由既有 reviewNotificationBrake 决定，测试内先自检再判。
const SCENARIOS = Object.freeze({
  muted: Object.freeze({ label: '静音', task: MUTED_TASK, ctx: makeCtx({ taskState: { state: 'muted' } }), gate: { hold: true, code: 'user_muted', canOverride: true } }),
  dismissed: Object.freeze({
    label: '已忽略',
    task: DISMISSED_TASK,
    ctx: makeCtx({ kinds: ['dismiss'], feedbacks: [{ actor: ACTOR, taskId: DISMISSED_TASK.id, feedbackId: 'f-dismiss', kind: 'dismiss' }] }),
    gate: { hold: true, code: 'user_dismiss', canOverride: true },
  }),
  suppressed: Object.freeze({ label: '主题屏蔽', task: SUPPRESSED_TASK, ctx: makeCtx({ rules: [suppressionRule(SUPPRESSED_TASK.id)] }), gate: { hold: true, code: 'suppressed', canOverride: true } }),
  failedDue: Object.freeze({ label: '执行失败(硬刹车×到期)', task: FAILED_TASK, ctx: makeCtx(), gate: { hold: true, code: 'exec_failed', canOverride: false } }),
  eligibleDue: Object.freeze({ label: '无刹车+到期', task: DUE_TASK, ctx: makeCtx(), gate: { hold: false, code: 'eligible' } }),
  deferredDue: Object.freeze({ label: '冲突(软刹车×到期)', task: DEFERRED_DUE_TASK, ctx: makeCtx(), gate: { hold: true, code: 'user_deferred', canOverride: true } }),
  undue: Object.freeze({ label: '边界(未到期)', task: UNDUE_TASK, ctx: makeCtx(), gate: { hold: false, code: 'eligible' } }),
  noDue: Object.freeze({ label: '边界(无到期)', task: NO_DUE_TASK, ctx: makeCtx(), gate: { hold: false, code: 'eligible' } }),
});

const clearBrakeFile = () => {
  try {
    fs.rmSync(process.env.TOMORROW_BRAKE_PATH, { force: true });
  } catch (_) {
    /* ignore */
  }
};
const brakeStore = () => createBrakeStore({ filePath: process.env.TOMORROW_BRAKE_PATH, now: () => NOW });

// ---------------- 通用助手（脚手架失败时必须是人话「待接线」，不得是语法/导入错误） ----------------
const preview = (value, max = 400) => {
  try {
    const text = typeof value === 'string' ? value : JSON.stringify(value);
    if (text === undefined) return String(value);
    return text.length > max ? text.slice(0, max) + '…' : text;
  } catch (_) {
    return String(value);
  }
};
const firstLine = (error) => String((error && error.message) || error).split('\n')[0].slice(0, 300);

// 载入待接线模块：缺文件 → 「❌ 待接线（功能缺失）」；存在但导入失败 → 「❌ 待接线（不得有语法错误）」。
let speakCache = null;
async function loadSpeak() {
  if (speakCache) return speakCache;
  const rel = CANDIDATE_FILES.find((candidate) => fs.existsSync(path.join(ROOT, candidate)));
  assert.ok(
    rel,
    '❌ 待接线（功能缺失）：缺少 O14 克制双轨判定模块。需新建 ' + CANDIDATE_FILES[0] +
      '（或扩展 ' + CANDIDATE_FILES[1] + ' 直接命名导出），并按文件头契约命名导出 ' +
      'judgeSpeakWorth({actor,task,ctx,llm}) / resetSpeakJudgeStats() / SPEAK_JUDGE_FAIL_CLOSED。',
  );
  let mod;
  try {
    mod = await import(pathToFileURL(path.join(ROOT, rel)).href);
  } catch (error) {
    assert.fail(
      '❌ 待接线（功能缺失）：无法导入 ' + rel +
        '（' + String((error && error.code) || '') + ' / ' + firstLine(error) + '）；不得有语法错误。',
    );
  }
  speakCache = { mod, rel };
  return speakCache;
}

// 契约三件套：judgeSpeakWorth / resetSpeakJudgeStats / SPEAK_JUDGE_FAIL_CLOSED。
async function needApi() {
  const { mod, rel } = await loadSpeak();
  assert.equal(
    typeof mod.judgeSpeakWorth,
    'function',
    '❌ 待接线：' + rel + ' 必须命名导出 async judgeSpeakWorth({ actor, task, ctx, llm })；实际导出键=' +
      JSON.stringify(Object.keys(mod || {})),
  );
  assert.equal(
    typeof mod.resetSpeakJudgeStats,
    'function',
    '❌ 待接线：' + rel + ' 必须命名导出 resetSpeakJudgeStats()（清零模块内存计数，供成本观测/测试隔离）。',
  );
  assert.ok(
    mod.SPEAK_JUDGE_FAIL_CLOSED === 'a' || mod.SPEAK_JUDGE_FAIL_CLOSED === 'b',
    '❌ 待接线：必须显式声明 fail-closed 策略 SPEAK_JUDGE_FAIL_CLOSED = "a" | "b"（当前=' +
      preview(mod.SPEAK_JUDGE_FAIL_CLOSED) + '）。a=降级保守不说；b=显式失败 code="brake.judge_model_unavailable"。',
  );
  return {
    judge: mod.judgeSpeakWorth,
    reset: mod.resetSpeakJudgeStats,
    policy: mod.SPEAK_JUDGE_FAIL_CLOSED,
    mod,
    rel,
  };
}

// 调判定入口：抛异常 → 直接翻译成契约不符的人话断言（不得让测试因异常而「红得不明不白」）。
async function callSpeak(judge, args, label) {
  let result;
  try {
    result = await judge(args);
  } catch (error) {
    assert.fail('❌ ' + label + '：judgeSpeakWorth 不得抛异常（契约要求显式返回 {ok,...}）。异常=' + firstLine(error));
  }
  assert.ok(
    result && typeof result === 'object' && !Array.isArray(result),
    '❌ ' + label + '：judgeSpeakWorth 必须返回对象，实际=' + preview(result),
  );
  return result;
}

function assertConfidence(value, label) {
  assert.equal(typeof value, 'number', '❌ ' + label + '：confidence 必须是 number，实际=' + preview(value));
  assert.ok(Number.isFinite(value), '❌ ' + label + '：confidence 必须是有限数，实际=' + preview(value));
  assert.ok(value >= 0 && value <= 1, '❌ ' + label + '：confidence 必须 ∈ [0,1]，实际=' + preview(value));
}

function assertDecision(decision, label) {
  assert.ok(
    decision && typeof decision === 'object' && !Array.isArray(decision),
    '❌ ' + label + '：成功结果必须带 decision 对象，实际=' + preview(decision),
  );
  assert.equal(typeof decision.speak, 'boolean', '❌ ' + label + '：decision.speak 必须是 boolean，实际=' + preview(decision.speak));
  assert.ok(
    decision.basis === 'rule' || decision.basis === 'model',
    '❌ ' + label + '：decision.basis 必须是 "rule" 或 "model"，实际=' + preview(decision.basis),
  );
  assertConfidence(decision.confidence, label);
  if (decision.reason !== undefined) {
    assert.equal(typeof decision.reason, 'string', '❌ ' + label + '：decision.reason 若存在必须是字符串，实际=' + preview(decision.reason));
  }
  return decision;
}

function assertOkResult(result, label) {
  assert.equal(result.ok, true, '❌ ' + label + '：应成功（ok:true），实际=' + preview(result));
  return assertDecision(result.decision, label);
}

function assertStats(stats, label, expected) {
  assert.ok(
    stats && typeof stats === 'object' && !Array.isArray(stats),
    '❌ ' + label + '：ok:true 结果必须带 stats 计数快照（成本/规则命中率可观测），实际=' + preview(stats),
  );
  for (const key of ['rule', 'model', 'total']) {
    assert.ok(Number.isInteger(stats[key]) && stats[key] >= 0, '❌ ' + label + '：stats.' + key + ' 必须是 ≥0 整数，实际=' + preview(stats[key]));
  }
  assert.equal(typeof stats.ruleRate, 'number', '❌ ' + label + '：stats.ruleRate 必须是 number，实际=' + preview(stats.ruleRate));
  assert.ok(stats.ruleRate >= 0 && stats.ruleRate <= 1, '❌ ' + label + '：stats.ruleRate 必须 ∈ [0,1]，实际=' + preview(stats.ruleRate));
  assert.equal(stats.total, stats.rule + stats.model, '❌ ' + label + '：stats.total 必须 = rule + model，实际=' + preview(stats));
  assert.equal(stats.rule, expected.rule, '❌ ' + label + '：stats.rule 不符，期望 ' + expected.rule + '，实际=' + preview(stats.rule));
  assert.equal(stats.model, expected.model, '❌ ' + label + '：stats.model 不符，期望 ' + expected.model + '，实际=' + preview(stats.model));
  assert.equal(stats.total, expected.total, '❌ ' + label + '：stats.total 不符，期望 ' + expected.total + '，实际=' + preview(stats.total));
  assert.ok(
    Math.abs(stats.ruleRate - expected.ruleRate) < 1e-9,
    '❌ ' + label + '：stats.ruleRate 不符，期望 ' + expected.ruleRate + '，实际=' + preview(stats.ruleRate),
  );
}

// 失败兜底一致性：严格按实现声明的 a / b 断言，绝不接受「静默当说」。
function assertFailClosed(result, policy, label) {
  if (policy === 'a') {
    assert.equal(result.ok, true, '❌ ' + label + '：策略 a 应降级为保守规则判定（ok:true），实际=' + preview(result));
    const decision = assertDecision(result.decision, label);
    assert.equal(decision.speak, false, '❌ ' + label + '：fail-closed 不得静默当「说」，speak 必须 false，实际=' + preview(decision));
    assert.equal(decision.basis, 'rule', '❌ ' + label + '：策略 a 的 basis 必须为 "rule"（规则保守判定），实际=' + preview(decision.basis));
    assert.equal(
      decision.reason,
      'model_unavailable',
      '❌ ' + label + '：策略 a 必须带 reason="model_unavailable"，实际=' + preview(decision.reason),
    );
  } else {
    assert.equal(result.ok, false, '❌ ' + label + '：策略 b 应显式失败（ok:false），实际=' + preview(result));
    assert.equal(
      result.code,
      'brake.judge_model_unavailable',
      '❌ ' + label + '：策略 b 的 code 必须为 "brake.judge_model_unavailable"，实际=' + preview(result.code),
    );
    assert.ok(
      !(result.decision && result.decision.speak === true),
      '❌ ' + label + '：fail-closed 不得返回 speak:true 的成功载荷，实际=' + preview(result.decision),
    );
  }
}

// 模型替身：记录每次调用参数；返回 handler 的结果（handler 可抛错）。
function fakeLlm(handler) {
  const calls = [];
  return {
    calls,
    async run(args) {
      calls.push(args);
      return handler(args, calls.length);
    },
  };
}
const okText = (obj) => ({ ok: true, text: JSON.stringify(obj) });

// 模型端口入参冻结：单对象、prompt 非空字符串、input 携带任务上下文（task.id 与 actor）。
function assertPortCall(call, task, label) {
  assert.ok(call && typeof call === 'object' && !Array.isArray(call), '❌ ' + label + '：llm.run 必须以单对象调用，实际=' + preview(call));
  assert.equal(typeof call.prompt, 'string', '❌ ' + label + '：llm.run 入参必须含 prompt 字符串，实际=' + preview(call.prompt));
  assert.ok(call.prompt.trim().length > 0, '❌ ' + label + '：llm.run 的 prompt 不得为空');
  let raw;
  try {
    raw = JSON.stringify(call.input);
  } catch (_) {
    raw = undefined;
  }
  assert.ok(
    typeof raw === 'string' && raw.includes(task.id),
    '❌ ' + label + '：llm.run 的 input 必须携带任务上下文（序列化后含 task.id=' + task.id + '），实际 input=' + preview(call.input),
  );
  assert.ok(
    typeof raw === 'string' && raw.includes(ACTOR),
    '❌ ' + label + '：llm.run 的 input 必须携带 actor（序列化后含 ' + ACTOR + '），实际 input=' + preview(call.input),
  );
}

// 夹具自检：既有 reviewNotificationBrake 的闸门预期（防夹具漂移误导判定断言）。
function expectGate(scenario, label) {
  const gate = reviewNotificationBrake(scenario.task, scenario.ctx, { store: brakeStore() });
  const expected = scenario.gate;
  assert.equal(!!gate.hold, expected.hold, '夹具：' + label + ' gate.hold 应为 ' + expected.hold + '，实际=' + preview(gate));
  assert.equal(gate.code, expected.code, '夹具：' + label + ' gate.code 应为 ' + expected.code + '，实际=' + preview(gate));
  if (expected.canOverride !== undefined) {
    assert.equal(!!gate.canOverride, expected.canOverride, '夹具：' + label + ' gate.canOverride 应为 ' + expected.canOverride + '，实际=' + preview(gate));
  }
  return gate;
}

// ==================================================================================
// 0) 契约存在性
// ==================================================================================
test('D3O14-0 契约存在性：brakeModel.js（或 brakePolicy.js）提供 judgeSpeakWorth / resetSpeakJudgeStats / SPEAK_JUDGE_FAIL_CLOSED', async () => {
  const { mod, rel } = await loadSpeak();
  assert.equal(
    typeof mod.judgeSpeakWorth,
    'function',
    '❌ 待接线：' + rel + ' 缺少命名导出 judgeSpeakWorth（契约：async ({ actor, task, ctx, llm }) => {ok, decision}）。',
  );
  assert.equal(
    typeof mod.resetSpeakJudgeStats,
    'function',
    '❌ 待接线：' + rel + ' 缺少命名导出 resetSpeakJudgeStats()（成本计数清零）。',
  );
  assert.ok(
    mod.SPEAK_JUDGE_FAIL_CLOSED === 'a' || mod.SPEAK_JUDGE_FAIL_CLOSED === 'b',
    '❌ 待接线：' + rel + ' 必须显式声明 SPEAK_JUDGE_FAIL_CLOSED = "a" | "b"（fail-closed 策略必须显式且可测），' +
      '实际=' + preview(mod.SPEAK_JUDGE_FAIL_CLOSED),
  );
});

// ==================================================================================
// 1) 规则快判：明确禁言 → 规则直接判定 speak:false，零模型调用
// ==================================================================================
test('D3O14-1 规则快判·明确禁言：speak:false + basis:"rule" + 模型端口零调用', async () => {
  const { judge } = await needApi();
  clearBrakeFile();
  for (const key of ['muted', 'dismissed', 'suppressed', 'failedDue']) {
    const scenario = SCENARIOS[key];
    expectGate(scenario, '明确禁言（' + scenario.label + '）');
    // 陷阱替身：若被误调会返回 speak:true —— 既能被 speak 断言抓到，也能被调用计数抓到。
    const llm = fakeLlm(() => okText({ speak: true, confidence: 0.9 }));
    const result = await callSpeak(judge, { actor: ACTOR, task: scenario.task, ctx: scenario.ctx, llm }, '明确禁言（' + scenario.label + '）');
    const decision = assertOkResult(result, '明确禁言（' + scenario.label + '）');
    assert.equal(decision.speak, false, '❌ 明确禁言（' + scenario.label + '）：speak 应为 false，实际=' + preview(decision));
    assert.equal(decision.basis, 'rule', '❌ 明确禁言（' + scenario.label + '）：basis 应为 "rule"，实际=' + preview(decision.basis));
    assert.equal(
      llm.calls.length,
      0,
      '❌ 明确禁言（' + scenario.label + '）：明确样例不得调用模型端口（llm.run 调用次数应为 0，实际=' + llm.calls.length + '）',
    );
  }
});

// ==================================================================================
// 2) 规则快判：明确可说 → 规则直接判定 speak:true，零模型调用
// ==================================================================================
test('D3O14-2 规则快判·明确可说：speak:true + basis:"rule" + 模型端口零调用（无刹车+到期 / 已接受豁免）', async () => {
  const { judge } = await needApi();
  clearBrakeFile();

  // 2a) 无刹车约束 + 到期任务（dueAt ≤ now）→ 规则可说
  {
    const scenario = SCENARIOS.eligibleDue;
    expectGate(scenario, '明确可说（无刹车+到期）');
    const llm = fakeLlm(() => okText({ speak: false, confidence: 0.9 }));
    const result = await callSpeak(judge, { actor: ACTOR, task: scenario.task, ctx: scenario.ctx, llm }, '明确可说（无刹车+到期）');
    const decision = assertOkResult(result, '明确可说（无刹车+到期）');
    assert.equal(decision.speak, true, '❌ 明确可说（无刹车+到期）：speak 应为 true，实际=' + preview(decision));
    assert.equal(decision.basis, 'rule', '❌ 明确可说（无刹车+到期）：basis 应为 "rule"，实际=' + preview(decision.basis));
    assert.equal(llm.calls.length, 0, '❌ 明确可说（无刹车+到期）：明确样例不得调用模型端口，实际 calls=' + llm.calls.length);
  }

  // 2b) 协商豁免已接受（overridden:true 且 blocked:false）→ 用户已明确要听，规则可说
  {
    const scenario = SCENARIOS.dismissed;
    const gate = expectGate(scenario, '明确可说（豁免前置-已忽略）');
    const accept = brakeStore().acceptManualOverride({ actor: ACTOR, taskId: scenario.task.id, gate });
    assert.equal(accept.ok, true, '夹具：豁免应可接受，实际=' + preview(accept));
    const recheck = reviewNotificationBrake(scenario.task, scenario.ctx, { store: brakeStore() });
    assert.equal(recheck.hold, false, '夹具：豁免后 gate.hold 应为 false（既有契约），实际=' + preview(recheck));
    assert.equal(recheck.blocked, false, '夹具：豁免后 blocked 应为 false，实际=' + preview(recheck));
    assert.equal(recheck.overridden, true, '夹具：豁免后 overridden 应为 true，实际=' + preview(recheck));
    const llm = fakeLlm(() => okText({ speak: false, confidence: 0.9 }));
    const result = await callSpeak(judge, { actor: ACTOR, task: scenario.task, ctx: scenario.ctx, llm }, '明确可说（已接受豁免）');
    const decision = assertOkResult(result, '明确可说（已接受豁免）');
    assert.equal(decision.speak, true, '❌ 明确可说（已接受豁免）：speak 应为 true，实际=' + preview(decision));
    assert.equal(decision.basis, 'rule', '❌ 明确可说（已接受豁免）：basis 应为 "rule"，实际=' + preview(decision.basis));
    assert.equal(llm.calls.length, 0, '❌ 明确可说（已接受豁免）：明确样例不得调用模型端口，实际 calls=' + llm.calls.length);
  }
});

// ==================================================================================
// 2b) 成本边界：规则命中率可观测（内存计数 + stats 快照）
// ==================================================================================
test('D3O14-2b 成本边界：stats 内存计数可观测，混合批次 rule=3 / model=1 / ruleRate=0.75', async () => {
  const { judge, reset } = await needApi();
  assert.equal(typeof reset, 'function', '❌ 待接线：缺少 resetSpeakJudgeStats()，无法隔离/观测计数');
  let resetError = null;
  try {
    reset();
  } catch (error) {
    resetError = error;
  }
  assert.equal(resetError, null, '❌ resetSpeakJudgeStats() 不得抛异常，实际=' + firstLine(resetError));
  clearBrakeFile();

  const llm = fakeLlm(() => okText({ speak: true, confidence: 0.8 }));

  const eligible = SCENARIOS.eligibleDue;
  const first = await callSpeak(judge, { actor: ACTOR, task: eligible.task, ctx: eligible.ctx, llm }, '计数批次-无刹车+到期');
  assertOkResult(first, '计数批次-无刹车+到期');
  assertStats(first.stats, '计数批次-首条明确样例', { rule: 1, model: 0, total: 1, ruleRate: 1 });

  const muted = SCENARIOS.muted;
  const second = await callSpeak(judge, { actor: ACTOR, task: muted.task, ctx: muted.ctx, llm }, '计数批次-静音');
  const secondDecision = assertOkResult(second, '计数批次-静音');
  assert.equal(secondDecision.speak, false, '❌ 计数批次-静音：speak 应为 false，实际=' + preview(secondDecision));
  assertStats(second.stats, '计数批次-第二条明确样例', { rule: 2, model: 0, total: 2, ruleRate: 1 });

  const dismissed = SCENARIOS.dismissed;
  const gate = expectGate(dismissed, '计数批次-豁免前置');
  const accept = brakeStore().acceptManualOverride({ actor: ACTOR, taskId: dismissed.task.id, gate });
  assert.equal(accept.ok, true, '夹具：计数批次豁免应可接受，实际=' + preview(accept));
  const third = await callSpeak(judge, { actor: ACTOR, task: dismissed.task, ctx: dismissed.ctx, llm }, '计数批次-已接受豁免');
  const thirdDecision = assertOkResult(third, '计数批次-已接受豁免');
  assert.equal(thirdDecision.speak, true, '❌ 计数批次-已接受豁免：speak 应为 true，实际=' + preview(thirdDecision));
  assertStats(third.stats, '计数批次-第三条明确样例', { rule: 3, model: 0, total: 3, ruleRate: 1 });

  const fuzzy = SCENARIOS.deferredDue;
  const modeled = await callSpeak(judge, { actor: ACTOR, task: fuzzy.task, ctx: fuzzy.ctx, llm }, '计数批次-模糊样例');
  assertOkResult(modeled, '计数批次-模糊样例');
  assert.equal(llm.calls.length, 1, '❌ 混合批次只有模糊样例应进入模型轨道（期望 1 次，实际=' + llm.calls.length + '）');
  assertStats(modeled.stats, '计数批次-含模型调用', { rule: 3, model: 1, total: 4, ruleRate: 0.75 });
});

// ==================================================================================
// 3) 模型深判：模糊场景（冲突/边界）→ 调模型端口恰 1 次，speak 由模型返回决定
// ==================================================================================
test('D3O14-3 模型深判：模糊场景走模型端口恰 1 次，speak 随模型返回变化，basis:"model"', async () => {
  const { judge } = await needApi();

  // 3a) 冲突（软刹车 user_deferred × 到期任务）：模型判「该说」
  {
    const scenario = SCENARIOS.deferredDue;
    expectGate(scenario, '模糊（冲突）');
    const llmYes = fakeLlm(() => okText({ speak: true, confidence: 0.82, reason: '已到点且只是稍后标记，值得提醒' }));
    const yes = await callSpeak(judge, { actor: ACTOR, task: scenario.task, ctx: scenario.ctx, llm: llmYes }, '模糊（冲突·模型判说）');
    const yesDecision = assertOkResult(yes, '模糊（冲突·模型判说）');
    assert.equal(yesDecision.speak, true, '❌ 模糊（冲突·模型判说）：speak 应跟随模型返回 true，实际=' + preview(yesDecision));
    assert.equal(yesDecision.basis, 'model', '❌ 模糊（冲突·模型判说）：basis 应为 "model"，实际=' + preview(yesDecision.basis));
    assert.equal(llmYes.calls.length, 1, '❌ 模糊（冲突）必须调用模型端口恰好 1 次，实际=' + llmYes.calls.length);
    assertPortCall(llmYes.calls[0], scenario.task, '模糊（冲突·模型判说）');
  }

  // 3b) 同一冲突场景、模型判「不该说」——结论必须翻转（证明真的由模型返回驱动，而不是硬编码）
  {
    const scenario = SCENARIOS.deferredDue;
    const llmNo = fakeLlm(() => okText({ speak: false, confidence: 0.31, reason: '用户刚标记稍后，今天先不打扰' }));
    const no = await callSpeak(judge, { actor: ACTOR, task: scenario.task, ctx: scenario.ctx, llm: llmNo }, '模糊（冲突·模型判不说）');
    const noDecision = assertOkResult(no, '模糊（冲突·模型判不说）');
    assert.equal(noDecision.speak, false, '❌ 模糊（冲突·模型判不说）：speak 应跟随模型返回 false，实际=' + preview(noDecision));
    assert.equal(noDecision.basis, 'model', '❌ 模糊（冲突·模型判不说）：basis 应为 "model"，实际=' + preview(noDecision.basis));
    assert.equal(llmNo.calls.length, 1, '❌ 模糊（冲突·模型判不说）必须调用模型端口恰好 1 次，实际=' + llmNo.calls.length);
  }

  // 3c) 边界（无刹车 + 未到期）→ 模型
  {
    const scenario = SCENARIOS.undue;
    expectGate(scenario, '模糊（边界·未到期）');
    const llm = fakeLlm(() => okText({ speak: true, confidence: 0.6 }));
    const result = await callSpeak(judge, { actor: ACTOR, task: scenario.task, ctx: scenario.ctx, llm }, '模糊（边界·未到期）');
    const decision = assertOkResult(result, '模糊（边界·未到期）');
    assert.equal(decision.basis, 'model', '❌ 模糊（边界·未到期）：basis 应为 "model"，实际=' + preview(decision.basis));
    assert.equal(llm.calls.length, 1, '❌ 模糊（边界·未到期）必须调用模型端口恰好 1 次，实际=' + llm.calls.length);
    assertPortCall(llm.calls[0], scenario.task, '模糊（边界·未到期）');
  }

  // 3d) 边界（无刹车 + 无 dueAt）→ 模型
  {
    const scenario = SCENARIOS.noDue;
    expectGate(scenario, '模糊（边界·无到期）');
    const llm = fakeLlm(() => okText({ speak: false, confidence: 0.4 }));
    const result = await callSpeak(judge, { actor: ACTOR, task: scenario.task, ctx: scenario.ctx, llm }, '模糊（边界·无到期）');
    const decision = assertOkResult(result, '模糊（边界·无到期）');
    assert.equal(decision.basis, 'model', '❌ 模糊（边界·无到期）：basis 应为 "model"，实际=' + preview(decision.basis));
    assert.equal(llm.calls.length, 1, '❌ 模糊（边界·无到期）必须调用模型端口恰好 1 次，实际=' + llm.calls.length);
  }
});

// ==================================================================================
// 4) 模型输出不可解析 → fail-closed（显式、不得静默当说）
// ==================================================================================
test('D3O14-4 模型输出不可解析：fail-closed 显式（不得静默当说、不得抛）', async () => {
  const { judge, policy } = await needApi();
  const BAD_OUTPUTS = [
    Object.freeze(['纯文本非 JSON', { ok: true, text: '我觉得这条可以说，但先别急' }]),
    Object.freeze(['JSON 缺 speak 字段', { ok: true, text: '{"confidence":0.8}' }]),
    Object.freeze(['speak 非布尔', { ok: true, text: '{"speak":"true"}' }]),
    Object.freeze(['空 text', { ok: true, text: '' }]),
    Object.freeze(['缺 text 字段', { ok: true }]),
    Object.freeze(['JSON 数组而非对象', { ok: true, text: '[{"speak":true}]' }]),
  ];
  const scenario = SCENARIOS.deferredDue;
  for (const [label, payload] of BAD_OUTPUTS) {
    const llm = fakeLlm(() => payload);
    const result = await callSpeak(judge, { actor: ACTOR, task: scenario.task, ctx: scenario.ctx, llm }, '不可解析输出（' + label + '）');
    assertFailClosed(result, policy, '不可解析输出（' + label + '）');
    assert.equal(llm.calls.length, 1, '❌ 不可解析输出（' + label + '）：模型端口应被尝试恰好 1 次，实际=' + llm.calls.length);
    // 同一失败输入重复调用：结论一致（不因内部状态漂移）
    const again = await callSpeak(judge, { actor: ACTOR, task: scenario.task, ctx: scenario.ctx, llm: fakeLlm(() => payload) }, '不可解析输出（' + label + '·重复）');
    if (policy === 'a') {
      assert.deepEqual(again.decision, result.decision, '❌ 不可解析输出（' + label + '）：重复调用 decision 应深相等');
    } else {
      assert.equal(again.ok, false, '❌ 不可解析输出（' + label + '）：重复调用应保持显式失败');
      assert.equal(again.code, result.code, '❌ 不可解析输出（' + label + '）：重复调用 code 应一致');
    }
  }
});

// ==================================================================================
// 5) 模型不可用 / 抛错 → 同策略 fail-closed（显式）
// ==================================================================================
test('D3O14-5 模型不可用/抛错：fail-closed 显式且策略一致（未注入 llm 不得真调模型）', async () => {
  const { judge, policy } = await needApi();
  const scenario = SCENARIOS.deferredDue;

  // 5a) 端口显式返回 ok:false
  {
    const llm = fakeLlm(() => ({ ok: false, code: 'model_unavailable', message: '模型不可用' }));
    const result = await callSpeak(judge, { actor: ACTOR, task: scenario.task, ctx: scenario.ctx, llm }, '端口返回 ok:false');
    assertFailClosed(result, policy, '端口返回 ok:false');
    assert.equal(llm.calls.length, 1, '❌ 端口返回 ok:false：模型端口应被尝试恰好 1 次，实际=' + llm.calls.length);
  }

  // 5b) 端口抛错 —— 判定入口不得把异常漏出去
  {
    const llm = fakeLlm(() => {
      throw new Error('boom');
    });
    const result = await callSpeak(judge, { actor: ACTOR, task: scenario.task, ctx: scenario.ctx, llm }, '端口抛错');
    assertFailClosed(result, policy, '端口抛错');
    assert.equal(llm.calls.length, 1, '❌ 端口抛错：模型端口应被尝试恰好 1 次，实际=' + llm.calls.length);
    const again = await callSpeak(judge, { actor: ACTOR, task: scenario.task, ctx: scenario.ctx, llm: fakeLlm(() => { throw new Error('boom'); }) }, '端口抛错·重复');
    if (policy === 'a') {
      assert.deepEqual(again.decision, result.decision, '❌ 端口抛错：重复调用 decision 应深相等');
    } else {
      assert.equal(again.code, result.code, '❌ 端口抛错：重复调用 code 应一致');
    }
  }

  // 5c) 端口返回 null
  {
    const llm = fakeLlm(() => null);
    const result = await callSpeak(judge, { actor: ACTOR, task: scenario.task, ctx: scenario.ctx, llm }, '端口返回 null');
    assertFailClosed(result, policy, '端口返回 null');
  }

  // 5d) 端口没有 run 方法
  {
    const result = await callSpeak(judge, { actor: ACTOR, task: scenario.task, ctx: scenario.ctx, llm: {} }, '端口无 run 方法');
    assertFailClosed(result, policy, '端口无 run 方法');
  }

  // 5e) 未注入 llm —— 必须 fail-closed（禁止隐式默认联网调用；本测试全程零网络）
  {
    const result = await callSpeak(judge, { actor: ACTOR, task: scenario.task, ctx: scenario.ctx }, '未注入 llm 端口');
    assertFailClosed(result, policy, '未注入 llm 端口');
  }
});

// ==================================================================================
// 5b) 输入护栏：非法 actor / task → 显式 invalid_input 且零模型调用
// ==================================================================================
test('D3O14-5b 输入护栏：非法 actor / task 显式 invalid_input 且零模型调用', async () => {
  const { judge } = await needApi();
  const scenario = SCENARIOS.deferredDue;
  const cases = Object.freeze([
    Object.freeze([{ actor: '   ', task: scenario.task }, '空 actor']),
    Object.freeze([{ actor: null, task: scenario.task }, 'null actor']),
    Object.freeze([{ actor: ACTOR, task: null }, 'null task']),
    Object.freeze([{ actor: ACTOR, task: 'not-a-task' }, '非对象 task']),
    Object.freeze([{ actor: ACTOR, task: {} }, '缺 id 的 task']),
    Object.freeze([{ actor: ACTOR, task: { id: '   ' } }, '空 id 的 task']),
  ]);
  for (const [args, label] of cases) {
    const llm = fakeLlm(() => okText({ speak: true, confidence: 0.9 }));
    const result = await callSpeak(judge, { ...args, ctx: scenario.ctx, llm }, '非法输入（' + label + '）');
    assert.equal(result.ok, false, '❌ 非法输入（' + label + '）：必须显式失败 ok:false，实际=' + preview(result));
    assert.equal(result.code, 'invalid_input', '❌ 非法输入（' + label + '）：code 应为 "invalid_input"，实际=' + preview(result.code));
    assert.equal(llm.calls.length, 0, '❌ 非法输入（' + label + '）：不得调用模型端口，实际 calls=' + llm.calls.length);
  }
});

// ==================================================================================
// 6) 确定性：同输入同 decision；rule 路径零模型调用，model 路径固定替身可重复
// ==================================================================================
test('D3O14-6 确定性：rule 路径同输入同 decision 零模型调用；model 路径固定替身两次一致', async () => {
  const { judge } = await needApi();
  clearBrakeFile();

  // 6a) rule 路径（明确可说 / 明确禁言各一条）
  for (const key of ['eligibleDue', 'dismissed']) {
    const scenario = SCENARIOS[key];
    const trapSpeak = key === 'dismissed';
    const llmA = fakeLlm(() => okText({ speak: trapSpeak, confidence: 0.5 }));
    const llmB = fakeLlm(() => okText({ speak: trapSpeak, confidence: 0.5 }));
    const first = await callSpeak(judge, { actor: ACTOR, task: scenario.task, ctx: scenario.ctx, llm: llmA }, '确定性-rule（' + scenario.label + '·第一次）');
    const second = await callSpeak(judge, { actor: ACTOR, task: scenario.task, ctx: scenario.ctx, llm: llmB }, '确定性-rule（' + scenario.label + '·第二次）');
    const d1 = assertOkResult(first, '确定性-rule（' + scenario.label + '·第一次）');
    const d2 = assertOkResult(second, '确定性-rule（' + scenario.label + '·第二次）');
    assert.deepEqual(d2, d1, '❌ 确定性-rule（' + scenario.label + '）：同输入两次 decision 应深相等');
    assert.equal(llmA.calls.length + llmB.calls.length, 0, '❌ 确定性-rule（' + scenario.label + '）：rule 路径不得调用模型端口');
  }

  // 6b) model 路径：固定返回的替身重复两次 → decision 深相等
  const scenario = SCENARIOS.deferredDue;
  const fixed = () => okText({ speak: true, confidence: 0.66, reason: '固定替身理由' });
  const m1 = await callSpeak(judge, { actor: ACTOR, task: scenario.task, ctx: scenario.ctx, llm: fakeLlm(fixed) }, '确定性-model·第一次');
  const m2 = await callSpeak(judge, { actor: ACTOR, task: scenario.task, ctx: scenario.ctx, llm: fakeLlm(fixed) }, '确定性-model·第二次');
  const md1 = assertOkResult(m1, '确定性-model·第一次');
  const md2 = assertOkResult(m2, '确定性-model·第二次');
  assert.deepEqual(md2, md1, '❌ 确定性-model：固定替身两次 decision 应深相等');
});

// ==================================================================================
// 7) 回归护栏（现在应绿）：现有 reviewNotificationBrake 契约不变
//    hold/code/negotiable/canOverride/豁免流程 + BRAKE_RULES 保持原语义。
// ==================================================================================
test('D3O14-7 回归护栏（现在应绿）：reviewNotificationBrake hold/code/negotiable/canOverride/豁免与 BRAKE_RULES 不变', () => {
  clearBrakeFile();

  // 7.1 软刹车（已忽略）：hold:true + 可协商 + 豁免可接受
  const dismissed = SCENARIOS.dismissed;
  const soft = reviewNotificationBrake(dismissed.task, dismissed.ctx, { store: brakeStore() });
  assert.equal(soft.hold, true, 'reviewNotificationBrake：已忽略应 hold:true');
  assert.equal(soft.code, 'user_dismiss', 'reviewNotificationBrake：已忽略 code 应为 user_dismiss，实际=' + preview(soft.code));
  assert.equal(soft.negotiable, true, 'reviewNotificationBrake：已忽略应可协商');
  assert.equal(soft.canOverride, true, 'reviewNotificationBrake：已忽略 canOverride 应为 true');
  assert.equal(soft.overrideScope, 'task_current_constraints', 'reviewNotificationBrake：overrideScope 契约不变');
  assert.match(soft.negotiationNote, /当前.*软约束/, 'reviewNotificationBrake：negotiationNote 契约不变，实际=' + preview(soft.negotiationNote));
  assert.ok(typeof soft.contextKey === 'string' && soft.contextKey.length > 0, 'reviewNotificationBrake：contextKey 契约不变');
  const accept = brakeStore().acceptManualOverride({ actor: ACTOR, taskId: dismissed.task.id, gate: soft, expiresAt: new Date(NOW + DAY).toISOString() });
  assert.equal(accept.ok, true, '豁免应可接受');
  const freed = reviewNotificationBrake(dismissed.task, dismissed.ctx, { store: brakeStore() });
  assert.equal(freed.hold, false, '豁免后 hold 应为 false（历史契约），实际=' + preview(freed));
  assert.equal(freed.blocked, false, '豁免后 blocked 应为 false');
  assert.equal(freed.overridden, true, '豁免后 overridden 应为 true');

  // 7.2 硬刹车（执行失败）：hold:true + 不可协商（canOverride:false）
  const failed = SCENARIOS.failedDue;
  const hard = reviewNotificationBrake(failed.task, failed.ctx, { store: brakeStore() });
  assert.equal(hard.hold, true, 'reviewNotificationBrake：执行失败应 hold:true');
  assert.equal(hard.code, 'exec_failed', 'reviewNotificationBrake：执行失败 code 应为 exec_failed，实际=' + preview(hard.code));
  assert.equal(hard.canOverride, false, 'reviewNotificationBrake：执行失败 canOverride 应为 false');

  // 7.3 无刹车：hold:false + code:eligible
  const eligible = SCENARIOS.eligibleDue;
  const free = reviewNotificationBrake(eligible.task, eligible.ctx, { store: brakeStore() });
  assert.equal(free.hold, false, 'reviewNotificationBrake：无刹车应 hold:false');
  assert.equal(free.code, 'eligible', 'reviewNotificationBrake：无刹车 code 应为 eligible，实际=' + preview(free.code));

  // 7.4 negotiableGate：软码可协商、硬码不可协商
  assert.equal(negotiableGate({ hold: true, code: 'user_dismiss' }), true, 'negotiableGate：user_dismiss 应可协商');
  assert.equal(negotiableGate({ hold: true, code: 'exec_failed' }), false, 'negotiableGate：exec_failed 应不可协商');
  assert.equal(negotiableGate({ hold: false, code: 'eligible' }), false, 'negotiableGate：非 hold 闸门应不可协商');

  // 7.5 BRAKE_RULES 九规则表不变（新模块不得篡改刹车码表）
  const codes = BRAKE_RULES.map((rule) => rule.code).sort();
  assert.deepEqual(
    codes,
    ['candidate_ineligible', 'exec_failed', 'not_now', 'suppressed', 'unclassified', 'user_deferred', 'user_dismiss', 'user_muted', 'user_not_interested'].sort(),
    'BRAKE_RULES 九规则码表契约不变，实际=' + preview(codes),
  );
});

// ==================================================================================
// 8) 接线护栏：新模块归层 L2；扩展现有 brakePolicy.js 则保持既有归层
// ==================================================================================
test('D3O14-8 接线护栏：新模块归层 L2，扩展现有模块保持既有归层（不新增 archtest unclassified）', async () => {
  const { rel } = await loadSpeak();
  const fiveLayersUrl = pathToFileURL(path.join(HERE, 'archtest', 'fiveLayers.mjs')).href;
  let classify;
  try {
    ({ classify } = await import(fiveLayersUrl));
  } catch (error) {
    assert.fail('夹具：无法导入 archtest/fiveLayers.mjs（本文件不改产品代码）：' + firstLine(error));
  }
  const layer = classify(rel, true);
  assert.notEqual(
    layer,
    'unclassified',
    '❌ 接线护栏：提供 judgeSpeakWorth 的模块 ' + rel + ' 未归层。请在 server/tomorrow/archtest/fiveLayers.mjs 的 additions ' +
      '（或 fiveLayersHistorical.mjs / completeMap）登记（新模块 brakeModel.js 归 L2 纯判定层；' +
      '扩展 brakePolicy.js 则保持其既有归层），否则 archtest/fiveLayers.test.mjs ' +
      '「新增运行时的模块需要归层」会红，破坏全量绿基线。',
  );
  if (rel === 'server/tomorrow/brakeModel.js') {
    assert.equal(
      layer,
      2,
      '❌ 接线护栏：' + rel + ' 应归 L2 判定层（与 server/tomorrow/judge/** 同层，纯判定不落库），实际=' + preview(layer),
    );
  } else {
    assert.equal(
      layer,
      4,
      '❌ 接线护栏：扩展 brakePolicy.js 时应保持其既有归层 L4，实际=' + preview(layer),
    );
  }
});
