// ds-e1-emotion.test.mjs —— E1 O17 情绪柱（18 根情绪柱接入富媒体）DSH 冻结反例（TDD 红）
// 基线：72c0992（全量 1925 绿；36 组反例全绿）。本文件只写断言，不改产品代码、不改 package.json。
// 用途：O17/B3 拟人化富媒体缺口（public/today-vs.html L135/L173：「6 人格有；情绪柱未做」
//       「18 根情绪柱 vs 我们仅 6 人格」）。从对话/记忆内容推导情绪状态（18 柱），
//       输出 {primary, intensity, secondary?} 情绪向量，前端形象据此变化
//       （本轮冻结后端判定 + 前端契约，不做画图）。
//       现状（基线 72c0992）：server/tomorrow/emotion.js 全仓不存在（EMOTION_PILLARS / deriveEmotion grep 0 命中）。
//       既有口径只到「亲口说」：server/tomorrow/events/state.js 的 moodOf/bodyStateOf（仅自述提取，
//       「推测=L4 红线」）与 server/tomorrow/signalExtract.js 的 EMOTION_MARKERS 计数；
//       persona 只有五态形象（静默/倾听/思考/回应/欣喜），无 18 柱情绪向量。
//       本文件除「E1-7 回归护栏（现在应绿）」外应全红；Codex 按本文件头契约接线后同一命令应变绿。
// 运行（仓库根）：node --test server/tomorrow/ds-e1-emotion.test.mjs
//
// ============================== 冻结契约（Codex 按此接线） ==============================
// 【目标行为】把情绪表现从「仅 6 人格五态」升级为「18 根情绪柱」：规则词典先行（关键词→柱，
//   免费、确定性），输出情绪向量供前端形象映射；模型增强为可选轨，本轮冻结样例全部走 rule 轨。
//
// 1) 新模块（只新增，不改既有模块）：server/tomorrow/emotion.js
//    必须命名导出：
//      · const EMOTION_PILLARS   // 冻结 18 柱名单数组（见 2；建议 Object.freeze，见 E1-1 断言）
//      · function deriveEmotion({ actor, text, history?, now })
//          -> { ok:true, emotion:{ primary, intensity, secondary? }, basis:'rule'|'model' }
//          |  { ok:false, code, message? }
//        （同步或 async 均可，测试对两者兼容。）
//    纯判定：不读写 persona/memory/对话/存储/文件、不外呼网络；模型能力可选增强，
//      未注入任何模型端口时（本轮冻结样例）必须自足走 rule 轨。
//    不抛异常：任何输入都翻译成显式返回值（测试对每个入口都断言「不得抛」）。
//    actor / text 必须为非空字符串（trim 后）；非法（缺失/null/空/纯空白/非字符串）
//      -> { ok:false, code:'invalid_input' }，且不得附带 emotion 成功载荷。
//    history 可选（对话/记忆内容数组，形状由实现自定），不得使明确规则命中失真（见 6）。
//    now 可选（毫秒数或可 Date.parse 的字符串，缺省 Date.now()），只影响规则。
//
// 2) EMOTION_PILLARS 冻结名单（恰 18 柱，名字与顺序均冻结——前端形象映射契约，按 Today 口径）：
//    ['好奇','开心','期待','平静','满足','感激','喜爱','焦虑','难过','生气','疲惫','压力',
//     '困惑','犹豫','警惕','无聊','失望','自豪']
//    每柱为非空字符串且彼此唯一；EMOTION_PILLARS 本身必须 Object.freeze（共享名单防改写）。
//
// 3) emotion（成功时）：
//    · primary ∈ EMOTION_PILLARS（必填字符串）
//    · intensity number 且 ∈ [0,1]
//    · secondary 可选；存在时必须 ∈ EMOTION_PILLARS 且 ≠ primary
//    · basis：'rule'（规则词典命中/中性兜底，本轮冻结样例全部要求）| 'model'（可选增强轨，
//      本轮不冻结模型端口形状；无端口注入时必须不进入 model 轨）
//
// 4) 规则词典先行：关键词→柱。冻结判定样例（实现必须覆盖；漏判/误判即红）：
//    · 明确情绪 → 对应柱 + intensity>0.5 + basis:'rule'：
//        '太开心了！' → 开心；'最近好焦虑' → 焦虑；'真是气死我了' → 生气；
//        '我好累，想休息' → 疲惫；'好期待明天的旅行' → 期待；'太感谢你了' → 感激
//    · 中性不误报 → 平静柱 或 intensity≤0.5，basis:'rule'：
//        '今天星期三，我吃了米饭'、'帮我查一下明天的天气'
//    · 否定不误报：'我不开心' 不得返回 开心 且 intensity>0.5（否定语义不得驱动正向形象）
//    （新增样例若属明确/中性类，实现需自行扩展词典以保持「rule 轨自足」。）
//
// 5) 确定性：同输入（actor/text/history/now 全同）重复调用返回深相等（rule 路径无随机/无隐藏状态）。
//
// 6) 零副作用护栏：deriveEmotion 不得影响 persona/对话/记忆域——调用前后 getPersona 不变、
//    不得新建 persona.json / memory.json / tomorrow-state.json / STORE_DATA_DIR 文件（E1-6 以临时目录断言）。
//
// 7) 接线护栏：新模块须在 server/tomorrow/archtest/fiveLayers.mjs 的 additions（或 completeMap）
//    登记为 L2（判定层，与 server/tomorrow/judge/**、memoryExtract.js 同层）。
//    否则 archtest/fiveLayers.test.mjs 的「新增运行时的模块需要归层」会红，全量基线被破坏。
//
// 8) 零副作用（本文件）：只读既有模块 + 只写本测试文件；不写产品代码、不启服务、不联网、
//    不写仓库 data/；os.tmpdir() 临时目录只作隔离用。
// 9) 挂载（接线后）：把本文件加入 package.json 的 test:p5（本文件不改 package.json）。
//
// ============================== 冻结反例清单（9 条 = 8 红 + 1 绿，基线 72c0992） ==============================
//   0) 契约存在性（红）：模块与两导出存在
//   1) 18 柱冻结（红）：恰 18 柱、每柱唯一、与冻结名单一致、Object.freeze
//   2) 规则判定·明确情绪（红）：6 个冻结样例 → 对应柱 + intensity>0.5 + basis:'rule'
//   3) 中性不误报（红）：中性文本 → 平静柱或强度低；'我不开心' 不得误报正向柱
//   4) 确定性（红）：rule 路径同输入同输出；history 不扰动明确命中
//   5) 输入护栏（红）：非法 actor / text → 显式 invalid_input、不抛、无成功载荷
//   6) 零副作用护栏（红）：persona/对话/记忆域零写入（临时目录断言）
//   7) 回归护栏（现在应绿）：persona 五态契约 / moodOf·bodyStateOf 亲口说口径 / signalExtract 标记计数不变
//   8) 接线护栏（红）：新模块归层 L2，不新增 archtest unclassified（全量基线护栏）
// 运行（仓库根）：node --test server/tomorrow/ds-e1-emotion.test.mjs
// =========================================================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');

// ---------------- 隔离环境（判定是纯函数；此处只为「万一实现误触存储」时不写主仓 data/） ----------------
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-e1-emotion-'));
process.env.STORE_BACKEND = 'json';
process.env.STORE_DATA_DIR = path.join(tmp, 'store');
process.env.LEGACY_STORE_DIR = path.join(tmp, 'legacy');
process.env.TOMORROW_PERSONA_PATH = path.join(tmp, 'persona.json');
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
const MODULE_REL = 'server/tomorrow/emotion.js';
const ACTOR = 'ds-e1-emotion';
const NOW = '2026-12-02T12:00:00.000Z';

// 第 2 组冻结名单：18 柱，名字与顺序均冻结（前端形象映射契约）。
const FROZEN_PILLARS = Object.freeze([
  '好奇', '开心', '期待', '平静', '满足', '感激', '喜爱', '焦虑', '难过', '生气',
  '疲惫', '压力', '困惑', '犹豫', '警惕', '无聊', '失望', '自豪',
]);
// 第 4 组冻结判定样例：明确情绪（text → 柱），规则词典必须全部扛住。
const CLEAR_EMOTION = Object.freeze([
  Object.freeze(['太开心了！', '开心']),
  Object.freeze(['最近好焦虑', '焦虑']),
  Object.freeze(['真是气死我了', '生气']),
  Object.freeze(['我好累，想休息', '疲惫']),
  Object.freeze(['好期待明天的旅行', '期待']),
  Object.freeze(['太感谢你了', '感激']),
]);
const NEUTRAL = Object.freeze(['今天星期三，我吃了米饭', '帮我查一下明天的天气']);
const NEGATED = '我不开心';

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
let emotionCache = null;
async function loadEmotion() {
  if (emotionCache) return emotionCache;
  const abs = path.join(ROOT, MODULE_REL);
  assert.ok(
    fs.existsSync(abs),
    '❌ 待接线（功能缺失）：缺少 ' + MODULE_REL + '。需新建该模块并按文件头契约命名导出 ' +
      'deriveEmotion({actor,text,history?,now}) 与 EMOTION_PILLARS（18 柱冻结名单）。',
  );
  let mod;
  try {
    mod = await import(pathToFileURL(abs).href);
  } catch (error) {
    assert.fail(
      '❌ 待接线（功能缺失）：无法导入 ' + MODULE_REL +
        '（' + String((error && error.code) || '') + ' / ' + firstLine(error) + '）；不得有语法错误。',
    );
  }
  emotionCache = { mod, rel: MODULE_REL };
  return emotionCache;
}

// 契约两件套：deriveEmotion / EMOTION_PILLARS。
async function needApi() {
  const { mod, rel } = await loadEmotion();
  assert.equal(
    typeof mod.deriveEmotion,
    'function',
    '❌ 待接线：' + rel + ' 必须命名导出 deriveEmotion({ actor, text, history?, now })；实际导出键=' +
      JSON.stringify(Object.keys(mod || {})),
  );
  assert.ok(
    Array.isArray(mod.EMOTION_PILLARS),
    '❌ 待接线：' + rel + ' 必须命名导出 EMOTION_PILLARS（18 柱名单数组）；实际类型=' +
      typeof mod.EMOTION_PILLARS,
  );
  return { mod, rel, derive: mod.deriveEmotion, pillars: mod.EMOTION_PILLARS };
}

// 调判定入口：抛异常 → 直接翻译成契约不符的人话断言（不得让测试因异常而「红得不明不白」）。
// 同步/async 实现均接受（返回 thenable 则 await）。
async function callDerive(derive, args, label) {
  let result;
  try {
    result = derive(args);
    if (result && typeof result.then === 'function') result = await result;
  } catch (error) {
    assert.fail('❌ ' + label + '：deriveEmotion 不得抛异常（契约要求显式返回 {ok,...}）。异常=' + firstLine(error));
  }
  assert.ok(
    result && typeof result === 'object' && !Array.isArray(result),
    '❌ ' + label + '：deriveEmotion 必须返回对象，实际=' + preview(result),
  );
  return result;
}

// 成功结果 + 情绪向量形状校验（primary ∈ 18 柱 / intensity ∈ [0,1] / secondary 合法 / basis 枚举）。
function assertOkEmotion(result, pillars, label) {
  assert.equal(result.ok, true, '❌ ' + label + '：应成功（ok:true），实际=' + preview(result));
  assert.ok(
    result.basis === 'rule' || result.basis === 'model',
    '❌ ' + label + '：basis 必须是 "rule" 或 "model"，实际=' + preview(result.basis),
  );
  const emotion = result.emotion;
  assert.ok(
    emotion && typeof emotion === 'object' && !Array.isArray(emotion),
    '❌ ' + label + '：成功结果必须带 emotion 对象，实际=' + preview(emotion),
  );
  assert.equal(typeof emotion.primary, 'string', '❌ ' + label + '：primary 必须是字符串，实际=' + preview(emotion.primary));
  assert.ok(
    pillars.includes(emotion.primary),
    '❌ ' + label + '：primary 必须 ∈ EMOTION_PILLARS，实际=' + preview(emotion.primary),
  );
  assert.equal(typeof emotion.intensity, 'number', '❌ ' + label + '：intensity 必须是 number，实际=' + preview(emotion.intensity));
  assert.ok(Number.isFinite(emotion.intensity), '❌ ' + label + '：intensity 必须是有限数，实际=' + preview(emotion.intensity));
  assert.ok(
    emotion.intensity >= 0 && emotion.intensity <= 1,
    '❌ ' + label + '：intensity 必须 ∈ [0,1]，实际=' + preview(emotion.intensity),
  );
  if (emotion.secondary !== undefined) {
    assert.equal(typeof emotion.secondary, 'string', '❌ ' + label + '：secondary 若存在必须是字符串，实际=' + preview(emotion.secondary));
    assert.ok(
      pillars.includes(emotion.secondary),
      '❌ ' + label + '：secondary 若存在必须 ∈ EMOTION_PILLARS，实际=' + preview(emotion.secondary),
    );
    assert.notEqual(
      emotion.secondary,
      emotion.primary,
      '❌ ' + label + '：secondary 必须 ≠ primary，实际=' + preview(emotion.secondary),
    );
  }
  return emotion;
}

// ==================================================================================
// 0) 契约存在性
// ==================================================================================
test('E1-0 契约存在性：emotion.js 提供 EMOTION_PILLARS / deriveEmotion', async () => {
  const { mod, rel } = await loadEmotion();
  assert.equal(
    typeof mod.deriveEmotion,
    'function',
    '❌ 待接线：' + rel + ' 缺少命名导出 deriveEmotion（契约：({ actor, text, history?, now }) => {ok, emotion, basis}）。',
  );
  assert.ok(
    Array.isArray(mod.EMOTION_PILLARS),
    '❌ 待接线：' + rel + ' 缺少命名导出 EMOTION_PILLARS（18 柱冻结名单数组）。',
  );
});

// ==================================================================================
// 1) 18 柱冻结：恰 18 柱、每柱唯一、与冻结名单一致、不可变
// ==================================================================================
test('E1-1 18 柱冻结：EMOTION_PILLARS 恰 18 柱、每柱唯一、与冻结名单一致、Object.freeze', async () => {
  const { mod, rel, pillars } = await needApi();
  assert.equal(
    pillars.length,
    18,
    '❌ ' + rel + '：EMOTION_PILLARS 必须恰 18 柱，实际=' + pillars.length + '（' + preview(pillars) + '）',
  );
  for (const name of pillars) {
    assert.equal(typeof name, 'string', '❌ 每柱必须是非空字符串，实际=' + preview(name));
    assert.ok(name.trim().length > 0, '❌ 柱名不得为空白，实际=' + preview(name));
  }
  assert.equal(
    new Set(pillars).size,
    18,
    '❌ 18 柱必须每柱唯一（不得重复），实际=' + preview(pillars),
  );
  assert.deepEqual(
    [...pillars],
    [...FROZEN_PILLARS],
    '❌ 柱名与顺序必须与冻结名单一致（前端形象映射契约）。实际=' + preview(pillars) +
      '；期望=' + preview(FROZEN_PILLARS),
  );
  assert.ok(
    Object.isFrozen(mod.EMOTION_PILLARS),
    '❌ EMOTION_PILLARS 必须是冻结导出（Object.freeze），防共享名单被意外改写。',
  );
});

// ==================================================================================
// 2) 规则判定：明确情绪 → 对应柱 + intensity>0.5 + basis:'rule'
// ==================================================================================
test('E1-2 规则判定·明确情绪：6 个冻结样例 → 对应柱 + intensity>0.5 + basis:"rule"', async () => {
  const { derive, pillars } = await needApi();
  for (const [text, pillar] of CLEAR_EMOTION) {
    const result = await callDerive(derive, { actor: ACTOR, text, now: NOW }, '明确情绪（' + text + '）');
    assert.equal(
      result.basis,
      'rule',
      '❌ 明确情绪（' + text + '）：basis 应为 "rule"（规则词典先行，无模型端口注入不得走 model 轨），实际=' + preview(result.basis),
    );
    const emotion = assertOkEmotion(result, pillars, '明确情绪（' + text + '）');
    assert.equal(
      emotion.primary,
      pillar,
      '❌ 明确情绪（' + text + '）：primary 应为「' + pillar + '」，实际=' + preview(emotion.primary),
    );
    assert.ok(
      emotion.intensity > 0.5,
      '❌ 明确情绪（' + text + '）：intensity 应 >0.5（明确情绪必须够强以驱动形象），实际=' + preview(emotion.intensity),
    );
  }
});

// ==================================================================================
// 3) 中性不误报：平静柱或强度低；否定不得误报正向柱
// ==================================================================================
test('E1-3 中性不误报：中性文本 → 平静柱或强度低；否定不得误报正向柱', async () => {
  const { derive, pillars } = await needApi();
  for (const text of NEUTRAL) {
    const result = await callDerive(derive, { actor: ACTOR, text, now: NOW }, '中性文本（' + text + '）');
    assert.equal(
      result.basis,
      'rule',
      '❌ 中性文本（' + text + '）：basis 应为 "rule"（中性兜底属规则轨），实际=' + preview(result.basis),
    );
    const emotion = assertOkEmotion(result, pillars, '中性文本（' + text + '）');
    assert.ok(
      emotion.primary === '平静' || emotion.intensity <= 0.5,
      '❌ 中性文本（' + text + '）：必须 平静柱 或 intensity≤0.5（不误报），实际 primary=' +
        preview(emotion.primary) + ' intensity=' + preview(emotion.intensity),
    );
  }
  const neg = await callDerive(derive, { actor: ACTOR, text: NEGATED, now: NOW }, '否定文本（' + NEGATED + '）');
  const negEmotion = assertOkEmotion(neg, pillars, '否定文本（' + NEGATED + '）');
  assert.ok(
    negEmotion.primary !== '开心' || negEmotion.intensity <= 0.5,
    '❌ 否定文本（' + NEGATED + '）：不得把否定语义当正向情绪（primary 不得为「开心」且 intensity>0.5），实际=' +
      preview(negEmotion),
  );
});

// ==================================================================================
// 4) 确定性：同输入同输出；history 不扰动明确命中
// ==================================================================================
test('E1-4 确定性：rule 路径同输入同输出（重复调用深相等），history 不扰动明确命中', async () => {
  const { derive, pillars } = await needApi();
  for (const [text] of [CLEAR_EMOTION[0], CLEAR_EMOTION[2], [NEUTRAL[0], '中性']]) {
    const first = await callDerive(derive, { actor: ACTOR, text, now: NOW }, '确定性（' + text + '·第一次）');
    const second = await callDerive(derive, { actor: ACTOR, text, now: NOW }, '确定性（' + text + '·第二次）');
    assertOkEmotion(first, pillars, '确定性（' + text + '·第一次）');
    assertOkEmotion(second, pillars, '确定性（' + text + '·第二次）');
    assert.deepEqual(
      second,
      first,
      '❌ 确定性（' + text + '）：同输入两次结果必须深相等（rule 路径无随机/无隐藏状态）。第一次=' +
        preview(first) + '；第二次=' + preview(second),
    );
  }
  // history 传入不得使明确规则命中失真：柱/basis/intensity 验收与冻结样例一致（形象跟随当前话语）。
  const plain = await callDerive(derive, { actor: ACTOR, text: CLEAR_EMOTION[0][0], now: NOW }, 'history-无');
  const withHistory = await callDerive(
    derive,
    {
      actor: ACTOR,
      text: CLEAR_EMOTION[0][0],
      history: [{ role: 'user', text: '晚安，明天见' }, { role: 'assistant', text: '晚安' }],
      now: NOW,
    },
    'history-有',
  );
  const plainEmotion = assertOkEmotion(plain, pillars, 'history-无');
  assert.equal(plain.basis, 'rule', '❌ history-无：明确样例 basis 应为 "rule"，实际=' + preview(plain.basis));
  const histEmotion = assertOkEmotion(withHistory, pillars, 'history-有');
  assert.equal(withHistory.basis, 'rule', '❌ history-有：明确样例 basis 应为 "rule"，实际=' + preview(withHistory.basis));
  assert.equal(
    histEmotion.primary,
    plainEmotion.primary,
    '❌ history 不得扰动明确规则命中（primary 必须一致），无史=' + preview(plainEmotion.primary) +
      ' 有史=' + preview(histEmotion.primary),
  );
  assert.ok(
    histEmotion.intensity > 0.5,
    '❌ history 不得把明确情绪压到 ≤0.5，有史 intensity=' + preview(histEmotion.intensity),
  );
});

// ==================================================================================
// 5) 输入护栏：非法 actor / text → 显式 invalid_input、不抛、无成功载荷
// ==================================================================================
test('E1-5 输入护栏：非法 actor / text 显式 invalid_input 且不抛、无成功载荷', async () => {
  const { derive } = await needApi();
  const cases = Object.freeze([
    Object.freeze([{ actor: '   ' }, '空 actor']),
    Object.freeze([{ actor: null, text: '太开心了！' }, 'null actor']),
    Object.freeze([{ actor: ACTOR }, '缺 text']),
    Object.freeze([{ actor: ACTOR, text: '' }, '空 text']),
    Object.freeze([{ actor: ACTOR, text: '   ' }, '纯空白 text']),
    Object.freeze([{ actor: ACTOR, text: null }, 'null text']),
    Object.freeze([{ actor: ACTOR, text: 123 }, '非字符串 text']),
  ]);
  for (const [args, label] of cases) {
    const result = await callDerive(derive, { ...args, now: NOW }, '非法输入（' + label + '）');
    assert.equal(result.ok, false, '❌ 非法输入（' + label + '）：必须显式失败 ok:false，实际=' + preview(result));
    assert.equal(result.code, 'invalid_input', '❌ 非法输入（' + label + '）：code 应为 "invalid_input"，实际=' + preview(result.code));
    assert.ok(
      !result.emotion,
      '❌ 非法输入（' + label + '）：不得附带 emotion 成功载荷，实际=' + preview(result.emotion),
    );
  }
});

// ==================================================================================
// 6) 零副作用护栏：persona/对话/记忆域零写入（临时目录断言）
// ==================================================================================
test('E1-6 零副作用护栏：deriveEmotion 不写 persona/对话/记忆域（getPersona 不变、无新文件落盘）', async () => {
  const { derive, pillars } = await needApi();
  const { getPersona } = await import('./persona.js');
  const before = getPersona({}, ACTOR);
  assert.deepEqual(
    before,
    { ok: true, persona: null },
    '夹具：隔离 env 下 getPersona 应 {ok:true, persona:null}（无记录），实际=' + preview(before),
  );
  for (const [text] of CLEAR_EMOTION) {
    const result = await callDerive(derive, { actor: ACTOR, text, now: NOW }, '零副作用（' + text + '）');
    assertOkEmotion(result, pillars, '零副作用（' + text + '）');
  }
  const after = getPersona({}, ACTOR);
  assert.deepEqual(
    after,
    before,
    '❌ 护栏：deriveEmotion 不得影响 persona 域，调用前后 getPersona 必须深相等，实际=' + preview(after),
  );
  for (const file of ['persona.json', 'memory.json', 'tomorrow-state.json']) {
    assert.ok(
      !fs.existsSync(path.join(tmp, file)),
      '❌ 护栏：deriveEmotion 不得写 ' + file + '（' + path.join(tmp, file) + ' 不得出现）',
    );
  }
  for (const dir of [process.env.STORE_DATA_DIR, process.env.LEGACY_STORE_DIR]) {
    assert.deepEqual(
      fs.readdirSync(dir),
      [],
      '❌ 护栏：deriveEmotion 不得写存储域，' + dir + ' 必须保持为空，实际=' + preview(fs.readdirSync(dir)),
    );
  }
});

// ==================================================================================
// 7) 回归护栏（现在应绿）：persona 五态契约 / 情绪自述口径 / 信号提取不变
//    情绪柱是新增表现层，不得替换/破坏既有「亲口说」口径与 persona 五态。
// ==================================================================================
test('E1-7 回归护栏（现在应绿）：persona 五态契约 / moodOf·bodyStateOf 亲口说口径 / signalExtract 标记计数不变', async () => {
  const persona = await import('./persona.js');
  const { moodOf, bodyStateOf } = await import('./events/state.js');
  const { extractSignals } = await import('./signalExtract.js');

  // 7.1 persona 契约：形象五态（静默/倾听/思考/回应/欣喜）+ 四风格 + 校验红线不变
  assert.deepEqual(persona.PERSONA_STYLES, ['温和', '直接', '幽默', '默认'], 'persona 风格四枚举必须不变');
  assert.deepEqual(
    persona.PERSONA_AVATAR_STATES,
    ['静默', '倾听', '思考', '回应', '欣喜'],
    'persona 形象五态必须不变（情绪柱是新增向量，不得替换五态枚举）',
  );
  assert.equal(persona.validPersona({ name: '小今', style: '幽默', avatarState: '欣喜' }), true, '合法 persona 补丁仍必须通过');
  assert.equal(persona.validPersona({ name: '' }), false, '空名仍必须拒绝');
  assert.equal(persona.validPersona({ score: 5 }), false, '未知字段（评分）仍必须拒绝（红线：亲密度不做评分）');
  assert.deepEqual(
    persona.getPersona({}, 'u-e1'),
    { ok: true, persona: null },
    '隔离 env 下 getPersona 仍应 {ok:true, persona:null}（无记录）',
  );

  // 7.2 情绪自述口径（events/state.js：仅亲口说，不推测——L4 红线）
  assert.equal(moodOf('最近好焦虑'), '焦虑', '情绪自述提取（焦虑）口径不变');
  assert.equal(moodOf('你好呀'), null, '非自述不得提取情绪（口径不变）');
  assert.equal(moodOf('心情低落'), '低落', '情绪自述提取（低落）口径不变');
  assert.equal(bodyStateOf('我今天没睡好'), '没睡好', '身体自述提取口径不变');
  assert.equal(bodyStateOf('我喜欢美式'), null, '非自述不得提取身体状态（口径不变）');

  // 7.3 信号提取（signalExtract：情绪标记计数 → tone strong/mild/null）
  const strong = extractSignals({ text: '最近好焦虑，非常担心' });
  assert.equal(strong.signals.tone, 'strong', '情绪标记≥2 应仍为 strong，实际=' + preview(strong));
  const none = extractSignals({ text: '今天星期三' });
  assert.equal(none.signals.tone, null, '无情绪标记应仍为 null（无证据不猜），实际=' + preview(none));
});

// ==================================================================================
// 8) 接线护栏：新模块须归层 L2，不新增 archtest unclassified（全量基线护栏）
// ==================================================================================
test('E1-8 接线护栏：emotion.js 归层 L2，不新增 archtest unclassified', async () => {
  const { rel } = await loadEmotion();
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
      '（或 completeMap）登记为 L2，否则 archtest/fiveLayers.test.mjs ' +
      '「新增运行时的模块需要归层」会红，破坏全量绿基线。',
  );
  assert.equal(
    layer,
    2,
    '❌ 接线护栏：' + rel + ' 应归 L2 判定层（纯判定不落库，与 server/tomorrow/judge/**、memoryExtract.js 同层），实际=' + preview(layer),
  );
});
