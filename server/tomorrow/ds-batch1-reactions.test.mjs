// ds-batch1-reactions.test.mjs —— T1.9 消息表情回应 7 种（DSH 冻结验收反例，主题：消息表情回应）
// 基线：923a00f（全量 1367 全绿，功能已实现）。用途：冻结验收——本文件应直接全绿；
// 若变红，说明实现与下列口径不符（只报告，不改产品代码）。
//
// 口径（对齐任务清单）：
//   a) 正式回应码枚举导出 7 种，code 唯一（可选择、替换、撤回的公共契约）；
//   b) 设置表情 → 服务端读回该消息的角标含该 code；清空浏览器存储后，
//      服务端仍能按「账号 + 会话 + 消息」从持久化状态恢复角标；
//   c) 替换表情 → 同一消息 / 同一人 / 同一会话只保留最新一个（不叠加）；
//   d) 撤回表情 → 角标清空；
//   e) 不同账号、不同会话隔离（A 的表情不出现在 B）；
//   f) 旧版离线队列里的表情（只有 emoji、没有 reactionCode）也能同步并被服务端读回。
//
// 观测口径均走公开接缝：public/tomorrow-reactions.js（码表）、
// app/api/tomorrow/feedback(POST/DELETE) + app/api/tomorrow/messages(GET includeReactions=1)
// （真实读写口，与服务端持久化一致）、server/tomorrow/messageReactions.js（读回角标的连接层，与账号过滤同口径）。
//
// 运行：node --test server/tomorrow/ds-batch1-reactions.test.mjs（从仓库根执行）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-batch1-reactions-'));
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.LEGACY_STORE_DIR = path.join(dir, 'legacy');
process.env.P5_STORE_PATH = path.join(dir, 'p5.sqlite');
process.env.TOMORROW_STATE_PATH = path.join(dir, 'tomorrow-state.json');
process.env.TOMORROW_MESSAGES_PATH = path.join(dir, 'messages.json');
process.env.P5_SESSION_SECRET = 'ds-batch1-reactions-secret';
process.env.SCHEDULER_ENABLED = '0';
delete process.env.TOMORROW_DEMO_ACTOR;
fs.mkdirSync(path.join(dir, 'store'), { recursive: true });
fs.mkdirSync(path.join(dir, 'legacy'), { recursive: true });
// server/store/sqlite.js 的迁移/夹具目录按 process.cwd() 解析：本文件要求从仓库根执行 node --test
if (process.cwd() !== ROOT) process.chdir(ROOT);

// next/server + '@/...' 路径别名（与 routes-core.test.mjs 同款路由夹具）
if (typeof module.registerHooks === 'function') {
  module.registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === 'next/server') {
        return { url: pathToFileURL(path.join(ROOT, 'node_modules', 'next', 'server.js')).href, shortCircuit: true };
      }
      if (specifier.startsWith('@/')) {
        const base = path.join(ROOT, specifier.slice(2));
        for (const cand of [base + '.js', path.join(base, 'index.js')]) {
          if (fs.existsSync(cand)) return { url: pathToFileURL(cand).href, shortCircuit: true };
        }
        return { url: pathToFileURL(base).href, shortCircuit: true };
      }
      return nextResolve(specifier, context);
    },
  });
}

const auth = await import(pathToFileURL(path.join(ROOT, 'server', 'p5', 'auth.js')).href);
const { ensureSqlite } = await import(pathToFileURL(path.join(ROOT, 'server', 'store', 'sqlite.js')).href);
ensureSqlite(); // 触发迁移：反馈事件的 SQLite 投影需要表结构
const contract = (await import(pathToFileURL(path.join(ROOT, 'public', 'tomorrow-reactions.js')).href)).default;
const { createFeedbackStore } = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'feedback.js')).href);
const { decodeMessageReaction, withMessageReactions } = await import(
  pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'messageReactions.js')).href);
const { createMessageStore } = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'messageStore.js')).href);
const feedbackRoute = await import(pathToFileURL(path.join(ROOT, 'app', 'api', 'tomorrow', 'feedback', 'route.js')).href);
const feedbackIdRoute = await import(pathToFileURL(path.join(ROOT, 'app', 'api', 'tomorrow', 'feedback', '[id]', 'route.js')).href);
const messagesRoute = await import(pathToFileURL(path.join(ROOT, 'app', 'api', 'tomorrow', 'messages', 'route.js')).href);

const TOKEN = auth.issueSession('demo-operator');
const mk = (method, url, { body, token = TOKEN } = {}) => new Request('http://local' + url, {
  method,
  headers: { ...(token ? { 'x-p5-session': token } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
  body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)),
});
const call = async (res) => ({ status: res.status, body: await res.json().catch(() => null) });

const FEEDBACK_URL = '/api/tomorrow/feedback';
const msgStore = createMessageStore();
function seedMessage(id, text, conversationId = 'main', actor = 'demo-operator') {
  const r = msgStore.append({ actor, conversationId, id, role: 'assistant', text, ts: new Date().toISOString() });
  assert.equal(r.ok, true, '夹具错误（非功能缺失）：消息 ' + id + ' 应可写入，实际=' + JSON.stringify(r));
}
async function getMessages(conversationId = 'main') {
  return call(await messagesRoute.GET(mk('GET',
    '/api/tomorrow/messages?includeReactions=1&conversationId=' + encodeURIComponent(conversationId))));
}
async function postReaction(body) {
  return call(await feedbackRoute.POST(mk('POST', FEEDBACK_URL, {
    body: { kind: 'reaction', conversationId: 'main', by: 'user', ...body },
  })));
}
async function deleteFeedback(feedbackId) {
  const id = String(feedbackId);
  return call(await feedbackIdRoute.DELETE(
    mk('DELETE', FEEDBACK_URL + '/' + encodeURIComponent(id)),
    { params: Promise.resolve({ id }) },
  ));
}
const findMessage = (page, id) => (page.body?.items || []).find((m) => m.id === id);

test.after(() => {
  try { globalThis.__todaySqlite?.close?.(); } catch (_) { /* ignore */ }
  delete globalThis.__todaySqlite;
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) { /* ignore */ }
});

// a) 反应码枚举导出 7 种（code 唯一）
test('a) 正式回应码枚举导出 7 种，code 唯一且可写可解', () => {
  assert.ok(contract && Array.isArray(contract.entries), '应导出 reaction 码表 entries');
  assert.equal(contract.entries.length, 7, '正式回应码应为 7 种，实际=' + contract.entries.length);
  const codes = contract.entries.map((e) => e.code);
  assert.equal(new Set(codes).size, 7, '7 个 code 必须唯一，实际=' + JSON.stringify(codes));
  assert.deepEqual([...codes].sort(),
    ['celebrate', 'got_it', 'heart', 'looking_into_it', 'thumbs_up', 'using_browser', 'wave'],
    '7 个正式回应码应与冻结口径一致');
  for (const entry of contract.entries) {
    assert.equal(typeof entry.code, 'string', 'code 应为字符串');
    assert.equal(typeof entry.emoji, 'string', 'emoji 应为字符串');
    assert.ok(entry.emoji.length > 0, entry.code + ' 应有可见字形');
    assert.equal(contract.resolve(entry.code)?.code, entry.code, entry.code + ' 应能被 resolve 回同一 code');
    const decoded = decodeMessageReaction({ reactionCode: entry.code, emoji: entry.emoji });
    assert.equal(decoded?.code, entry.code, entry.code + ' 应能被服务端解码为同一 code');
  }
  // 未登记的 code / 冲突的 code+emoji 组合都不是正式回应
  assert.equal(contract.resolve('no_such_reaction'), null);
  assert.equal(decodeMessageReaction({ reactionCode: 'no_such_reaction' }), null);
  assert.equal(decodeMessageReaction({ reactionCode: 'heart', emoji: '👍' }), null,
    'code 与 emoji 指向不同回应时必须拒绝，不得静默取其一');
});

// b) 设置表情 → 读回该消息的角标含该 code（服务端持久化；浏览器存储清空后按账号/会话/消息恢复）
test('b) 设置表情 → 服务端角标读回该 code（清空浏览器存储后仍可恢复）', async () => {
  seedMessage('msg-rx-b', '今天下午三点开会');
  const created = await postReaction({ msgId: 'msg-rx-b', reactionCode: 'thumbs_up', emoji: '👍' });
  assert.equal(created.status, 200, '设置表情应 200，实际=' + JSON.stringify(created.body));
  assert.equal(created.body.object, 'feedback');
  assert.equal(created.body.created, true, '首次设置应 created=true');
  const rec = created.body.feedback;
  assert.equal(rec.reactionCode, 'thumbs_up');
  assert.equal(rec.msgId, 'msg-rx-b');
  assert.equal(rec.conversationId, 'main');
  assert.equal(rec.by, 'user');

  // 服务端持久化：反应已落在服务端状态文件（与浏览器 localStorage 无关）
  const disk = JSON.parse(fs.readFileSync(process.env.TOMORROW_STATE_PATH, 'utf8'));
  const row = (disk.feedbacks || []).find((f) => f.kind === 'reaction' && f.msgId === 'msg-rx-b');
  assert.ok(row, '反应应持久化在服务端状态文件（清空浏览器存储不丢）');
  assert.deepEqual([row.reactionCode, row.conversationId, row.by], ['thumbs_up', 'main', 'user']);

  // 读回：服务端 GET messages?includeReactions=1（不读任何浏览器本地存储），角标含该 code
  const page = await getMessages();
  assert.equal(page.status, 200, '消息读回应 200，实际=' + JSON.stringify(page.body));
  const item = findMessage(page, 'msg-rx-b');
  assert.ok(item, '消息列表应包含 msg-rx-b');
  assert.deepEqual(item.reactions.map((r) => r.reactionCode), ['thumbs_up'], '角标应含 thumbs_up');
  assert.deepEqual(item.reactions.map((r) => r.emoji), ['👍']);
  assert.equal(item.reactions[0].by, 'user');
  assert.equal(item.reactions[0].id, rec.feedbackId, '角标记录应指向同一条服务端反馈');
});

// c) 替换表情 → 只保留最新一个（不叠加）
test('c) 替换表情 → 只保留最新一个（不叠加）', async () => {
  seedMessage('msg-rx-c', '周末去爬山吗');
  const first = await postReaction({ msgId: 'msg-rx-c', reactionCode: 'thumbs_up' });
  assert.equal(first.status, 200, '首次设置应 200，实际=' + JSON.stringify(first.body));
  let item = findMessage(await getMessages(), 'msg-rx-c');
  assert.equal(item.reactions.length, 1);

  // 未撤回就再设置另一个表情：服务端必须拒绝（不得叠加成两条角标）
  const stacked = await postReaction({ msgId: 'msg-rx-c', reactionCode: 'heart' });
  assert.equal(stacked.status, 409, '同消息/同人/同会话重复设置应 409 冲突，实际=' + JSON.stringify(stacked.body));
  assert.equal(stacked.body.ok, false);
  item = findMessage(await getMessages(), 'msg-rx-c');
  assert.deepEqual(item.reactions.map((r) => r.reactionCode), ['thumbs_up'], '叠加尝试后角标仍只有一条');

  // 前端替换流程 = 先撤回旧表情，再设置新表情；读回只能有最新一个
  const removed = await deleteFeedback(first.body.feedback.feedbackId);
  assert.equal(removed.status, 200, '替换第一步撤回应 200，实际=' + JSON.stringify(removed.body));
  const second = await postReaction({ msgId: 'msg-rx-c', reactionCode: 'heart' });
  assert.equal(second.status, 200, '设置新表情应 200，实际=' + JSON.stringify(second.body));
  item = findMessage(await getMessages(), 'msg-rx-c');
  assert.equal(item.reactions.length, 1, '替换后该消息角标只能有一条，实际=' + JSON.stringify(item.reactions));
  assert.deepEqual(item.reactions.map((r) => r.reactionCode), ['heart'], '只保留最新的 heart');
});

// d) 撤回表情 → 角标清空
test('d) 撤回表情 → 角标清空', async () => {
  seedMessage('msg-rx-d', '明早帮我看下日程');
  const created = await postReaction({ msgId: 'msg-rx-d', reactionCode: 'wave' });
  assert.equal(created.status, 200, '设置表情应 200，实际=' + JSON.stringify(created.body));
  let item = findMessage(await getMessages(), 'msg-rx-d');
  assert.deepEqual(item.reactions.map((r) => r.reactionCode), ['wave']);

  const removed = await deleteFeedback(created.body.feedback.feedbackId);
  assert.equal(removed.status, 200, '撤回表情应 200，实际=' + JSON.stringify(removed.body));
  assert.equal(removed.body.removed, true);

  item = findMessage(await getMessages(), 'msg-rx-d');
  assert.deepEqual(item.reactions, [], '撤回后该消息角标应清空，实际=' + JSON.stringify(item.reactions));
});

// e) 不同账号 / 不同会话隔离（A 的表情不出现在 B）
test('e) 不同账号/会话隔离：A 的表情不出现在 B', async () => {
  // 读回按账号过滤：与 messages GET includeReactions=1 使用同一 withMessageReactions
  const store = createFeedbackStore({ filePath: path.join(dir, 'isolation-state.json') });
  const page = { ok: true, items: [{ id: 'msg-rx-e', role: 'assistant' }], missingItems: [] };
  const rx = (actor, extra = {}) => store.recordFeedback({
    kind: 'reaction', actor, msgId: 'msg-rx-e', conversationId: 'main', by: 'user', reactionCode: 'heart', ...extra,
  });
  const badge = (actor, conversationId = 'main') =>
    withMessageReactions(page, store.fresh(), actor, conversationId).items[0].reactions;

  assert.equal(rx('owner-a').ok, true, '账号 A 设置表情应成功');
  assert.deepEqual(badge('owner-a').map((r) => r.reactionCode), ['heart']);
  assert.deepEqual(badge('owner-b'), [], '账号 B 不得看到账号 A 的表情角标');

  // B 在同一消息上设置自己的表情：不得顶掉 A 的，也不得混进 A 的角标
  assert.equal(rx('owner-b', { reactionCode: 'wave' }).ok, true, '账号 B 设置自己的表情应成功');
  assert.deepEqual(badge('owner-a').map((r) => r.reactionCode), ['heart'], 'A 的角标不受 B 影响');
  assert.deepEqual(badge('owner-b').map((r) => r.reactionCode), ['wave'], 'B 只看到自己的表情');

  // 会话隔离：同账号同消息，side 会话不得串到 main
  assert.equal(rx('owner-a', { conversationId: 'side', reactionCode: 'celebrate' }).ok, true);
  assert.deepEqual(badge('owner-a', 'main').map((r) => r.reactionCode), ['heart'], 'main 会话不受 side 影响');
  assert.deepEqual(badge('owner-a', 'side').map((r) => r.reactionCode), ['celebrate'], 'side 会话读到自己的表情');

  // 真实读口同样按会话隔离：同一消息在 main / side 各有一份，main 的表情不出现在 side 角标
  seedMessage('msg-rx-e2', '会话隔离校对', 'main');
  seedMessage('msg-rx-e2', '会话隔离校对', 'side');
  const reacted = await postReaction({ msgId: 'msg-rx-e2', reactionCode: 'looking_into_it', conversationId: 'main' });
  assert.equal(reacted.status, 200, 'main 会话设置表情应 200，实际=' + JSON.stringify(reacted.body));
  const mainItem = findMessage(await getMessages('main'), 'msg-rx-e2');
  const sideItem = findMessage(await getMessages('side'), 'msg-rx-e2');
  assert.deepEqual(mainItem.reactions.map((r) => r.reactionCode), ['looking_into_it'], 'main 会话应读回表情');
  assert.deepEqual(sideItem.reactions, [], 'side 会话不得读回 main 会话的表情（会话隔离）');
});

// f) 旧版离线队列里的表情（只有 emoji、没有 reactionCode）也可同步
test('f) 旧版离线队列的表情（只有 emoji）也能同步并被服务端读回', async () => {
  // 旧 Muse outbox：body 只有 emoji 字段（无 reactionCode）
  seedMessage('msg-rx-f1', '旧版队列回放');
  const legacy = await postReaction({ msgId: 'msg-rx-f1', emoji: '😂' });
  assert.equal(legacy.status, 200, '旧版队列 emoji=😂 应被服务端接受，实际=' + JSON.stringify(legacy.body));
  assert.equal(legacy.body.feedback.emoji, '😂');
  assert.equal(legacy.body.feedback.reactionCode, undefined, '旧表情不得被臆造成新的正式 code');
  let item = findMessage(await getMessages(), 'msg-rx-f1');
  assert.deepEqual(item.reactions.map((r) => [r.reactionCode, r.emoji]), [[null, '😂']],
    '旧版表情读回时应保留字形（code 为空），角标不丢');

  // 旧队列里也可能带着新表情字形：服务端归一成正式 code 后读回
  seedMessage('msg-rx-f2', '旧队列带新字形');
  const normalized = await postReaction({ msgId: 'msg-rx-f2', emoji: '👌' });
  assert.equal(normalized.status, 200, '旧版 emoji=👌 应被服务端接受，实际=' + JSON.stringify(normalized.body));
  assert.equal(normalized.body.feedback.reactionCode, 'got_it', '新表情字形应归一为正式 code');
  item = findMessage(await getMessages(), 'msg-rx-f2');
  assert.deepEqual(item.reactions.map((r) => r.reactionCode), ['got_it'], '归一后的 code 应可读回');

  // 未登记的字形不得被当作正式回应落库
  const rejected = await postReaction({ msgId: 'msg-rx-f3', emoji: '🐉' });
  assert.equal(rejected.status, 400, '未登记的字形应被拒绝（不得静默接受），实际=' + JSON.stringify(rejected.body));
});
