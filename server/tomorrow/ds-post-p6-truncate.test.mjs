// ds-post-p6-truncate.test.mjs —— 收敛后 B/C 组 DSH 冻结反例（TDD 红灯）：P6 强制截断接线（实现有、生产零调用）
// 基线：5aa5294（全量 1794 绿；27 组冻结反例 23 绿 + 4 红[post A/H]）。
// 用途：TDD 红灯——现在应失败：server/tomorrow/textTruncate.js 已有 P6 实现与单测（textTruncate.test.mjs 全绿，
//       导出 P6_MAX_BYTES / escapedBytesOf / truncateMiddle），但全仓【生产代码零引用】（仅测试与 public 说明页）；
//       即 1MiB 保护没有进入真实链路——feed 卡片文本与 chat 上下文里 >1MiB 文本会原样进入下游（前端/模型请求体）。
//       Codex 按本文件头契约接线后，同一命令应转绿。本文件只冻结验收口径：
//       只写测试文件，不改产品代码、不改 package.json、不启服务、不联网、不写仓库 data/。
//
// 【目标行为（P6 · 强制截断接线）】1MiB 截断保护接进真实链路：feed/投影/喂模型 前的长文本统一截断
//   （头 60% + 尾 40%），超长输入不再直接进下游（防卡崩）；截断带显式标记（…（中间省略 N 字符）…），
//   且截断发生时可观测（标记字段/计数）。
//
// 【现状（只读确认 @5aa5294 / HEAD ed57a2a）——为什么本文件现在应红】
//   · textTruncate.js 的 truncateMiddle 已实现且单测绿，但 truncateMiddle/textTruncate 在 server/ 与 app/ 下零引用；
//   · feed 链路 readTodayFeed → readJudgedFeed → feedResponse → presentTask 没有截断：task.description /
//     result.evidence.sourceText / quotes / uncertainties 超 1MiB 时原样进入 body.items；
//   · chat 链路 prepareReply → fitChatContext 没有截断：persona / memory 动态段超 1MiB 时原样进入
//     result.messages（lib/llm 请求体），1MiB 保护不生效。
//   因此 0/b 组绿（既有纯函数 + 不误伤护栏），a/c/d/e/f 组红（缺接线）→ 部分红。
//
// 【冻结契约（Codex 按此接线；本文件是 P6 接线的唯一验收口径）】
// 0) 复用既有实现，不另发明：
//    server/tomorrow/textTruncate.js 已导出 P6_MAX_BYTES=1048576 / escapedBytesOf(s) / truncateMiddle(text, maxBytes=P6_MAX_BYTES)。
//    上限口径 = 「JSON 转义后字节」= escapedBytesOf(text)，1 MiB = 1024*1024 字节（与既有单测一致）；
//    截断算法 = truncateMiddle：超限 → 头 60% + 显式标记 + 尾 40%，未超限 → 原样返回、truncated:false。
//    标记必须显式且含数字（不静默丢内容）：优先复用 truncateMiddle 的「…（中间省略 N 字符）…」；
//    等价实现须匹配 /…?（中间省略 (\d+) 字符）…?/ 或 /…?\[truncated (\d+) (?:bytes|chars)\]…?/i。
//
// 1) 接线点 1 —— feed 卡片文本组装
//    生产链：app/api/tomorrow/feed/route.js → readTodayFeed → readFeedInputs/readJudgedFeed → feedResponse → presentTask。
//    冻结入口：server/tomorrow/application/feed.js 的 readTodayFeed(actor, stateHeader)。
//    要求：readTodayFeed 返回 { status, body } 给路由前，对 body.items 递归所有字符串文本做 P6 截断——
//          escapedBytesOf(任一字符串) ≤ P6_MAX_BYTES。换言之，下游（前端拿到的 body）读到的是截断后文本，
//          >1MiB 的原文（task.description / brief.sourceText / brief.evidence / uncertainties 等）不再原样透传。
//    可观测：发生截断时 body.truncation 必须存在（形状见 3）；未发生截断时可省略，若带必须 truncated:false。
//    允许在 presentation/readModels 下层（feedResponse/presentTask/presentBrief 等）实现，但 readTodayFeed 的
//    返回值必须满足本契约。分层提示：建议在 application/feed.js（L4→L3 合法）落地；
//    presentation（L5）直接 import textTruncate（L3）会产生 L5->L3 新跨层边，触发 archtest 五层基线（只减不增），不要那样接。
//
// 2) 接线点 2 —— chat 上下文注入
//    生产链：app/api/chat/route.js → beginChat → prepareReply → fitChatContext → lib/llm 请求体。
//    冻结入口：server/tomorrow/memory/chatContext.js 的 fitChatContext({ persona, history, memory, tools })。
//    要求：返回给下层的 result.messages 中每条消息 content（含 persona+memory 拼成的 system 消息整体、
//          每条 history content）必须 escapedBytesOf ≤ P6_MAX_BYTES；下游（lib/llm 请求体）读到的是截断后文本。
//          允许先截断分段文本再拼装，但拼装后的 system 消息整体也必须满足上限（先截 persona/memory 再拼，拼完仍可能超）。
//    可观测：发生截断时 result.truncation 必须存在（形状见 3）；未发生时可省略，若带必须 truncated:false。
//    预算语义不变：本文件不验收 fitInputBudget 的取舍，只要求 ok:true 路径的 messages 已截断（ok:false 路径不冻结报告）。
//
// 3) 可观测报告（两个接线点共用形状，只在发生截断时强制）：
//    truncation = { truncated: true, count: <整数 ≥1，本次被截断的文本段数>,
//                   items?: [ { path: <非空字符串，定位字段>, keptBytes: <非负整数>, droppedBytes: <正整数> } ] }
//    若提供 items：必须是数组且 items.length === count；每项 droppedBytes > 0（不静默丢内容）、keptBytes ≤ P6_MAX_BYTES。
//
// 4) 不误伤（本文件恒绿护栏）：≤1MiB 文本必须原样透传（逐字不变、不插标记、不报截断）；
//    消息数量/角色/顺序不得因接线改变。
//
// 【反例断言（本文件 7 组；接线前预期 0/b 绿，a/c/d/e/f 红 → 5 红 2 绿）】
//   0) 护栏（绿）：textTruncate 既有纯函数契约不变（1MiB / 未超限原样 / 超限头尾+标记/emoji 不切坏）。
//   a) feed 接线（红）：>1MiB 文本进 readTodayFeed 卡片组装 → body.items 所有文本 ≤1MiB、显式标记、
//      中间唯一标记被丢弃（不再原样）、truncation 报告可观测。
//   b) 不误伤（绿）：≤1MiB feed 卡片文本与 chat 上下文逐字透传；chat 消息数量/角色/顺序不变；无截断报告（或 truncated:false）。
//   c) 头 60% + 尾 40%（红）：feed 截断后头/尾唯一标记都在、中间标记被丢，头/尾保留转义字节比 ≈1.5（0.6/0.4 分界可验证）。
//   d) feed 多字节（红）：emoji >1MiB → 截断后 ≤1MiB、带标记、无孤立代理项（不切坏字符边界）。
//   e) chat 接线（红）：persona>1MiB 与 memory 动态段>1MiB → fitChatContext 返回的 messages 已截断 ≤1MiB、
//      带标记、truncation 报告可观测。
//   f) chat 多字节（红）：emoji >1MiB 记忆动态段 → messages 已截断 ≤1MiB、带标记、无孤立代理项。
//
// 运行（仓库根）：node --test server/tomorrow/ds-post-p6-truncate.test.mjs
// 接绿要求（Codex）：实现 1)/2) 接线后把本文件挂进 package.json 的 test:p5 列表（本文件不改 package.json）。
// =========================================================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-post-p6-truncate-'));

// ---- 隔离环境：必须在动态 import 产品模块之前设置（本文件不写仓库 data/、不启定时器、不联网）----
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.P5_STORE_PATH = path.join(dir, 'p5.sqlite');
process.env.TOMORROW_STATE_PATH = path.join(dir, 'tomorrow-state.json');
process.env.TOMORROW_MEMORY_PATH = path.join(dir, 'memory.json');
process.env.TOMORROW_MESSAGES_PATH = path.join(dir, 'messages.json');
process.env.P5_SESSION_SECRET = 'ds-post-p6-truncate-secret';
process.env.SCHEDULER_ENABLED = '0';
process.env.TOMORROW_AUTHN_ENABLED = '0';
delete process.env.TOMORROW_DEMO_ACTOR;
fs.mkdirSync(path.join(dir, 'store'), { recursive: true });
// store/sqlite 的迁移/夹具目录按 process.cwd() 解析：统一从仓库根执行。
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

const toUrl = (rel) => pathToFileURL(path.join(ROOT, rel)).href;
const { truncateMiddle, escapedBytesOf, P6_MAX_BYTES } = await import(toUrl('server/tomorrow/textTruncate.js'));
const { store } = await import(toUrl('server/store/index.js'));
const { readTodayFeed } = await import(toUrl('server/tomorrow/application/feed.js'));
const { fitChatContext } = await import(toUrl('server/tomorrow/memory/chatContext.js'));

// ---- 夹具常量 ----
const ACTOR = 'demo-operator';
const HEAD = '【P6-HEAD-MARK】'; // 头唯一标记（截断后必须保留）
const MID = '【P6-MID-UNIQUE-MARK】'; // 中间唯一标记（超 1MiB 时必被丢弃——证明不是原样透传）
const TAIL = '【P6-TAIL-MARK】'; // 尾唯一标记（截断后必须保留）
// JSON 转义后约 1.2 MiB：远超 P6_MAX_BYTES
const BIG_TEXT = HEAD + 'H'.repeat(700_000) + MID + 'T'.repeat(500_000) + TAIL;
// emoji（代理对，4 转义字节/个）：约 1.14 MiB
const EMOJI_TEXT = '😀'.repeat(300_000);
// 未超限文本（约 200 KiB；用于「不误伤」）
const MEDIUM_TEXT = 'P6 中等文本 ' + 'x'.repeat(200_000);

const FEED_HUGE_ID = 'task-p6-feed-huge';
const FEED_EMOJI_ID = 'task-p6-feed-emoji';
const FEED_SMALL_ID = 'task-p6-feed-small';

// ---- 断言 helpers ----
const preview = (value) => {
  try {
    const text = JSON.stringify(value);
    if (text === undefined) return String(value);
    return text.length > 240 ? text.slice(0, 240) + '…' : text;
  } catch (_) {
    return String(value);
  }
};

// 递归采集字符串（带路径，便于报错定位）
function collectStrings(value, at = '$', out = []) {
  if (typeof value === 'string') out.push({ path: at, text: value });
  else if (Array.isArray(value)) value.forEach((item, i) => collectStrings(item, at + '[' + i + ']', out));
  else if (value && typeof value === 'object') {
    for (const key of Object.keys(value)) collectStrings(value[key], at + '.' + key, out);
  }
  return out;
}

// 契约：下游文本必须 escapedBytesOf ≤ P6_MAX_BYTES（1MiB）
function assertAllStringsWithin(value, label) {
  const strings = collectStrings(value);
  assert.ok(strings.length > 0, label + '：未采集到任何文本（夹具异常）');
  let max = { escaped: -1, path: '' };
  for (const item of strings) {
    const escaped = escapedBytesOf(item.text);
    if (escaped > max.escaped) max = { escaped, path: item.path };
    assert.ok(
      escaped <= P6_MAX_BYTES,
      '❌ 待接线（P6 · ' + label + '）：下游文本 ' + item.path + ' 仍超过 1MiB 上限——escapedBytes=' + escaped +
        ' > ' + P6_MAX_BYTES + '（超长输入原样进入下游；契约要求先 truncateMiddle 再组装/返回，且下游读到的必须是截断后文本）',
    );
  }
  return max;
}

// 冻结的截断标记形态（优先既有 truncateMiddle 标记；允许等价实现）
const MARKER_PATTERNS = [/…?（中间省略 (\d+) 字符）…?/, /…?\[truncated (\d+) (?:bytes|chars)\]…?/i];
function findMarker(text, label) {
  const source = String(text == null ? '' : text);
  for (const pattern of MARKER_PATTERNS) {
    const match = pattern.exec(source);
    if (match) {
      return { index: match.index, end: match.index + match[0].length, dropped: Number(match[1]), raw: match[0] };
    }
  }
  assert.fail(
    '❌ 待接线（P6 · ' + label + '）：截断后文本必须带显式标记（复用 truncateMiddle 的「…（中间省略 N 字符）…」，含被丢数量），' +
      '实际未见标记；文本前 160 字=' + preview(source.slice(0, 160)),
  );
}

// 契约 3：发生截断时的可观测报告
function assertTruncationReport(report, label) {
  assert.ok(
    report && typeof report === 'object' && !Array.isArray(report),
    '❌ 待接线（P6 · ' + label + '）：发生截断时必须带可观测 truncation 报告 ' +
      '{ truncated:true, count:N≥1, items?:[{path,keptBytes,droppedBytes}] }，实际=' + preview(report),
  );
  assert.equal(report.truncated, true, label + '：truncation.truncated 必须为 true，实际=' + preview(report));
  assert.ok(
    Number.isInteger(report.count) && report.count >= 1,
    label + '：truncation.count 必须是 ≥1 的整数（本次截断的文本段数），实际=' + preview(report.count),
  );
  if (report.items !== undefined) {
    assert.ok(Array.isArray(report.items), label + '：truncation.items 若提供必须是数组，实际=' + preview(report.items));
    assert.equal(report.items.length, report.count, label + '：truncation.items.length 必须等于 count');
    report.items.forEach((item, i) => {
      assert.ok(item && typeof item === 'object' && !Array.isArray(item), label + '：truncation.items[' + i + '] 必须是对象');
      assert.equal(typeof item.path, 'string', label + '：truncation.items[' + i + '].path 必须是字符串');
      assert.ok(item.path.trim().length > 0, label + '：truncation.items[' + i + '].path 必须非空（定位被截断字段）');
      if (item.keptBytes !== undefined) {
        assert.ok(
          Number.isInteger(item.keptBytes) && item.keptBytes >= 0 && item.keptBytes <= P6_MAX_BYTES,
          label + '：truncation.items[' + i + '].keptBytes 必须是 ≤1MiB 的非负整数，实际=' + preview(item.keptBytes),
        );
      }
      assert.ok(
        Number.isInteger(item.droppedBytes) && item.droppedBytes > 0,
        label + '：truncation.items[' + i + '].droppedBytes 必须是正整数（不静默丢内容），实际=' + preview(item.droppedBytes),
      );
    });
  }
}

// 多字节字符边界：不得出现孤立代理项（截断只能切在字符边界）
function assertNoLoneSurrogate(text, label) {
  const source = String(text == null ? '' : text);
  for (let i = 0; i < source.length; i += 1) {
    const code = source.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = source.charCodeAt(i + 1);
      assert.ok(
        next >= 0xdc00 && next <= 0xdfff,
        '❌ 多字节字符被切坏（' + label + '）：位置 ' + i + ' 的高位代理后没有低位代理（头尾切割必须按字符边界）',
      );
      i += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      assert.fail('❌ 多字节字符被切坏（' + label + '）：位置 ' + i + ' 出现孤立低位代理（头尾切割必须按字符边界）');
    }
  }
}

// ---- feed 夹具：走真实 store 写入 plan 成果（与 worker 落库路径一致）----
function seedPlanTask(id, description, result) {
  store.tasks.remove(id);
  const created = store.tasks.create({ id, name: 'P6 夹具 ' + id, description, status: 'queued', taskType: 'plan' });
  assert.equal(created.ok, true, '夹具：创建任务失败 ' + preview(created));
  const claimed = store.tasks.claimQueued({ now: Date.now(), leaseMs: 60_000, workerId: 'ds-post-p6', taskId: id });
  assert.ok(claimed && claimed.lease_token, '夹具：任务应可被认领 ' + preview(claimed));
  const finished = store.tasks.finishRun({ taskId: id, leaseToken: claimed.lease_token, status: 'succeeded', result });
  assert.equal(finished.ok, true, '夹具：写入成果失败 ' + preview(finished));
  return id;
}
function cleanupTask(id) {
  try {
    store.tasks.remove(id);
  } catch (_) {
    /* ignore */
  }
}
function seedHugeFeedTask() {
  return seedPlanTask(FEED_HUGE_ID, 'P6 卡片原文 ' + BIG_TEXT, {
    title: 'P6 成果结论',
    items: [{ what: '整理' }],
    uncertainties: [BIG_TEXT],
    evidence: { sourceText: 'P6 来源原文 ' + BIG_TEXT, quotes: ['P6 引文 ' + BIG_TEXT] },
    runId: 'run-p6-huge',
  });
}
function seedEmojiFeedTask() {
  return seedPlanTask(FEED_EMOJI_ID, 'P6 emoji 原文 ' + EMOJI_TEXT, {
    title: 'P6 emoji 结论',
    items: [],
    uncertainties: [EMOJI_TEXT],
    evidence: { sourceText: 'P6 emoji 来源 ' + EMOJI_TEXT, quotes: ['P6 emoji 引文 ' + EMOJI_TEXT] },
    runId: 'run-p6-emoji',
  });
}
// 调用真实服务入口 readTodayFeed（与 feed 路由同一读链），返回 { id, status, body - 已断言 200 }
function readFeedWithTask(id) {
  const result = readTodayFeed(ACTOR);
  assert.ok(result && typeof result === 'object', '夹具：readTodayFeed 必须返回 { status, body }');
  assert.equal(result.status, 200, '夹具：readTodayFeed 应 200，实际=' + preview(result.status));
  const body = result.body;
  assert.ok(body && Array.isArray(body.items), '夹具：feed body.items 必须是数组，实际=' + preview(body));
  const item = body.items.find((entry) => entry && entry.id === id);
  assert.ok(
    item,
    '夹具：超长任务应出现在 feed 卡片中（实际 items=' + preview((body.items || []).map((entry) => entry.id)) + '）；' +
      '若夹具不成立请先修夹具，本断言不替代功能断言',
  );
  return { id, status: result.status, body, item };
}

// 懒加载超大 feed 夹具（a/c 共用一次真实读取，避免重复 judge 开销）
let hugeFeedCache = null;
function getHugeFeed() {
  if (!hugeFeedCache) {
    const id = seedHugeFeedTask();
    hugeFeedCache = readFeedWithTask(id);
  }
  return hugeFeedCache;
}

// ---- chat 夹具：memory 动态段形状与 assembleSystemDynamic 返回一致 ----
const memoryFixture = (text) => ({ text, lean: { text }, included: [], stats: { truncated: false, bytes: escapedBytesOf(text) } });

// =====================================================================================
// 0) 护栏（现在应绿；接线后必须仍绿）：textTruncate 既有纯函数契约不变
// =====================================================================================
test('T-post-P6-0｜护栏（应恒绿）：textTruncate 既有纯函数契约不变（1MiB / 未超限原样 / 超限头尾+标记）', () => {
  assert.equal(P6_MAX_BYTES, 1024 * 1024, 'P6_MAX_BYTES 必须保持 1 MiB');
  const unchanged = truncateMiddle('短文本');
  assert.equal(unchanged.truncated, false, '未超限必须不标记截断');
  assert.equal(unchanged.text, '短文本', '未超限必须原样返回');
  const cut = truncateMiddle('a'.repeat(1000) + 'MIDDLE' + 'z'.repeat(1000), 400);
  assert.equal(cut.truncated, true, '超限必须截断');
  assert.ok(cut.keptBytes <= 400, '截断后保留字节不得超预算');
  findMarker(cut.text, '纯函数 truncateMiddle');
  assert.ok(cut.text.startsWith('a') && cut.text.endsWith('z'), '截断必须保留头与尾');
  const emojiCut = truncateMiddle('😀'.repeat(500), 300);
  assertNoLoneSurrogate(emojiCut.text, '纯函数 truncateMiddle emoji');
});

// =====================================================================================
// b) 不误伤（现在应绿；接线后必须仍绿）：≤1MiB 原样透传 + 结构不变
// =====================================================================================
test('T-post-P6-b｜不误伤（应恒绿）：≤1MiB feed 卡片文本与 chat 上下文逐字透传，消息结构不变', () => {
  // feed：未超限任务文本必须逐字透传（不得误伤、不得插标记）
  const id = seedPlanTask(FEED_SMALL_ID, MEDIUM_TEXT, {
    title: 'P6 小结论',
    items: [{ what: '整理' }],
    uncertainties: [],
    evidence: { sourceText: 'P6 小来源', quotes: ['P6 小引文'] },
    runId: 'run-p6-small',
  });
  try {
    const { body, item } = readFeedWithTask(id);
    assert.equal(item.source, '原文依据：' + MEDIUM_TEXT, '≤1MiB 卡片文本必须原样透传（不得截断/插标记）');
    assert.equal(item.brief.conclusion, 'P6 小结论', '≤1MiB 结论必须原样透传');
    assert.equal(item.brief.source.text, 'P6 小来源', '≤1MiB 来源原文必须原样透传');
    assert.ok(!/中间省略|truncated/i.test(item.source), '未超限文本不得出现截断标记');
    if (body.truncation !== undefined) {
      assert.notEqual(body.truncation.truncated, true, '未发生截断时不得报告 truncated:true，实际=' + preview(body.truncation));
    }
  } finally {
    cleanupTask(id);
  }

  // chat：未超限 persona 必须逐字透传
  const persona = 'P6 短 persona ' + 'y'.repeat(200_000);
  const personaResult = fitChatContext({ persona, history: [], memory: null, tools: undefined });
  assert.equal(personaResult.ok, true, 'chat 短上下文应 ok:true，实际=' + preview(personaResult));
  assert.equal(personaResult.messages.length, 1, 'chat 无历史时应只有 1 条 system 消息');
  assert.equal(personaResult.messages[0].content, persona, '≤1MiB chat 上下文必须原样透传（不得误伤）');
  if (personaResult.truncation !== undefined) {
    assert.notEqual(personaResult.truncation.truncated, true, '未发生截断时不得报告 truncated:true，实际=' + preview(personaResult.truncation));
  }

  // chat：小历史的消息数量/角色/顺序不得因接线改变
  const history = [{ role: 'user', content: '你好' }, { role: 'assistant', content: '在' }];
  const historyResult = fitChatContext({ persona: 'p', history, memory: null, tools: undefined });
  assert.equal(historyResult.ok, true, 'chat 小历史应 ok:true，实际=' + preview(historyResult));
  assert.deepEqual(
    historyResult.messages.map((message) => [message.role, message.content]),
    [['system', 'p'], ['user', '你好'], ['assistant', '在']],
    '接线不得改变消息数量/角色/顺序，实际=' + preview(historyResult.messages),
  );
  if (historyResult.truncation !== undefined) {
    assert.notEqual(historyResult.truncation.truncated, true, '未发生截断时不得报告 truncated:true');
  }
});

// =====================================================================================
// a) feed 接线：>1MiB 文本进卡片组装 → 下游 body.items 全部 ≤1MiB + 标记 + 报告
// =====================================================================================
test('T-post-P6-a｜feed 接线：>1MiB 文本进 readTodayFeed 卡片组装 → 下游文本全部 ≤1MiB、带显式标记、不再原样', () => {
  const feed = getHugeFeed();
  try {
    // 1) 下游产物（feed body.items 递归所有文本）必须全部 ≤1MiB
    const max = assertAllStringsWithin(feed.body.items, 'feed 卡片文本');
    assert.ok(max.escaped > 0, '夹具：应存在被截断过的文本，最大 escaped=' + preview(max.escaped));

    // 2) 不再原样：中间唯一标记必须被丢弃，头尾唯一标记保留
    const source = feed.item.source;
    assert.ok(source.includes(HEAD), 'feed 卡片 source 必须保留头标记（头 60% 保留），实际前 160 字=' + preview(source.slice(0, 160)));
    assert.ok(source.includes(TAIL), 'feed 卡片 source 必须保留尾标记（尾 40% 保留），实际末尾 160 字=' + preview(source.slice(-160)));
    assert.ok(
      !source.includes(MID),
      '❌ 待接线（P6）：feed 卡片 source 仍包含中间唯一标记（>1MiB 原文原样进入下游；截断后中间段必须被丢弃）',
    );

    // 3) 显式截断标记
    findMarker(source, 'feed 卡片 source');

    // 4) 可观测报告（契约 3）
    assertTruncationReport(feed.body.truncation, 'feed body');
  } finally {
    cleanupTask(feed.id);
  }
});

// =====================================================================================
// c) 头 60% + 尾 40%：头尾都保留、中间丢弃，保留字节比 ≈1.5
// =====================================================================================
test('T-post-P6-c｜头 60% + 尾 40%：feed 截断后头/尾标记都在、中间标记被丢，头/尾保留字节比 ≈1.5', () => {
  const feed = getHugeFeed();
  const source = feed.item.source;
  const marker = findMarker(source, 'feed 卡片 source');
  const headSeg = source.slice(0, marker.index);
  const tailSeg = source.slice(marker.end);
  assert.ok(headSeg.includes(HEAD), '头段必须保留头唯一标记（60% 头），实际头段末尾 120 字=' + preview(headSeg.slice(-120)));
  assert.ok(tailSeg.endsWith(TAIL), '尾段必须以尾唯一标记结尾（40% 尾），实际尾段=' + preview(tailSeg));
  assert.ok(!source.includes(MID), '中间唯一标记必须被丢弃（60% + 40% 之间的中间段）');
  assert.ok(marker.dropped > 0, '截断标记必须写明被丢数量（dropped=' + preview(marker.dropped) + '）');
  const headBytes = escapedBytesOf(headSeg);
  const tailBytes = escapedBytesOf(tailSeg);
  assert.ok(headBytes > 64 * 1024 && tailBytes > 32 * 1024, '头尾都必须实际保留可观内容：head=' + headBytes + ' tail=' + tailBytes);
  const ratio = headBytes / tailBytes;
  assert.ok(
    ratio >= 1.35 && ratio <= 1.65,
    '头/尾保留转义字节比应 ≈1.5（头 60% : 尾 40%），实际=' + ratio.toFixed(4) + '（head=' + headBytes + ' tail=' + tailBytes + '）',
  );
});

// =====================================================================================
// d) feed 多字节：emoji 不切坏（字符边界完整）
// =====================================================================================
test('T-post-P6-d｜feed 多字节：emoji >1MiB → 截断后 ≤1MiB、带标记、无孤立代理项', () => {
  const id = seedEmojiFeedTask();
  try {
    const feed = readFeedWithTask(id);
    assertAllStringsWithin(feed.body.items, 'feed emoji 卡片文本');
    findMarker(feed.item.source, 'feed emoji source');
    for (const item of collectStrings(feed.body.items)) {
      assertNoLoneSurrogate(item.text, 'feed emoji ' + item.path);
    }
    assertTruncationReport(feed.body.truncation, 'feed emoji body');
  } finally {
    cleanupTask(id);
  }
});

// =====================================================================================
// e) chat 接线：persona / memory 动态段 >1MiB → 返回给模型的 messages 已截断 + 报告
// =====================================================================================
test('T-post-P6-e｜chat 接线：persona>1MiB 与 memory 动态段>1MiB → fitChatContext 的 messages 已截断 ≤1MiB + 报告', () => {
  // e1：persona（system 消息）超 1MiB
  const personaResult = fitChatContext({ persona: BIG_TEXT, history: [], memory: null, tools: undefined });
  assert.equal(personaResult.ok, true, 'chat persona 用例应 ok:true，实际=' + preview(personaResult));
  assert.equal(personaResult.messages.length, 1, 'chat 无历史时应只有 1 条 system 消息');
  assert.equal(personaResult.messages[0].role, 'system', '消息角色必须保持 system');
  const system = personaResult.messages[0].content;
  assertAllStringsWithin(personaResult.messages.map((message) => message.content), 'chat persona messages');
  findMarker(system, 'chat persona system');
  assert.ok(system.includes(HEAD) && system.includes(TAIL), 'persona 截断必须同时保留头与尾（头 60% + 尾 40%）');
  assert.ok(!system.includes(MID), '❌ 待接线（P6）：chat system 消息仍含中间唯一标记（>1MiB persona 原样进入模型请求）');
  assertTruncationReport(personaResult.truncation, 'chat persona result');

  // e2：memory 动态段（persona + memory 拼成的 system 整体）超 1MiB
  const memory = memoryFixture(BIG_TEXT);
  const memoryResult = fitChatContext({ persona: 'P6 persona', history: [], memory, tools: undefined });
  assert.equal(memoryResult.ok, true, 'chat memory 用例应 ok:true，实际=' + preview(memoryResult));
  assert.equal(memoryResult.messages.length, 1, 'chat 无历史时应只有 1 条 system 消息');
  const memorySystem = memoryResult.messages[0].content;
  assertAllStringsWithin(memoryResult.messages.map((message) => message.content), 'chat memory messages');
  findMarker(memorySystem, 'chat memory system');
  assert.ok(memorySystem.includes(HEAD) && memorySystem.includes(TAIL), 'memory 动态段截断必须同时保留头与尾');
  assert.ok(!memorySystem.includes(MID), '❌ 待接线（P6）：chat system 消息仍含 memory 动态段中间唯一标记（原样进入模型请求）');
  assertTruncationReport(memoryResult.truncation, 'chat memory result');
});

// =====================================================================================
// f) chat 多字节：emoji 记忆动态段不切坏（字符边界完整）
// =====================================================================================
test('T-post-P6-f｜chat 多字节：emoji >1MiB 记忆动态段 → messages 已截断 ≤1MiB、带标记、无孤立代理项', () => {
  const memory = memoryFixture(EMOJI_TEXT);
  const result = fitChatContext({ persona: '', history: [], memory, tools: undefined });
  assert.equal(result.ok, true, 'chat emoji 用例应 ok:true，实际=' + preview(result));
  assert.equal(result.messages.length, 1, 'chat 无历史时应只有 1 条消息');
  const content = result.messages[0].content;
  assertAllStringsWithin(result.messages.map((message) => message.content), 'chat emoji messages');
  findMarker(content, 'chat emoji system');
  assertNoLoneSurrogate(content, 'chat emoji system');
  assertTruncationReport(result.truncation, 'chat emoji result');
});
