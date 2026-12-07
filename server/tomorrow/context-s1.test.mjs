// S1 上下文扩容（cc 2026-12-07，对标 Today：窗口 200k 档、整段会话进窗口、token 按 DeepSeek 实测校准）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctx-s1-'));
process.env.TOMORROW_MESSAGES_PATH = path.join(dir, 'messages.json');
process.env.TOMORROW_MEMORY_PATH = path.join(dir, 'memory.json');
process.env.STORE_DATA_DIR = dir;
delete process.env.TOMORROW_CHAT_CONTEXT_WINDOW;

const { chatBudget, estimateTextTokens, CHAT_CONTEXT_WINDOW_DEFAULT } = await import('../ports/contextBudget.js');
const { createMessageStore } = await import('./messageStore.js');
const { openChatTurn } = await import('./chat/turn.js');

test('窗口：默认 Today 同档 200k；环境变量可调，钳在 [16k, 800k]', () => {
  assert.equal(CHAT_CONTEXT_WINDOW_DEFAULT, 200000);
  assert.equal(chatBudget({}).contextWindow, 200000);
  assert.ok(chatBudget({}).inputBudget > 170000);
  assert.equal(chatBudget({ TOMORROW_CHAT_CONTEXT_WINDOW: '500000' }).contextWindow, 500000);
  assert.equal(chatBudget({ TOMORROW_CHAT_CONTEXT_WINDOW: '9999999' }).contextWindow, 800000);
  assert.equal(chatBudget({ TOMORROW_CHAT_CONTEXT_WINDOW: '100' }).contextWindow, 200000);
});

test('估算：中文按实测 0.536 token/字取 0.6，英文 0.35/字符，每条只加 4（不再 +512）', () => {
  const zh = '今天天气不错，我们去公园散步。'.repeat(100); // 1500 字
  const t = estimateTextTokens(zh);
  assert.ok(t >= 1500 * 0.536 && t <= 1500 * 0.65, String(t)); // 偏保守但不翻倍
  assert.equal(estimateTextTokens(''), 4);
  assert.ok(estimateTextTokens('hello world') < 10);
});

test('整段会话进窗口：120 条历史全部带上（此前只取最近 11 条），不产生前情', () => {
  const actor = 's1-owner';
  const store = createMessageStore();
  for (let i = 0; i < 60; i++) {
    assert.ok(store.append({ actor, id: 'u' + i, role: 'user', text: '第' + i + '件事：' + (i === 0 ? '我女儿叫小满' : '随便聊聊') }).ok);
    assert.ok(store.append({ actor, id: 'a' + i, role: 'assistant', text: '收到第' + i + '件', mode: 'real' }).ok);
  }
  const turn = openChatTurn({ actor, turnId: 't-last', text: '我女儿叫什么？', signal: new AbortController().signal });
  assert.equal(turn.ok, true, JSON.stringify(turn));
  assert.equal(turn.history.length, 121);
  assert.ok(turn.history[0].content.includes('小满'), '第 1 句还在原文历史里');
  assert.equal(turn.earlier, null);
});

test('时间锚点：不是今天说的用户话标「[M月D日 周X]」，今天的、助手的不标', async () => {
  const { dayTag } = await import('./chat/turn.js');
  const now = Date.parse('2026-12-08T09:00:00+08:00');
  assert.equal(dayTag({ role: 'user', ts: '2026-12-01T10:00:00+08:00' }, now), '[12月1日 周二] ');
  assert.equal(dayTag({ role: 'user', ts: Date.parse('2026-12-01T10:00:00+08:00') }, now), '[12月1日 周二] ');
  assert.equal(dayTag({ role: 'user', ts: '2026-12-08T08:00:00+08:00' }, now), '');
  assert.equal(dayTag({ role: 'assistant', ts: '2026-12-01T10:00:00+08:00' }, now), '');
  assert.equal(dayTag({ role: 'user' }, now), '');
});

test('没回上的旧话（那轮出错）在模型副本里标出来，别让模型下一轮"补办"；正常一问一答的不标；被更正过的旧回复去毒', async () => {
  const actor = 's1-orphan';
  const store = createMessageStore();
  const { UNBACKED_CLAIM_NOTE } = await import('./chat/reply.js');
  assert.ok(store.append({ actor, id: 'u1', role: 'user', text: '取消明天的交水费' }).ok);
  assert.ok(store.append({ actor, id: 'u2', role: 'user', text: '把买洗衣液改到后天上午十点' }).ok);
  assert.ok(store.append({ actor, id: 'u3', role: 'user', text: '明天天气怎么样' }).ok);
  assert.ok(store.append({ actor, id: 'a3', role: 'assistant', text: '查不了实时天气。明天那个面试已经取消了。' + UNBACKED_CLAIM_NOTE, mode: 'real' }).ok);
  const turn = openChatTurn({ actor, turnId: 't-o', text: '今天有点累', signal: new AbortController().signal });
  assert.equal(turn.ok, true, JSON.stringify(turn));
  const [h1, h2, h3, a3] = turn.history;
  assert.match(h1.content, /〔这句当时没回上/);
  assert.match(h2.content, /〔这句当时没回上/);
  assert.doesNotMatch(h3.content, /没回上/);
  assert.equal(a3.content, '查不了实时天气。');
  assert.equal(turn.history.at(-1).content, '今天有点累');
});
