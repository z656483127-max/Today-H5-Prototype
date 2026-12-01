import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { registerHooks } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createMessageStore } from './messageStore.js';

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tomorrow-messages-'));
  t.after(() => {
    if (globalThis.__todaySqlite) {
      globalThis.__todaySqlite.close();
      delete globalThis.__todaySqlite;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const filePath = path.join(dir, 'messages.json');
  const messages = createMessageStore({ filePath });
  const put = (id, extra = {}) => messages.append({ actor: 'alice', id, role: 'user', text: id, ...extra });
  return { dir, filePath, messages, put };
}

test('消息：按 actor / 会话独立，重开后读回，时间相同仍按提交顺序', (t) => {
  const { filePath, put } = fixture(t);
  const ts = '2026-11-30T00:00:00.000Z';
  assert.equal(put('a', { ts }).item.seq, 1);
  assert.equal(put('b', { ts }).item.seq, 2);
  assert.equal(put('a', { actor: 'bob', ts }).item.seq, 1);
  assert.equal(put('side', { conversationId: 'side', ts }).item.seq, 1);
  const reopened = createMessageStore({ filePath });
  assert.deepEqual(reopened.list({ actor: 'alice' }).items.map((m) => m.id), ['b', 'a']);
  assert.deepEqual(reopened.list({ actor: 'bob' }).items.map((m) => m.id), ['a']);
  assert.deepEqual(reopened.list({ actor: 'alice', conversationId: 'side' }).items.map((m) => m.id), ['side']);
});

test('消息：历史翻页固定快照，读取期间有新增也不跳页', (t) => {
  const { messages, put } = fixture(t);
  for (const id of ['a', 'b', 'c', 'd']) put(id);
  const first = messages.list({ actor: 'alice', limit: 2 });
  assert.deepEqual(first.items.map((m) => m.id), ['d', 'c']);
  assert.equal(first.changeCursor, 4);
  put('e');
  const next = messages.list({ actor: 'alice', cursor: first.nextCursor, limit: 2 });
  assert.deepEqual(next.items.map((m) => m.id), ['b', 'a']);
  assert.equal(next.highWatermark, 4);
  assert.equal(next.nextCursor, null);
});

test('消息：增量用 changeCursor 续读，可固定 highWatermark 直到批次结束', (t) => {
  const { messages, put } = fixture(t);
  for (const id of ['a', 'b', 'c']) put(id);
  const first = messages.list({ actor: 'alice', since: 0, limit: 1 });
  assert.deepEqual(first.items.map((m) => m.id), ['a']);
  assert.equal(first.changeCursor, 1);
  assert.equal(first.highWatermark, 3);
  assert.equal(first.hasMore, true);
  put('d');
  const next = messages.list({ actor: 'alice', since: first.changeCursor, until: first.highWatermark });
  assert.deepEqual(next.items.map((m) => m.id), ['b', 'c']);
  assert.equal(next.changeCursor, 3);
  assert.equal(next.hasMore, false);
  assert.deepEqual(messages.list({ actor: 'alice', since: 3 }).items.map((m) => m.id), ['d']);
});

test('消息：补拉最多 50 个，只返回当前会话已知 ID', (t) => {
  const { messages, put } = fixture(t);
  put('a');
  put('other', { actor: 'bob' });
  const r = messages.list({ actor: 'alice', since: 1, missing: ['a', 'other', 'a'] });
  assert.deepEqual(r.items, []);
  assert.deepEqual(r.missingItems.map((m) => m.id), ['a']);
  assert.deepEqual(r.unresolvedIds, ['other']);
  assert.equal(messages.list({ actor: 'alice', missing: Array(50).fill('a') }).ok, true);
  assert.equal(messages.list({ actor: 'alice', missing: Array(51).fill('a') }).code, 'messages.invalid_input');
});

test('消息：重试同 ID 幂等，换文本拒绝，读游标校验', (t) => {
  const { messages, put } = fixture(t);
  const initial = put('a');
  const replay = put('a');
  assert.equal(replay.created, false);
  assert.deepEqual(initial.item, replay.item);
  assert.deepEqual(put('a', { text: 'conflict' }).code, 'messages.conflict');
  assert.equal(messages.list({ actor: 'alice' }).highWatermark, 1);
  assert.equal(messages.list({ actor: 'alice', since: 2 }).code, 'messages.invalid_cursor');
  assert.equal(messages.list({ actor: 'alice', cursor: '9:2' }).code, 'messages.invalid_cursor');
  assert.equal(messages.list({ actor: 'alice', cursor: '1:1', since: 0 }).code, 'messages.invalid_input');
});

test('消息：损坏文件读写显式失败，保留原字节；未初始化读取不建盘', (t) => {
  const { messages, filePath, put } = fixture(t);
  assert.deepEqual(messages.list({ actor: 'alice' }).items, []);
  assert.equal(fs.existsSync(filePath), false);
  fs.writeFileSync(filePath, '{bad');
  assert.equal(messages.list({ actor: 'alice' }).code, 'messages.storage_error');
  assert.equal(put('a').code, 'messages.storage_error');
  assert.equal(fs.readFileSync(filePath, 'utf8'), '{bad');
});

test('消息：活锁和刚创建的空锁均不会被其他写入清除', (t) => {
  const { filePath, put } = fixture(t);
  const lock = filePath + '.lock';
  fs.writeFileSync(lock, '');
  assert.equal(put('a').code, 'messages.busy');
  fs.writeFileSync(lock, String(process.pid));
  const old = new Date(Date.now() - 60_000);
  fs.utimesSync(lock, old, old);
  assert.equal(put('a').code, 'messages.busy');
  assert.equal(fs.readFileSync(lock, 'utf8'), String(process.pid));
});

test('消息路由与 Chat：会话鉴权、SSE 持久化、同轮重放、独立会话与保护文件隔离', async (t) => {
  const { dir, filePath } = fixture(t);
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const hook = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier.startsWith('@/')) {
        const base = path.join(root, specifier.slice(2));
        for (const candidate of [base, base + '.js', path.join(base, 'index.js')]) {
          if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
            return { url: pathToFileURL(candidate).href, shortCircuit: true };
          }
        }
      }
      return nextResolve(specifier, context);
    },
  });
  t.after(() => hook.deregister());
  process.env.STORE_BACKEND = 'json';
  process.env.STORE_DATA_DIR = path.join(dir, 'store');
  process.env.TOMORROW_STATE_PATH = path.join(dir, 'feedback.json');
  process.env.LEGACY_STORE_DIR = path.join(dir, 'legacy');
  process.env.TOMORROW_MESSAGES_PATH = filePath;
  process.env.P5_SESSION_SECRET = 'messages-test-secret';
  process.env.TOMORROW_DEMO_ACTOR = 'demo-operator';
  process.env.REAL_MODEL_ENABLED = '0';
  process.env.TOMORROW_EXTRACT_MODEL = '0';
  const { issueSession } = await import('../p5/auth.js');
  const { GET } = await import('../../app/api/tomorrow/messages/route.js');
  const { POST } = await import('../../app/api/chat/route.js');
  const token = issueSession('demo-operator');
  const url = 'http://localhost/api/tomorrow/messages';
  const headers = { 'x-p5-session': token };
  const read = (query = '') => GET(new Request(url + query, { headers }));
  const submit = (text = '测试消息甲', turnId = 'stable', signal) => POST(new Request('http://localhost/api/chat', {
    method: 'POST', headers, signal, body: JSON.stringify({ text, conversationId: 'side', turnId, noTools: true }),
  }));
  assert.equal(GET(new Request(url)).status, 401);
  assert.equal(GET(new Request(url, { headers: { 'x-p5-session': issueSession('other') } })).status, 403);
  assert.equal(read('?limit=51').status, 400);
  const response = await submit();
  assert.equal(response.status, 200);
  const concurrent = await submit('测试并行请求', 'concurrent');
  assert.equal(concurrent.status, 409);
  assert.equal((await concurrent.json()).code, 'chat.turn_in_progress');
  assert.match(await response.text(), /event: turn.completed/);
  const first = await read('?conversationId=side').json();
  assert.deepEqual(first.items.map((m) => [m.id, m.role]), [['assistant-stable', 'assistant'], ['user-stable', 'user']]);
  assert.equal(first.items[0].mode, 'mock');
  assert.match(await (await submit()).text(), /"replayed":true/);
  assert.equal((await read('?conversationId=side').json()).highWatermark, 2);
  assert.equal((await read().json()).items.length, 0);
  assert.equal((await submit('其他文本')).status, 409);
  const store = createMessageStore({ filePath });
  store.append({ actor: 'demo-operator', conversationId: 'side', id: 'user-stale', role: 'user', text: '旧消息' });
  assert.match(await (await submit('新消息', 'fresh')).text(), /turn.completed/);
  const stale = await submit('旧消息', 'stale');
  assert.equal(stale.status, 409);
  assert.equal((await stale.json()).code, 'chat.turn_superseded');
  const interrupted = await submit('这轮中途取消', 'interrupted');
  const stream = interrupted.body.getReader();
  await stream.read();
  await stream.cancel();
  const cancelledItems = (await read('?conversationId=side').json()).items;
  assert.ok(cancelledItems.some((m) => m.id === 'user-interrupted'));
  assert.ok(!cancelledItems.some((m) => m.id === 'assistant-interrupted'));
  const controller = new AbortController();
  controller.abort();
  assert.equal((await submit('取消', 'cancelled', controller.signal)).status, 409);
  assert.equal(fs.existsSync(process.env.LEGACY_STORE_DIR), false);
  fs.writeFileSync(filePath, '{bad');
  const broken = read('?conversationId=side');
  assert.equal(broken.status, 503);
  assert.equal((await broken.json()).ok, false);
});
