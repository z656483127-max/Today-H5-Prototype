// M1 对话压缩（cc 2026-12-06）：窗口外旧轮 → 前情摘要。
// Today 依据：历史以摘要进上下文（forensic-rest §11.9）。原状：只取最近 10 条，更早的直接丢。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-digest-'));
process.env.TOMORROW_MESSAGES_PATH = path.join(dir, 'messages.json');
process.env.TOMORROW_MEMORY_PATH = path.join(dir, 'memory.json');
process.env.STORE_DATA_DIR = dir;
// S1 扩容后窗口默认 200k、整段会话进窗口；本文件验"放不进窗口的旧轮 → 前情"，钉小窗口 + 长回复把旧轮挤出去（cc 2026-12-07）
process.env.TOMORROW_CHAT_CONTEXT_WINDOW = '16000';

const { buildEarlierDigest, DIGEST_MAX_CHARS } = await import('./chat/digest.js');
const { createMessageStore } = await import('./messageStore.js');
const { openChatTurn } = await import('./chat/turn.js');
const { prepareReply } = await import('./chat/reply.js');

test('纯函数：只压用户轮、去寒暄与重复、时间正序', () => {
  const d = buildEarlierDigest([
    { role: 'user', content: '我下周三要去杭州出差，住西湖边' },
    { role: 'assistant', content: '好的，记下了' },
    { role: 'user', content: '好的' },
    { role: 'user', content: '谢谢' },
    { role: 'user', content: '我对花生过敏' },
    { role: 'user', content: '我对花生过敏。' },
  ]);
  assert.equal(d.kept, 2);
  assert.equal(d.omitted, 0);
  assert.ok(d.text.indexOf('杭州') < d.text.indexOf('花生'), '按先后');
  assert.ok(!d.text.includes('记下了'), '不收助手轮');
  assert.ok(!/- 好的|- 谢谢/.test(d.text), '寒暄不进');
});

test('纯函数：超预算从新到旧装箱，上报 omitted / truncated（不静默省略）', () => {
  const many = Array.from({ length: 40 }, (_, i) => ({ role: 'user', content: '第' + i + '件事：' + '需要准备的材料很多'.repeat(4) }));
  const d = buildEarlierDigest(many);
  assert.ok(d.text.length <= DIGEST_MAX_CHARS + 200);
  assert.ok(d.omitted > 0 && d.truncated);
  assert.ok(d.text.includes('第39件事'), '最新的优先保留');
  assert.ok(!d.text.includes('第0件事'), '最旧的先让位');
  assert.match(d.text, /更早还有 \d+ 条未列出/);
});

test('纯函数：空 / 全寒暄 → 无摘要', () => {
  assert.equal(buildEarlierDigest([]).text, '');
  assert.equal(buildEarlierDigest([{ role: 'user', content: '嗯' }, { role: 'user', content: 'ok' }]).text, '');
});

test('链路：第 1 轮说的事放不进窗口时，到第 15 轮仍在 system 前情里', () => {
  const actor = 'digest-owner';
  const store = createMessageStore();
  const turns = ['我女儿叫小满，下个月六号过生日', '帮我想想周末去哪', '天气怎么样', '晚饭吃什么', '最近有点累',
    '推荐本书', '想学游泳', '车该保养了', '下周开会多', '有没有好听的歌', '明早要早起', '健身计划', '记账习惯', '看什么电影'];
  for (const [i, t] of turns.entries()) {
    assert.ok(store.append({ actor, id: 'u' + i, role: 'user', text: t }).ok);
    assert.ok(store.append({ actor, id: 'a' + i, role: 'assistant', text: '收到：' + t + '。'.repeat(1500), mode: 'real' }).ok);
  }
  const turn = openChatTurn({ actor, turnId: 'turn15', text: '给她准备什么礼物好？', signal: new AbortController().signal });
  assert.equal(turn.ok, true, JSON.stringify(turn));
  assert.ok(!turn.history.some((m) => m.content.includes('小满')), '前提：原窗口里已经没有第 1 轮');
  assert.ok(turn.earlier && turn.earlier.text.includes('小满'), '前情摘要接住了第 1 轮');
  const reply = prepareReply({ history: turn.history, taskTurns: null, replay: null, memory: null, noTools: true, earlier: turn.earlier });
  assert.equal(reply.ok, true);
  assert.ok(reply.messages[0].content.includes('小满'), '进了 system');
  assert.equal(reply.memories.earlier.injected, true);
  assert.ok(reply.memories.earlier.kept >= 1);
});

test('链路：短对话（窗口内）不产生前情，system 与旧行为一致', () => {
  const actor = 'digest-short';
  const store = createMessageStore();
  store.append({ actor, id: 'u0', role: 'user', text: '你好' });
  store.append({ actor, id: 'a0', role: 'assistant', text: '你好呀', mode: 'real' });
  const turn = openChatTurn({ actor, turnId: 't2', text: '在吗', signal: new AbortController().signal });
  assert.equal(turn.ok, true);
  assert.equal(turn.earlier, null);
  const reply = prepareReply({ history: turn.history, taskTurns: null, replay: null, memory: null, noTools: true, earlier: turn.earlier });
  const base = prepareReply({ history: turn.history, taskTurns: null, replay: null, memory: null, noTools: true });
  assert.equal(reply.messages[0].content, base.messages[0].content);
  assert.equal(reply.memories?.earlier, undefined);
});
