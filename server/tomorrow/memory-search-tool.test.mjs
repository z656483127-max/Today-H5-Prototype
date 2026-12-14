// B3（cc 2026-12-08，对齐 Today L3-09）：记忆放不下时给模型只读的 memory_search；只查本人、尊重删除、普通轮请求形状不变。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'memtool-'));
process.env.STORE_DATA_DIR = dir;
process.env.TOMORROW_MEMORY_PATH = path.join(dir, 'memory.json');
process.env.TOMORROW_MESSAGES_PATH = path.join(dir, 'messages.json');

const { searchOwnerMemory } = await import('./memory/searchTool.js');
const { createMemoryStore } = await import('./memory.js');
const { createMessageStore } = await import('./messageStore.js');
const { prepareOwnerReply } = await import('./chat/context.js');
const { executeTool, MEMORY_TOOLS, TOOLS } = await import('../../lib/tools.js');

const D = 864e5;
const iso = (ms) => new Date(ms).toISOString();

test('查询：事实（全局+主题）+ 原话（带日期、按时间）；只查本人；删掉的不返回；空查询拒绝', () => {
  const actor = 'tool-owner';
  const mem = createMemoryStore(); const ms = createMessageStore();
  mem.save(actor, { text: '我出差都坐东航', scope: 'global', certainty: 'stated', source: 'x' });
  mem.save(actor, { text: '成都的客户姓王', scope: 'theme', theme: '成都项目', certainty: 'stated', source: 'x' });
  mem.save('someone-else', { text: '我去成都出差坐川航', scope: 'global', certainty: 'stated', source: 'x' });
  const now = Date.now();
  ms.append({ actor, conversationId: 'a', id: 'u1', role: 'user', text: '我12月15日去成都出差。', ts: iso(now - 3 * D) });
  ms.append({ actor, conversationId: 'b', id: 'u2', role: 'user', text: '成都那趟定了，17号回来。', ts: iso(now - 2 * D) });
  const r = searchOwnerMemory(actor, { query: '成都 出差 回来' });
  assert.equal(r.ok, true);
  assert.match(r.text, /\[记忆·成都项目\] 成都的客户姓王/);
  assert.match(r.text, /他说\] 我12月15日去成都出差。[\s\S]*他说\] 成都那趟定了，17号回来。/, '按时间先后');
  assert.doesNotMatch(r.text, /川航/, '别人的不返回');
  assert.equal(searchOwnerMemory(actor, { query: '  ' }).ok, false);
  // 删除：记忆页删掉「17号回来」相关 → 原话不再返回
  const f = mem.save(actor, { text: '成都那趟定了，17号回来', scope: 'global', certainty: 'stated', source: 'x' }).fact;
  mem.remove(actor, f.factId, f.version);
  assert.doesNotMatch(searchOwnerMemory(actor, { query: '成都 回来' }).text, /17号回来/);
  // 本对话的原话已在上下文里，不重复返回
  assert.doesNotMatch(searchOwnerMemory(actor, { query: '成都 出差' }, { excludeConversationId: 'a' }).text, /12月15日去成都/);
});

test('工具执行：经 ctx.searchMemory；没接入如实失败', async () => {
  // 2026-12-14 T1.2：新增主题目录工具 list_memory_topics（只读、本人；与 memory_search(topic)/update/forget 同组）。
  assert.deepEqual(MEMORY_TOOLS.map((t) => t.function.name), ['memory_search', 'list_memory_topics', 'update_memory', 'forget_memory']);
  assert.ok(!TOOLS.some((t) => t.function.name === 'memory_search'), '普通工具集不含（请求形状不变）');
  const none = await executeTool('memory_search', { query: 'x' }, {});
  assert.equal(none.ok, false);
  const ok = await executeTool('memory_search', { query: 'x' }, { searchMemory: async () => ({ ok: true, text: '查到：x', count: 1 }) });
  assert.equal(ok.text, '查到：x');
});

test('何时给工具：记忆放得下 → 不给（普通轮不变）；原话走了检索档 → 给，且普通聊天（noTools）也给', () => {
  const small = 'tool-small';
  createMemoryStore().save(small, { text: '我住杭州', scope: 'global', certainty: 'stated', source: 'x' });
  const a = prepareOwnerReply({ actor: small, text: '你好', history: [{ role: 'user', content: '你好' }], taskTurns: [], noTools: true, conversationId: 'c1' });
  assert.equal(a.tools, undefined);
  assert.doesNotMatch((a.context || a).messages[0].content, /【查记忆】/, '不给工具就不提查记忆');
  const big = 'tool-big';
  const ms = createMessageStore();
  const prev = process.env.TOMORROW_EPISODE_ALL_CAP;
  process.env.TOMORROW_EPISODE_ALL_CAP = '20';
  try {
    for (let i = 0; i < 5; i++) ms.append({ actor: big, conversationId: 'old', id: 'u' + i, role: 'user', text: '第' + i + '句很长很长的闲聊内容', ts: iso(Date.now() - (10 - i) * D) });
    const b = prepareOwnerReply({ actor: big, text: '你好', history: [{ role: 'user', content: '你好' }], taskTurns: [], noTools: true, conversationId: 'c1' });
    assert.deepEqual((b.tools || []).map((t) => t.function.name), ['memory_search', 'list_memory_topics', 'update_memory', 'forget_memory']);
    assert.equal(typeof b.toolContext.searchMemory, 'function');
    // 交叉验证 mem-multi-020：只给工具模型不查（宁可反问），所以给工具时同时说明「摘选不是全部，缺一环先查」
    assert.match((b.context || b).messages[0].content, /【查记忆】[\s\S]*memory_search/);
    process.env.TOMORROW_MEMORY_TOOLS = '0';
    const c = prepareOwnerReply({ actor: big, text: '你好', history: [{ role: 'user', content: '你好' }], taskTurns: [], noTools: true, conversationId: 'c1' });
    assert.equal(c.tools, undefined, '开关关掉');
  } finally {
    if (prev === undefined) delete process.env.TOMORROW_EPISODE_ALL_CAP; else process.env.TOMORROW_EPISODE_ALL_CAP = prev;
    delete process.env.TOMORROW_MEMORY_TOOLS;
  }
});
