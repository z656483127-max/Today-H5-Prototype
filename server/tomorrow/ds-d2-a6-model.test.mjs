// ds-d2-a6-model.test.mjs —— D2 A6 加工模型化（配方文案模型重写）DSH 冻结反例（TDD 红）
// 基线：72c0992（全量 1925 绿；36 组反例全绿）。本文件只写断言，不改产品代码、不改 package.json。
// 用途：recipeRewrite 的 slot.text（卡片一句话文案）现状是「模板拼装」——候选 fact 原样复制
//       （server/tomorrow/recipeRewrite.js 第 38 行：slot.text = candidate.fact.trim()）。
//       本文件把文案升级冻结为【双轨】：
//         第一轨 规则模板（免费、确定性）：candidate.fact 原样 trim；无 fact → 场景默认句；
//         第二轨 模型重写（语义化文案，可选/按需）：仅注入 llm 端口时调用，重写为更自然的一句话；
//       模型不可用 / 输出非法 → 降级模板文案并显式标记 basis:'template' + fallbackReason
//       （fail-soft：不失败、不抛；绝不因模型而产出空白/坏文案）。
//       现状（基线 72c0992）：rewriteSlotText / recipeText 全仓 grep 0 命中 → 尚未实现。
//       本文件除第 7 组「回归护栏（现在应绿）」外应全红；Codex 按本文件头契约接线后同一命令应变绿。
// 运行（仓库根）：node --test server/tomorrow/ds-d2-a6-model.test.mjs
//
// ============================== 冻结契约（Codex 按此接线） ==============================
// 【目标行为】slot.text 从「纯模板拼装」升级为双轨；模板轨永远可用（免费），模型轨可选（按需）；
//   模型不可用 / 输出非法 / 超长 → 显式降级模板（basis:'template' + fallbackReason），不失败、不抛。
//
// 1) 模块（只新增，不改既有 recipeRewrite.js 的 rewriteRecipe 语义）：
//    首选 server/tomorrow/recipeText.js；接受扩展 server/tomorrow/recipeRewrite.js（同文件导出）。
//    （测试按「首选 → 扩展」顺序探测，探测到哪个就以哪个为准，不要求两个同时存在。）
//    必须命名导出：
//      · async rewriteSlotText({ actor, scene, candidate, llm })
//          -> { ok:true, text, basis:'template'|'model', fallbackReason? }
//         | { ok:false, code:'recipe.invalid_scene'|'invalid_input', message? }
//      · const SLOT_TEXT_MAX = 60   // 模型文案长度上限显式声明（超长即降级；模板轨不受此限）
//    纯文案函数：不读写存储/文件、不外呼网络；模型能力一律经注入的 llm 端口取得。
//    不抛异常：任何输入 / 模型异常都翻译成显式返回值（测试对每个入口都断言「不得抛」）。
//
// 2) 模板轨（免费、默认、确定性）——无 llm 注入时走此轨，绝不调用模型：
//    · candidate.fact 为非空字符串（trim 后）→ 模板文案 = fact.trim()
//      （与现有 slot.text 完全一致 → 第 7 组回归护栏天然成立）；
//    · 否则 → 场景默认句（冻结四句映射，实现必须逐字一致）：
//        work    : '专注当下，把工作一件件理顺。'
//        commute : '路上的时间，也可以留给自己。'
//        home    : '回到家的你，先松一口气。'
//        rest    : '休息好了，明天再出发。'
//    · 返回 { ok:true, text:模板文案, basis:'template' }（无 fallbackReason —— 这是正常路径不是降级）。
//
// 3) 模型轨（可选/按需）——仅在注入有效 llm 时调用：
//    llm = { run: async ({ prompt, input }) => ({ ok:true, text:string }) | ({ ok:false, code:string }) }
//    · 恰好 1 次调用；调用参数为**单对象**：prompt 为非空字符串；
//      input 必须携带候选原文（candidate.fact 存在 → input 序列化含 fact；否则含 candidate.id）。
//    · 模型 text 校验：必须是字符串；trim 后非空；trim 后长度 ≤ SLOT_TEXT_MAX。
//    · 通过 → { ok:true, text:模型 text 的 trim 结果, basis:'model' }（无 fallbackReason）。
//
// 4) 降级（fail-soft，显式、不失败、不抛）：
//    · 未注入 llm / llm.run 非函数 → 模板轨（见 2），不是「降级」：basis:'template' 且无 fallbackReason；
//    · llm 存在但不可用（run 返回 ok:false / 返回 null / 抛错）
//        → { ok:true, text:模板文案, basis:'template', fallbackReason:'model_unavailable' }；
//    · 模型输出非法（text 非字符串 / 空 / 纯空白）
//        → { ok:true, text:模板文案, basis:'template', fallbackReason:'model_output_invalid' }；
//    · 模型输出超长（trim 后长度 > SLOT_TEXT_MAX）
//        → { ok:true, text:模板文案, basis:'template', fallbackReason:'model_output_too_long' }；
//    · 所有降级：ok:true（绝不 ok:false）、text 必须等于同输入的模板文案、不抛异常；
//      同一失败输入重复调用结论一致。
//
// 5) 输入护栏：scene 不在 SCENES → { ok:false, code:'recipe.invalid_scene' }（对齐 rewriteRecipe）；
//    actor 非字符串/空白、candidate 非对象/数组/null → { ok:false, code:'invalid_input' }；
//    非法输入一律零模型调用、不抛异常。
//
// 6) 确定性：同输入（同 actor/scene/candidate）重复调用，text/basis/fallbackReason 深相等；
//    模型路径以固定返回的替身重复调用亦须深相等（模型轨同输入同输出）。
//
// 7) 接线护栏：新模块 server/tomorrow/recipeText.js 须在 archtest/fiveLayers.mjs 的
//    additions/completeMap 登记为 L5（呈现层，与 server/tomorrow/recipeRewrite.js 同层）；
//    若实现选择扩展 recipeRewrite.js（同文件导出），其既有归层（L5）不得被破坏。
//
// 8) 零副作用：本文件只读既有模块 + 注入替身；不写产品代码、不启服务、不联网、不写仓库 data/；
//    os.tmpdir() 临时目录只作隔离用。
// 9) 挂载（接线后）：把本文件加入 package.json 的 test:p5（本文件不改 package.json）。
//
// ============================== 冻结反例清单（9 条 = 8 红 + 1 绿，基线 72c0992） ==============================
//   0) 契约存在性（红）：模块与导出 rewriteSlotText / SLOT_TEXT_MAX(=60) 存在
//   1) 模板轨（红）：无 llm → 模板文案 + basis:'template'（fact 原样 trim；无 fact → 四场景默认句）
//   2) 模型轨（红）：llm 可用 → 恰 1 次调用、text 用模型返回 + basis:'model'
//   3) 模型输出非法/超长（红）：非字符串/空/空白 → 'model_output_invalid'；超长 → 'model_output_too_long'
//   4) 模型不可用（红）：ok:false/抛错/null/无 run → 'model_unavailable'；未注入 llm 不真调模型
//   5) 输入护栏（红）：非法 scene/actor/candidate → 显式失败 + 零模型调用
//   6) 确定性（红）：模板路径同输入同输出；模型路径固定替身两次一致
//   7) 回归护栏（现在应绿）：现有 rewriteRecipe 行为不变（slots 结构/fallback 码/scene 校验）
//   8) 接线护栏（红）：新模块归 L5（或扩展 recipeRewrite.js 的既有归层不破）
// =========================================================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// ---------------- 既有呈现主链（第 7 组回归护栏的对照基线；本文件只要它「现在就是绿的」） ----------------
import { SCENES } from './contracts/scenes.js';
import { rewriteRecipe } from './recipeRewrite.js';
import { selectForm } from './briefForm.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');

// ---------------- 隔离环境（文案是纯函数；此处只为「万一实现误触存储」时不写主仓 data/） ----------------
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-d2-a6-'));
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
  'server/tomorrow/recipeText.js',
  'server/tomorrow/recipeRewrite.js',
]);
const ACTOR = 'ds-d2-a6-rewriter';
// 超长阈值：模型文案 trim 后长度必须 ≤ 60（契约 1)；实现必须导出同值常量。
const SLOT_TEXT_MAX = 60;
// 场景默认句（契约 2)：fact 缺失时模板轨的兜底文案，实现必须逐字一致。
const SCENE_DEFAULT = Object.freeze({
  work: '专注当下，把工作一件件理顺。',
  commute: '路上的时间，也可以留给自己。',
  home: '回到家的你，先松一口气。',
  rest: '休息好了，明天再出发。',
});
// 冻结候选样例（契约 2/3)：带 fact 与不带 fact 各一。
const CANDIDATE_FACT = Object.freeze({ id: 'c-a6-fact', fact: '周五 18:00 前把周报发出去' });
const CANDIDATE_NO_FACT = Object.freeze({ id: 'c-a6-bare' });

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
let slotCache = null;
async function loadSlot() {
  if (slotCache) return slotCache;
  const rel = CANDIDATE_FILES.find((candidate) => fs.existsSync(path.join(ROOT, candidate)));
  assert.ok(
    rel,
    '❌ 待接线（功能缺失）：缺少配方文案模块。需新建 ' + CANDIDATE_FILES[0] +
      '（或在 ' + CANDIDATE_FILES[1] + ' 中同文件导出），并按文件头契约命名导出 ' +
      'rewriteSlotText({actor,scene,candidate,llm}) / SLOT_TEXT_MAX。',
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
  slotCache = { mod, rel };
  return slotCache;
}

// 契约三件套：rewriteSlotText / SLOT_TEXT_MAX。
async function needApi() {
  const { mod, rel } = await loadSlot();
  assert.equal(
    typeof mod.rewriteSlotText,
    'function',
    '❌ 待接线：' + rel + ' 必须命名导出 async rewriteSlotText({ actor, scene, candidate, llm })；实际导出键=' +
      JSON.stringify(Object.keys(mod || {})),
  );
  assert.equal(
    mod.SLOT_TEXT_MAX,
    SLOT_TEXT_MAX,
    '❌ 待接线：' + rel + ' 必须显式声明 SLOT_TEXT_MAX = ' + SLOT_TEXT_MAX +
      '（模型文案长度上限，超长即降级），实际=' + preview(mod.SLOT_TEXT_MAX),
  );
  return { rewrite: mod.rewriteSlotText, mod, rel };
}

// 调文案入口：抛异常 → 直接翻译成契约不符的人话断言（不得让测试因异常而「红得不明不白」）。
async function callSlot(rewrite, args, label) {
  let result;
  try {
    result = await rewrite(args);
  } catch (error) {
    assert.fail('❌ ' + label + '：rewriteSlotText 不得抛异常（契约要求显式返回 {ok,...}）。异常=' + firstLine(error));
  }
  assert.ok(
    result && typeof result === 'object' && !Array.isArray(result),
    '❌ ' + label + '：rewriteSlotText 必须返回对象，实际=' + preview(result),
  );
  return result;
}

// 同输入模板文案的冻结计算（测试侧独立实现，与实现侧对拍，防「测试照抄实现」自证）。
function frozenTemplate(scene, candidate) {
  const fact = candidate && typeof candidate === 'object' && !Array.isArray(candidate) ? candidate.fact : undefined;
  if (typeof fact === 'string' && fact.trim()) return fact.trim();
  return SCENE_DEFAULT[scene];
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
const okText = (text) => ({ ok: true, text });

// 模型端口入参冻结：单对象、prompt 非空字符串、input 携带候选原文（fact 或 id）。
function assertPortCall(call, candidate, label) {
  assert.ok(call && typeof call === 'object' && !Array.isArray(call), '❌ ' + label + '：llm.run 必须以单对象调用，实际=' + preview(call));
  assert.equal(typeof call.prompt, 'string', '❌ ' + label + '：llm.run 入参必须含 prompt 字符串，实际=' + preview(call.prompt));
  assert.ok(call.prompt.trim().length > 0, '❌ ' + label + '：llm.run 的 prompt 不得为空');
  const needle =
    candidate && typeof candidate.fact === 'string' && candidate.fact.trim()
      ? candidate.fact.trim()
      : String(candidate && candidate.id);
  let raw;
  try {
    raw = JSON.stringify(call.input);
  } catch (_) {
    raw = undefined;
  }
  assert.ok(
    typeof raw === 'string' && raw.includes(needle),
    '❌ ' + label + '：llm.run 的 input 必须携带候选原文（fact 存在 → 含 fact；否则含 id），实际 input=' + preview(call.input),
  );
}

// ==================================================================================
// 0) 契约存在性
// ==================================================================================
test('D2A6-0 契约存在性：recipeText.js（或 recipeRewrite.js 扩展）提供 rewriteSlotText / SLOT_TEXT_MAX', async () => {
  const { mod, rel } = await loadSlot();
  assert.equal(
    typeof mod.rewriteSlotText,
    'function',
    '❌ 待接线：' + rel + ' 缺少命名导出 rewriteSlotText（契约：async ({ actor, scene, candidate, llm }) => {ok,text,basis}）。',
  );
  assert.equal(
    mod.SLOT_TEXT_MAX,
    SLOT_TEXT_MAX,
    '❌ 待接线：' + rel + ' 必须显式声明 SLOT_TEXT_MAX = ' + SLOT_TEXT_MAX + '，实际=' + preview(mod.SLOT_TEXT_MAX),
  );
});

// ==================================================================================
// 1) 模板轨：无 llm → 模板文案 + basis:'template'（免费、确定性、绝不调模型）
// ==================================================================================
test('D2A6-1 模板轨：无 llm → 模板文案 + basis:"template"（fact 原样 trim；无 fact → 四场景默认句）', async () => {
  const { rewrite } = await needApi();

  // 1a) fact 存在 → 模板 = fact.trim()（与现有 slot.text 一致），四场景一致
  for (const scene of SCENES) {
    const result = await callSlot(rewrite, { actor: ACTOR, scene, candidate: CANDIDATE_FACT }, '模板轨-fact（' + scene + '）');
    assert.equal(result.ok, true, '❌ 模板轨-fact（' + scene + '）：应成功 ok:true，实际=' + preview(result));
    assert.equal(
      result.text,
      CANDIDATE_FACT.fact.trim(),
      '❌ 模板轨-fact（' + scene + '）：text 应为 fact.trim()，实际=' + preview(result.text),
    );
    assert.equal(result.basis, 'template', '❌ 模板轨-fact（' + scene + '）：basis 必须显式为 "template"，实际=' + preview(result.basis));
    assert.equal(
      result.fallbackReason,
      undefined,
      '❌ 模板轨-fact（' + scene + '）：正常模板路径不得带 fallbackReason（不是降级），实际=' + preview(result.fallbackReason),
    );
  }

  // 1b) fact 缺失 → 场景默认句（四句冻结映射逐字一致）
  for (const scene of SCENES) {
    const result = await callSlot(rewrite, { actor: ACTOR, scene, candidate: CANDIDATE_NO_FACT }, '模板轨-无fact（' + scene + '）');
    assert.equal(result.ok, true, '❌ 模板轨-无fact（' + scene + '）：应成功 ok:true，实际=' + preview(result));
    assert.equal(
      result.text,
      SCENE_DEFAULT[scene],
      '❌ 模板轨-无fact（' + scene + '）：text 应为冻结场景默认句「' + SCENE_DEFAULT[scene] + '」，实际=' + preview(result.text),
    );
    assert.equal(result.basis, 'template', '❌ 模板轨-无fact（' + scene + '）：basis 必须为 "template"，实际=' + preview(result.basis));
  }

  // 1c) fact 为空白字符串 → 视同缺失，走场景默认句（与现有「无 text」候选行为对齐）
  const blank = await callSlot(
    rewrite,
    { actor: ACTOR, scene: 'work', candidate: { id: 'c-a6-blank', fact: '   ' } },
    '模板轨-空白fact',
  );
  assert.equal(blank.ok, true, '❌ 模板轨-空白fact：应成功 ok:true，实际=' + preview(blank));
  assert.equal(blank.text, SCENE_DEFAULT.work, '❌ 模板轨-空白fact：空白 fact 视同缺失 → 场景默认句，实际=' + preview(blank.text));
  assert.equal(blank.basis, 'template', '❌ 模板轨-空白fact：basis 必须为 "template"');
});

// ==================================================================================
// 2) 模型轨：llm 可用 → 恰 1 次调用、text 用模型返回、basis:'model'
// ==================================================================================
test('D2A6-2 模型轨：llm 可用 → 恰 1 次调用，text 用模型返回，basis:"model"', async () => {
  const { rewrite } = await needApi();

  // 2a) 模型重写成功 → text 用模型返回（trim 后）
  const llm = fakeLlm(() => okText('  今晚先跑步，再安心写周报。  '));
  const result = await callSlot(
    rewrite,
    { actor: ACTOR, scene: 'work', candidate: CANDIDATE_FACT, llm },
    '模型轨（重写成功）',
  );
  assert.equal(result.ok, true, '❌ 模型轨（重写成功）：应成功 ok:true，实际=' + preview(result));
  assert.equal(result.text, '今晚先跑步，再安心写周报。', '❌ 模型轨（重写成功）：text 应为模型返回的 trim 结果，实际=' + preview(result.text));
  assert.equal(result.basis, 'model', '❌ 模型轨（重写成功）：basis 必须为 "model"，实际=' + preview(result.basis));
  assert.equal(result.fallbackReason, undefined, '❌ 模型轨（重写成功）：成功路径不得带 fallbackReason，实际=' + preview(result.fallbackReason));
  assert.equal(llm.calls.length, 1, '❌ 模型轨：模型端口应被调用恰好 1 次，实际=' + llm.calls.length);
  assertPortCall(llm.calls[0], CANDIDATE_FACT, '模型轨（重写成功）');

  // 2b) 同一候选、替身返回另一文案 → text 必须跟随变化（证明真的由模型返回驱动，不是硬编码）
  const llm2 = fakeLlm(() => okText('周五下班前把周报发出去'));
  const result2 = await callSlot(
    rewrite,
    { actor: ACTOR, scene: 'work', candidate: CANDIDATE_FACT, llm: llm2 },
    '模型轨（第二文案）',
  );
  assert.equal(result2.ok, true, '❌ 模型轨（第二文案）：应成功，实际=' + preview(result2));
  assert.equal(result2.text, '周五下班前把周报发出去', '❌ 模型轨（第二文案）：text 必须跟随替身返回，实际=' + preview(result2.text));
  assert.equal(result2.basis, 'model', '❌ 模型轨（第二文案）：basis 必须为 "model"');
  assert.equal(llm2.calls.length, 1, '❌ 模型轨（第二文案）：模型端口应被调用恰好 1 次，实际=' + llm2.calls.length);

  // 2c) 无 fact 候选也能走模型轨（按需重写，input 携带候选 id）
  const llm3 = fakeLlm(() => okText('给今天排个轻松的节奏'));
  const result3 = await callSlot(
    rewrite,
    { actor: ACTOR, scene: 'rest', candidate: CANDIDATE_NO_FACT, llm: llm3 },
    '模型轨（无fact候选）',
  );
  assert.equal(result3.ok, true, '❌ 模型轨（无fact候选）：应成功，实际=' + preview(result3));
  assert.equal(result3.text, '给今天排个轻松的节奏', '❌ 模型轨（无fact候选）：text 应为模型返回，实际=' + preview(result3.text));
  assert.equal(result3.basis, 'model', '❌ 模型轨（无fact候选）：basis 必须为 "model"');
  assert.equal(llm3.calls.length, 1, '❌ 模型轨（无fact候选）：模型端口应被调用恰好 1 次，实际=' + llm3.calls.length);
  assertPortCall(llm3.calls[0], CANDIDATE_NO_FACT, '模型轨（无fact候选）');
});

// ==================================================================================
// 3) 模型输出非法 / 超长 → 降级模板 + fallbackReason（显式、不失败、不抛）
// ==================================================================================
test('D2A6-3 模型输出非法/超长：降级模板 + fallbackReason（不失败、不抛）', async () => {
  const { rewrite } = await needApi();

  // 3a) 非法输出（非字符串 / 空 / 空白）→ fallbackReason:'model_output_invalid'
  const INVALID_OUTPUTS = [
    Object.freeze(['对象而非字符串', { ok: true, text: { sentence: '你好' } }]),
    Object.freeze(['数组而非字符串', { ok: true, text: ['你好'] }]),
    Object.freeze(['数字而非字符串', { ok: true, text: 42 }]),
    Object.freeze(['null 而非字符串', { ok: true, text: null }]),
    Object.freeze(['空字符串', { ok: true, text: '' }]),
    Object.freeze(['纯空白', { ok: true, text: '   ' }]),
    Object.freeze(['缺 text 字段', { ok: true }]),
  ];
  for (const [label, payload] of INVALID_OUTPUTS) {
    const llm = fakeLlm(() => payload);
    const result = await callSlot(
      rewrite,
      { actor: ACTOR, scene: 'work', candidate: CANDIDATE_FACT, llm },
      '非法模型输出（' + label + '）',
    );
    assert.equal(result.ok, true, '❌ 非法模型输出（' + label + '）：降级必须 ok:true（不失败），实际=' + preview(result));
    assert.equal(result.text, frozenTemplate('work', CANDIDATE_FACT), '❌ 非法模型输出（' + label + '）：text 必须降级为模板文案，实际=' + preview(result.text));
    assert.equal(result.basis, 'template', '❌ 非法模型输出（' + label + '）：basis 必须显式为 "template"，实际=' + preview(result.basis));
    assert.equal(
      result.fallbackReason,
      'model_output_invalid',
      '❌ 非法模型输出（' + label + '）：fallbackReason 必须为 "model_output_invalid"，实际=' + preview(result.fallbackReason),
    );
    assert.equal(llm.calls.length, 1, '❌ 非法模型输出（' + label + '）：模型端口应被尝试恰好 1 次，实际=' + llm.calls.length);
  }

  // 3b) 超长输出 → fallbackReason:'model_output_too_long'（边界：≤60 通过，61 降级）
  const atLimit = fakeLlm(() => okText('x'.repeat(SLOT_TEXT_MAX)));
  const okLimit = await callSlot(
    rewrite,
    { actor: ACTOR, scene: 'work', candidate: CANDIDATE_FACT, llm: atLimit },
    '模型输出恰 60 字符（边界内）',
  );
  assert.equal(okLimit.ok, true, '❌ 模型输出恰 60 字符：边界内应成功，实际=' + preview(okLimit));
  assert.equal(okLimit.basis, 'model', '❌ 模型输出恰 60 字符：长度 ≤ SLOT_TEXT_MAX 应走模型轨，实际=' + preview(okLimit.basis));
  assert.equal(okLimit.text, 'x'.repeat(SLOT_TEXT_MAX), '❌ 模型输出恰 60 字符：text 应为模型返回原文，实际=' + preview(okLimit.text));

  const overLimit = fakeLlm(() => okText('x'.repeat(SLOT_TEXT_MAX + 1)));
  const over = await callSlot(
    rewrite,
    { actor: ACTOR, scene: 'work', candidate: CANDIDATE_FACT, llm: overLimit },
    '模型输出超长（61 字符）',
  );
  assert.equal(over.ok, true, '❌ 模型输出超长：降级必须 ok:true（不失败），实际=' + preview(over));
  assert.equal(over.text, frozenTemplate('work', CANDIDATE_FACT), '❌ 模型输出超长：text 必须降级为模板文案，实际=' + preview(over.text));
  assert.equal(over.basis, 'template', '❌ 模型输出超长：basis 必须为 "template"，实际=' + preview(over.basis));
  assert.equal(
    over.fallbackReason,
    'model_output_too_long',
    '❌ 模型输出超长：fallbackReason 必须为 "model_output_too_long"，实际=' + preview(over.fallbackReason),
  );
  assert.equal(overLimit.calls.length, 1, '❌ 模型输出超长：模型端口应被尝试恰好 1 次，实际=' + overLimit.calls.length);

  // 3c) 带首尾空白的超长输出：按 trim 后长度判定（trim 后 61 → 仍超长降级）
  const padded = fakeLlm(() => okText('  ' + 'x'.repeat(SLOT_TEXT_MAX + 1) + '  '));
  const paddedResult = await callSlot(
    rewrite,
    { actor: ACTOR, scene: 'home', candidate: CANDIDATE_NO_FACT, llm: padded },
    '模型输出 trim 后超长',
  );
  assert.equal(paddedResult.ok, true, '❌ 模型输出 trim 后超长：降级必须 ok:true，实际=' + preview(paddedResult));
  assert.equal(paddedResult.basis, 'template', '❌ 模型输出 trim 后超长：basis 必须为 "template"');
  assert.equal(paddedResult.text, SCENE_DEFAULT.home, '❌ 模型输出 trim 后超长：text 必须为场景默认句，实际=' + preview(paddedResult.text));
  assert.equal(paddedResult.fallbackReason, 'model_output_too_long', '❌ 模型输出 trim 后超长：fallbackReason 应为 "model_output_too_long"');
});

// ==================================================================================
// 4) 模型不可用 → 降级模板 + fallbackReason:'model_unavailable'（未注入 llm 不真调模型）
// ==================================================================================
test('D2A6-4 模型不可用：降级模板 + "model_unavailable"；未注入 llm 为正常模板轨', async () => {
  const { rewrite } = await needApi();

  // 4a) 端口显式返回 ok:false
  {
    const llm = fakeLlm(() => ({ ok: false, code: 'model_unavailable', message: '模型不可用' }));
    const result = await callSlot(
      rewrite,
      { actor: ACTOR, scene: 'work', candidate: CANDIDATE_FACT, llm },
      '端口返回 ok:false',
    );
    assert.equal(result.ok, true, '❌ 端口返回 ok:false：降级必须 ok:true（不失败），实际=' + preview(result));
    assert.equal(result.text, frozenTemplate('work', CANDIDATE_FACT), '❌ 端口返回 ok:false：text 必须降级为模板文案，实际=' + preview(result.text));
    assert.equal(result.basis, 'template', '❌ 端口返回 ok:false：basis 必须为 "template"');
    assert.equal(result.fallbackReason, 'model_unavailable', '❌ 端口返回 ok:false：fallbackReason 必须为 "model_unavailable"，实际=' + preview(result.fallbackReason));
    assert.equal(llm.calls.length, 1, '❌ 端口返回 ok:false：模型端口应被尝试恰好 1 次，实际=' + llm.calls.length);
  }

  // 4b) 端口抛错 —— 文案入口不得把异常漏出去
  {
    const llm = fakeLlm(() => {
      throw new Error('boom');
    });
    const result = await callSlot(
      rewrite,
      { actor: ACTOR, scene: 'work', candidate: CANDIDATE_FACT, llm },
      '端口抛错',
    );
    assert.equal(result.ok, true, '❌ 端口抛错：降级必须 ok:true（不失败），实际=' + preview(result));
    assert.equal(result.text, frozenTemplate('work', CANDIDATE_FACT), '❌ 端口抛错：text 必须降级为模板文案，实际=' + preview(result.text));
    assert.equal(result.basis, 'template', '❌ 端口抛错：basis 必须为 "template"');
    assert.equal(result.fallbackReason, 'model_unavailable', '❌ 端口抛错：fallbackReason 必须为 "model_unavailable"');
    assert.equal(llm.calls.length, 1, '❌ 端口抛错：模型端口应被尝试恰好 1 次，实际=' + llm.calls.length);
  }

  // 4c) 端口返回 null
  {
    const llm = fakeLlm(() => null);
    const result = await callSlot(
      rewrite,
      { actor: ACTOR, scene: 'work', candidate: CANDIDATE_FACT, llm },
      '端口返回 null',
    );
    assert.equal(result.ok, true, '❌ 端口返回 null：降级必须 ok:true，实际=' + preview(result));
    assert.equal(result.text, frozenTemplate('work', CANDIDATE_FACT), '❌ 端口返回 null：text 必须降级为模板文案');
    assert.equal(result.basis, 'template', '❌ 端口返回 null：basis 必须为 "template"');
    assert.equal(result.fallbackReason, 'model_unavailable', '❌ 端口返回 null：fallbackReason 必须为 "model_unavailable"');
  }

  // 4d) 端口没有 run 方法
  {
    const result = await callSlot(
      rewrite,
      { actor: ACTOR, scene: 'work', candidate: CANDIDATE_FACT, llm: {} },
      '端口无 run 方法',
    );
    assert.equal(result.ok, true, '❌ 端口无 run 方法：降级必须 ok:true，实际=' + preview(result));
    assert.equal(result.text, frozenTemplate('work', CANDIDATE_FACT), '❌ 端口无 run 方法：text 必须降级为模板文案');
    assert.equal(result.basis, 'template', '❌ 端口无 run 方法：basis 必须为 "template"');
    assert.equal(result.fallbackReason, 'model_unavailable', '❌ 端口无 run 方法：fallbackReason 必须为 "model_unavailable"');
  }

  // 4e) 未注入 llm —— 正常模板轨（不是降级）：无 fallbackReason、零模型调用（禁止隐式默认联网）
  {
    const result = await callSlot(
      rewrite,
      { actor: ACTOR, scene: 'work', candidate: CANDIDATE_FACT },
      '未注入 llm 端口',
    );
    assert.equal(result.ok, true, '❌ 未注入 llm 端口：应成功（正常模板轨），实际=' + preview(result));
    assert.equal(result.text, frozenTemplate('work', CANDIDATE_FACT), '❌ 未注入 llm 端口：text 必须为模板文案，实际=' + preview(result.text));
    assert.equal(result.basis, 'template', '❌ 未注入 llm 端口：basis 必须显式为 "template"');
    assert.equal(result.fallbackReason, undefined, '❌ 未注入 llm 端口：正常路径不得带 fallbackReason（模型未启用不是降级）');
  }
});

// ==================================================================================
// 5) 输入护栏：非法 scene/actor/candidate → 显式失败 + 零模型调用
// ==================================================================================
test('D2A6-5 输入护栏：非法 scene/actor/candidate 显式失败且零模型调用', async () => {
  const { rewrite } = await needApi();
  const cases = Object.freeze([
    Object.freeze([{ scene: 'party' }, 'recipe.invalid_scene', 'scene 不在四场景']),
    Object.freeze([{ scene: null }, 'recipe.invalid_scene', 'null scene']),
    Object.freeze([{ actor: '   ' }, 'invalid_input', '空 actor']),
    Object.freeze([{ actor: null }, 'invalid_input', 'null actor']),
    Object.freeze([{ candidate: null }, 'invalid_input', 'null candidate']),
    Object.freeze([{ candidate: [] }, 'invalid_input', '数组 candidate']),
    Object.freeze([{ candidate: '周五交周报' }, 'invalid_input', '字符串 candidate']),
  ]);
  for (const [overrides, code, label] of cases) {
    const llm = fakeLlm(() => okText('偷跑文案'));
    const base = { actor: ACTOR, scene: 'work', candidate: CANDIDATE_FACT, llm };
    const result = await callSlot(rewrite, { ...base, ...overrides }, '非法输入（' + label + '）');
    assert.equal(result.ok, false, '❌ 非法输入（' + label + '）：必须显式失败 ok:false，实际=' + preview(result));
    assert.equal(result.code, code, '❌ 非法输入（' + label + '）：code 应为 "' + code + '"，实际=' + preview(result.code));
    assert.equal(llm.calls.length, 0, '❌ 非法输入（' + label + '）：不得调用模型端口，实际 calls=' + llm.calls.length);
  }
});

// ==================================================================================
// 6) 确定性：同输入同输出；模板路径零模型调用，模型路径固定替身可重复
// ==================================================================================
test('D2A6-6 确定性：模板路径同输入同输出；模型路径固定替身两次一致', async () => {
  const { rewrite } = await needApi();
  const snapshot = (result) => ({ text: result.text, basis: result.basis, fallbackReason: result.fallbackReason });

  // 6a) 模板路径（fact / 无 fact / 空白 fact）：同输入两次 → text/basis/fallbackReason 深相等
  const TEMPLATE_SAMPLES = Object.freeze([
    Object.freeze([CANDIDATE_FACT, 'fact 候选']),
    Object.freeze([CANDIDATE_NO_FACT, '无 fact 候选']),
    Object.freeze([Object.freeze({ id: 'c-a6-blank', fact: '   ' }), '空白 fact 候选']),
  ]);
  for (const [candidate, label] of TEMPLATE_SAMPLES) {
    const first = await callSlot(rewrite, { actor: ACTOR, scene: 'home', candidate }, '确定性-模板（' + label + '·第一次）');
    const second = await callSlot(rewrite, { actor: ACTOR, scene: 'home', candidate }, '确定性-模板（' + label + '·第二次）');
    assert.equal(first.ok, true, '❌ 确定性-模板（' + label + '）：应成功');
    assert.equal(second.ok, true, '❌ 确定性-模板（' + label + '）：应成功');
    assert.deepEqual(
      snapshot(second),
      snapshot(first),
      '❌ 确定性-模板（' + label + '）：同输入两次 text/basis/fallbackReason 应深相等',
    );
    assert.equal(first.text, frozenTemplate('home', candidate), '❌ 确定性-模板（' + label + '）：text 必须等于冻结模板文案');
  }

  // 6b) 模型路径：固定返回的替身重复两次 → 深相等
  const fixed = () => okText('今晚先跑步，再安心写周报。');
  const m1 = await callSlot(
    rewrite,
    { actor: ACTOR, scene: 'work', candidate: CANDIDATE_FACT, llm: fakeLlm(fixed) },
    '确定性-模型·第一次',
  );
  const m2 = await callSlot(
    rewrite,
    { actor: ACTOR, scene: 'work', candidate: CANDIDATE_FACT, llm: fakeLlm(fixed) },
    '确定性-模型·第二次',
  );
  assert.equal(m1.ok, true, '❌ 确定性-模型·第一次：应成功');
  assert.equal(m2.ok, true, '❌ 确定性-模型·第二次：应成功');
  assert.deepEqual(snapshot(m2), snapshot(m1), '❌ 确定性-模型：固定替身两次 text/basis/fallbackReason 应深相等');

  // 6c) 降级路径：同一失败替身重复两次 → 深相等（不因内部状态漂移）
  const failing = () => ({ ok: false, code: 'down' });
  const d1 = await callSlot(
    rewrite,
    { actor: ACTOR, scene: 'commute', candidate: CANDIDATE_NO_FACT, llm: fakeLlm(failing) },
    '确定性-降级·第一次',
  );
  const d2 = await callSlot(
    rewrite,
    { actor: ACTOR, scene: 'commute', candidate: CANDIDATE_NO_FACT, llm: fakeLlm(failing) },
    '确定性-降级·第二次',
  );
  assert.equal(d1.ok, true, '❌ 确定性-降级·第一次：降级必须 ok:true');
  assert.equal(d2.ok, true, '❌ 确定性-降级·第二次：降级必须 ok:true');
  assert.equal(d1.basis, 'template', '❌ 确定性-降级：basis 必须为 "template"');
  assert.equal(d1.fallbackReason, 'model_unavailable', '❌ 确定性-降级：fallbackReason 必须为 "model_unavailable"');
  assert.deepEqual(snapshot(d2), snapshot(d1), '❌ 确定性-降级：同失败替身两次结果应深相等');
});

// ==================================================================================
// 7) 回归护栏（现在应绿）：现有 rewriteRecipe 行为不变
//    slots 结构 / fallback 码 / scene 校验 / selectForm 形态选择 保持原语义。
// ==================================================================================
test('D2A6-7 回归护栏（现在应绿）：rewriteRecipe 行为不变（slots 结构/fallback 码/scene 校验）', () => {
  // 7.1 scene 校验仍显式失败且码不变
  const badScene = rewriteRecipe({ scene: 'party', candidates: [] });
  assert.equal(badScene.ok, false, '夹具：非法 scene 必须仍 ok:false');
  assert.equal(badScene.code, 'recipe.invalid_scene', '夹具：非法 scene 码必须仍为 "recipe.invalid_scene"');

  // 7.2 空候选 / 非数组候选的 fallback 码不变
  const empty = rewriteRecipe({ scene: 'work', candidates: [] });
  assert.equal(empty.ok, true, '夹具：空候选必须仍 ok:true');
  assert.equal(empty.recipe.fallback.code, 'no_candidates', '夹具：空候选 fallback 码必须仍为 "no_candidates"');
  const notArray = rewriteRecipe({ scene: 'work', candidates: 'x' });
  assert.equal(notArray.ok, true, '夹具：非数组候选必须仍 ok:true');
  assert.equal(notArray.recipe.fallback.code, 'invalid_candidates', '夹具：非数组候选 fallback 码必须仍为 "invalid_candidates"');

  // 7.3 slots 结构不变：candidateId/form/order；fact 存在 → text = fact.trim()
  const recipe = rewriteRecipe({
    scene: 'work',
    candidates: [
      { id: 'c-1', fact: '  周五 18:00 前把周报发出去  ' },
      { id: 'c-2' },
    ],
  });
  assert.equal(recipe.ok, true, '夹具：正常候选必须仍 ok:true');
  assert.equal(recipe.recipe.slots.length, 2, '夹具：两条候选必须出两个槽位');
  const [slot1, slot2] = recipe.recipe.slots;
  assert.equal(slot1.candidateId, 'c-1', '夹具：槽位必须仍带 candidateId');
  assert.equal(slot1.order, 0, '夹具：槽位必须仍带 order（首槽 0）');
  assert.equal(slot1.text, '周五 18:00 前把周报发出去', '夹具：有 fact 的槽位 text 必须仍为 fact.trim()');
  assert.equal(slot2.candidateId, 'c-2', '夹具：第二槽 candidateId 仍为 c-2');
  assert.equal(slot2.order, 1, '夹具：第二槽 order 仍为 1');
  assert.equal(slot2.text, undefined, '夹具：无 fact 的槽位必须仍不带 text（不补造事实）');

  // 7.4 重复/非法候选仍过滤且带 candidates_filtered
  const filtered = rewriteRecipe({
    scene: 'home',
    candidates: [{ id: 'c-1', fact: '早点休息' }, { id: 'c-1' }, { id: '' }, null],
  });
  assert.equal(filtered.ok, true, '夹具：过滤场景必须仍 ok:true');
  assert.equal(filtered.recipe.slots.length, 1, '夹具：重复/非法候选必须仍被过滤，仅留首现 1 槽');
  assert.equal(filtered.recipe.fallback.code, 'candidates_filtered', '夹具：过滤 fallback 码必须仍为 "candidates_filtered"');

  // 7.5 形态选择仍工作：no_delivery 不投 / 简洁→one / 通勤→conclusion / 默认→full
  assert.deepEqual(selectForm({ state: 'suppressed' }).form, null, '夹具：suppressed 仍必须不投（form:null）');
  assert.equal(selectForm({ state: 'push', preference: '我喜欢简洁', scene: 'work' }).form, 'one', '夹具：简洁偏好仍必须选 one');
  assert.equal(selectForm({ state: 'push', preference: '', scene: 'commute' }).form, 'conclusion', '夹具：通勤仍必须选 conclusion');
  assert.equal(selectForm({ state: 'push', preference: '', scene: 'work' }).form, 'full', '夹具：默认仍必须选 full');
});

// ==================================================================================
// 8) 接线护栏：新模块归 L5（与 recipeRewrite.js 同层），不新增 archtest unclassified
// ==================================================================================
test('D2A6-8 接线护栏：新模块归 L5（或扩展 recipeRewrite.js 的既有归层不破）', async () => {
  // 先过契约存在性：未接线（无 rewriteSlotText 导出）时本组即红，不得靠 recipeRewrite.js 既有归层误绿。
  const { rel } = await needApi();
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
    '❌ 接线护栏：模块 ' + rel + ' 未归层。若是新建 server/tomorrow/recipeText.js，请在 ' +
      'server/tomorrow/archtest/fiveLayers.mjs 的 additions（或 fiveLayersHistorical.mjs / completeMap）登记；' +
      '否则 archtest/fiveLayers.test.mjs 的「新增运行时的模块需要归层」会红，破坏全量绿基线。',
  );
  assert.equal(
    layer,
    5,
    '❌ 接线护栏：' + rel + ' 应归 L5 呈现层（与 server/tomorrow/recipeRewrite.js 同层，文案生成/重写），实际=' + preview(layer),
  );
});
