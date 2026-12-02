// ds-d1-c2-model.test.mjs —— D1 C2 记忆判定双轨模型化 DSH 冻结反例（TDD 红）
// 基线：8ca82ce（全量 1904 绿；35 组反例 313 条全绿）。本文件只写断言，不改产品代码、不改 package.json。
// 用途：C2 记忆判定现状是「规则为主」——server/tomorrow/memory/{tier,retrieve,inject}.js 的确定性规则
//       + server/tomorrow/memoryExtract.js 的模板句抽取（记住 / 提醒我 / 以后 / 别再提）。
//       本文件把判定升级冻结为【双轨】：
//         第一轨 规则快筛（免费、确定性）：明确该记 / 明确不该记 → 直接判定，不调模型；
//         第二轨 模型深判（语义）：规则拿不准（模糊文本）→ 调 L1 模型端口深判「是否值得记」。
//       现状（基线 8ca82ce）：judgeMemoryWorth / judgeModel.js 全仓 grep 0 命中 → 尚未实现。
//       本文件除第 7 组「回归护栏（现在应绿）」外应全红；Codex 按本文件头契约接线后同一命令应变绿。
// 运行（仓库根）：node --test server/tomorrow/ds-d1-c2-model.test.mjs
//
// ============================== 冻结契约（Codex 按此接线） ==============================
// 【目标行为】把 C2 记忆判定从「纯规则」升级为双轨；规则明确命中时绝不花模型调用，
//   只有模糊文本才走模型深判；模型不可用/失败/输出不可解析时 fail-closed（不静默当「记」）。
//
// 1) 新模块（只新增，不改既有 memory 模块）：
//    首选 server/tomorrow/memory/judgeModel.js；接受别名 server/tomorrow/memory/memoryJudge.js
//    （测试按「首选 → 别名」顺序探测，探测到哪个就以哪个为准，不要求两个同时存在）。
//    必须命名导出：
//      · async judgeMemoryWorth({ actor, text, now, llm })
//          -> { ok:true, decision, stats }  |  { ok:false, code, message? }
//      · resetMemoryJudgeStats()            // 清零模块内存计数；返回值不作冻结断言
//      · const MEMORY_JUDGE_FAIL_CLOSED = 'a' | 'b'   // fail-closed 策略显式声明（见 4）
//    纯判定：不读写记忆/存储/文件、不外呼网络；模型能力一律经注入的 llm 端口取得。
//    不抛异常：任何输入 / 模型异常都翻译成显式返回值（测试对每个入口都断言「不得抛」）。
//    actor / text 必须为非空字符串（trim 后）；非法 → { ok:false, code:'invalid_input' } 且零模型调用。
//    now 可选（毫秒数或可 Date.parse 的字符串，缺省 Date.now()），只影响规则，不参与模型端口入参断言。
//
// 2) decision（成功时）= { worth:boolean, basis:'rule'|'model', confidence:number∈[0,1], reason?:string }
//    · basis='rule'：规则快筛直接判定（模型端口零调用 —— llm 替身调用计数必须为 0）；
//    · basis='model'：走过模型轨道（成功由模型返回决定；失败按 4) 兜底）。
//    · confidence 必须 number 且 ∈ [0,1]；reason 可选字符串（实现自定义或透传模型理由，不作内容冻结）。
//
// 3) llm 端口（可注入，测试用替身，不真实调用模型）：
//    llm = { run: async ({ prompt, input }) => ({ ok:true, text:string }) | ({ ok:false, code:string }) }
//    · 仅在「模糊文本」时调用，且恰好 1 次；调用参数为**单对象**：prompt 为非空字符串，
//      input 必须携带用户原文（input.text === text，或 input 为包含原文的字符串/对象）。
//    · 模型 text 必须是 JSON **对象**：至少 { worth:boolean }；可选 confidence:number∈[0,1]、reason:string。
//      允许前后空白；解析失败（非 JSON / JSON 数组 / 缺 worth / worth 非布尔 / text 非字符串 / 返回非对象）
//      → 一律按 4) fail-closed，不得当成 worth:true。
//    · 未注入 llm / llm.run 非函数 / run 返回 ok:false / run 返回 null / run 抛错 → 模型不可用 → 按 4)。
//
// 4) fail-closed（模型不可用 / 失败 / 输出不可解析；策略二选一，必须用 MEMORY_JUDGE_FAIL_CLOSED 显式声明，
//    且对上述全部失败模式保持同一策略）：
//      a) 降级为规则保守判定：
//         { ok:true, decision:{ worth:false, basis:'rule', confidence:number∈[0,1], reason:'model_unavailable' }, stats }
//      b) 显式失败：{ ok:false, code:'memory.judge_model_unavailable' }（不得附带 worth:true 的 decision 成功载荷）
//    无论 a/b：不得静默当「记」（worth 绝不为 true）、不得抛异常；同一失败输入重复调用结论一致。
//
// 5) 成本边界 / 可观测（规则命中率）：
//    · 模块内存计数（进程级累计；resetMemoryJudgeStats() 清零）：
//        rule  = 规则快筛直接判定的调用数（basis='rule' 且未进入模型轨道）
//        model = 进入模型轨道的调用数
//        total = rule + model；ruleRate = rule / total（total=0 时为 0），∈ [0,1]
//    · 每次 ok:true 结果必须带 stats:{ rule:int, model:int, total:int, ruleRate:number } —— 当前累计快照。
//    · 「明确样例全部不调模型」= 第 6 组冻结样例的 llm.calls.length === 0。
//
// 6) 冻结判定样例（实现规则必须覆盖；漏判 / 误判即红）：
//    · 明确值得记 → worth:true, basis:'rule'：
//        '我叫张三，是一名产品经理'（身份自述）、'我对花生过敏'（健康/自我事实）、'记住：我周五要交周报'（显式记忆指令）
//    · 明确不值得记 → worth:false, basis:'rule'：
//        '今天天气不错'（闲聊）、'现在几点了？'（工具型提问）、'哈哈好的'（寒暄应答）
//    · 模糊 → basis:'model'（必须调用模型端口）：
//        '我最近在考虑要不要换工作'
//    （规则未命中时默认走模型轨；新增样例若属明确类，实现需自行扩展规则以保持「明确类零模型调用」。）
//
// 7) 确定性：同输入（同 actor/text/now）重复调用 decision 深相等（stats 累计变化不计入决策比较）；
//    模型路径以固定返回的替身重复调用亦须 decision 深相等。
//
// 8) 接线护栏：新模块须在 server/tomorrow/archtest/fiveLayers.mjs 的 additions/completeMap
//    （或 fiveLayersHistorical.mjs）登记为 L2（判定层，与 server/tomorrow/judge/** 同层）。
//    否则 archtest/fiveLayers.test.mjs 的「新增运行时的模块需要归层」会红，全量基线被破坏。
//
// 9) 零副作用：本文件只读既有模块 + 注入替身；不写产品代码、不启服务、不联网、不写仓库 data/；
//    os.tmpdir() 临时目录只作隔离用。
// 10) 挂载（接线后）：把本文件加入 package.json 的 test:p5（本文件不改 package.json）。
//
// ============================== 冻结反例清单（11 条 = 10 红 + 1 绿，基线 8ca82ce） ==============================
//   0) 契约存在性（红）：模块与三导出存在；MEMORY_JUDGE_FAIL_CLOSED 显式为 'a' | 'b'
//   1) 规则快筛·明确值得记（红）：3 个冻结样例 → worth:true / basis:'rule'，llm 替身零调用
//   2) 规则快筛·明确不值得记（红）：3 个冻结样例 → worth:false / basis:'rule'，llm 替身零调用
//   2b) 成本边界（红）：stats 内存计数与 ruleRate 可观测；混合批次 rule=3 / model=1 / total=4 / ruleRate=0.75
//   3) 模型深判（红）：模糊文本 → llm 恰 1 次且参数带 prompt + 原文；worth 随替身返回 true/false 变化，basis:'model'
//   4) 模型输出不可解析（红）：6 类坏输出 → fail-closed 显式、不静默当记、不抛
//   5) 模型不可用/抛错（红）：5 类不可用 → 同策略 fail-closed 显式（未注入 llm 不得真调模型）
//   5b) 输入护栏（红）：非法 actor / text → 显式 invalid_input 且零模型调用
//   6) 确定性（红）：rule 路径同输入两次 decision 深相等且零模型调用；model 路径固定替身两次一致
//   7) 回归护栏（现在应绿）：memoryExtractionPrompt / 规则抽取模板 / tier 三档 / inject 注入装配不变
//   8) 接线护栏（红）：新模块归层 L2，不新增 archtest unclassified（全量基线护栏）
// 运行（仓库根）：node --test server/tomorrow/ds-d1-c2-model.test.mjs
// =========================================================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// ---------------- 既有 memory 主链（第 7 组回归护栏的对照基线；本文件只要它「现在就是绿的」） ----------------
import { memoryExtractionPrompt } from '../../lib/prompts.js';
import { extractTemplateFacts } from './memoryExtract.js';
import { tierOf, residentOf } from './memory/tier.js';
import { assembleSystemDynamic, buildIndexSection } from './memory/inject.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');

// ---------------- 隔离环境（判定是纯函数；此处只为「万一实现误触存储」时不写主仓 data/） ----------------
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-d1-c2-'));
process.env.STORE_BACKEND = 'json';
process.env.STORE_DATA_DIR = path.join(tmp, 'store');
process.env.LEGACY_STORE_DIR = path.join(tmp, 'legacy');
process.env.TOMORROW_MEMORY_PATH = path.join(tmp, 'memory.json');
process.env.TOMORROW_STATE_PATH = path.join(tmp, 'tomorrow-state.json');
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

// ---------------- 冻结坐标（契约的一部分） ----------------
const CANDIDATE_FILES = Object.freeze([
  'server/tomorrow/memory/judgeModel.js',
  'server/tomorrow/memory/memoryJudge.js',
]);
const ACTOR = 'ds-d1-c2-judge';
const NOW = '2026-12-02T12:00:00.000Z';

// 第 6 组冻结判定样例：规则必须全部扛住（明确类零模型调用），模糊类必须走模型。
const CLEAR_WORTH = Object.freeze([
  Object.freeze(['我叫张三，是一名产品经理', '身份自述']),
  Object.freeze(['我对花生过敏', '健康/自我事实']),
  Object.freeze(['记住：我周五要交周报', '显式记忆指令']),
]);
const CLEAR_NOT_WORTH = Object.freeze([
  Object.freeze(['今天天气不错', '闲聊']),
  Object.freeze(['现在几点了？', '工具型提问']),
  Object.freeze(['哈哈好的', '寒暄应答']),
]);
const AMBIGUOUS = '我最近在考虑要不要换工作';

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
let judgeCache = null;
async function loadJudge() {
  if (judgeCache) return judgeCache;
  const rel = CANDIDATE_FILES.find((candidate) => fs.existsSync(path.join(ROOT, candidate)));
  assert.ok(
    rel,
    '❌ 待接线（功能缺失）：缺少 C2 记忆判定模块。需新建 ' + CANDIDATE_FILES[0] +
      '（或别名 ' + CANDIDATE_FILES[1] + '），并按文件头契约命名导出 ' +
      'judgeMemoryWorth({actor,text,now,llm}) / resetMemoryJudgeStats() / MEMORY_JUDGE_FAIL_CLOSED。',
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
  judgeCache = { mod, rel };
  return judgeCache;
}

// 契约四件套：judgeMemoryWorth / resetMemoryJudgeStats / MEMORY_JUDGE_FAIL_CLOSED。
async function needApi() {
  const { mod, rel } = await loadJudge();
  assert.equal(
    typeof mod.judgeMemoryWorth,
    'function',
    '❌ 待接线：' + rel + ' 必须命名导出 async judgeMemoryWorth({ actor, text, now, llm })；实际导出键=' +
      JSON.stringify(Object.keys(mod || {})),
  );
  assert.equal(
    typeof mod.resetMemoryJudgeStats,
    'function',
    '❌ 待接线：' + rel + ' 必须命名导出 resetMemoryJudgeStats()（清零模块内存计数，供成本观测/测试隔离）。',
  );
  assert.ok(
    mod.MEMORY_JUDGE_FAIL_CLOSED === 'a' || mod.MEMORY_JUDGE_FAIL_CLOSED === 'b',
    '❌ 待接线：必须显式声明 fail-closed 策略 MEMORY_JUDGE_FAIL_CLOSED = "a" | "b"（当前=' +
      preview(mod.MEMORY_JUDGE_FAIL_CLOSED) + '）。a=降级保守不记；b=显式失败 code="memory.judge_model_unavailable"。',
  );
  return {
    judge: mod.judgeMemoryWorth,
    reset: mod.resetMemoryJudgeStats,
    policy: mod.MEMORY_JUDGE_FAIL_CLOSED,
    mod,
    rel,
  };
}

// 调判定入口：抛异常 → 直接翻译成契约不符的人话断言（不得让测试因异常而「红得不明不白」）。
async function callJudge(judge, args, label) {
  let result;
  try {
    result = await judge(args);
  } catch (error) {
    assert.fail('❌ ' + label + '：judgeMemoryWorth 不得抛异常（契约要求显式返回 {ok,...}）。异常=' + firstLine(error));
  }
  assert.ok(
    result && typeof result === 'object' && !Array.isArray(result),
    '❌ ' + label + '：judgeMemoryWorth 必须返回对象，实际=' + preview(result),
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
  assert.equal(typeof decision.worth, 'boolean', '❌ ' + label + '：decision.worth 必须是 boolean，实际=' + preview(decision.worth));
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

// 失败兜底一致性：严格按实现声明的 a / b 断言，绝不接受「静默当记」。
function assertFailClosed(result, policy, label) {
  if (policy === 'a') {
    assert.equal(result.ok, true, '❌ ' + label + '：策略 a 应降级为保守规则判定（ok:true），实际=' + preview(result));
    const decision = assertDecision(result.decision, label);
    assert.equal(decision.worth, false, '❌ ' + label + '：fail-closed 不得静默当「记」，worth 必须 false，实际=' + preview(decision));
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
      'memory.judge_model_unavailable',
      '❌ ' + label + '：策略 b 的 code 必须为 "memory.judge_model_unavailable"，实际=' + preview(result.code),
    );
    assert.ok(
      !(result.decision && result.decision.worth === true),
      '❌ ' + label + '：fail-closed 不得返回 worth:true 的成功载荷，实际=' + preview(result.decision),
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

// 模型端口入参冻结：单对象、prompt 非空字符串、input 携带用户原文。
function assertPortCall(call, text, label) {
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
    typeof raw === 'string' && raw.includes(text),
    '❌ ' + label + '：llm.run 的 input 必须携带用户原文（input.text === text 或 input 串含原文），实际 input=' + preview(call.input),
  );
}

// ==================================================================================
// 0) 契约存在性
// ==================================================================================
test('D1C2-0 契约存在性：memory/judgeModel.js 提供 judgeMemoryWorth / resetMemoryJudgeStats / MEMORY_JUDGE_FAIL_CLOSED', async () => {
  const { mod, rel } = await loadJudge();
  assert.equal(
    typeof mod.judgeMemoryWorth,
    'function',
    '❌ 待接线：' + rel + ' 缺少命名导出 judgeMemoryWorth（契约：async ({ actor, text, now, llm }) => {ok, decision}）。',
  );
  assert.equal(
    typeof mod.resetMemoryJudgeStats,
    'function',
    '❌ 待接线：' + rel + ' 缺少命名导出 resetMemoryJudgeStats()（成本计数清零）。',
  );
  assert.ok(
    mod.MEMORY_JUDGE_FAIL_CLOSED === 'a' || mod.MEMORY_JUDGE_FAIL_CLOSED === 'b',
    '❌ 待接线：' + rel + ' 必须显式声明 MEMORY_JUDGE_FAIL_CLOSED = "a" | "b"（fail-closed 策略必须显式且可测），' +
      '实际=' + preview(mod.MEMORY_JUDGE_FAIL_CLOSED),
  );
});

// ==================================================================================
// 1) 规则快筛：明确值得记 → 规则直接判定，零模型调用
// ==================================================================================
test('D1C2-1 规则快筛·明确值得记：worth:true + basis:"rule" + 模型端口零调用', async () => {
  const { judge } = await needApi();
  for (const [text, label] of CLEAR_WORTH) {
    // 陷阱替身：若被误调会返回 worth:false —— 既能被 worth 断言抓到，也能被调用计数抓到。
    const llm = fakeLlm(() => okText({ worth: false, confidence: 0.9 }));
    const result = await callJudge(judge, { actor: ACTOR + '-worth', text, now: NOW, llm }, '明确值得记（' + label + '）');
    const decision = assertOkResult(result, '明确值得记（' + label + '）');
    assert.equal(decision.worth, true, '❌ 明确值得记（' + label + '）：worth 应为 true，实际=' + preview(decision));
    assert.equal(decision.basis, 'rule', '❌ 明确值得记（' + label + '）：basis 应为 "rule"，实际=' + preview(decision.basis));
    assert.equal(
      llm.calls.length,
      0,
      '❌ 明确值得记（' + label + '）：明确样例不得调用模型端口（llm.run 调用次数应为 0，实际=' + llm.calls.length + '）',
    );
  }
});

// ==================================================================================
// 2) 规则快筛：明确不值得记 → 规则直接判定，零模型调用
// ==================================================================================
test('D1C2-2 规则快筛·明确不值得记：worth:false + basis:"rule" + 模型端口零调用', async () => {
  const { judge } = await needApi();
  for (const [text, label] of CLEAR_NOT_WORTH) {
    // 陷阱替身：若被误调会返回 worth:true —— 不得因模型而把闲聊当记忆。
    const llm = fakeLlm(() => okText({ worth: true, confidence: 0.9 }));
    const result = await callJudge(judge, { actor: ACTOR + '-not-worth', text, now: NOW, llm }, '明确不值得记（' + label + '）');
    const decision = assertOkResult(result, '明确不值得记（' + label + '）');
    assert.equal(decision.worth, false, '❌ 明确不值得记（' + label + '）：worth 应为 false，实际=' + preview(decision));
    assert.equal(decision.basis, 'rule', '❌ 明确不值得记（' + label + '）：basis 应为 "rule"，实际=' + preview(decision.basis));
    assert.equal(
      llm.calls.length,
      0,
      '❌ 明确不值得记（' + label + '）：明确样例不得调用模型端口（llm.run 调用次数应为 0，实际=' + llm.calls.length + '）',
    );
  }
});

// ==================================================================================
// 2b) 成本边界：规则命中率可观测（内存计数 + stats 快照）
// ==================================================================================
test('D1C2-2b 成本边界：stats 内存计数可观测，混合批次 rule=3 / model=1 / ruleRate=0.75', async () => {
  const { judge, reset } = await needApi();
  assert.equal(typeof reset, 'function', '❌ 待接线：缺少 resetMemoryJudgeStats()，无法隔离/观测计数');
  let resetError = null;
  try {
    reset();
  } catch (error) {
    resetError = error;
  }
  assert.equal(resetError, null, '❌ resetMemoryJudgeStats() 不得抛异常，实际=' + firstLine(resetError));

  const llm = fakeLlm(() => okText({ worth: true, confidence: 0.8 }));
  const clear1 = await callJudge(judge, { actor: ACTOR, text: CLEAR_WORTH[0][0], now: NOW, llm }, '计数批次-明确1');
  assertOkResult(clear1, '计数批次-明确1');
  assertStats(clear1.stats, '计数批次-首条明确样例', { rule: 1, model: 0, total: 1, ruleRate: 1 });

  const clear2 = await callJudge(judge, { actor: ACTOR, text: CLEAR_WORTH[1][0], now: NOW, llm }, '计数批次-明确2');
  assertOkResult(clear2, '计数批次-明确2');
  assertStats(clear2.stats, '计数批次-第二条明确样例', { rule: 2, model: 0, total: 2, ruleRate: 1 });

  const notWorth = await callJudge(judge, { actor: ACTOR, text: CLEAR_NOT_WORTH[0][0], now: NOW, llm }, '计数批次-明确不值得记');
  assertOkResult(notWorth, '计数批次-明确不值得记');
  assertStats(notWorth.stats, '计数批次-第三条明确样例', { rule: 3, model: 0, total: 3, ruleRate: 1 });

  const modeled = await callJudge(judge, { actor: ACTOR, text: AMBIGUOUS, now: NOW, llm }, '计数批次-模糊样例');
  assertOkResult(modeled, '计数批次-模糊样例');
  assert.equal(llm.calls.length, 1, '❌ 混合批次只有模糊样例应进入模型轨道（期望 1 次，实际=' + llm.calls.length + '）');
  assertStats(modeled.stats, '计数批次-含模型调用', { rule: 3, model: 1, total: 4, ruleRate: 0.75 });
});

// ==================================================================================
// 3) 模型深判：模糊文本 → 调模型端口恰 1 次，worth 由模型返回决定
// ==================================================================================
test('D1C2-3 模型深判：模糊文本走模型端口恰 1 次，worth 随模型返回变化，basis:"model"', async () => {
  const { judge } = await needApi();

  // 3a) 模型判「值得记」
  const llmYes = fakeLlm(() => okText({ worth: true, confidence: 0.82, reason: '涉及职业走向，可能长期有效' }));
  const yes = await callJudge(judge, { actor: ACTOR, text: AMBIGUOUS, now: NOW, llm: llmYes }, '模糊文本（模型判值得记）');
  const yesDecision = assertOkResult(yes, '模糊文本（模型判值得记）');
  assert.equal(yesDecision.worth, true, '❌ 模糊文本（模型判值得记）：worth 应跟随模型返回 true，实际=' + preview(yesDecision));
  assert.equal(yesDecision.basis, 'model', '❌ 模糊文本（模型判值得记）：basis 应为 "model"，实际=' + preview(yesDecision.basis));
  assert.equal(llmYes.calls.length, 1, '❌ 模糊文本必须调用模型端口恰好 1 次，实际=' + llmYes.calls.length);
  assertPortCall(llmYes.calls[0], AMBIGUOUS, '模糊文本（模型判值得记）');

  // 3b) 同一文本、模型判「不值得记」——结论必须翻转（证明真的由模型返回驱动，而不是硬编码）
  const llmNo = fakeLlm(() => okText({ worth: false, confidence: 0.31, reason: '尚未落定，无需长期记住' }));
  const no = await callJudge(judge, { actor: ACTOR, text: AMBIGUOUS, now: NOW, llm: llmNo }, '模糊文本（模型判不值得记）');
  const noDecision = assertOkResult(no, '模糊文本（模型判不值得记）');
  assert.equal(noDecision.worth, false, '❌ 模糊文本（模型判不值得记）：worth 应跟随模型返回 false，实际=' + preview(noDecision));
  assert.equal(noDecision.basis, 'model', '❌ 模糊文本（模型判不值得记）：basis 应为 "model"，实际=' + preview(noDecision.basis));
  assert.equal(llmNo.calls.length, 1, '❌ 模糊文本必须调用模型端口恰好 1 次，实际=' + llmNo.calls.length);
  assertPortCall(llmNo.calls[0], AMBIGUOUS, '模糊文本（模型判不值得记）');
});

// ==================================================================================
// 4) 模型输出不可解析 → fail-closed（显式、不得静默当记）
// ==================================================================================
test('D1C2-4 模型输出不可解析：fail-closed 显式（不得静默当记、不得抛）', async () => {
  const { judge, policy } = await needApi();
  const BAD_OUTPUTS = [
    Object.freeze(['纯文本非 JSON', { ok: true, text: '我觉得这条可以记，大概值得' }]),
    Object.freeze(['JSON 缺 worth 字段', { ok: true, text: '{"confidence":0.8}' }]),
    Object.freeze(['worth 非布尔', { ok: true, text: '{"worth":"true"}' }]),
    Object.freeze(['空 text', { ok: true, text: '' }]),
    Object.freeze(['缺 text 字段', { ok: true }]),
    Object.freeze(['JSON 数组而非对象', { ok: true, text: '[{"worth":true}]' }]),
  ];
  for (const [label, payload] of BAD_OUTPUTS) {
    const llm = fakeLlm(() => payload);
    const result = await callJudge(judge, { actor: ACTOR, text: AMBIGUOUS, now: NOW, llm }, '不可解析输出（' + label + '）');
    assertFailClosed(result, policy, '不可解析输出（' + label + '）');
    assert.equal(llm.calls.length, 1, '❌ 不可解析输出（' + label + '）：模型端口应被尝试恰好 1 次，实际=' + llm.calls.length);
    // 同一失败输入重复调用：结论一致（不因内部状态漂移）
    const again = await callJudge(judge, { actor: ACTOR, text: AMBIGUOUS, now: NOW, llm: fakeLlm(() => payload) }, '不可解析输出（' + label + '·重复）');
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
test('D1C2-5 模型不可用/抛错：fail-closed 显式且策略一致（未注入 llm 不得真调模型）', async () => {
  const { judge, policy } = await needApi();

  // 5a) 端口显式返回 ok:false
  {
    const llm = fakeLlm(() => ({ ok: false, code: 'model_unavailable', message: '模型不可用' }));
    const result = await callJudge(judge, { actor: ACTOR, text: AMBIGUOUS, now: NOW, llm }, '端口返回 ok:false');
    assertFailClosed(result, policy, '端口返回 ok:false');
    assert.equal(llm.calls.length, 1, '❌ 端口返回 ok:false：模型端口应被尝试恰好 1 次，实际=' + llm.calls.length);
  }

  // 5b) 端口抛错 —— 判定入口不得把异常漏出去
  {
    const llm = fakeLlm(() => {
      throw new Error('boom');
    });
    const result = await callJudge(judge, { actor: ACTOR, text: AMBIGUOUS, now: NOW, llm }, '端口抛错');
    assertFailClosed(result, policy, '端口抛错');
    assert.equal(llm.calls.length, 1, '❌ 端口抛错：模型端口应被尝试恰好 1 次，实际=' + llm.calls.length);
    const again = await callJudge(judge, { actor: ACTOR, text: AMBIGUOUS, now: NOW, llm: fakeLlm(() => { throw new Error('boom'); }) }, '端口抛错·重复');
    if (policy === 'a') {
      assert.deepEqual(again.decision, result.decision, '❌ 端口抛错：重复调用 decision 应深相等');
    } else {
      assert.equal(again.code, result.code, '❌ 端口抛错：重复调用 code 应一致');
    }
  }

  // 5c) 端口返回 null
  {
    const llm = fakeLlm(() => null);
    const result = await callJudge(judge, { actor: ACTOR, text: AMBIGUOUS, now: NOW, llm }, '端口返回 null');
    assertFailClosed(result, policy, '端口返回 null');
  }

  // 5d) 端口没有 run 方法
  {
    const result = await callJudge(judge, { actor: ACTOR, text: AMBIGUOUS, now: NOW, llm: {} }, '端口无 run 方法');
    assertFailClosed(result, policy, '端口无 run 方法');
  }

  // 5e) 未注入 llm —— 必须 fail-closed（禁止隐式默认联网调用；本测试全程零网络）
  {
    const result = await callJudge(judge, { actor: ACTOR, text: AMBIGUOUS, now: NOW }, '未注入 llm 端口');
    assertFailClosed(result, policy, '未注入 llm 端口');
  }
});

// ==================================================================================
// 5b) 输入护栏：非法 actor / text → 显式 invalid_input 且零模型调用
// ==================================================================================
test('D1C2-5b 输入护栏：非法 actor / text 显式 invalid_input 且零模型调用', async () => {
  const { judge } = await needApi();
  const cases = Object.freeze([
    Object.freeze([{ actor: '   ', text: AMBIGUOUS }, '空 actor']),
    Object.freeze([{ actor: null, text: AMBIGUOUS }, 'null actor']),
    Object.freeze([{ actor: ACTOR, text: '' }, '空 text']),
    Object.freeze([{ actor: ACTOR, text: '   ' }, '纯空白 text']),
    Object.freeze([{ actor: ACTOR, text: null }, 'null text']),
  ]);
  for (const [args, label] of cases) {
    const llm = fakeLlm(() => okText({ worth: true, confidence: 0.9 }));
    const result = await callJudge(judge, { ...args, now: NOW, llm }, '非法输入（' + label + '）');
    assert.equal(result.ok, false, '❌ 非法输入（' + label + '）：必须显式失败 ok:false，实际=' + preview(result));
    assert.equal(result.code, 'invalid_input', '❌ 非法输入（' + label + '）：code 应为 "invalid_input"，实际=' + preview(result.code));
    assert.equal(llm.calls.length, 0, '❌ 非法输入（' + label + '）：不得调用模型端口，实际 calls=' + llm.calls.length);
  }
});

// ==================================================================================
// 6) 确定性：同输入同 decision；rule 路径零模型调用，model 路径固定替身可重复
// ==================================================================================
test('D1C2-6 确定性：rule 路径同输入同 decision 零模型调用；model 路径固定替身两次一致', async () => {
  const { judge } = await needApi();

  // 6a) rule 路径（值得记 / 不值得记各一条）
  for (const [text, label] of [CLEAR_WORTH[0], CLEAR_NOT_WORTH[0]]) {
    const llmA = fakeLlm(() => okText({ worth: !CLEAR_WORTH.some(([sample]) => sample === text), confidence: 0.5 }));
    const llmB = fakeLlm(() => okText({ worth: !CLEAR_WORTH.some(([sample]) => sample === text), confidence: 0.5 }));
    const first = await callJudge(judge, { actor: ACTOR, text, now: NOW, llm: llmA }, '确定性-rule（' + label + '·第一次）');
    const second = await callJudge(judge, { actor: ACTOR, text, now: NOW, llm: llmB }, '确定性-rule（' + label + '·第二次）');
    const d1 = assertOkResult(first, '确定性-rule（' + label + '·第一次）');
    const d2 = assertOkResult(second, '确定性-rule（' + label + '·第二次）');
    assert.deepEqual(d2, d1, '❌ 确定性-rule（' + label + '）：同输入两次 decision 应深相等');
    assert.equal(llmA.calls.length + llmB.calls.length, 0, '❌ 确定性-rule（' + label + '）：rule 路径不得调用模型端口');
  }

  // 6b) model 路径：固定返回的替身重复两次 → decision 深相等
  const fixed = () => okText({ worth: true, confidence: 0.66, reason: '固定替身理由' });
  const m1 = await callJudge(judge, { actor: ACTOR, text: AMBIGUOUS, now: NOW, llm: fakeLlm(fixed) }, '确定性-model·第一次');
  const m2 = await callJudge(judge, { actor: ACTOR, text: AMBIGUOUS, now: NOW, llm: fakeLlm(fixed) }, '确定性-model·第二次');
  const md1 = assertOkResult(m1, '确定性-model·第一次');
  const md2 = assertOkResult(m2, '确定性-model·第二次');
  assert.deepEqual(md2, md1, '❌ 确定性-model：固定替身两次 decision 应深相等');
});

// ==================================================================================
// 7) 回归护栏（现在应绿）：现有 memory 主链不破
//    内存抽取提示词 / 规则抽取模板 / tier 三档 / inject 注入装配 保持原语义。
// ==================================================================================
test('D1C2-7 回归护栏（现在应绿）：memoryExtractionPrompt / 抽取模板 / tier 三档 / inject 装配不变', () => {
  // 7.1 抽取提示词仍在，且输出契约字段未变（模型抽取路径不破）
  const prompt = memoryExtractionPrompt();
  assert.equal(typeof prompt, 'string', '夹具：memoryExtractionPrompt 必须返回字符串');
  assert.ok(prompt.includes('"memories"'), 'memoryExtractionPrompt 必须仍要求 {"memories":[...]} 输出结构');
  assert.ok(prompt.includes('值得长期记住'), 'memoryExtractionPrompt 必须仍以「值得长期记住」为抽取口径');
  assert.ok(prompt.includes('subject'), 'memoryExtractionPrompt 必须仍要求 subject（self/agent/other）');
  assert.ok(memoryExtractionPrompt({ requireEvidence: true }).includes('evidence'), 'requireEvidence 时必须仍要求 evidence 原文引用');

  // 7.2 规则抽取模板仍工作（记住 → fact；别再提 → taboo；闲聊 → 空）
  const facts = extractTemplateFacts('记住：我周五要交周报。别再提旧项目。');
  assert.equal(facts.length, 2, '规则抽取模板应抽出 2 条候选，实际=' + preview(facts));
  assert.equal(facts[0].text, '我周五要交周报', '「记住」模板候选正文不符，实际=' + preview(facts[0]));
  assert.equal(facts[0].type, 'fact', '「记住」模板候选 type 应为 fact');
  assert.equal(facts[1].text, '旧项目', '「别再提」模板候选正文不符，实际=' + preview(facts[1]));
  assert.equal(facts[1].type, 'taboo', '「别再提」模板候选 type 应为 taboo');
  assert.equal(facts[0].confirmed, false, '抽取候选仍必须是待确认（confirmed:false），不得自动落库');
  assert.deepEqual(extractTemplateFacts('今天天气不错'), [], '无模板句的闲聊不应抽取出候选');

  // 7.3 tier 三档仍分级：resident / index / never（denied 永不注入红线）
  const base = { factId: 'f-d1c2', text: '我喜欢美式咖啡', type: 'fact', scope: 'global', createdAt: '2026-12-01' };
  const resident = tierOf({ ...base });
  const indexed = tierOf({ ...base, factId: 'f-d1c2-inferred', certainty: 'inferred' });
  const never = tierOf({ ...base, factId: 'f-d1c2-denied', text: '我从来不喝咖啡', certainty: 'denied' });
  assert.equal(resident, 'resident', 'tier：普通事实应为 resident，实际=' + preview(resident));
  assert.equal(indexed, 'index', 'tier：inferred 应为 index，实际=' + preview(indexed));
  assert.equal(never, 'never', 'tier：denied 应为 never（永不注入红线），实际=' + preview(never));
  assert.equal(new Set([resident, indexed, never]).size, 3, 'tier 三档必须彼此不同');

  // 7.4 注入装配仍工作：常驻进【关于你】、索引带推断标记、denied 零泄漏
  const selfFact = { ...base, subject: 'self' };
  const deniedFact = { ...base, factId: 'f-d1c2-denied', text: '我从来不喝咖啡', certainty: 'denied' };
  const out = assembleSystemDynamic({
    residents: residentOf([selfFact, deniedFact]),
    allFacts: [selfFact, deniedFact],
    retrieved: [],
    nowText: '2026-12-02 12:00',
    userName: '你',
    agentName: 'Tomorrow',
  });
  assert.ok(out.text.includes('【关于你】'), '注入装配必须仍产出【关于你】段');
  assert.ok(out.text.includes('我喜欢美式咖啡'), '常驻事实必须仍被注入');
  assert.ok(!out.text.includes('我从来不喝咖啡'), 'denied 事实不得被注入（红线 3）');
  assert.equal(out.stats.residentCount, 1, '常驻条数统计应为 1，实际=' + preview(out.stats));
  const idx = buildIndexSection([{ ...base, factId: 'f-d1c2-inferred', certainty: 'inferred' }]);
  assert.ok(idx.text.includes('（我猜）'), '索引段 inferred 仍必须带「（我猜）」标记');
});

// ==================================================================================
// 8) 接线护栏：新模块须归层 L2，不新增 archtest unclassified（全量基线护栏）
// ==================================================================================
test('D1C2-8 接线护栏：新模块归层 L2，不新增 archtest unclassified', async () => {
  const { rel } = await loadJudge();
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
    '❌ 接线护栏：新模块 ' + rel + ' 未归层。请在 server/tomorrow/archtest/fiveLayers.mjs 的 additions ' +
      '（或 fiveLayersHistorical.mjs / completeMap）登记为 L2，否则 archtest/fiveLayers.test.mjs ' +
      '「新增运行时的模块需要归层」会红，破坏全量绿基线。',
  );
  assert.equal(
    layer,
    2,
    '❌ 接线护栏：' + rel + ' 应归 L2 判定层（与 server/tomorrow/judge/** 同层，纯判定不落库），实际=' + preview(layer),
  );
});
