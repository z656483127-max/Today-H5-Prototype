// ds-post-conv-spaces.test.mjs —— 收敛后第一批 · H2 主题侧边管理（Muse Spaces 式）反例（TDD 红灯）DSH 冻结契约
// 基线：48bf227（全量 1794 绿；23 组冻结反例 210/210 绿）。
// 用途：TDD 红灯——现在应失败（conversationStore / buildChatContext(topicFilter) / summarizeConversation 均不存在；
//       属「缺功能」，不是夹具/语法错误）；Codex 按本文件头契约接线后，同一命令应转绿。
//       本文件只冻结验收口径：只写测试文件，不改产品代码、不改 package.json。
//
// 【目标行为（H2 主题侧边管理 · Muse Spaces 式）】
//   按项目/事务创建侧边对话：创建（带标题+主题）→ 列表 → 重命名 → 归档 → 删除；
//   侧边对话注入「全局记忆 + 主题相关记忆」（主题过滤优先）；
//   每个侧边有一句话主题摘要（供归属判定与列表展示）。
//
// 【现状（只读确认 @48bf227）——为什么本文件现在应红】
//   · server/tomorrow/ 下不存在 conversationStore.js / conversations.js，全仓无 conversationStore 导出；
//     会话消息层已有 messageStore.js（append/list + MAIN_CONVERSATION='main'），但无侧边会话元数据 CRUD。
//   · server/tomorrow/memory/chatContext.js 只有 fitChatContext / fitToolFollowUp，
//     无 buildChatContext、无 topicFilter 参数 → 主题过滤注入不存在。
//   · 全仓无 summarizeConversation 导出。
//   · 因此 0/a–f 红（缺功能），g 绿（既有 messageStore / memory store / chatContext 护栏）→ 部分红。
//
// 【冻结契约（Codex 按此接线；本文件是 H2 的唯一验收口径）】
// 0) 模块与导出（同步或异步均可，测试统一 await；产品函数一律不抛异常，显式返回 { ok, ... }）：
//    A. conversationStore（与收敛批次 C 同源，口径必须一致）：
//       候选路径（按序探测）：server/tomorrow/conversationStore.js（首选）、server/tomorrow/conversations.js（备选）。
//       接线方式：优先导出工厂 createConversationStore({ filePath })，也接受模块直接导出同名方法；
//       工厂返回对象必须同时具备 create/get/rename/archive/remove/list 六个方法。
//       缺省路径：process.env.TOMORROW_CONVERSATIONS_PATH || path.join(STORE_DATA_DIR || data/, 'conversations.json')。
//       方法语义：
//        create({ actor, title, topic, conversationId }) → { ok:true, conversation } | { ok:false, code, message }
//          · actor 非空字符串；title 非空 ≤200；topic 非空 ≤100；conversationId 可选：
//            提供时须匹配 /^[A-Za-z0-9._-]{1,100}$/（与 messageStore.validMessageKey 同口径，保证侧边可挂消息），
//            同 actor 重复 → code='conv.conflict'；缺省时生成，且生成值必须同样匹配该模式；
//          · conversation = { conversationId, actor, title, topic, archived:false, createdAt, updatedAt }
//            （createdAt / updatedAt 为可解析 ISO 字符串）。
//        get({ actor, conversationId })       → ok:true + conversation；无此会话 → 'conv.not_found'；
//                                                 他人会话 → 'conv.forbidden'（不得泄露存在性）。
//        rename({ actor, conversationId, title }) → ok:true + conversation（title 换新、topic 不得改、
//                                                 updatedAt 不早于原值）；title 校验同 create。
//        archive({ actor, conversationId })   → ok:true + conversation（archived:true；幂等：重复归档仍 ok:true）。
//        remove({ actor, conversationId })    → { ok:true, removed:conversationId }；删除不可恢复：
//                                                 之后 get → 'conv.not_found'、list（含 includeArchived）永不含、
//                                                 重复 remove → 'conv.not_found'。
//        list({ actor, includeArchived=false }) → { ok:true, conversations:[…] }：仅本 actor；
//                                                 默认不含 archived；includeArchived:true 时含且 archived===true。
//        校验失败 → 'conv.invalid_input'；存储读写失败 → 'conv.storage_error'（本文件未构造，仅冻结码位）。
//    B. 记忆注入（固定路径，扩展既有文件）：server/tomorrow/memory/chatContext.js 新增导出
//        buildChatContext({ actor, topic }) → 成功 { ok:true, facts:[…] }
//          · facts = 「主题匹配事实」在前 + 「全局事实」在后：
//              主题匹配 = scope==='theme' 且 theme===topic；全局 = scope==='global'；
//              两组内部按存储顺序；只含本 actor 事实；不含其他主题事实、不含任务(scope==='task')事实、
//              不含过期（expiresAt <= now）或已删除事实；
//          · topic 缺失或空串 → 仅全局事实（ok:true）；topic 无任何匹配 → 仅全局事实（ok:true）；
//          · 失败显式：'chat.invalid_actor'（actor 非非空字符串）、'chat.storage_error'（存储不可读）；
//          · 不得删除/改名既有导出 fitChatContext / fitToolFollowUp（g 组护栏）。
//    C. 摘要：summarizeConversation({ actor, conversationId }) → 成功 { ok:true, summary:string }
//       候选路径（按序探测）：server/tomorrow/conversationSummary.js（首选）、server/tomorrow/conversationStore.js（备选）。
//          · summary：非空、单行（不含换行）、且包含该会话的 topic 文本（供归属判定；可由规则生成，不强制模型）；
//          · 消息来源：既有 createMessageStore（process.env.TOMORROW_MESSAGES_PATH）中该 (actor, conversationId) 的消息；
//          · 会话不存在 → 'conv.not_found'；他人会话 → 'conv.forbidden'；会话存在但无消息 → 'conv.summary_empty'。
// 1) 校验顺序（A/B/C 通用）：参数校验（actor → 其他字段）→ 存在性 → 归属（forbidden）→ 执行；
//    任何失败均 { ok:false, code, message }（code 为上述 snake_case，message 非空可读），不抛异常、不半写。
// 2) 边界（本文件不验收 / 不冻结）：HTTP 路由、前端面板、推送等「谁来调用」的接线不在本文件范围；
//    不冻结 conversation 的附加字段（如 color/icon/order）、不冻结存储文件内部格式、不冻结 archive 后是否可
//    rename/append、不冻结消息与摘要的具体文案模板；本文件不启动服务、不联网、不读写仓库 data/（全部临时目录）。
//
// 【反例断言（≥5；本文件冻结 0 + a–g 共 8 组）】
//   0) 契约存在性：conversationStore / buildChatContext / summarizeConversation 可加载且导出形状合法。
//   a) 创建侧边 → 读回 title/topic；conversationId 匹配消息键模式；list 含它。
//   b) 重命名 → 读回新名（topic 不改、updatedAt 不倒退）；归档 → list 默认不含、
//      includeArchived:true 含且 archived===true；重复归档幂等。
//   c) 主题记忆注入：有 topic 的侧边 buildChatContext 包含该主题事实且排在全局事实之前；
//      不含其他主题/任务/过期/他人事实；topic 缺省或空串或无匹配 → 仅全局事实；非法 actor 显式失败。
//   d) 摘要：多轮消息后 summarizeConversation 返回非空单行、含 topic 的一句话；无消息 → conv.summary_empty；
//      未知会话 → conv.not_found；他人会话 → conv.forbidden。
//   e) actor 隔离：A 的侧边 B 不可见（list 不含、get/rename/archive/remove 均 forbidden 且不改 A 的数据）。
//   f) 删除不可恢复 + 失败码显式：remove 后 get/list 永不可见、重复 remove → not_found；
//      重复 conversationId → conv.conflict；非法入参 → conv.invalid_input。
//   g) 现状基线（应恒绿）：fitChatContext / fitToolFollowUp / createMessageStore / MAIN_CONVERSATION 不变。
//
// 现状预测（@48bf227）：0/a/b/c/d/e/f 红（缺 conversationStore / buildChatContext / summarizeConversation），
//                       g 绿（既有护栏）→ 7 红 1 绿。
// 运行（仓库根）：node --test server/tomorrow/ds-post-conv-spaces.test.mjs
// 接绿要求（Codex）：实现后把本文件挂进 package.json 的测试列表（本文件不改 package.json）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-post-spaces-'));

// ---- 隔离环境：必须在动态 import 产品模块之前设置（本文件不写仓库 data/）----
const MEMORY_PATH = path.join(dir, 'memory.json');
const MESSAGES_PATH = path.join(dir, 'messages.json');
const CONVERSATIONS_PATH = path.join(dir, 'conversations.json');
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.TOMORROW_MEMORY_PATH = MEMORY_PATH;
process.env.TOMORROW_MESSAGES_PATH = MESSAGES_PATH;
process.env.TOMORROW_CONVERSATIONS_PATH = CONVERSATIONS_PATH;
process.env.TOMORROW_AUTHN_ENABLED = '0';
process.env.SCHEDULER_ENABLED = '0';
delete process.env.TOMORROW_DEMO_ACTOR;
// 本文件所有存储调用都传显式 filePath（按 import.meta.url 求 ROOT），不依赖 process.cwd()。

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

// ---------------- 既有基线模块（只读使用，护栏见 g 组） ----------------
const MEMORY = await import(toUrl('server/tomorrow/memory.js'));
const MESSAGES = await import(toUrl('server/tomorrow/messageStore.js'));

// ---------------- 夹具：seed 记忆事实（走真实 memory store，临时文件） ----------------
const seededActors = new Set();
function seedFacts(actor, specs) {
  assert.ok(!seededActors.has(actor), '夹具：actor ' + actor + ' 只能 seed 一次（避免二次叠加污染断言）');
  seededActors.add(actor);
  const store = MEMORY.createMemoryStore({ filePath: MEMORY_PATH });
  const saved = new Map();
  for (const spec of specs) {
    const body = {
      text: spec.text,
      scope: spec.scope,
      ...(spec.scope === 'theme' ? { theme: spec.theme } : {}),
      ...(spec.scope === 'task' ? { taskId: spec.taskId } : {}),
      ...(spec.expiresAt !== undefined ? { expiresAt: spec.expiresAt } : {}),
    };
    const result = store.save(actor, body);
    assert.equal(result.ok, true, '夹具：seed 保存失败 ' + actor + '/' + spec.key + ' → ' + preview(result));
    saved.set(spec.key, result.fact);
  }
  return saved;
}

// ---------------- 模块探测（H2 未实现时，每个用例给「❌ 待接线」红字，而不是文件级崩溃） ----------------
const STORE_CANDIDATES = ['server/tomorrow/conversationStore.js', 'server/tomorrow/conversations.js'];
const STORE_METHODS = ['create', 'get', 'rename', 'archive', 'remove', 'list'];
const CHAT_CTX_PATH = 'server/tomorrow/memory/chatContext.js';
const SUMMARY_CANDIDATES = ['server/tomorrow/conversationSummary.js', 'server/tomorrow/conversationStore.js'];

let store = null;
let storeSource = null;
let storeLoaded = false;
const storeLoadAttempts = [];

async function loadStore() {
  if (storeLoaded) return;
  storeLoaded = true;
  for (const rel of STORE_CANDIDATES) {
    const abs = path.join(ROOT, rel);
    if (!fs.existsSync(abs)) {
      storeLoadAttempts.push(rel + '（文件不存在）');
      continue;
    }
    let source = '';
    try {
      source = fs.readFileSync(abs, 'utf8');
    } catch (error) {
      storeLoadAttempts.push(rel + '（不可读：' + firstLine(error) + '）');
      continue;
    }
    if (!/\bcreateConversationStore\b/.test(source) && !/\bconversationStore\b/.test(source)) {
      storeLoadAttempts.push(rel + '（未出现 createConversationStore / conversationStore）');
      continue;
    }
    try {
      const mod = await import(pathToFileURL(abs).href);
      if (typeof mod.createConversationStore === 'function') {
        const built = mod.createConversationStore({ filePath: CONVERSATIONS_PATH });
        if (built && STORE_METHODS.every((key) => typeof built[key] === 'function')) {
          store = built;
          storeSource = rel;
          return;
        }
        storeLoadAttempts.push(
          rel + '（createConversationStore 返回对象缺方法；已有=' + Object.keys(built || {}).join(',') +
            '；需要=' + STORE_METHODS.join(',') + '）',
        );
        continue;
      }
      if (STORE_METHODS.every((key) => typeof mod[key] === 'function')) {
        store = mod;
        storeSource = rel;
        return;
      }
      storeLoadAttempts.push(
        rel + '（未导出 createConversationStore 工厂或六个方法；导出=' + Object.keys(mod).join(',') +
          '；需要=' + STORE_METHODS.join(',') + '）',
      );
    } catch (error) {
      storeLoadAttempts.push(rel + '（加载失败：' + firstLine(error) + '）');
    }
  }
}

function requireConv() {
  assert.ok(
    store && STORE_METHODS.every((key) => typeof store[key] === 'function'),
    '❌ 待接线：未找到 conversationStore（H2 侧边会话元数据 CRUD 未实现）。探测结果：' + storeLoadAttempts.join('；') +
      '。契约：新建 ' + STORE_CANDIDATES.join(' 或 ') + ' 并导出 createConversationStore({ filePath }) → ' +
      '{ create, get, rename, archive, remove, list }（或直接导出这六个方法）；' +
      'create({ actor, title, topic, conversationId? }) → { ok:true, conversation:{ conversationId, actor, title, topic, archived, createdAt, updatedAt } }；' +
      "archive 后 list 默认不含（includeArchived:true 含且 archived===true）；remove 删除不可恢复；失败显式 { ok:false, code, message }；" +
      "他人会话 → code='conv.forbidden'。",
  );
  return store;
}

async function callConv(method, args) {
  const conv = requireConv();
  const fn = conv[method];
  assert.equal(typeof fn, 'function', '❌ 待接线：conversationStore 未导出方法 ' + method + '（需要 ' + STORE_METHODS.join(',') + '）');
  try {
    return await fn(args);
  } catch (error) {
    assert.fail('❌ conversationStore.' + method + ' 不得抛异常，必须显式返回结果；实际抛出：' + firstLine(error));
  }
}

let chatCtx = null;
let chatCtxSource = null;
let chatCtxLoaded = false;
const chatCtxAttempts = [];

async function loadChatCtx() {
  if (chatCtxLoaded) return;
  chatCtxLoaded = true;
  const abs = path.join(ROOT, CHAT_CTX_PATH);
  if (!fs.existsSync(abs)) {
    chatCtxAttempts.push(CHAT_CTX_PATH + '（文件不存在）');
    return;
  }
  try {
    const mod = await import(pathToFileURL(abs).href);
    if (typeof mod.buildChatContext === 'function') {
      chatCtx = mod;
      chatCtxSource = CHAT_CTX_PATH;
      return;
    }
    chatCtxAttempts.push(CHAT_CTX_PATH + '（未导出 buildChatContext；现有导出=' + Object.keys(mod).join(',') + '）');
  } catch (error) {
    chatCtxAttempts.push(CHAT_CTX_PATH + '（加载失败：' + firstLine(error) + '）');
  }
}

function requireChatCtx() {
  assert.ok(
    chatCtx && typeof chatCtx.buildChatContext === 'function',
    '❌ 待接线：未找到 buildChatContext（H2 主题过滤记忆注入未实现）。探测结果：' + chatCtxAttempts.join('；') +
      '。契约：在 ' + CHAT_CTX_PATH + ' 扩展并导出 buildChatContext({ actor, topic }) → ' +
      '{ ok:true, facts:[…主题匹配事实(scope=theme 且 theme===topic)在前, …全局事实(scope=global)在后] }；' +
      '不含其他主题/任务/过期/他人事实；topic 缺省或空串或无匹配 → 仅全局事实；' +
      "失败显式 { ok:false, code }（'chat.invalid_actor' / 'chat.storage_error'）；不得删除既有 fitChatContext / fitToolFollowUp。",
  );
  return chatCtx.buildChatContext;
}

async function callChatCtx(args) {
  const fn = requireChatCtx();
  try {
    return await fn(args);
  } catch (error) {
    assert.fail('❌ buildChatContext 不得抛异常，必须显式返回结果；实际抛出：' + firstLine(error));
  }
}

let summarize = null;
let summarizeSource = null;
let summarizeLoaded = false;
const summarizeAttempts = [];

async function loadSummarize() {
  if (summarizeLoaded) return;
  summarizeLoaded = true;
  for (const rel of SUMMARY_CANDIDATES) {
    const abs = path.join(ROOT, rel);
    if (!fs.existsSync(abs)) {
      summarizeAttempts.push(rel + '（文件不存在）');
      continue;
    }
    try {
      const mod = await import(pathToFileURL(abs).href);
      if (typeof mod.summarizeConversation === 'function') {
        summarize = mod.summarizeConversation;
        summarizeSource = rel;
        return;
      }
      summarizeAttempts.push(rel + '（未导出 summarizeConversation；导出=' + Object.keys(mod).join(',') + '）');
    } catch (error) {
      summarizeAttempts.push(rel + '（加载失败：' + firstLine(error) + '）');
    }
  }
}

function requireSummarize() {
  assert.ok(
    typeof summarize === 'function',
    '❌ 待接线：未找到 summarizeConversation（H2 侧边一句话主题摘要未实现）。探测结果：' + summarizeAttempts.join('；') +
      '。契约：在 ' + SUMMARY_CANDIDATES.join(' 或 ') + ' 导出 summarizeConversation({ actor, conversationId }) → ' +
      '{ ok:true, summary }（非空、单行、含会话 topic 文本；可由规则生成，不强制模型）；' +
      "会话无消息 → code='conv.summary_empty'；未知会话 → code='conv.not_found'；他人会话 → code='conv.forbidden'。",
  );
  return summarize;
}

async function callSummarize(args) {
  const fn = requireSummarize();
  try {
    return await fn(args);
  } catch (error) {
    assert.fail('❌ summarizeConversation 不得抛异常，必须显式返回结果；实际抛出：' + firstLine(error));
  }
}

// ---------------- 形状断言 helpers ----------------
const MESSAGE_KEY_RE = /^[A-Za-z0-9._-]{1,100}$/;

function assertOk(result, label = '') {
  const where = label ? label + '：' : '';
  assert.ok(result && typeof result === 'object' && !Array.isArray(result), where + '必须返回结果对象，实际=' + preview(result));
  assert.equal(result.ok, true, where + '期望 ok:true，实际=' + preview(result));
  return result;
}

function assertFail(result, expectedCode, label = '') {
  const where = label ? label + '：' : '';
  assert.ok(result && typeof result === 'object' && !Array.isArray(result), where + '必须返回结果对象，实际=' + preview(result));
  assert.equal(result.ok, false, where + '期望显式 ok:false，实际=' + preview(result));
  assert.equal(result.code, expectedCode, where + 'code 应为 ' + expectedCode + '，实际=' + preview(result.code));
  assert.equal(typeof result.message, 'string', where + 'message 必须是字符串，实际=' + preview(result.message));
  assert.ok(result.message.trim().length > 0, where + 'message 必须非空可读');
  return result;
}

function assertConversationShape(conversation, actor, label = '') {
  const where = label ? label + '：' : '';
  assert.ok(
    conversation && typeof conversation === 'object' && !Array.isArray(conversation),
    where + 'conversation 必须是对象，实际=' + preview(conversation),
  );
  assert.equal(typeof conversation.conversationId, 'string', where + 'conversationId 必须是字符串，实际=' + preview(conversation.conversationId));
  assert.ok(conversation.conversationId.trim().length > 0, where + 'conversationId 必须非空');
  assert.ok(MESSAGE_KEY_RE.test(conversation.conversationId), where + 'conversationId 必须匹配 ' + MESSAGE_KEY_RE + '（可挂消息），实际=' + conversation.conversationId);
  assert.equal(conversation.actor, actor, where + 'conversation.actor 必须 = 创建者，实际=' + preview(conversation.actor));
  assert.equal(typeof conversation.title, 'string', where + 'title 必须是字符串');
  assert.ok(conversation.title.trim().length > 0, where + 'title 必须非空');
  assert.equal(typeof conversation.topic, 'string', where + 'topic 必须是字符串');
  assert.ok(conversation.topic.trim().length > 0, where + 'topic 必须非空');
  assert.equal(typeof conversation.archived, 'boolean', where + 'archived 必须是布尔值，实际=' + preview(conversation.archived));
  for (const key of ['createdAt', 'updatedAt']) {
    assert.equal(typeof conversation[key], 'string', where + key + ' 必须是 ISO 字符串，实际=' + preview(conversation[key]));
    assert.ok(Number.isFinite(Date.parse(conversation[key])), where + key + ' 必须可解析，实际=' + preview(conversation[key]));
  }
  return conversation;
}

const factIdsOf = (facts) => facts.map((fact) => fact.factId);

// =====================================================================================
// 0) 契约存在性
// =====================================================================================
test('H2-0 契约存在性：conversationStore / buildChatContext / summarizeConversation 可加载且形状合法', async () => {
  await loadStore();
  await loadChatCtx();
  await loadSummarize();
  requireConv();
  requireChatCtx();
  requireSummarize();
  assert.ok(STORE_CANDIDATES.includes(storeSource), 'conversationStore 必须位于冻结候选路径之一：' + STORE_CANDIDATES.join(' / ') + '；实际来源=' + String(storeSource));
  assert.equal(chatCtxSource, CHAT_CTX_PATH, 'buildChatContext 必须位于冻结路径 ' + CHAT_CTX_PATH + '；实际来源=' + String(chatCtxSource));
  assert.ok(SUMMARY_CANDIDATES.includes(summarizeSource), 'summarizeConversation 必须位于冻结候选路径之一：' + SUMMARY_CANDIDATES.join(' / ') + '；实际来源=' + String(summarizeSource));
});

// =====================================================================================
// a) 创建侧边 → 读回 title/topic；list 含它
// =====================================================================================
test('H2-a 创建侧边 → 读回 title/topic；conversationId 可挂消息；list 含它', async () => {
  await loadStore();
  const actor = 'spaces-a1';
  const created = assertOk(await callConv('create', { actor, title: '发布周报', topic: 'project-alpha' }), '创建侧边');
  const conv = assertConversationShape(created.conversation, actor, '创建侧边');
  assert.equal(conv.title, '发布周报', '读回 title 必须 = 入参');
  assert.equal(conv.topic, 'project-alpha', '读回 topic 必须 = 入参');
  assert.equal(conv.archived, false, '新会话 archived 必须为 false');

  const got = assertOk(await callConv('get', { actor, conversationId: conv.conversationId }), '读回');
  assert.deepEqual(got.conversation, conv, 'get 读回的 conversation 必须与创建返回完全一致（字段级）');

  const list = assertOk(await callConv('list', { actor }), 'list');
  assert.ok(Array.isArray(list.conversations), 'list.conversations 必须是数组，实际=' + preview(list.conversations));
  const found = list.conversations.find((item) => item.conversationId === conv.conversationId);
  assert.ok(found, 'list 必须包含刚创建的侧边：' + conv.conversationId);
  assert.equal(found.title, '发布周报', 'list 条目 title 必须可读回');
  assert.equal(found.topic, 'project-alpha', 'list 条目 topic 必须可读回');
  assert.equal(found.archived, false, 'list 条目 archived 必须为 false');
});

// =====================================================================================
// b) 重命名 → 读回新名；归档 → list 默认不含（includeArchived 含且标记）
// =====================================================================================
test('H2-b 重命名 → 读回新名（topic 不改）；归档 → list 不含或标记；重复归档幂等', async () => {
  await loadStore();
  const actor = 'spaces-b1';
  const created = assertOk(await callConv('create', { actor, title: '旧名', topic: 'project-beta' }), '创建');
  const conv = assertConversationShape(created.conversation, actor, '创建');
  const id = conv.conversationId;

  const renamed = assertOk(await callConv('rename', { actor, conversationId: id, title: '新名' }), '重命名');
  const r = assertConversationShape(renamed.conversation, actor, '重命名');
  assert.equal(r.title, '新名', '重命名后读回 title 必须是新名');
  assert.equal(r.topic, 'project-beta', '重命名不得改 topic');
  assert.equal(r.conversationId, id, '重命名不得改 conversationId');
  assert.ok(
    Date.parse(r.updatedAt) >= Date.parse(conv.updatedAt),
    '重命名后 updatedAt 不得早于原值：' + preview({ before: conv.updatedAt, after: r.updatedAt }),
  );

  const archived = assertOk(await callConv('archive', { actor, conversationId: id }), '归档');
  assert.equal(archived.conversation.archived, true, '归档后 archived 必须为 true');
  const again = assertOk(await callConv('archive', { actor, conversationId: id }), '重复归档');
  assert.equal(again.conversation.archived, true, '重复归档必须幂等（仍 ok:true 且 archived:true）');

  const plain = assertOk(await callConv('list', { actor }), 'list（默认）');
  assert.ok(
    !plain.conversations.some((item) => item.conversationId === id),
    '归档后 list 默认必须不含该侧边（或标记——本契约冻结为默认不含）',
  );
  const withArchived = assertOk(await callConv('list', { actor, includeArchived: true }), 'list(includeArchived)');
  const found = withArchived.conversations.find((item) => item.conversationId === id);
  assert.ok(found, 'includeArchived:true 时必须包含已归档侧边');
  assert.equal(found.archived, true, '已归档侧边在 includeArchived 列表里 archived 必须为 true');
  assert.equal(found.title, '新名', '归档不丢重命名结果');

  const got = assertOk(await callConv('get', { actor, conversationId: id }), '归档后 get');
  assert.equal(got.conversation.archived, true, '归档后 get 读回 archived 必须为 true');
});

// =====================================================================================
// c) 主题记忆注入：有 topic 的侧边 buildChatContext 含该主题事实且排在前面
// =====================================================================================
test('H2-c 主题记忆注入：主题事实在前 + 全局事实在后；不含其他主题/任务/过期/他人事实', async () => {
  await loadChatCtx();
  const actor = 'spaces-c1';
  // 先 seed 全局，再 seed 主题事实：若实现只按存储顺序返回，断言「主题在前」就会失败——正是要冻结的优先排序。
  const saved = seedFacts(actor, [
    { key: 'g1', text: '全局事实一', scope: 'global' },
    { key: 'g2', text: '全局事实二', scope: 'global' },
    { key: 't1', text: '主题事实甲', scope: 'theme', theme: 'project-alpha' },
    { key: 't2', text: '主题事实乙', scope: 'theme', theme: 'project-alpha' },
    { key: 'other', text: '别家主题事实', scope: 'theme', theme: 'project-beta' },
    { key: 'task', text: '任务事实', scope: 'task', taskId: 't-1' },
    { key: 'expired', text: '过期全局事实', scope: 'global', expiresAt: Date.now() - 1000 },
  ]);
  const otherActorFact = seedFacts('spaces-c2', [{ key: 'foreign', text: '他人事实', scope: 'theme', theme: 'project-alpha' }]).get('foreign');

  // ---- 有 topic：主题事实在前 + 全局在后 ----
  const ctx = assertOk(await callChatCtx({ actor, topic: 'project-alpha' }), 'buildChatContext(topic)');
  assert.ok(Array.isArray(ctx.facts), 'buildChatContext 必须返回 facts 数组，实际=' + preview(ctx.facts));
  for (const fact of ctx.facts) {
    assert.ok(fact && typeof fact === 'object' && typeof fact.factId === 'string' && fact.factId.trim().length > 0,
      'facts 每一项必须带非空 factId，实际=' + preview(fact));
  }
  assert.deepEqual(
    factIdsOf(ctx.facts),
    [saved.get('t1').factId, saved.get('t2').factId, saved.get('g1').factId, saved.get('g2').factId],
    'facts 顺序必须 = 主题匹配事实在前（组内按存储顺序）+ 全局事实在后；实际=' + preview(factIdsOf(ctx.facts)),
  );
  const ids = new Set(factIdsOf(ctx.facts));
  assert.equal(ids.has(saved.get('other').factId), false, '不得包含其他主题事实（project-beta）');
  assert.equal(ids.has(saved.get('task').factId), false, '不得包含任务(scope=task)事实');
  assert.equal(ids.has(saved.get('expired').factId), false, '不得包含过期事实');
  assert.equal(ids.has(otherActorFact.factId), false, '不得包含其他 actor 的事实');

  // ---- topic 缺省 / 空串 / 无匹配 → 仅全局事实 ----
  const ctxNone = assertOk(await callChatCtx({ actor }), 'buildChatContext(无 topic)');
  assert.deepEqual(factIdsOf(ctxNone.facts), [saved.get('g1').factId, saved.get('g2').factId], '无 topic 时必须仅返回全局事实（按存储顺序）');
  const ctxBlank = assertOk(await callChatCtx({ actor, topic: '' }), 'buildChatContext(topic 空串)');
  assert.deepEqual(factIdsOf(ctxBlank.facts), [saved.get('g1').factId, saved.get('g2').factId], 'topic 空串视同缺省：仅全局事实');
  const ctxGone = assertOk(await callChatCtx({ actor, topic: 'project-gamma' }), 'buildChatContext(无匹配 topic)');
  assert.deepEqual(factIdsOf(ctxGone.facts), [saved.get('g1').factId, saved.get('g2').factId], 'topic 无匹配时必须仅返回全局事实（ok:true）');

  // ---- 另一个主题：该主题事实在前 + 全局在后 ----
  const ctxBeta = assertOk(await callChatCtx({ actor, topic: 'project-beta' }), 'buildChatContext(project-beta)');
  assert.deepEqual(
    factIdsOf(ctxBeta.facts),
    [saved.get('other').factId, saved.get('g1').factId, saved.get('g2').factId],
    '其他 topic 时该主题事实在前、全局在后；实际=' + preview(factIdsOf(ctxBeta.facts)),
  );

  // ---- 非法 actor → 显式失败 ----
  assertFail(await callChatCtx({ actor: '', topic: 'project-alpha' }), 'chat.invalid_actor', '非法 actor');
  assertFail(await callChatCtx({ topic: 'project-alpha' }), 'chat.invalid_actor', '缺失 actor');
});

// =====================================================================================
// d) 摘要：多轮消息后 summarizeConversation 返回非空单行、含 topic 的一句话
// =====================================================================================
test('H2-d 摘要：多轮消息后返回非空一句话（含 topic）；无消息/未知/越权显式失败', async () => {
  await loadStore();
  await loadSummarize();
  const actor = 'spaces-d1';
  const created = assertOk(await callConv('create', { actor, title: '发布周报', topic: 'project-alpha' }), '创建');
  const conv = assertConversationShape(created.conversation, actor, '创建');
  const id = conv.conversationId;

  // 多轮消息：走既有 messageStore（本文件只读使用，不改其契约）
  const msgs = MESSAGES.createMessageStore({ filePath: MESSAGES_PATH });
  const rounds = [
    ['m1', 'user', '这周发布要包含哪些内容？'],
    ['m2', 'assistant', '发布周报包含：回顾、数据、下一步。'],
    ['m3', 'user', '再加上风险说明。'],
    ['m4', 'assistant', '已补充风险与回滚方案。'],
  ];
  for (const [mid, role, text] of rounds) {
    const appended = msgs.append({ actor, conversationId: id, id: mid, role, text });
    assert.equal(appended.ok, true, '夹具：消息 append 失败 ' + mid + ' → ' + preview(appended));
  }

  const result = assertOk(await callSummarize({ actor, conversationId: id }), 'summarizeConversation');
  const summary = result.summary;
  assert.equal(typeof summary, 'string', 'summary 必须是字符串，实际=' + preview(summary));
  assert.ok(summary.trim().length > 0, 'summary 必须非空（一句话主题摘要）');
  assert.ok(!/[\r\n]/.test(summary), 'summary 必须单行一句话，实际=' + preview(summary));
  assert.ok(summary.includes('project-alpha'), 'summary 必须包含会话 topic 文本（供归属判定），实际=' + preview(summary));

  // 空会话（存在但无消息）→ 显式 conv.summary_empty
  const emptyConv = assertOk(await callConv('create', { actor, title: '空会话', topic: 'empty-topic' }), '空会话创建');
  assertFail(await callSummarize({ actor, conversationId: emptyConv.conversation.conversationId }), 'conv.summary_empty', '无消息会话');

  // 未知会话 → conv.not_found；他人会话 → conv.forbidden
  assertFail(await callSummarize({ actor, conversationId: 'conv-does-not-exist' }), 'conv.not_found', '未知会话');
  assertFail(await callSummarize({ actor: 'spaces-d2', conversationId: id }), 'conv.forbidden', '他人会话');
});

// =====================================================================================
// e) actor 隔离：A 的侧边 B 不可见
// =====================================================================================
test('H2-e actor 隔离：A 的侧边 B 不可见（list 不含；get/rename/archive/remove 均 forbidden 且不改 A 数据）', async () => {
  await loadStore();
  const actorA = 'spaces-eA';
  const actorB = 'spaces-eB';
  const created = assertOk(await callConv('create', { actor: actorA, title: 'A 的侧边', topic: 'iso-topic' }), 'A 创建');
  const conv = assertConversationShape(created.conversation, actorA, 'A 创建');
  const id = conv.conversationId;

  const listB = assertOk(await callConv('list', { actor: actorB }), 'B list');
  assert.ok(
    !listB.conversations.some((item) => item.conversationId === id),
    'B 的 list 不得包含 A 的侧边（actor 隔离）',
  );

  assertFail(await callConv('get', { actor: actorB, conversationId: id }), 'conv.forbidden', 'B get A 的侧边');
  assertFail(await callConv('rename', { actor: actorB, conversationId: id, title: '偷改' }), 'conv.forbidden', 'B 重命名 A 的侧边');
  assertFail(await callConv('archive', { actor: actorB, conversationId: id }), 'conv.forbidden', 'B 归档 A 的侧边');
  assertFail(await callConv('remove', { actor: actorB, conversationId: id }), 'conv.forbidden', 'B 删除 A 的侧边');

  const after = assertOk(await callConv('get', { actor: actorA, conversationId: id }), 'A 读回');
  assert.equal(after.conversation.title, 'A 的侧边', 'B 的越权操作不得改 A 的 title');
  assert.equal(after.conversation.archived, false, 'B 的越权归档不得生效（A 侧边仍未被归档）');
});

// =====================================================================================
// f) 删除不可恢复 + 失败码显式（conflict / not_found / invalid_input）
// =====================================================================================
test('H2-f 删除不可恢复：remove 后 get/list 永不可见、重复 remove → not_found；重复 id → conflict；非法入参 → invalid_input', async () => {
  await loadStore();
  const actor = 'spaces-f1';
  const created = assertOk(
    await callConv('create', { actor, title: '待删除', topic: 'del-topic', conversationId: 'conv-del-1' }),
    '创建（显式 id）',
  );
  const conv = assertConversationShape(created.conversation, actor, '创建（显式 id）');
  const id = conv.conversationId;
  assert.equal(id, 'conv-del-1', '显式提供的 conversationId 必须原样读回');

  // 同 actor 重复 id → conv.conflict
  assertFail(
    await callConv('create', { actor, title: '再次', topic: 'del-topic', conversationId: 'conv-del-1' }),
    'conv.conflict',
    '重复 conversationId',
  );

  // 删除不可恢复
  const removed = assertOk(await callConv('remove', { actor, conversationId: id }), '删除');
  assert.equal(removed.removed, id, 'remove 成功必须返回 removed=conversationId，实际=' + preview(removed));
  assertFail(await callConv('get', { actor, conversationId: id }), 'conv.not_found', '删除后 get');
  const plain = assertOk(await callConv('list', { actor }), '删除后 list');
  assert.ok(!plain.conversations.some((item) => item.conversationId === id), '删除后 list 不得包含该侧边');
  const withArchived = assertOk(await callConv('list', { actor, includeArchived: true }), '删除后 list(includeArchived)');
  assert.ok(
    !withArchived.conversations.some((item) => item.conversationId === id),
    '删除后 includeArchived 列表也不得包含（删除不可恢复，不是归档）',
  );
  assertFail(await callConv('remove', { actor, conversationId: id }), 'conv.not_found', '重复删除');

  // 失败码：非法入参（校验先于存在性）
  assertFail(await callConv('create', { actor: '', title: 'x', topic: 'y' }), 'conv.invalid_input', '非法 actor');
  assertFail(await callConv('create', { actor, title: '   ', topic: 'y' }), 'conv.invalid_input', '空白 title');
  assertFail(await callConv('create', { actor, title: 'x', topic: '' }), 'conv.invalid_input', '空 topic');
  assertFail(await callConv('create', { actor, title: 'x' }), 'conv.invalid_input', '缺失 topic');
  assertFail(await callConv('rename', { actor, conversationId: id, title: '' }), 'conv.invalid_input', '空白新 title');
  assertFail(await callConv('get', { actor: '', conversationId: 'x' }), 'conv.invalid_input', 'get 非法 actor');
  assertFail(await callConv('list', { actor: '' }), 'conv.invalid_input', 'list 非法 actor');
  assertFail(await callConv('remove', { actor, conversationId: 'conv-never-existed' }), 'conv.not_found', '删除不存在的会话');
});

// =====================================================================================
// g) 现状基线（应恒绿）：既有导出与存储护栏不变
// =====================================================================================
test('H2-g 现状基线（应恒绿）：fitChatContext / fitToolFollowUp / createMessageStore / MAIN_CONVERSATION 不变', async () => {
  // 既有 chatContext 护栏：扩展 buildChatContext 时不得破坏/删除现有导出
  let chatMod = null;
  let chatError = '';
  try {
    chatMod = await import(toUrl(CHAT_CTX_PATH));
  } catch (error) {
    chatError = firstLine(error);
  }
  assert.ok(chatMod, '护栏：' + CHAT_CTX_PATH + ' 必须仍可加载（扩展时不得破坏该文件）。' + chatError);
  assert.equal(typeof chatMod.fitChatContext, 'function', '既有导出 fitChatContext 不得删除/改名');
  assert.equal(typeof chatMod.fitToolFollowUp, 'function', '既有导出 fitToolFollowUp 不得删除/改名');

  // 既有 messageStore 护栏（摘要/消息接线依赖它）
  assert.equal(typeof MESSAGES.createMessageStore, 'function', '既有导出 createMessageStore 不得删除/改名');
  assert.equal(MESSAGES.MAIN_CONVERSATION, 'main', '既有常量 MAIN_CONVERSATION 必须保持 main');
  const guardMsgs = MESSAGES.createMessageStore({ filePath: path.join(dir, 'guard-messages.json') });
  const appended = guardMsgs.append({ actor: 'h2-guard-a', conversationId: 'guard-conv', id: 'gm1', role: 'user', text: '护栏消息' });
  assert.equal(appended.ok, true, '既有 append 语义不得被改坏：' + preview(appended));
  const listed = guardMsgs.list({ actor: 'h2-guard-a', conversationId: 'guard-conv' });
  assert.equal(listed.ok, true, '既有 list 语义不得被改坏：' + preview(listed));
  assert.equal(listed.items.length, 1, '护栏：list 必须读回 1 条消息');
  assert.equal(listed.items[0].text, '护栏消息', '护栏：list 读回文本必须一致');

  // 既有 memory store 护栏（主题注入依赖它）
  const guardMem = MEMORY.createMemoryStore({ filePath: MEMORY_PATH });
  const saved = guardMem.save('h2-guard-m', { text: '护栏事实', scope: 'theme', theme: 'guard-theme' });
  assert.equal(saved.ok, true, '既有 save 语义不得被改坏：' + preview(saved));
  const memList = guardMem.list({ actor: 'h2-guard-m', scope: 'theme', theme: 'guard-theme' });
  assert.equal(memList.ok, true, '既有 list 语义不得被改坏：' + preview(memList));
  assert.equal(memList.items.length, 1, '护栏：memory list 必须读回 1 条主题事实');
});
