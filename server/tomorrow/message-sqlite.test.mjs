// E0 存储迁移第 1 批：消息存储 SQLite 版与 JSON 版逐操作逐字一致；双写对账；导入幂等；账号清除。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createMessageStore, importMessagesToSqlite, purgeMessagesSqlite, messageStoreParity, messageStoreMode } from './messageStore.js';
import { closeTomorrowDb } from './storage/tomorrowDb.js';

function dirs() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'msgsql-'));
  return { dir, file: path.join(dir, 'messages.json'), db: path.join(dir, 'tomorrow.sqlite') };
}
let t = 0;
const clock = () => new Date(Date.UTC(2026, 11, 10, 8, 0, t++)).toISOString();

// 同一串操作分别在两个后端上做，结果逐个比较
function script(store) {
  const out = [];
  const a = (x) => out.push(JSON.parse(JSON.stringify(x)));
  a(store.list({ actor: 'u1' }));
  a(store.append({ actor: 'u1', id: 'user-1', role: 'user', text: '我在上海工作', ts: '2026-12-10T08:00:00.000Z' }));
  a(store.append({ actor: 'u1', id: 'assistant-1', role: 'assistant', text: '记下了', mode: 'real', ts: '2026-12-10T08:00:01.000Z' }));
  a(store.append({ actor: 'u1', id: 'user-1', role: 'user', text: '我在上海工作', ts: '2026-12-10T08:00:00.000Z' })); // 同轮重放
  a(store.append({ actor: 'u1', id: 'user-1', role: 'user', text: '别的内容' })); // 冲突
  a(store.append({ actor: 'u1', conversationId: 'side-a', id: 'user-2', role: 'user', text: '旁聊第一句', ts: '2026-12-10T09:00:00.000Z' }));
  a(store.append({ actor: 'u1', id: 'user-3', role: 'user', text: '我对花生过敏', ts: '2026-12-10T10:00:00.000Z', private: true }));
  for (let i = 0; i < 60; i++) store.append({ actor: 'u1', conversationId: 'long', id: 'm-' + i, role: i % 2 ? 'assistant' : 'user', text: '第 ' + i + ' 句', ts: '2026-12-10T11:00:' + String(i % 60).padStart(2, '0') + '.000Z' });
  a(store.append({ actor: 'u2', id: 'user-1', role: 'user', text: '别人的话', ts: '2026-12-10T08:00:00.000Z' }));
  a(store.list({ actor: 'u1' }));
  a(store.list({ actor: 'u1', conversationId: 'long', limit: 50 }));
  const first = store.list({ actor: 'u1', conversationId: 'long', limit: 20 });
  a(first);
  a(store.list({ actor: 'u1', conversationId: 'long', cursor: first.nextCursor, limit: 20 }));
  a(store.list({ actor: 'u1', conversationId: 'long', since: 55, limit: 10 }));
  a(store.list({ actor: 'u1', conversationId: 'long', missing: ['m-3', 'nope'], includeTaskTurns: true }));
  a(store.list({ actor: 'u1', cursor: 'bad' }));
  a(store.setGloss({ actor: 'u1', text: '我在上海工作', gloss: '上海 工作 城市' }));
  a(store.setGloss({ actor: 'u1', text: '我在上海工作', gloss: '再注一次' }));
  a(store.setInterrupted({ actor: 'u1', id: 'user-1', interrupted: true, at: '2026-12-10T12:00:00.000Z' }));
  a(store.setInterrupted({ actor: 'u1', id: 'user-1', interrupted: true }));
  a(store.userEpisodes({ actor: 'u1', excludeConversationId: 'long' }));
  a(store.redactUserUtterances({ actor: 'u1', matches: (s) => /上海/.test(s) }));
  a(store.list({ actor: 'u1' }));
  a(store.sideConversations({ actor: 'u1' }));
  a(store.removeConversation({ actor: 'u1', conversationId: 'side-a' }));
  a(store.removeConversation({ actor: 'u1', conversationId: 'side-a' }));
  a(store.removeConversation({ actor: 'u1', conversationId: 'main' }));
  a(store.sideConversations({ actor: 'u1' }));
  a(store.userEpisodes({ actor: 'u1' }));
  return out;
}

test('SQLite 版与 JSON 版：同一串操作（追加 / 重放 / 冲突 / 分页 / 增量 / 补拉 / 检索注 / 中断标记 / 墓碑 / 旁聊 / 删会话）结果逐字一致', () => {
  const j = dirs(); const s = dirs();
  t = 0; const a = script(createMessageStore({ filePath: j.file, now: clock, mode: 'json' }));
  t = 0; const b = script(createMessageStore({ filePath: s.file, now: clock, mode: 'sqlite', dbPath: s.db }));
  assert.equal(a.length, b.length);
  for (let i = 0; i < a.length; i++) assert.deepEqual(b[i], a[i], '第 ' + i + ' 步不一致');
  assert.equal(fs.existsSync(s.file), false, 'sqlite 模式不写 JSON');
  closeTomorrowDb(s.db);
});

test('双写：JSON 为准、SQLite 同步，整串操作零差异；导入幂等；清除只删本人', () => {
  const d = dirs();
  const before = messageStoreParity();
  t = 0; script(createMessageStore({ filePath: d.file, now: clock, mode: 'dual', dbPath: d.db }));
  const after = messageStoreParity();
  assert.equal(after.mismatches - before.mismatches, 0, JSON.stringify(after.last));
  assert.ok(after.reads > before.reads && after.writes > before.writes);
  // 双写出来的库与「从 JSON 导入」等价：再导一次不新增
  const again = importMessagesToSqlite({ filePath: d.file, dbPath: d.db });
  assert.equal(again.ok, true);
  assert.equal(again.inserted, 0);
  // 只有 JSON 的老数据：导入后 SQLite 读出来一致
  const old = dirs();
  t = 0; script(createMessageStore({ filePath: old.file, now: clock, mode: 'json' }));
  const imp = importMessagesToSqlite({ filePath: old.file, dbPath: old.db });
  assert.equal(imp.ok, true);
  assert.ok(imp.inserted > 60);
  const js = createMessageStore({ filePath: old.file, mode: 'json' });
  const sq = createMessageStore({ filePath: old.file, mode: 'sqlite', dbPath: old.db });
  for (const args of [{ actor: 'u1' }, { actor: 'u1', conversationId: 'long', limit: 50 }, { actor: 'u2' }]) assert.deepEqual(sq.list(args), js.list(args));
  assert.equal(importMessagesToSqlite({ filePath: old.file, dbPath: old.db }).inserted, 0, '重跑不重复');
  const p = purgeMessagesSqlite('u1', { filePath: old.file, dbPath: old.db });
  assert.equal(p.ok, true);
  assert.ok(p.removed > 0);
  assert.equal(sq.list({ actor: 'u1' }).items.length, 0);
  assert.equal(sq.list({ actor: 'u2' }).items.length, 1, '别人的不动');
  assert.deepEqual(purgeMessagesSqlite('u1', { filePath: path.join(os.tmpdir(), 'nope', 'messages.json') }), { ok: true, removed: 0 });
  for (const x of [d, old]) closeTomorrowDb(x.db);
});

test('模式开关：默认 json；只认 dual / sqlite 两个值', () => {
  assert.equal(messageStoreMode({}), 'json');
  assert.equal(messageStoreMode({ TOMORROW_STORE_MESSAGES: 'dual' }), 'dual');
  assert.equal(messageStoreMode({ TOMORROW_STORE_MESSAGES: 'sqlite' }), 'sqlite');
  assert.equal(messageStoreMode({ TOMORROW_STORE_MESSAGES: 'mysql' }), 'json');
});

test('双写：不带时间戳的追加 / 中断标记，两边拿到同一个时间（真机抓到的差几毫秒问题）', async () => {
  const d = dirs();
  const before = messageStoreParity().mismatches;
  const store = createMessageStore({ filePath: d.file, mode: 'dual', dbPath: d.db }); // 真时钟
  store.append({ actor: 'u9', id: 'user-a', role: 'user', text: '第一句' });
  await new Promise((r) => setTimeout(r, 5));
  store.append({ actor: 'u9', id: 'assistant-a', role: 'assistant', text: '回你', mode: 'real' });
  store.setInterrupted({ actor: 'u9', id: 'user-a', interrupted: true });
  store.list({ actor: 'u9' });
  store.userEpisodes({ actor: 'u9' });
  assert.equal(messageStoreParity().mismatches - before, 0, JSON.stringify(messageStoreParity().last));
  closeTomorrowDb(d.db);
});

test('导入 --resync：以 JSON 为准覆盖已经不一致的会话', () => {
  const d = dirs();
  const js = createMessageStore({ filePath: d.file, mode: 'json' });
  js.append({ actor: 'u1', id: 'user-1', role: 'user', text: 'JSON 里的', ts: '2026-12-10T08:00:00.000Z' });
  const sq = createMessageStore({ filePath: d.file, mode: 'sqlite', dbPath: d.db });
  sq.append({ actor: 'u1', id: 'user-1', role: 'user', text: 'JSON 里的', ts: '2026-12-10T08:00:00.999Z' });
  assert.notDeepEqual(sq.list({ actor: 'u1' }), js.list({ actor: 'u1' }));
  assert.equal(importMessagesToSqlite({ filePath: d.file, dbPath: d.db }).inserted, 0, '普通导入不覆盖');
  importMessagesToSqlite({ filePath: d.file, dbPath: d.db, resync: true });
  assert.deepEqual(sq.list({ actor: 'u1' }), js.list({ actor: 'u1' }));
  closeTomorrowDb(d.db);
});

test('看数与清除在 sqlite 模式下也对：管理台按库读用户消息；账号清除删库里的行', async () => {
  const { userMessageStamps } = await import('./messageStore.js');
  const d = dirs();
  const sq = createMessageStore({ filePath: d.file, mode: 'sqlite', dbPath: d.db });
  sq.append({ actor: 'u1', id: 'user-1', role: 'user', text: '一', ts: '2026-12-10T08:00:00.000Z' });
  sq.append({ actor: 'u1', id: 'assistant-1', role: 'assistant', text: '二', mode: 'real', ts: '2026-12-10T08:00:01.000Z' });
  sq.append({ actor: 'u2', id: 'user-1', role: 'user', text: '三', ts: '2026-12-10T09:00:00.000Z' });
  assert.deepEqual(userMessageStamps({ filePath: d.file, mode: 'sqlite', dbPath: d.db }).map((x) => x.actor).sort(), ['u1', 'u2']);
  assert.equal(userMessageStamps({ filePath: d.file, mode: 'json' }), null, 'json 模式没文件 = 读不到');
  const { purgeAdditionalDomains } = await import('./application/ownerPurge.js');
  const r = purgeAdditionalDomains('u1', { STORE_DATA_DIR: d.dir, TOMORROW_MESSAGES_PATH: d.file, TOMORROW_SQLITE_PATH: d.db });
  const dom = r.find((x) => x.name === 'tomorrow-sqlite');
  assert.equal(dom.removed, 2);
  assert.equal(sq.list({ actor: 'u1' }).items.length, 0);
  assert.equal(sq.list({ actor: 'u2' }).items.length, 1);
  closeTomorrowDb(d.db);
});
