// ds-wire-e1-chat.test.mjs —— E1 情绪柱【生产接线】DSH 冻结反例（TDD 红）
// 基线：0ecfe72（全量 1954 绿；39 组反例全绿）。本文件只写断言，不改产品代码、不改 package.json。
// 用途：E1 的 server/tomorrow/emotion.js（18 柱 + deriveEmotion，L2，0ecfe72 已完成并有独立反例
//       ds-e1-emotion.test.mjs）当前**只被测试调用**：生产链路
//       app/api/chat/route.js → server/tomorrow/application/chat.js（beginChat/runChat）
//       → chat/turn.js（openChatTurn）→ chat/reply.js（generateReply）
//       没有任何 runtime 模块 import 它、没有调用点、SSE 里也没有情绪输出 → 前端形象拿不到情绪。
//       本文件冻结「接线后生效」的生产行为：真实 Next 路由 + 真实 SSE + 真实消息存储，
//       只把最终模型 HTTP（globalThis.fetch）替换为固定替身并计数；情绪必须从**本轮用户原文**推导，
//       经新 SSE 事件 `emotion.updated` 输出，既有回复链路逐字不变。
// 现状（基线 0ecfe72）：
//   · `emotion.js` 的生产 runtime importer 数 = 0（全仓仅 ds-e1-emotion.test.mjs 引用）；
//   · POST /api/chat 的 SSE 事件类型只有 turn.started / message.delta / turn.completed
//     （旧记忆队列路径下无 memory.admission）；
//   · messageStore 每条消息的键集固定（user: id/role/text/ts/seq；assistant 另加 mode）。
// 本文件第 0~4 组应红（5 红）；第 5/6 组是「现在应绿、接线后仍须绿」的护栏（2 绿）。
// Codex 按本文件头契约接线后，同一命令 `node --test server/tomorrow/ds-wire-e1-chat.test.mjs` 应全绿。
// 运行（仓库根）：node --test server/tomorrow/ds-wire-e1-chat.test.mjs
//
// ============================== 冻结契约（Codex 按此接线） ==============================
// 【目标行为】用户发一条消息、助手回复完成后，对话链路用 E1 的 deriveEmotion 从「本轮用户消息原文」
//   推导情绪向量，并通过 SSE 新事件 emotion.updated 输出，供前端形象消费；既有回复链路保持不变。
//
// 1) 生产接线点（冻结语义，不冻结具体文件）：
//    · deriveEmotion 必须由**生产 runtime 模块** import 并调用（现在只有测试文件引用 = 未接线）。
//    · 架构红线（archtest/fiveLayers 门禁；违反即全量基线红，本文件第 6 组也会红）：
//        emotion.js 归 L2。调用方必须与 L2 相邻（L1/L2/L3，Δ≤1）。
//        **不得**在 L4 的 server/tomorrow/application/chat.js 或 L5 的 app/api/chat/route.js
//        直接 import emotion.js（会新增跨级边）。
//      推荐接线（二选一，实现自定）：
//        a) L3 桥接：chat/turn.js 或 chat/context.js import deriveEmotion，把情绪放进 turn/reply 载荷，
//           由 application/chat.js（L4，经 L3 取得）在 turn.completed 后 emit；
//        b) 新增 L3 readModel（如 readModels/chatEmotion.js）包一层 deriveEmotion，application/chat.js 调 L3。
//      新增模块须在 archtest/fiveLayers.mjs 的 additions 归层（L3），否则第 6 组红。
//
// 2) 输入（冻结，动态验证）：情绪必须由**本轮用户消息原文**（openChatTurn 收到的 text，trim 后）推导；
//    不得用助手回复文本、不得用历史拼接文本。原因：情绪柱镜像的是用户这一句话的表现线索
//    （本轮模型回复被固定为「收到。」，误用回复推导时第 2 组必红）。
//
// 3) 输出（冻结）：SSE 新事件 `emotion.updated`，每轮成功回复**恰好一次**。payload 必须有：
//      · turnId  : string，=== 本轮 turnId
//      · basis   : 'rule'（本轮不注入模型端口；E1 规则轨自足，必须 self-sufficient）
//      · emotion : { primary, intensity, secondary? }，与 E1 契约同形：
//                  primary ∈ EMOTION_PILLARS；intensity 为 number ∈ [0,1]；
//                  secondary 若存在 ∈ EMOTION_PILLARS 且 ≠ primary。
//    允许实现附带其它字段（如 conversationId），但上述字段名与语义不得改。
//    事件名冻结为 `emotion.updated`（前端按此监听；不得用其它名字 / 不得塞进既有事件冒充）。
//
// 4) 时机（冻结）：助手回复**保存成功**、既有 turn.completed 事件发出**之后**、本轮 run 结束前 emit
//    （与既有 memory.admission 同为 turn.completed 后置事件）。失败/取消路径不要求情绪事件；
//    不得把情绪写进 turn.completed 的 payload 来替代新事件（第 5 组字段集护栏会红）。
//
// 5) 路径覆盖（冻结）：首次生成 + 同一 turn 重放（既有 replay 分支）两条成功路径各恰好一次；
//    同一 turn 重放的情绪向量必须与首次深相等（E1 规则轨确定性）。
//
// 6) 既有结构护栏（现在应绿，接线后仍须绿）：
//    · SSE 仍是 `event: X\ndata: {...}\n\n` 分块；Content-Type 仍为 text/event-stream; charset=utf-8；
//      Cache-Control 仍为 private, no-store, no-transform。
//    · 既有事件顶层字段集不变（不得增删/改名）：
//        turn.started  = { turnId, model, memories, userMessageId }
//        message.delta = { delta }
//        turn.completed= { turnId, messageId, model, chars, tools }
//    · 既有事件相对顺序不变：turn.started → message.delta… → turn.completed；
//      message.delta 拼接 === 已存助手正文。
//    · 消息存储（messageStore.items）结构不变：仍恰 2 条（user/assistant），键集不含任何情绪字段，
//      id/seq/role/text/mode 语义不变（不得把情绪持久化进消息历史）。
//    · 架构门禁不变：无新增跨级边、无 unclassified、无 shared-contract 违约、双图不超棘轮上限。
//
// 7) 冻结判定样例（走 E1 规则轨，接线后必须逐条命中）：
//      '太开心了！'         → primary === '开心'
//      '最近好焦虑'         → primary === '焦虑'
//      '真是气死我了'       → primary === '生气'
//      '好期待明天的旅行'   → primary === '期待'
//      中性 '今天星期三，我吃了米饭' / '帮我查一下明天的天气' → primary === '平静' 或 intensity ≤ 0.5
//      否定 '我不开心'      → 不得 (primary === '开心' 且 intensity > 0.5)
//
// 8) 零副作用（本文件）：只写本测试文件；不写产品代码、不改 package.json、不启服务、不联网
//    （模型 HTTP 一律由 globalThis.fetch 替身拦截并计数，URL 不符即断言失败）；os.tmpdir() 只作隔离。
//    测试进程内所有存储路径（messages/memory/state/store/legacy/p5）均指向临时目录，不写仓库 data/。
// 9) 挂载（接线后）：把本文件加入 package.json 的 test:p5（本文件不改 package.json）。
//
// ============================== 冻结反例清单（7 条 = 5 红 + 2 绿，基线 0ecfe72） ==============================
//   0) 生产接线点存在（红）：emotion.js 被 L1/L2/L3 生产模块 import 且实际调用 deriveEmotion(；
//      chat 链路生产代码出现 `emotion.updated` 事件字面量
//   1) 回复后情绪可观测（红）：真实 POST /api/chat → 恰 1 个 emotion.updated，payload 形状正确、
//      turnId 对齐、basis:'rule'，且事件在 turn.completed 之后
//   2) 明确情绪 → 对应柱（红）：4 条冻结样例经真实链路 → primary 命中 + intensity>0.5 + basis:'rule'
//   3) 中性/否定不误报（红）：中性 → 平静柱或低强度；'我不开心' 不得误报「开心」高强度
//   4) 重放确定性（红）：同一 turn 重放 → emotion.updated 再发一次，emotion 与首次深相等，且不重复调模型
//   5) 既有结构护栏（现在应绿）：SSE 分块/字段集/顺序/delta 拼接/消息读回键集与内容不变
//   6) 架构护栏（现在应绿）：无新增跨级边、无 unclassified、无 shared-contract 违约、双图不超棘轮
// =========================================================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');

// ---------------- 隔离环境（真实路由 + 真实存储，全部落临时目录；模型 HTTP 由替身拦截） ----------------
const OWNER = 'ds-wire-e1-owner';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-wire-e1-chat-'));
Object.assign(process.env, {
  STORE_BACKEND: 'json',
  STORE_DATA_DIR: path.join(tmp, 'store'),
  LEGACY_STORE_DIR: path.join(tmp, 'legacy'),
  TOMORROW_MESSAGES_PATH: path.join(tmp, 'messages.json'),
  TOMORROW_MEMORY_PATH: path.join(tmp, 'memory.json'),
  TOMORROW_STATE_PATH: path.join(tmp, 'tomorrow-state.json'),
  P5_STORE_PATH: path.join(tmp, 'p5.sqlite'),
  TOMORROW_DEMO_ACTOR: OWNER,
  P5_SESSION_SECRET: 'ds-wire-e1-chat-secret',
  TOMORROW_DEMO_SESSION: '1',
  SCHEDULER_ENABLED: '0',
  REAL_MODEL_ENABLED: '1',
  TOMORROW_EXTRACT_MODEL: '0',
  DEEPSEEK_BASE_URL: 'https://provider.invalid',
  DEEPSEEK_API_KEY: 'sk-wire-e1-stub',
});
// 显式关掉会改变事件集合/外部调用的旁路能力，保证本文件基线可复现。
delete process.env.TOMORROW_AUTHN_ENABLED;
delete process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED;
delete process.env.TOMORROW_BILLING_ENABLED;
for (const dir of [process.env.STORE_DATA_DIR, process.env.LEGACY_STORE_DIR]) {
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch (_) {
    /* ignore */
  }
}

// 真实 app 路由经 '@/' 别名与 next/server 解析；测试进程内挂解析钩子（与 chat-context-provider.test.mjs 同法）。
const hook = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'next/server') {
      return { url: pathToFileURL(path.join(ROOT, 'node_modules', 'next', 'server.js')).href, shortCircuit: true };
    }
    if (specifier.startsWith('@/')) {
      const base = path.join(ROOT, specifier.slice(2));
      for (const candidate of [base, base + '.js', path.join(base, 'index.js')]) {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          return { url: pathToFileURL(candidate).href, shortCircuit: true };
        }
      }
    }
    return next(specifier, context);
  },
});

test.after(() => {
  try {
    hook.deregister();
  } catch (_) {
    /* ignore */
  }
  try {
    fs.rmSync(tmp, { recursive: true, force: true });
  } catch (_) {
    /* ignore */
  }
});

// ---------------- 生产链与既有模块（真实导入，不做替身；模型 HTTP 除外） ----------------
const { issueSession } = await import('../p5/auth.js');
const { createMessageStore } = await import('./messageStore.js');
const { EMOTION_PILLARS, deriveEmotion } = await import('./emotion.js');
const { POST } = await import('../../app/api/chat/route.js');

const TOKEN = issueSession(OWNER);
assert.equal(typeof TOKEN, 'string', '夹具：P5_SESSION_SECRET 已配置，issueSession 必须能签发会话');

// ---------------- 冻结坐标（契约的一部分） ----------------
const MODEL_BASE = 'https://provider.invalid/chat/completions';
// 模型替身固定回复「收到。」——中性文本；若实现误用助手回复推导情绪，第 2 组明确样例必红。
const ASSISTANT_TEXT = '收到。';
const EMOTION_EVENT = 'emotion.updated';
// E1 规则轨冻结样例（与 ds-e1-emotion.test.mjs 的明确情绪样例同源）。
const CLEAR_SAMPLES = Object.freeze([
  Object.freeze(['太开心了！', '开心']),
  Object.freeze(['最近好焦虑', '焦虑']),
  Object.freeze(['真是气死我了', '生气']),
  Object.freeze(['好期待明天的旅行', '期待']),
]);
const NEUTRAL_SAMPLES = Object.freeze(['今天星期三，我吃了米饭', '帮我查一下明天的天气']);
const NEGATED = '我不开心';

// ---------------- 通用助手（失败时给「待接线」人话，不得只是 JSON/语法噪音） ----------------
const preview = (value, max = 500) => {
  try {
    const text = typeof value === 'string' ? value : JSON.stringify(value);
    if (text === undefined) return String(value);
    return text.length > max ? text.slice(0, max) + '…' : text;
  } catch (_) {
    return String(value);
  }
};
const firstLine = (error) => String((error && error.message) || error).split('\n')[0].slice(0, 300);

// SSE 解析：冻结格式 `event: <name>\ndata: <json>\n\n`（data 中的换行由 JSON.stringify 转义，必为单行）。
function parseSse(raw) {
  const events = [];
  for (const chunk of String(raw).split('\n\n')) {
    if (!chunk.trim()) continue;
    const lines = chunk.split('\n');
    const eventLine = lines.find((line) => line.startsWith('event: '));
    const dataLine = lines.find((line) => line.startsWith('data: '));
    let data;
    try {
      data = dataLine === undefined ? undefined : JSON.parse(dataLine.slice('data: '.length));
    } catch (error) {
      assert.fail('❌ SSE 数据行不是合法 JSON（既有分块契约被破坏）：' + firstLine(error) + '；块=' + preview(chunk));
    }
    events.push({
      chunk,
      event: eventLine === undefined ? null : eventLine.slice('event: '.length),
      data,
    });
  }
  return events;
}

// 模型替身：记录每次 fetch 调用（URL + 请求体）；URL 不符即断言失败（防止实现偷偷联网）。
let serial = 0;
function stubModel(t) {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(String(url), MODEL_BASE, '❌ 本文件只允许被拦截的模型替身（不得真联网）：实际 URL=' + preview(url));
    let body = null;
    try {
      body = options && typeof options.body === 'string' ? JSON.parse(options.body) : null;
    } catch (_) {
      body = options ? options.body : null;
    }
    calls.push({ url: String(url), body });
    return new Response(JSON.stringify({ choices: [{ message: { content: ASSISTANT_TEXT } }] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  });
  return calls;
}

// 真实 POST /api/chat：只走 owner 会话 + 真实 handler/SSE/存储；返回解析后的事件与读回所需坐标。
async function chat(text, { tag = 'conv', conversationId, turnId } = {}) {
  const conv = conversationId || 'wire-e1-' + tag + '-' + ++serial;
  const tid = turnId || 'wire-e1-turn-' + ++serial;
  const response = await POST(new Request('http://local/api/chat', {
    method: 'POST',
    headers: { 'x-p5-session': TOKEN, 'content-type': 'application/json' },
    body: JSON.stringify({ text, conversationId: conv, turnId: tid, noTools: true }),
  }));
  const raw = await response.text();
  assert.equal(
    response.status,
    200,
    '❌ 夹具：POST /api/chat 应 200（真实链路失败时本文件无法验接线）；status=' + response.status + ' body=' + preview(raw),
  );
  return { response, raw, events: parseSse(raw), conversationId: conv, turnId: tid };
}

const emotionEventsOf = (events) => events.filter((item) => item.event === EMOTION_EVENT);

// emotion 向量形状校验（E1 契约在接线层的复述；shape 不符时给可读断言）。
function assertEmotionShape(emotion, label) {
  assert.ok(
    emotion && typeof emotion === 'object' && !Array.isArray(emotion),
    '❌ ' + label + '：emotion 必须是对象，实际=' + preview(emotion),
  );
  assert.equal(typeof emotion.primary, 'string', '❌ ' + label + '：emotion.primary 必须是字符串，实际=' + preview(emotion.primary));
  assert.ok(
    EMOTION_PILLARS.includes(emotion.primary),
    '❌ ' + label + '：emotion.primary 必须 ∈ EMOTION_PILLARS（18 柱），实际=' + preview(emotion.primary),
  );
  assert.equal(typeof emotion.intensity, 'number', '❌ ' + label + '：emotion.intensity 必须是 number，实际=' + preview(emotion.intensity));
  assert.ok(Number.isFinite(emotion.intensity), '❌ ' + label + '：emotion.intensity 必须是有限数，实际=' + preview(emotion.intensity));
  assert.ok(
    emotion.intensity >= 0 && emotion.intensity <= 1,
    '❌ ' + label + '：emotion.intensity 必须 ∈ [0,1]，实际=' + preview(emotion.intensity),
  );
  if (emotion.secondary !== undefined) {
    assert.equal(typeof emotion.secondary, 'string', '❌ ' + label + '：emotion.secondary 若存在必须是字符串，实际=' + preview(emotion.secondary));
    assert.ok(
      EMOTION_PILLARS.includes(emotion.secondary),
      '❌ ' + label + '：emotion.secondary 若存在必须 ∈ EMOTION_PILLARS，实际=' + preview(emotion.secondary),
    );
    assert.notEqual(emotion.secondary, emotion.primary, '❌ ' + label + '：emotion.secondary 必须 ≠ primary');
  }
  return emotion;
}

// emotion.updated 的单事件契约：恰一条、payload 形状/来源/时机正确，返回 { payload, index }。
function assertEmotionUpdated(events, turnId, label) {
  const matched = emotionEventsOf(events);
  assert.equal(
    matched.length,
    1,
    '❌ ' + label + '：每轮成功回复必须恰好 1 个 `' + EMOTION_EVENT + '` 事件（既有时序里 turn.completed 后可跟后置事件），' +
      '实际=' + matched.length + '；事件类型序列=' + preview(events.map((item) => item.event)),
  );
  const payload = matched[0].data;
  assert.ok(
    payload && typeof payload === 'object' && !Array.isArray(payload),
    '❌ ' + label + '：' + EMOTION_EVENT + ' 的 data 必须是对象，实际=' + preview(payload),
  );
  assert.equal(
    payload.turnId,
    turnId,
    '❌ ' + label + '：' + EMOTION_EVENT + ' 必须携带本轮 turnId（' + turnId + '），实际=' + preview(payload.turnId),
  );
  assert.equal(
    payload.basis,
    'rule',
    '❌ ' + label + '：本轮未注入模型端口，情绪必须走 E1 规则轨 basis:"rule"，实际=' + preview(payload.basis),
  );
  assertEmotionShape(payload.emotion, label);
  // 时机：必须在既有 turn.completed 之后（回复已保存完成）。
  const completedIndex = events.findIndex((item) => item.event === 'turn.completed');
  assert.ok(completedIndex >= 0, '❌ ' + label + '：既有 turn.completed 事件缺失，无法判定情绪时机');
  const emotionIndex = events.indexOf(matched[0]);
  assert.ok(
    emotionIndex > completedIndex,
    '❌ ' + label + '：' + EMOTION_EVENT + ' 必须在 turn.completed 之后发出（回复保存成功后），' +
      '实际位置=' + emotionIndex + ' completed=' + completedIndex,
  );
  return { payload, index: emotionIndex };
}

// ==================================================================================
// 0) 生产接线点存在：emotion.js 被生产 runtime 模块 import + 调用；chat 链路出现事件字面量
// ==================================================================================
test('WIRE-E1-0 生产接线点存在（红）：emotion.js 被 L1/L2/L3 生产模块 import 并调用，chat 链路出现 emotion.updated', async () => {
  const { runtimeSources } = await import('./archtest/importGraph.mjs');
  const { classify } = await import('./archtest/fiveLayers.mjs');

  // 生产 runtime 文件（runtimeSources 已排除 *.test.* 等测试文件；本文件不会被计入）。
  const sources = new Map();
  for (const rel of runtimeSources(ROOT)) {
    if (!(rel.startsWith('server/tomorrow/') || rel.startsWith('app/api/'))) continue;
    try {
      sources.set(rel, fs.readFileSync(path.join(ROOT, rel), 'utf8'));
    } catch (_) {
      /* 不可读文件不参与静态断言 */
    }
  }

  // 1) 找出所有 import emotion.js 的生产模块（静态 import / export from / 动态 import / require 均覆盖）。
  const importers = [];
  const importSpecsOf = (source) => [
    ...source.matchAll(/(?:from\s*|import\s*\(\s*|require\s*\(\s*)['"]([^'"]+)['"]/g),
  ].map((match) => match[1].replace(/^@\//, ''));
  for (const [rel, source] of sources) {
    const hits = importSpecsOf(source).filter((spec) => /(?:^|\/)emotion(?:\.js)?$/.test(spec));
    if (hits.length) importers.push({ rel, source, hits });
  }
  assert.ok(
    importers.length > 0,
    '❌ 待接线：server/tomorrow/emotion.js 未被任何生产 runtime 模块 import（deriveEmotion 目前只有测试调用）。' +
      '需在 chat 链路按文件头契约接线：由 L1/L2/L3 模块 import 并调用 deriveEmotion，' +
      '再经 SSE 新事件 `' + EMOTION_EVENT + '` 输出。已扫描生产文件 ' + sources.size + ' 个，命中 0。',
  );

  // 2) 架构红线：import 方必须与 emotion.js 的 L2 相邻（L1/L2/L3），不得 L4/L5 直连（会新增跨级边）。
  for (const { rel } of importers) {
    const layer = classify(rel, true);
    assert.notEqual(
      layer,
      'unclassified',
      '❌ 接线护栏：' + rel + ' 未归层；新增模块须在 server/tomorrow/archtest/fiveLayers.mjs 的 ' +
        'additions（或 completeMap）登记，否则 archtest/fiveLayers.test.mjs 会红、全量基线被破坏。',
    );
    assert.equal(typeof layer, 'number', '❌ 接线护栏：' + rel + ' 的层归属应为数字，实际=' + preview(layer));
    assert.ok(
      Math.abs(layer - 2) <= 1,
      '❌ 接线护栏：' + rel + ' 归 L' + layer + '，距 emotion.js（L2）≥2 层，会新增跨级边并被 archtest 门禁拒绝。' +
        '不得在 L4 application/chat.js 或 L5 app/api/chat/route.js 直接 import emotion.js；请经 L3 桥接',
    );
  }

  // 3) 接线必须是真实调用（只 import 不调用 = 未生效）。
  const callers = importers.filter(({ source }) => /deriveEmotion\s*\(/.test(source));
  assert.ok(
    callers.length > 0,
    '❌ 待接线：import 了 emotion.js 但生产代码没有调用 deriveEmotion(。实际 importer=' +
      preview(importers.map(({ rel }) => rel)),
  );

  // 4) 输出事件名必须出现在生产代码（前端按 `emotion.updated` 监听；不得改名）。
  const emitters = [...sources].filter(([, source]) => source.includes(EMOTION_EVENT)).map(([rel]) => rel);
  assert.ok(
    emitters.length > 0,
    '❌ 待接线：chat 链路生产代码未出现 SSE 事件名 `' + EMOTION_EVENT + '`。' +
      '需在 turn.completed 之后 emit(\'' + EMOTION_EVENT + '\', { turnId, basis:\'rule\', emotion })。',
  );
});

// ==================================================================================
// 1) 回复后情绪可观测：真实 POST /api/chat → 恰 1 个 emotion.updated，形状/来源/时机正确
// ==================================================================================
test('WIRE-E1-1 回复后情绪可观测（红）：真实 POST /api/chat 恰 1 个 emotion.updated，payload 正确且在 turn.completed 之后', async (t) => {
  const calls = stubModel(t);
  const { response, events, turnId } = await chat('太开心了！', { tag: 'observable' });

  // 响应仍是既有 SSE 流（路由层不破）。
  assert.equal(response.status, 200, '❌ 路由响应必须仍为 200');
  assert.match(
    String(response.headers.get('content-type') || ''),
    /^text\/event-stream/,
    '❌ 路由响应 Content-Type 必须仍为 text/event-stream，实际=' + preview(response.headers.get('content-type')),
  );
  assert.equal(calls.length, 1, '❌ 夹具：固定回复只应触发恰好 1 次模型请求，实际=' + calls.length);

  // 每个 SSE 块必须是冻结的两行格式。
  for (const item of events) {
    assert.match(
      item.chunk,
      /^event: [A-Za-z][A-Za-z0-9._-]*\ndata: \{/,
      '❌ 既有 SSE 分块格式被破坏（必须 event: X\\ndata: {json}）：' + preview(item.chunk),
    );
  }

  // 情绪事件：恰一条、payload 合法、且时点在 turn.completed 之后。
  assertEmotionUpdated(events, turnId, '回复后情绪可观测（太开心了！）');
});

// ==================================================================================
// 2) 明确情绪 → 对应柱：E1 规则轨冻结样例经真实链路逐条命中
// ==================================================================================
test('WIRE-E1-2 明确情绪 → 对应柱（红）：4 条冻结样例经真实链路命中 + intensity>0.5 + basis:"rule"', async (t) => {
  const calls = stubModel(t);
  for (const [text, pillar] of CLEAR_SAMPLES) {
    const { events, turnId } = await chat(text, { tag: 'clear' });
    const { payload } = assertEmotionUpdated(events, turnId, '明确情绪（' + text + '）');
    assert.equal(
      payload.emotion.primary,
      pillar,
      '❌ 明确情绪（' + text + '）：primary 应为「' + pillar + '」（情绪必须从本轮用户原文推导，' +
        '不得用助手回复「' + ASSISTANT_TEXT + '」代替），实际=' + preview(payload.emotion.primary),
    );
    assert.ok(
      payload.emotion.intensity > 0.5,
      '❌ 明确情绪（' + text + '）：明确情绪 intensity 应 >0.5 才能驱动前端形象，实际=' + preview(payload.emotion.intensity),
    );
  }
  assert.equal(
    calls.length,
    CLEAR_SAMPLES.length,
    '❌ 夹具：每条消息应恰好 1 次模型请求，实际=' + calls.length + '（期望 ' + CLEAR_SAMPLES.length + '）',
  );
});

// ==================================================================================
// 3) 中性/否定不误报：中性 → 平静或低强度；否定不得误报正向柱高强度
// ==================================================================================
test('WIRE-E1-3 中性/否定不误报（红）：中性 → 平静或低强度；\'我不开心\' 不得误报「开心」高强度', async (t) => {
  stubModel(t);
  for (const text of NEUTRAL_SAMPLES) {
    const { events, turnId } = await chat(text, { tag: 'neutral' });
    const { payload } = assertEmotionUpdated(events, turnId, '中性文本（' + text + '）');
    assert.ok(
      payload.emotion.primary === '平静' || payload.emotion.intensity <= 0.5,
      '❌ 中性文本（' + text + '）：必须 平静柱 或 intensity≤0.5（不误报），实际 primary=' +
        preview(payload.emotion.primary) + ' intensity=' + preview(payload.emotion.intensity),
    );
  }

  const negated = await chat(NEGATED, { tag: 'negated' });
  const { payload } = assertEmotionUpdated(negated.events, negated.turnId, '否定文本（' + NEGATED + '）');
  assert.ok(
    !(payload.emotion.primary === '开心' && payload.emotion.intensity > 0.5),
    '❌ 否定文本（' + NEGATED + '）：不得把否定语义当正向情绪（primary 不得为「开心」且 intensity>0.5），实际=' +
      preview(payload.emotion),
  );
});

// ==================================================================================
// 4) 重放确定性：同一 turn 重放 → emotion.updated 再发一次且 emotion 深相等，且不重复调模型
// ==================================================================================
test('WIRE-E1-4 重放确定性（红）：同一 turn 重放恰再发一次 emotion.updated，emotion 与首次深相等', async (t) => {
  const calls = stubModel(t);
  const text = '好期待明天的旅行';
  const conversationId = 'wire-e1-replay-conv';
  const turnId = 'wire-e1-replay-turn';

  const first = await chat(text, { conversationId, turnId });
  const firstEmotion = assertEmotionUpdated(first.events, turnId, '重放·首次生成');
  const firstCompleted = first.events.find((item) => item.event === 'turn.completed');
  assert.ok(firstCompleted, '❌ 重放·首次生成：既有 turn.completed 缺失');
  assert.equal(
    firstCompleted.data.replayed,
    undefined,
    '❌ 夹具：首次生成不得标记 replayed（实际=' + preview(firstCompleted.data.replayed) + '）',
  );

  const second = await chat(text, { conversationId, turnId });
  const secondCompleted = second.events.find((item) => item.event === 'turn.completed');
  assert.ok(secondCompleted, '❌ 重放：既有 turn.completed 缺失');
  assert.equal(
    secondCompleted.data.replayed,
    true,
    '❌ 夹具：同一 turn 二次提交必须走既有 replay 分支（replayed:true），实际=' + preview(secondCompleted.data.replayed),
  );
  assert.equal(calls.length, 1, '❌ 重放不得重复调用模型（既有 replay 语义），实际模型请求=' + calls.length);

  const secondEmotion = assertEmotionUpdated(second.events, turnId, '重放·第二次（replay）');
  assert.deepEqual(
    secondEmotion.payload.emotion,
    firstEmotion.payload.emotion,
    '❌ 重放确定性：同一 turn 重放的情绪向量必须与首次深相等（规则轨无随机/无隐藏状态）。' +
      '首次=' + preview(firstEmotion.payload.emotion) + '；重放=' + preview(secondEmotion.payload.emotion),
  );
});

// ==================================================================================
// 5) 既有结构护栏（现在应绿）：SSE 分块/字段集/顺序/delta 拼接 + messageStore 读回全不变
// ==================================================================================
test('WIRE-E1-5 既有结构护栏（现在应绿）：SSE 分块/字段集/顺序/delta 拼接/消息读回键集与内容不变', async (t) => {
  const calls = stubModel(t);
  const text = '今天星期三，我吃了米饭';
  const { response, events, conversationId, turnId } = await chat(text, { tag: 'guard' });

  // 5.0 路由响应头与分块格式不变。
  assert.equal(response.status, 200, '❌ 既有：POST /api/chat 应仍 200');
  assert.equal(
    response.headers.get('content-type'),
    'text/event-stream; charset=utf-8',
    '❌ 既有：Content-Type 必须仍为 text/event-stream; charset=utf-8，实际=' + preview(response.headers.get('content-type')),
  );
  assert.equal(
    response.headers.get('cache-control'),
    'private, no-store, no-transform',
    '❌ 既有：Cache-Control 必须仍为 private, no-store, no-transform，实际=' + preview(response.headers.get('cache-control')),
  );
  assert.equal(calls.length, 1, '❌ 夹具：固定回复只应触发恰好 1 次模型请求，实际=' + calls.length);

  // 5.1 既有事件类型序列不变（新情绪事件允许，但不得替换/删除/重排既有事件）。
  const ALLOWED = ['turn.started', 'message.delta', 'turn.completed', EMOTION_EVENT];
  for (const item of events) {
    assert.ok(
      ALLOWED.includes(item.event),
      '❌ 既有结构：出现约定外事件类型 ' + preview(item.event) + '（联调前端只识别既有事件 + ' + EMOTION_EVENT + '）',
    );
  }
  const legacy = events.filter((item) => item.event !== EMOTION_EVENT);
  const deltaCount = legacy.filter((item) => item.event === 'message.delta').length;
  assert.ok(deltaCount > 0, '❌ 既有结构：message.delta 至少 1 条（流式回复不得消失）');
  assert.deepEqual(
    legacy.map((item) => item.event),
    ['turn.started', ...Array(deltaCount).fill('message.delta'), 'turn.completed'],
    '❌ 既有结构：事件相对顺序必须仍是 turn.started → message.delta… → turn.completed，实际=' +
      preview(legacy.map((item) => item.event)),
  );

  // 5.2 turn.started 顶层字段集与值语义不变。
  const started = legacy[0].data;
  assert.deepEqual(
    Object.keys(started).sort(),
    ['memories', 'model', 'turnId', 'userMessageId'],
    '❌ 既有结构：turn.started 顶层字段集必须仍恰为 {turnId, model, memories, userMessageId}，实际=' +
      preview(Object.keys(started).sort()),
  );
  assert.equal(started.turnId, turnId, '❌ 既有结构：turn.started.turnId 必须等于本轮 turnId');
  assert.equal(started.userMessageId, 'user-' + turnId, '❌ 既有结构：turn.started.userMessageId 必须仍为 user-<turnId>');
  assert.equal(started.model.provider, 'deepseek', '❌ 既有结构：turn.started.model.provider 必须仍为 deepseek');
  assert.equal(started.model.requestMode, 'real', '❌ 既有结构：真实模型替身路径 requestMode 必须仍为 real');

  // 5.3 message.delta 顶层字段集不变，且拼接 === 已存助手正文。
  const deltas = legacy.filter((item) => item.event === 'message.delta');
  for (const item of deltas) {
    assert.deepEqual(
      Object.keys(item.data).sort(),
      ['delta'],
      '❌ 既有结构：message.delta 顶层字段集必须仍恰为 {delta}，实际=' + preview(Object.keys(item.data).sort()),
    );
  }
  assert.equal(
    deltas.map((item) => item.data.delta).join(''),
    ASSISTANT_TEXT,
    '❌ 既有结构：message.delta 拼接必须仍等于助手正文「' + ASSISTANT_TEXT + '」',
  );

  // 5.4 turn.completed 顶层字段集与值语义不变。
  const completed = legacy[legacy.length - 1].data;
  assert.deepEqual(
    Object.keys(completed).sort(),
    ['chars', 'messageId', 'model', 'tools', 'turnId'],
    '❌ 既有结构：turn.completed 顶层字段集必须仍恰为 {turnId, messageId, model, chars, tools}' +
      '（情绪走新事件，不得改既有事件字段），实际=' + preview(Object.keys(completed).sort()),
  );
  assert.equal(completed.turnId, turnId, '❌ 既有结构：turn.completed.turnId 必须等于本轮 turnId');
  assert.equal(completed.messageId, 'assistant-' + turnId, '❌ 既有结构：turn.completed.messageId 必须仍为 assistant-<turnId>');
  assert.equal(completed.chars, ASSISTANT_TEXT.length, '❌ 既有结构：turn.completed.chars 必须仍等于助手正文长度');
  assert.deepEqual(completed.tools, [], '❌ 既有结构：turn.completed.tools 必须仍为空数组（noTools 路径）');
  assert.equal(completed.model.requestMode, 'real', '❌ 既有结构：turn.completed.model.requestMode 必须仍为 real');

  // 5.5 消息存储读回不变：恰 2 条、键集不含情绪字段、id/seq/role/text/mode 语义不变。
  const listed = createMessageStore().list({ actor: OWNER, conversationId });
  assert.equal(listed.ok, true, '❌ 既有结构：messageStore.list 必须成功，实际=' + preview(listed));
  const items = listed.items.slice().sort((left, right) => left.seq - right.seq);
  assert.equal(items.length, 2, '❌ 既有结构：一轮对话必须仍恰 2 条消息（user/assistant），实际=' + preview(items.map((item) => item.role)));
  const [user, assistant] = items;
  assert.deepEqual(
    Object.keys(user).sort(),
    ['id', 'role', 'seq', 'text', 'ts'],
    '❌ 既有结构：用户消息键集必须仍为 {id, role, text, ts, seq}（不得持久化情绪），实际=' + preview(Object.keys(user).sort()),
  );
  assert.deepEqual(
    Object.keys(assistant).sort(),
    ['id', 'mode', 'role', 'seq', 'text', 'ts'],
    '❌ 既有结构：助手消息键集必须仍为 {id, role, text, ts, mode, seq}（不得持久化情绪），实际=' + preview(Object.keys(assistant).sort()),
  );
  assert.equal(user.id, 'user-' + turnId, '❌ 既有结构：用户消息 id 必须仍为 user-<turnId>');
  assert.equal(user.role, 'user', '❌ 既有结构：首条消息 role 必须仍为 user');
  assert.equal(user.text, text, '❌ 既有结构：用户消息正文必须仍等于输入原文');
  assert.equal(user.seq, 1, '❌ 既有结构：用户消息 seq 必须仍为 1');
  assert.equal(assistant.id, 'assistant-' + turnId, '❌ 既有结构：助手消息 id 必须仍为 assistant-<turnId>');
  assert.equal(assistant.role, 'assistant', '❌ 既有结构：第二条消息 role 必须仍为 assistant');
  assert.equal(assistant.text, ASSISTANT_TEXT, '❌ 既有结构：助手消息正文必须仍等于模型正文');
  assert.equal(assistant.mode, 'real', '❌ 既有结构：助手消息 mode 必须仍为 real');
  assert.equal(assistant.seq, 2, '❌ 既有结构：助手消息 seq 必须仍为 2');
  for (const item of items) {
    assert.ok(Number.isFinite(Date.parse(item.ts)), '❌ 既有结构：消息 ts 必须仍是可解析时间戳，实际=' + preview(item.ts));
    assert.equal('emotion' in item, false, '❌ 既有结构：消息存储不得新增 emotion 字段（情绪只走 SSE 事件，不写历史）');
  }
});

// ==================================================================================
// 6) 架构护栏（现在应绿）：无新增跨级边 / 无 unclassified / 无 shared-contract 违约 / 双图不超棘轮
// ==================================================================================
test('WIRE-E1-6 架构护栏（现在应绿）：接线不新增跨级边、不新增未归层、不违约共享契约、双图不超棘轮', async () => {
  const five = await import('./archtest/fiveLayers.mjs');

  let result;
  try {
    result = five.scan();
  } catch (error) {
    assert.fail('夹具：无法扫描架构图（本文件不改产品代码）：' + firstLine(error));
  }

  // 6.1 逐边白名单：不得新增跨级边（archtest 门禁的核心，接线必须走相邻层）。
  const knownPath = path.join(HERE, 'archtest', 'legacy-cross-edges.txt');
  const known = fs.readFileSync(knownPath, 'utf8').split(/\r?\n/).map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'));
  const { added } = five.compareBaseline(known, five.baselineLines(result));
  assert.deepEqual(
    added,
    [],
    '❌ 接线护栏：接线新增了跨级边（archtest/fiveLayers 门禁会红、全量基线被破坏）。新增边=\n' + preview(added),
  );

  // 6.2 不得新增未归层模块 / 不得违反 shared-contract 依赖方向。
  assert.deepEqual(result.unclassified, [], '❌ 接线护栏：存在未归层模块（需在 fiveLayers additions/completeMap 登记）=' + preview(result.unclassified));
  assert.deepEqual(result.contractImports, [], '❌ 接线护栏：shared-contract 模块反向依赖其它层=' + preview(result.contractImports));

  // 6.3 双图棘轮：不得超上限（只减不增）。
  assert.ok(
    result.originalScope.length <= five.target,
    '❌ 接线护栏：原范围补图 ' + result.originalScope.length + ' 超过棘轮上限 ' + five.target,
  );
  assert.ok(
    result.complete.length <= five.completeTarget,
    '❌ 接线护栏：完整运行时图 ' + result.complete.length + ' 超过棘轮上限 ' + five.completeTarget,
  );

  // 6.4 自检：E1 判定模块仍可独立调用（接线不得改写/降级 emotion.js 的既有导出）。
  const direct = deriveEmotion({ actor: OWNER, text: '太开心了！', now: '2026-12-02T12:00:00.000Z' });
  assert.equal(direct.ok, true, '❌ 接线护栏：emotion.js 的 deriveEmotion 独立调用必须仍成功，实际=' + preview(direct));
  assert.equal(direct.emotion.primary, '开心', '❌ 接线护栏：emotion.js 规则轨不得因接线被改写，实际=' + preview(direct.emotion));
  assert.equal(direct.basis, 'rule', '❌ 接线护栏：独立调用必须仍走 rule 轨，实际=' + preview(direct.basis));
});
