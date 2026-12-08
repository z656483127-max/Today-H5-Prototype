// ds-post-conv-router.test.mjs —— 收敛后第一批（H1）反例（TDD 红灯）：主/旁对话归属判定（Muse 式）DSH 冻结契约
// 基线：48bf227（全量 1794 绿；23 组冻结反例 210/210 绿）。
// 用途：TDD 红灯——现在应失败（conversationRouter / conversationStore 均不存在；属「缺功能」，
//       不是夹具/语法错误）；Codex 按本文件头契约接线后，同一命令应转绿。
//       本文件只冻结验收口径：只写测试文件，不改产品代码、不改 package.json。
//
// 【目标行为（H1 主/旁对话归属判定 · Muse 式）】
//   新消息自动判定进主对话还是侧边对话：
//     显式指定优先 → 主题/关键词匹配 → 默认主对话；归属结果二次校验；
//   侧边对话带主题（title/topic）；消息按 [actor, conversationId] 隔离（messageStore 已有，复用）。
//
// 【现状（只读确认 @48bf227）——为什么本文件现在应红】
//   · 全仓 grep 无 routeMessage / createConversationStore / matchedTopic 任何命中；
//     不存在 server/tomorrow/conversationRouter.js、server/tomorrow/conversationStore.js。
//   · messageStore.js 已有 [actor, conversationId] 行级隔离与 MAIN_CONVERSATION='main'
//     （h 组基线恒绿，接线后必须保持绿），但会话无 title/topic/status 实体，无归属判定层。
//   · 因此 0 + a–g 红（缺功能），h 绿 → 部分红。
//
// 【冻结契约（Codex 按此接线；本文件是 H1 的唯一验收口径）】
//   0) 模块与导出：
//      · 新建 server/tomorrow/conversationRouter.js，导出 routeMessage({ actor, text, conversationId?, now })。
//      · 新建 server/tomorrow/conversationStore.js（首选；也允许扩展 server/tomorrow/messageStore.js），
//        导出工厂 createConversationStore({ filePath?, now? }) → { create, list, rename, archive }
//        （即任务书 createConversation / listConversations / renameConversation / archiveConversation 的工厂形式）。
//        函数同步或异步均可（测试统一 await）；一律不抛异常、显式返回 { ok:... }。
//      · 会话存储路径：process.env.TOMORROW_CONVERSATIONS_PATH（缺省 = <STORE_DATA_DIR || cwd>/data/conversations.json）；
//        每次调用时解析；router 与 store 必须读同一个文件；文件不存在视为空集合，
//        且 router 只读——不得创建/改写会话文件。
//   1) routeMessage 判定顺序与返回：显式指定 → 主题匹配 → 默认 main；
//      成功一律 { ok:true, conversationId, basis, matchedTopic? }。
//      · actor / text：必填非空字符串（trim 后非空，actor ≤ 200）；now 可选，提供时必须为有限数字；
//        conversationId 提供但为非字符串类型 → 失败；
//        上述失败一律 { ok:false, code:'conv.invalid_input', message }，不带 conversationId / basis / matchedTopic。
//      · basis='explicit'：conversationId 为字符串且二次校验通过（本 actor active 会话，或 'main'）；不带 matchedTopic。
//        'main' 永远有效（显式指定 'main' → { conversationId:'main', basis:'explicit' }）。
//      · basis='topic'：无有效显式指定时，按本 actor active 会话的 list 创建顺序，
//        大小写不敏感地子串匹配「conversation.topic 出现在 text」；只匹配 topic 字段，不匹配 title；
//        命中 → 该会话 id + matchedTopic = 会话 topic 原串（保留原始大小写）。
//      · basis='default'：无显式指定且无主题命中 → conversationId='main'，不带 matchedTopic。
//      · routeMessage 纯判定：不写盘、不追加消息、不改会话（消息落库由调用方 messageStore.append 负责，本文件不冻结该接线）。
//   2) 会话实体（行 = { conversationId, actor, title, topic, status, createdAt, archivedAt? }）：
//      · conversationId 由 store 生成：非空、合 validMessageKey（/^[A-Za-z0-9._-]{1,100}$/）、≠ 'main'、本 actor 内唯一。
//      · actor / title / topic：非空字符串（trim 后非空，≤ 200）；status ∈ {'active','archived'}；
//        createdAt 为可解析 ISO 字符串；active 行不带 archivedAt，archived 行带可解析 ISO archivedAt。
//      · create({ actor, title, topic }) → { ok:true, conversation }（status='active'）。
//      · list({ actor }) → { ok:true, conversations }：本 actor 全部行（含已归档），按创建顺序；其它 actor 绝不出现。
//      · rename({ actor, conversationId, title, topic }) → { ok:true, conversation }：title 与 topic 同时更新
//        （对已归档行同样生效；不冻结附加时间戳字段）。
//      · archive({ actor, conversationId }) → { ok:true, conversation }：status='archived' 且带 archivedAt；
//        重复归档幂等成功（行不再变化）。
//      · rename / archive 目标为未知 conversationId、其它 actor 的行或 'main' →
//        { ok:false, code:'conv.not_found', message }；入参非法 → { ok:false, code:'conv.invalid_input', message }；
//        存储失败码位 conv.storage_error（本文件不构造该场景）。
//   3) 二次校验：routeMessage 初判出的 conversationId 必须落在「本 actor active 会话集合 ∪ {'main'}」内，
//      否则回落 { ok:true, conversationId:'main', basis:'default' }（不带 matchedTopic）：
//      · 显式指定未知 id / 其它 actor 的 id / 已归档 id / 空串 / 格式非法字符串 → 回落 main（basis='default'）；
//      · 已归档会话不参与主题匹配（主题命中只扫 active 行）。
//   4) 边界（本文件不冻结）：HTTP 路由、前端 UI、谁来调用 routeMessage 与 append 的接线；
//      conversations.json 内部文件格式；conversationId 生成算法；附加时间戳/备注字段；
//      不启动服务、不联网、不读写仓库 data/（本文件已把存储指向临时目录）。
//
// 【反例断言（≥5；本文件冻结 0 + a–h 共 9 组）】
//   0) 契约存在性：router 可加载且导出 routeMessage；store 工厂导出 create/list/rename/archive 四方法。
//   a) 无指定 → main（basis='default'、无 matchedTopic）；routeMessage 纯判定不建盘；
//      非法 actor/text/now/非字符串 conversationId → 显式 conv.invalid_input。
//   b) 显式指定 side → 尊重（basis='explicit'、无 matchedTopic）；显式 'main' → main/explicit；
//      显式指定优先于主题匹配（文本命中主题但显式 main 时仍走 explicit）。
//   c) 文本命中 side 主题 → 路由该 side（basis='topic' + matchedTopic=主题原串）；大小写不敏感；
//      多主题命中按创建顺序取第一个；只匹配 topic 不匹配 title；其它 actor 的主题不可见（回 main/default）。
//   d) 二次校验：显式未知 id / 他人 id / 空串 / 格式非法 → 回落 main（basis='default'）。
//   e) 侧边消息不串：经路由落库后，main 列表不含 side 消息、side 列表不含 main 消息；跨 actor 同样隔离（复用 messageStore）。
//   f) 会话实体：create 形状/id 唯一；list 顺序与 actor 隔离；rename 更新 title+topic 且路由随新 topic；
//      archive 幂等；main 不可 rename/archive；非法入参显式码。
//   g) 已归档会话不参与主题路由；显式指定已归档 id → 回落 main；list 仍可见（status='archived'）。
//   h) 现状基线（应恒绿）：messageStore 按 [actor, conversationId] 隔离——main 不含 side 消息、actor 间互不可见。
//
// 现状预测（@48bf227）：0/a/b/c/d/e/f/g 红（缺归属判定与会话实体），h 绿（既有 messageStore 隔离）→ 部分红。
// 运行（仓库根）：node --test server/tomorrow/ds-post-conv-router.test.mjs
// 接绿要求（Codex）：实现后把本文件挂进 package.json 的 test:p5 列表（本文件不改 package.json）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-post-conv-router-'));

// ---- 隔离环境：必须在动态 import 产品模块之前设置（本文件不写仓库 data/）----
const MESSAGES_PATH = path.join(dir, 'messages.json');
const CONVERSATIONS_PATH = path.join(dir, 'conversations.json');
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.TOMORROW_MESSAGES_PATH = MESSAGES_PATH;
process.env.TOMORROW_CONVERSATIONS_PATH = CONVERSATIONS_PATH;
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

const MESSAGES = await import(toUrl('server/tomorrow/messageStore.js'));
const { createMessageStore, MAIN_CONVERSATION } = MESSAGES;

// ---------------- 模块探测（H1 未实现时，每个用例给「❌ 待接线」红字，而不是文件级崩溃） ----------------
const ROUTER_CANDIDATES = ['server/tomorrow/conversationRouter.js'];
const STORE_CANDIDATES = ['server/tomorrow/conversationStore.js', 'server/tomorrow/messageStore.js'];
const routerAttempts = [];
const storeAttempts = [];
let router = null;
let storeFactory = null;
let routerProbed = false;
let storeProbed = false;

async function probe(rel, exportName, attempts) {
  const abs = path.join(ROOT, rel);
  if (!fs.existsSync(abs)) {
    attempts.push(rel + '（文件不存在）');
    return null;
  }
  let source = '';
  try {
    source = fs.readFileSync(abs, 'utf8');
  } catch (error) {
    attempts.push(rel + '（不可读：' + firstLine(error) + '）');
    return null;
  }
  if (!new RegExp('\\b' + exportName + '\\b').test(source)) {
    attempts.push(rel + '（未出现 ' + exportName + '）');
    return null;
  }
  try {
    const mod = await import(pathToFileURL(abs).href);
    if (typeof mod[exportName] === 'function') return mod;
    attempts.push(rel + '（未导出函数 ' + exportName + '；导出=' + Object.keys(mod).join(',') + '）');
  } catch (error) {
    attempts.push(rel + '（加载失败：' + firstLine(error) + '）');
  }
  return null;
}

async function requireRouter() {
  if (!routerProbed) {
    routerProbed = true;
    for (const rel of ROUTER_CANDIDATES) {
      const mod = await probe(rel, 'routeMessage', routerAttempts);
      if (mod) {
        router = mod;
        break;
      }
    }
  }
  assert.ok(
    router && typeof router.routeMessage === 'function',
    '❌ 待接线：未找到 routeMessage（H1 主/旁对话归属判定未实现）。探测结果：' + routerAttempts.join('；') +
      '。契约：新建 server/tomorrow/conversationRouter.js 并导出 routeMessage({ actor, text, conversationId?, now })' +
      " → { ok:true, conversationId, basis:'explicit'|'topic'|'default', matchedTopic? }；" +
      "非法入参显式 { ok:false, code:'conv.invalid_input', message }；" +
      '归属结果必须落在 actor 会话集合内，否则回落 main（二次校验）。',
  );
  return router.routeMessage;
}

async function requireStore() {
  if (!storeProbed) {
    storeProbed = true;
    for (const rel of STORE_CANDIDATES) {
      const mod = await probe(rel, 'createConversationStore', storeAttempts);
      if (mod) {
        storeFactory = mod.createConversationStore;
        break;
      }
    }
  }
  assert.ok(
    typeof storeFactory === 'function',
    '❌ 待接线：未找到 createConversationStore（H1 会话实体未实现）。探测结果：' + storeAttempts.join('；') +
      '。契约：新建 server/tomorrow/conversationStore.js（或扩展 messageStore.js）并导出工厂' +
      ' createConversationStore({ filePath?, now? }) → { create, list, rename, archive }。',
  );
  return storeFactory;
}

async function openStore() {
  const factory = await requireStore();
  let store = null;
  try {
    store = factory({ filePath: CONVERSATIONS_PATH });
  } catch (error) {
    assert.fail('❌ createConversationStore 工厂不得抛异常，必须返回 store 对象；实际抛出：' + firstLine(error));
  }
  if (!store || typeof store !== 'object') {
    assert.fail('❌ 待接线：createConversationStore 工厂必须返回 store 对象；实际=' + preview(store));
  }
  for (const name of ['create', 'list', 'rename', 'archive']) {
    assert.equal(
      typeof store[name],
      'function',
      '❌ 待接线：createConversationStore 缺少方法 ' + name + '（契约要求 create/list/rename/archive 四方法）；实际=' + preview(store),
    );
  }
  return store;
}

async function callRoute(args) {
  const fn = await requireRouter();
  try {
    return await fn(args);
  } catch (error) {
    assert.fail('❌ routeMessage 不得抛异常，必须显式返回结果；实际抛出：' + firstLine(error));
  }
}

async function callStore(method, args) {
  const store = await openStore();
  try {
    return await store[method](args);
  } catch (error) {
    assert.fail('❌ ' + method + ' 不得抛异常，必须显式返回结果；实际抛出：' + firstLine(error));
  }
}

// ---------------- 形状断言 helpers ----------------
function assertRouteOk(result, expectedId, expectedBasis, label = '', expectedTopic = undefined) {
  const where = label ? label + '：' : '';
  assert.ok(result && typeof result === 'object' && !Array.isArray(result), where + '必须返回结果对象，实际=' + preview(result));
  assert.equal(result.ok, true, where + '期望 ok:true，实际=' + preview(result));
  assert.equal(result.conversationId, expectedId, where + 'conversationId 应为 ' + expectedId + '，实际=' + preview(result.conversationId));
  assert.equal(result.basis, expectedBasis, where + 'basis 应为 ' + expectedBasis + '，实际=' + preview(result.basis));
  if (expectedBasis === 'topic') {
    assert.equal(typeof result.matchedTopic, 'string', where + 'topic 路由必须带 matchedTopic 字符串，实际=' + preview(result.matchedTopic));
    assert.ok(result.matchedTopic.trim().length > 0, where + 'matchedTopic 必须非空');
    if (expectedTopic !== undefined) {
      assert.equal(result.matchedTopic, expectedTopic, where + 'matchedTopic 应为 ' + expectedTopic + '，实际=' + preview(result.matchedTopic));
    }
  } else {
    assert.equal(result.matchedTopic, undefined, where + '非 topic 路由不得带 matchedTopic，实际=' + preview(result.matchedTopic));
  }
  return result;
}

function assertRouteFail(result, label = '') {
  const where = label ? label + '：' : '';
  assert.ok(result && typeof result === 'object' && !Array.isArray(result), where + '必须返回结果对象，实际=' + preview(result));
  assert.equal(result.ok, false, where + '期望显式 ok:false，实际=' + preview(result));
  assert.equal(result.code, 'conv.invalid_input', where + "code 应为 'conv.invalid_input'，实际=" + preview(result.code));
  assert.equal(typeof result.message, 'string', where + 'message 必须是字符串，实际=' + preview(result.message));
  assert.ok(result.message.trim().length > 0, where + 'message 必须非空可读');
  assert.equal(result.conversationId, undefined, where + '失败不得带 conversationId，实际=' + preview(result.conversationId));
  assert.equal(result.basis, undefined, where + '失败不得带 basis，实际=' + preview(result.basis));
  assert.equal(result.matchedTopic, undefined, where + '失败不得带 matchedTopic，实际=' + preview(result.matchedTopic));
  return result;
}

function assertConversationShape(row, expectedActor, where = '') {
  assert.ok(row && typeof row === 'object' && !Array.isArray(row), where + 'conversation 必须是对象，实际=' + preview(row));
  assert.equal(typeof row.conversationId, 'string', where + 'conversationId 必须是字符串，实际=' + preview(row.conversationId));
  assert.match(row.conversationId, /^[A-Za-z0-9._-]{1,100}$/, where + 'conversationId 必须合消息键格式，实际=' + preview(row.conversationId));
  assert.notEqual(row.conversationId, MAIN_CONVERSATION, where + 'conversationId 不得为保留会话 ' + MAIN_CONVERSATION);
  assert.equal(row.actor, expectedActor, where + 'actor 应为 ' + expectedActor + '，实际=' + preview(row.actor));
  for (const key of ['title', 'topic']) {
    assert.equal(typeof row[key], 'string', where + key + ' 必须是字符串，实际=' + preview(row[key]));
    assert.ok(row[key].trim().length > 0, where + key + ' 必须非空');
  }
  assert.ok(['active', 'archived'].includes(row.status), where + 'status 必须是 active/archived，实际=' + preview(row.status));
  assert.equal(typeof row.createdAt, 'string', where + 'createdAt 必须是字符串，实际=' + preview(row.createdAt));
  assert.ok(Number.isFinite(Date.parse(row.createdAt)), where + 'createdAt 必须可解析为时间，实际=' + preview(row.createdAt));
  if (row.status === 'active') {
    assert.equal(row.archivedAt, undefined, where + 'active 行不得带 archivedAt，实际=' + preview(row.archivedAt));
  } else {
    assert.equal(typeof row.archivedAt, 'string', where + 'archived 行必须带 archivedAt 字符串，实际=' + preview(row.archivedAt));
    assert.ok(Number.isFinite(Date.parse(row.archivedAt)), where + 'archivedAt 必须可解析为时间，实际=' + preview(row.archivedAt));
  }
  return row;
}

function assertCreateOk(result, actor, label = '') {
  const where = label ? label + '：' : '';
  assert.ok(result && typeof result === 'object' && !Array.isArray(result), where + '必须返回结果对象，实际=' + preview(result));
  assert.equal(result.ok, true, where + '期望 ok:true，实际=' + preview(result));
  const row = assertConversationShape(result.conversation, actor, where);
  assert.equal(row.status, 'active', where + '新建会话必须 active，实际=' + preview(row.status));
  return row;
}

function assertListOk(result, label = '') {
  const where = label ? label + '：' : '';
  assert.ok(result && typeof result === 'object' && !Array.isArray(result), where + '必须返回结果对象，实际=' + preview(result));
  assert.equal(result.ok, true, where + '期望 ok:true，实际=' + preview(result));
  assert.ok(Array.isArray(result.conversations), where + 'conversations 必须是数组，实际=' + preview(result.conversations));
  return result.conversations;
}

function assertStoreFail(result, expectedCode, label = '') {
  const where = label ? label + '：' : '';
  assert.ok(result && typeof result === 'object' && !Array.isArray(result), where + '必须返回结果对象，实际=' + preview(result));
  assert.equal(result.ok, false, where + '期望显式 ok:false，实际=' + preview(result));
  assert.equal(result.code, expectedCode, where + 'code 应为 ' + expectedCode + '，实际=' + preview(result.code));
  assert.equal(typeof result.message, 'string', where + 'message 必须是字符串，实际=' + preview(result.message));
  assert.ok(result.message.trim().length > 0, where + 'message 必须非空可读');
  assert.equal(result.conversation, undefined, where + '失败不得带 conversation，实际=' + preview(result.conversation));
  return result;
}

// ---------------- 消息夹具（复用既有 messageStore 的 [actor, conversationId] 隔离） ----------------
const messages = () => createMessageStore({ filePath: MESSAGES_PATH });
const idsIn = (actor, conversationId) => messages().list({ actor, conversationId }).items.map((item) => item.id);
const appendMsg = (actor, conversationId, id, text) => {
  const result = messages().append({ actor, conversationId, id, role: 'user', text });
  assert.equal(result.ok, true, '夹具：append 失败 ' + actor + '/' + conversationId + '/' + id + ' → ' + preview(result));
};

// =====================================================================================
// 0) 契约存在性
// =====================================================================================
test('H1-0 契约存在性：conversationRouter 导出 routeMessage；conversationStore（或 messageStore 扩展）导出 createConversationStore', async () => {
  const fn = await requireRouter();
  assert.equal(typeof fn, 'function');
  await openStore();
});

// =====================================================================================
// a) 无指定 → 默认 main（basis='default'）；纯判定不建盘；非法入参显式失败
// =====================================================================================
test('H1-a 无指定 → 默认 main（basis=default）；routeMessage 纯判定不建盘；非法入参显式 conv.invalid_input', async () => {
  await requireRouter();
  const beforeExists = fs.existsSync(CONVERSATIONS_PATH);

  const first = await callRoute({ actor: 'default-a', text: '今天天气不错' });
  assertRouteOk(first, MAIN_CONVERSATION, 'default', '无指定默认 main');
  const second = await callRoute({ actor: 'default-a', text: '随便聊聊', now: 1736899200000 });
  assertRouteOk(second, MAIN_CONVERSATION, 'default', '无会话时仍默认 main');
  assert.equal(fs.existsSync(CONVERSATIONS_PATH), beforeExists, 'routeMessage 纯判定：不得创建会话文件');

  for (const [label, args] of [
    ['actor 缺失', { text: '你好' }],
    ['actor 空串', { actor: '   ', text: '你好' }],
    ['text 缺失', { actor: 'default-a' }],
    ['text 空串', { actor: 'default-a', text: '   ' }],
    ['now 非法', { actor: 'default-a', text: '你好', now: 'abc' }],
    ['conversationId 非字符串', { actor: 'default-a', text: '你好', conversationId: 7 }],
  ]) {
    assertRouteFail(await callRoute(args), label);
  }
});

// =====================================================================================
// b) 显式指定 → 尊重（basis='explicit'）；显式优先于主题
// =====================================================================================
test('H1-b 显式指定 side → 尊重（basis=explicit）；显式 main → explicit；显式优先于主题命中', async () => {
  await requireRouter();
  const conv = assertCreateOk(await callStore('create', { actor: 'explicit-a', title: '写作搭子', topic: '写作' }), 'explicit-a', 'b 夹具');

  const bySide = await callRoute({ actor: 'explicit-a', text: '随便一句', conversationId: conv.conversationId });
  assertRouteOk(bySide, conv.conversationId, 'explicit', '显式指定 side');

  const byMain = await callRoute({ actor: 'explicit-a', text: '继续写作', conversationId: MAIN_CONVERSATION });
  assertRouteOk(byMain, MAIN_CONVERSATION, 'explicit', '显式指定 main（优先于主题命中）');
});

// =====================================================================================
// c) 主题匹配 → basis='topic' + matchedTopic
// =====================================================================================
test('H1-c 文本命中侧边主题 → 路由该侧边（basis=topic + matchedTopic）；大小写不敏感、多命中取创建顺序、只匹配 topic、跨 actor 不可见', async () => {
  await requireRouter();
  const actor = 'topic-a';
  const fitness = assertCreateOk(await callStore('create', { actor, title: '健身搭子', topic: '健身' }), actor, 'c 夹具1');
  const english = assertCreateOk(await callStore('create', { actor, title: '英语角', topic: 'Fitness' }), actor, 'c 夹具2');
  const short = assertCreateOk(await callStore('create', { actor, title: '单字主题', topic: '健' }), actor, 'c 夹具3');
  assert.notEqual(short.conversationId, fitness.conversationId, '夹具：单字主题会话应是独立会话');

  const hit1 = await callRoute({ actor, text: '今天去健身打卡了吗' });
  assertRouteOk(hit1, fitness.conversationId, 'topic', '主题命中', '健身');

  const hit2 = await callRoute({ actor, text: '明天 FITNESS 打卡' });
  assertRouteOk(hit2, english.conversationId, 'topic', '大小写不敏感', 'Fitness');

  const hit3 = await callRoute({ actor, text: '今天去健身啦' });
  assertRouteOk(hit3, fitness.conversationId, 'topic', '多命中按创建顺序取第一个', '健身');

  const titleOnly = await callRoute({ actor, text: '英语角见面聊' });
  assertRouteOk(titleOnly, MAIN_CONVERSATION, 'default', '只匹配 topic 不匹配 title');

  const other = await callRoute({ actor: 'topic-b', text: '今天去健身啦' });
  assertRouteOk(other, MAIN_CONVERSATION, 'default', '其它 actor 的主题不可见');
});

// =====================================================================================
// d) 二次校验 → 回落 main
// =====================================================================================
test('H1-d 二次校验：显式未知 id / 他人 id / 空串 / 格式非法 → 回落 main（basis=default）', async () => {
  await requireRouter();
  const mine = assertCreateOk(await callStore('create', { actor: 'invalid-a', title: '自己的会话', topic: '出差' }), 'invalid-a', 'd 夹具1');
  const theirs = assertCreateOk(await callStore('create', { actor: 'other-d', title: '别人的会话', topic: '出差' }), 'other-d', 'd 夹具2');

  for (const [label, conversationId] of [
    ['未知 id', 'side-ghost-123'],
    ['他人会话 id', theirs.conversationId],
    ['空串', ''],
    ['格式非法', 'bad id!'],
  ]) {
    const result = await callRoute({ actor: 'invalid-a', text: '你好', conversationId });
    assertRouteOk(result, MAIN_CONVERSATION, 'default', label + ' → 回落 main');
  }

  const ok = await callRoute({ actor: 'invalid-a', text: '你好', conversationId: mine.conversationId });
  assertRouteOk(ok, mine.conversationId, 'explicit', '自己的会话仍显式有效（回落只针对非法目标）');
});

// =====================================================================================
// e) 侧边消息不串（经路由落库，复用 messageStore 隔离）
// =====================================================================================
test('H1-e 侧边消息不串：经路由落库后，main 不含 side 消息、side 不含 main 消息、actor 间互不可见', async () => {
  await requireRouter();
  const actor = 'iso-a';
  const side = assertCreateOk(await callStore('create', { actor, title: '读书会', topic: '读书' }), actor, 'e 夹具');

  const routedSide = await callRoute({ actor, text: '继续读书《人月神话》' });
  assertRouteOk(routedSide, side.conversationId, 'topic', '路由到读书侧边', '读书');
  appendMsg(actor, routedSide.conversationId, 'iso-a-side-1', '继续读书《人月神话》');

  const routedMain = await callRoute({ actor, text: '今天吃什么' });
  assertRouteOk(routedMain, MAIN_CONVERSATION, 'default', '无主题回 main');
  appendMsg(actor, routedMain.conversationId, 'iso-a-main-1', '今天吃什么');

  assert.deepEqual(idsIn(actor, MAIN_CONVERSATION), ['iso-a-main-1'], 'main 列表不得包含 side 消息');
  assert.deepEqual(idsIn(actor, side.conversationId), ['iso-a-side-1'], 'side 列表只含自己的消息');

  appendMsg('iso-b', MAIN_CONVERSATION, 'iso-b-main-1', '乙的主消息');
  assert.deepEqual(idsIn(actor, MAIN_CONVERSATION), ['iso-a-main-1'], '其它 actor 的消息不得串进本 actor 的 main');
  assert.deepEqual(idsIn('iso-b', MAIN_CONVERSATION), ['iso-b-main-1'], '乙的 main 不含甲的消息');
});

// =====================================================================================
// f) 会话实体 CRUD
// =====================================================================================
test('H1-f 会话实体：create 形状与 id 唯一、list 顺序与 actor 隔离、rename 双字段更新且路由随新 topic、archive 幂等、main 不可操作、非法入参显式码', async () => {
  await requireRouter();
  const actor = 'crud-a';
  const first = assertCreateOk(await callStore('create', { actor, title: '旅行规划', topic: '旅行' }), actor, 'f 创建1');
  const second = assertCreateOk(await callStore('create', { actor, title: '旅行规划二', topic: '出行' }), actor, 'f 创建2');
  assert.notEqual(second.conversationId, first.conversationId, '同 actor 会话 id 必须唯一');

  const listed = assertListOk(await callStore('list', { actor }), 'f list');
  assert.equal(listed.length, 2, 'list 应返回本 actor 全部会话，实际=' + preview(listed.map((row) => row.conversationId)));
  assert.deepEqual(
    listed.map((row) => row.conversationId),
    [first.conversationId, second.conversationId],
    'list 必须按创建顺序',
  );
  for (const row of listed) assertConversationShape(row, actor, 'list 行');

  assert.deepEqual(assertListOk(await callStore('list', { actor: 'crud-b' }), '他人 list'), [], '他人 list 必须为空');

  // rename：title 与 topic 同时更新；路由随新 topic 生效
  const renamed = await callStore('rename', { actor, conversationId: first.conversationId, title: '出差规划', topic: '出差' });
  assert.equal(renamed.ok, true, 'rename 应 ok:true，实际=' + preview(renamed));
  assertConversationShape(renamed.conversation, actor, 'rename 行');
  assert.equal(renamed.conversation.title, '出差规划', 'rename 必须更新 title');
  assert.equal(renamed.conversation.topic, '出差', 'rename 必须更新 topic');
  assert.equal(renamed.conversation.status, 'active', 'rename 不得改变 status');

  const afterRename = await callRoute({ actor, text: '准备出差材料' });
  assertRouteOk(afterRename, first.conversationId, 'topic', '路由必须随 rename 后的新 topic', '出差');
  const oldTopic = await callRoute({ actor, text: '查旅行攻略' });
  assertRouteOk(oldTopic, MAIN_CONVERSATION, 'default', '旧 topic 不得再命中');

  // archive：幂等；list 仍可见（status=archived）
  const archived = await callStore('archive', { actor, conversationId: first.conversationId });
  assert.equal(archived.ok, true, 'archive 应 ok:true，实际=' + preview(archived));
  assertConversationShape(archived.conversation, actor, 'archive 行');
  assert.equal(archived.conversation.status, 'archived', 'archive 后 status 必须 archived');
  const again = await callStore('archive', { actor, conversationId: first.conversationId });
  assert.equal(again.ok, true, '重复归档必须幂等成功，实际=' + preview(again));
  assert.equal(again.conversation.status, 'archived', '重复归档 status 仍 archived');

  const afterArchive = assertListOk(await callStore('list', { actor }), '归档后 list');
  assert.equal(
    afterArchive.filter((row) => row.conversationId === first.conversationId)[0].status,
    'archived',
    '归档会话仍在 list（status=archived）',
  );

  // rename 对已归档行同样生效
  const renameArchived = await callStore('rename', { actor, conversationId: first.conversationId, title: '归档出差', topic: '出差' });
  assert.equal(renameArchived.ok, true, 'rename 已归档会话应生效，实际=' + preview(renameArchived));
  assert.equal(renameArchived.conversation.title, '归档出差', 'rename 已归档会话应更新 title');

  // main 不可 rename/archive；未知/他人不可操作
  const theirs = assertCreateOk(await callStore('create', { actor: 'crud-x', title: '他人的会话', topic: '杂项' }), 'crud-x', 'f 夹具x');
  const notFoundCases = [
    ['rename main', 'rename', { actor, conversationId: MAIN_CONVERSATION, title: 'x', topic: 'y' }],
    ['archive main', 'archive', { actor, conversationId: MAIN_CONVERSATION }],
    ['rename 未知', 'rename', { actor, conversationId: 'side-ghost', title: 'x', topic: 'y' }],
    ['archive 未知', 'archive', { actor, conversationId: 'side-ghost' }],
    ['rename 他人', 'rename', { actor, conversationId: theirs.conversationId, title: 'x', topic: 'y' }],
    ['archive 他人', 'archive', { actor, conversationId: theirs.conversationId }],
  ];
  for (const [label, method, payload] of notFoundCases) {
    assertStoreFail(await callStore(method, payload), 'conv.not_found', label);
  }

  const invalidCases = [
    ['create actor 空', 'create', { actor: '   ', title: 'x', topic: 'y' }],
    ['create title 空', 'create', { actor, title: '  ', topic: 'y' }],
    ['create topic 空', 'create', { actor, title: 'x', topic: '' }],
    ['rename 缺 topic', 'rename', { actor, conversationId: second.conversationId, title: 'x' }],
    ['rename 缺 title', 'rename', { actor, conversationId: second.conversationId, topic: 'y' }],
    ['list actor 空', 'list', { actor: '' }],
  ];
  for (const [label, method, payload] of invalidCases) {
    assertStoreFail(await callStore(method, payload), 'conv.invalid_input', label);
  }
});

// =====================================================================================
// g) 归档不参与主题路由 + 显式归档回落
// =====================================================================================
test('H1-g 已归档会话不参与主题路由；显式指定已归档 id → 回落 main；list 仍可见', async () => {
  await requireRouter();
  const actor = 'arch-a';
  const game = assertCreateOk(await callStore('create', { actor, title: '游戏搭子', topic: '游戏' }), actor, 'g 夹具');
  const archived = await callStore('archive', { actor, conversationId: game.conversationId });
  assert.equal(archived.ok, true, '夹具：归档应成功，实际=' + preview(archived));

  const byTopic = await callRoute({ actor, text: '今晚打游戏' });
  assertRouteOk(byTopic, MAIN_CONVERSATION, 'default', '归档会话不得被主题命中');

  const byExplicit = await callRoute({ actor, text: '今晚打游戏', conversationId: game.conversationId });
  assertRouteOk(byExplicit, MAIN_CONVERSATION, 'default', '显式指定已归档 → 二次校验回落 main');

  const listed = assertListOk(await callStore('list', { actor }), '归档后 list');
  assert.equal(listed.length, 1, '归档会话仍在 list');
  assert.equal(listed[0].status, 'archived', 'list 中 status=archived');
});

// =====================================================================================
// h) 现状基线（应恒绿）：messageStore 按 [actor, conversationId] 隔离
// =====================================================================================
test('H1-h 现状基线（应恒绿）：messageStore 按 [actor, conversationId] 隔离', async () => {
  appendMsg('base-a', MAIN_CONVERSATION, 'base-a-main', '甲的主消息');
  appendMsg('base-a', 'side', 'base-a-side', '甲的侧边消息');
  appendMsg('base-b', MAIN_CONVERSATION, 'base-b-main', '乙的主消息');

  assert.deepEqual(idsIn('base-a', MAIN_CONVERSATION), ['base-a-main'], 'main 不得含 side 消息');
  assert.deepEqual(idsIn('base-a', 'side'), ['base-a-side'], 'side 只含自己的消息');
  assert.deepEqual(idsIn('base-b', MAIN_CONVERSATION), ['base-b-main'], 'actor 之间不得串消息');
  assert.deepEqual(idsIn('base-b', 'side'), [], '乙没有 side 会话');
});
