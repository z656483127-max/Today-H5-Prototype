// B1/B2（cc 2026-12-08，对齐 Today L3-08）：画像整段内联、按稳定性排序、作废退回逐条、高敏不进画像、前缀跨轮不变。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inline-'));
process.env.STORE_DATA_DIR = dir;
process.env.TOMORROW_MEMORY_PATH = path.join(dir, 'memory.json');
process.env.TOMORROW_MESSAGES_PATH = path.join(dir, 'messages.json');

const { assembleSystemDynamic } = await import('./memory/inject.js');
const { createMemoryStore } = await import('./memory.js');
const { refreshSummary, readSummary, summarySources } = await import('./memory/summaryService.js');
const { prepareOwnerReply } = await import('./chat/context.js');

const F = (id, text, extra = {}) => ({ factId: id, text, scope: 'global', certainty: 'stated', ...extra });

test('有画像：整段放最前，被覆盖的事实不再逐条重复，没覆盖的照常列；顺序 常驻 → 索引 → 本轮 → 时间', () => {
  const residents = [F('a', '我对虾过敏'), F('b', '我住杭州'), F('c', '我在学日语'), F('g', '回复短一点', { subject: 'agent' })];
  const r = assembleSystemDynamic({
    residents, allFacts: [...residents, F('x', '周末常去西溪湿地', { tier: 'index' })], retrieved: [F('r', '本轮命中的事')],
    nowText: '2026-12-08 10:00', userName: '小许', agentName: 'Tomorrow',
    profile: { sections: [{ title: '饮食', text: '你对虾过敏。', basis: ['a'] }, { title: '生活', text: '你住在杭州。', basis: ['b'] }] },
  });
  const t = r.text;
  assert.equal(r.stats.profileInline, true);
  assert.match(t, /【我对你的了解】[\s\S]*- 饮食：你对虾过敏。/);
  assert.match(t, /【关于你·画像之后新记的】\n- 我在学日语/);
  assert.doesNotMatch(t, /- 我对虾过敏/, '画像已覆盖的不重复');
  const order = ['【我对你的了解】', '【关于我自己】', '【本轮查到的记忆】', '当前时间：'].map((k) => t.indexOf(k));
  assert.ok(order.every((v, i) => v >= 0 && (i === 0 || v > order[i - 1])), JSON.stringify(order));
  assert.ok(t.trimEnd().endsWith('当前时间：2026-12-08 10:00'));
});

test('没画像：退回原来的逐条常驻', () => {
  const r = assembleSystemDynamic({ residents: [F('a', '我对虾过敏')], allFacts: [], nowText: 'n' });
  assert.equal(r.stats.profileInline, false);
  assert.match(r.text, /【关于你】\n- 我对虾过敏/);
  assert.doesNotMatch(r.text, /我对你的了解/);
});

test('高敏不进画像（健康/财务/证件），也不进写画像的外发请求', async () => {
  const facts = [F('a', '我对虾过敏'), F('b', '我在吃舍曲林，医生说吃半年'), F('c', '我工资一个月两万'), F('d', '我住杭州'), F('e', '我身份证尾号是1234')];
  assert.deepEqual(summarySources(facts, Date.now()).map((f) => f.factId), ['a', 'd']);
  const actor = 'inline-sens';
  const mem = createMemoryStore();
  for (const f of facts) mem.save(actor, { text: f.text, scope: 'global', certainty: 'stated', source: 'x' });
  let sent = '';
  await refreshSummary(actor, { transport: async ({ messages }) => { sent = messages[1].content; return { ok: true, content: JSON.stringify({ sections: [{ text: '你对虾过敏，住杭州。', basis: ['m1', 'm2'] }] }) }; } });
  assert.doesNotMatch(sent, /舍曲林|工资|身份证/);
  assert.equal(readSummary(actor).state, 'fresh', '高敏事实存在不影响画像新鲜度');
});

test('真实拼装：画像新鲜才内联；删掉一条依据 → 本轮立刻退回逐条、删掉的事不出现；两轮之间常驻前缀逐字不变', async () => {
  const actor = 'inline-owner';
  const mem = createMemoryStore();
  const a = mem.save(actor, { text: '我每天早上跑步五公里', scope: 'global', certainty: 'stated', source: 'x' }).fact;
  mem.save(actor, { text: '我住在杭州西湖区', scope: 'global', certainty: 'stated', source: 'x' });
  await refreshSummary(actor, { transport: async () => ({ ok: true, content: JSON.stringify({ sections: [{ title: '习惯', text: '你每天早上跑五公里。', basis: ['m1'] }, { title: '生活', text: '你住在杭州西湖区。', basis: ['m2'] }] }) }) });
  const sys = (text) => {
    const r = prepareOwnerReply({ actor, text, history: [{ role: 'user', content: text }], taskTurns: [], noTools: true, conversationId: 'c1' });
    return r.ok === false ? '' : String((r.context || r).messages?.[0]?.content || JSON.stringify(r));
  };
  const s1 = sys('今天吃什么好');
  assert.match(s1, /【我对你的了解】[\s\S]*你每天早上跑五公里/);
  const s2 = sys('最近有点累');
  const stable = (s) => s.slice(0, s.indexOf('当前时间：'));
  const cut = (s) => s.slice(0, s.indexOf('【我对你的了解】') + 300);
  assert.equal(cut(s1), cut(s2), '常驻块跨轮不变（缓存前缀）');
  assert.ok(stable(s1).length > 0);
  assert.equal(mem.remove(actor, a.factId, a.version).ok, true);
  const s3 = sys('今天吃什么好');
  assert.doesNotMatch(s3, /我对你的了解/, '画像作废不内联');
  assert.doesNotMatch(s3, /跑步|跑五公里/, '删掉的事不出现');
  assert.match(s3, /我住在杭州西湖区/);
});

test('高敏不常驻、不进索引：无关的问题里不出现；他问到时由本轮检索带出', () => {
  const actor = 'inline-sens-chat';
  const mem = createMemoryStore();
  mem.save(actor, { text: '我在吃舍曲林，医生说要吃半年', scope: 'global', certainty: 'stated', source: 'x' });
  mem.save(actor, { text: '我住在杭州西湖区', scope: 'global', certainty: 'stated', source: 'x' });
  const sys = (text) => prepareOwnerReply({ actor, text, history: [{ role: 'user', content: text }], taskTurns: [], noTools: true, conversationId: 'c1' }).context?.messages?.[0]?.content
    ?? prepareOwnerReply({ actor, text, history: [{ role: 'user', content: text }], taskTurns: [], noTools: true, conversationId: 'c1' }).messages[0].content;
  const a = sys('你觉得我是个什么样的人');
  assert.doesNotMatch(a, /舍曲林/); assert.match(a, /杭州西湖区/);
  const b = sys('我最近在吃什么药');
  assert.match(b.split('【本轮查到的记忆】')[1] || '', /舍曲林/, '问到时由检索带出');
});

test('主题事实进索引（一行 [主题] 摘要），不常驻；高敏主题事实不进', () => {
  const actor = 'inline-theme';
  const mem = createMemoryStore();
  mem.save(actor, { text: '我住在杭州西湖区', scope: 'global', certainty: 'stated', source: 'x' });
  assert.equal(mem.save(actor, { text: '卧室地板想用浅色橡木', scope: 'theme', theme: '装修', certainty: 'stated', source: 'x' }).ok, true);
  mem.save(actor, { text: '装修贷款还差五万', scope: 'theme', theme: '装修', certainty: 'stated', source: 'x' });
  const r = prepareOwnerReply({ actor, text: '今天天气怎么样', history: [{ role: 'user', content: '今天天气怎么样' }], taskTurns: [], noTools: true, conversationId: 'c1' });
  const sys = (r.context || r).messages[0].content;
  const idx = sys.split('【记忆索引】')[1] || '';
  assert.match(idx, /\[装修\] 卧室地板想用浅色橡木/);
  assert.doesNotMatch(sys, /贷款/);
  assert.doesNotMatch(sys.split('【记忆索引】')[0], /橡木/, '主题事实不常驻');
});
