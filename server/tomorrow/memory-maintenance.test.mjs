// A2 每轮记忆维护合并（cc 2026-12-08）：作废判断 + 检索注 一次调用；都不需要 0 次；补注默认每轮 1 句。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maint-'));
process.env.STORE_DATA_DIR = dir;
process.env.TOMORROW_MEMORY_PATH = path.join(dir, 'memory.json');
process.env.TOMORROW_MESSAGES_PATH = path.join(dir, 'messages.json');

const { maintenancePrompt, parseMaintenance } = await import('./memory/maintenance.js');
const { createMemoryStore } = await import('./memory.js');
const { createMessageStore } = await import('./messageStore.js');
const { maintainMemory, glossBackfillPerTurn } = await import('./chat/admission.js');

const D = 864e5;
const BIG = { TOMORROW_EPISODE_ALL_CAP: '10' };

test('提示词：只含需要的任务；输出形状随任务变', () => {
  const both = maintenancePrompt({ facts: [{ text: '我出差坐国航' }], recent: [{ text: '下周去成都' }], text: '改坐东航了', wantOutdated: true, wantGloss: true });
  assert.match(both[0].content, /任务一「过时」/); assert.match(both[0].content, /任务二「检索注」/);
  assert.match(both[0].content, /"outdated".*"gloss"/);
  assert.match(both[1].content, /m1：我出差坐国航/); assert.match(both[1].content, /下周去成都/);
  const g = maintenancePrompt({ text: '17号回来', wantGloss: true });
  assert.doesNotMatch(g[0].content, /过时/); assert.doesNotMatch(g[1].content, /记忆条目/);
  assert.deepEqual(parseMaintenance({ outdated: [{ id: 'm1', reason: 'r' }, { id: 'm5' }], gloss: ' 成都 返程 ' }, [{ factId: 'A' }]),
    { topics: [], outdated: [{ factId: 'A', reason: 'r' }], gloss: '成都 返程', labels: [], review: [], relations: [], merge: [] }); // topics：12-11 主题归类（加性字段，没给待归类条目时恒为空） // merge：记忆整理第二层（加性字段，没给候选对时恒为空）
  assert.equal(glossBackfillPerTurn({}), 1);
});

test('都不需要：问句、历史小、没有可作废的事实 → 0 次调用', async () => {
  let calls = 0;
  const transport = async () => { calls++; return { ok: true, content: '{}' }; };
  const r = await maintainMemory({ actor: 'm-none', text: '我出差坐哪家？', env: {}, transport });
  assert.equal(r.calls, 0); assert.equal(calls, 0);
  const r2 = await maintainMemory({ actor: 'm-none', text: '今天天气不错', env: {}, transport });
  assert.equal(r2.calls, 0, '没有事实、历史也小');
});

test('作废 + 写注 一次调用完成；补注 1 句另计；模型失败不动任何东西', async () => {
  const actor = 'm-both';
  const mem = createMemoryStore(); const ms = createMessageStore();
  const old = mem.save(actor, { text: '我出差都坐国航，攒里程', scope: 'global', certainty: 'stated', source: 'x' }).fact;
  const at = Date.parse('2026-12-02T10:00:00+08:00');
  ms.append({ actor, conversationId: 'a', id: 'u1', role: 'user', text: '下周三去成都出差。', ts: new Date(at - D).toISOString() });
  ms.append({ actor, conversationId: 'b', id: 'u2', role: 'user', text: '公司统一改签东航了，以后都坐东航', ts: new Date(at).toISOString() });
  // 失败：什么都不动
  const bad = await maintainMemory({ actor, text: '公司统一改签东航了，以后都坐东航', conversationId: 'b', at, env: BIG, transport: async () => ({ ok: false, code: 'x' }) });
  assert.equal(bad.ok, false);
  assert.ok(mem.list({ actor, scope: 'global' }).items.some((f) => f.factId === old.factId && f.expiresAt == null));
  const prompts = [];
  const transport = async ({ messages }) => {
    prompts.push(messages);
    if (messages[0].content.includes('「过时」')) return { ok: true, content: JSON.stringify({ outdated: [{ id: 'm1', reason: '改签东航' }], gloss: '出差航空公司 东航 改签 国航不再' }) };
    return { ok: true, content: JSON.stringify({ gloss: '成都出差 下周三 出发' }) };
  };
  const r = await maintainMemory({ actor, text: '公司统一改签东航了，以后都坐东航', conversationId: 'b', at, env: BIG, transport });
  assert.equal(r.ok, true);
  assert.equal(r.calls, 2, '合并调用 1 次 + 补注 1 次');
  assert.match(prompts[0][0].content, /「过时」[\s\S]*「检索注」/);
  assert.match(prompts[0][1].content, /下周三去成都出差/, '写注带上近 3 天的话');
  assert.deepEqual(r.superseded, [old.factId]); assert.equal(r.glossed, true); assert.equal(r.backfilled, 1);
  const eps = ms.userEpisodes({ actor });
  assert.equal(eps.find((e) => e.conversationId === 'b').gloss, '出差航空公司 东航 改签 国航不再');
  assert.equal(eps.find((e) => e.conversationId === 'a').gloss, '成都出差 下周三 出发');
  // 再来一轮：都已注过、事实已作废 → 0 次
  const again = await maintainMemory({ actor, text: '公司统一改签东航了，以后都坐东航', conversationId: 'b', at, env: BIG, transport });
  assert.equal(again.calls, 0);
});

test('审计 F14：问候/一次性口令轮不拿去判旧事实过时、不抽关系；同样的事实在正常陈述轮照常判', async () => {
  const actor = 'm-trivial';
  const mem = createMemoryStore();
  mem.save(actor, { text: '我出差都坐国航，攒里程', scope: 'global', certainty: 'stated', source: 'x' });
  const prompts = [];
  const transport = async ({ messages }) => { prompts.push(messages); return { ok: true, content: JSON.stringify({ outdated: [{ id: 'm1', reason: 'x' }] }) }; };
  const env = { TOMORROW_MEMORY_GLOSS: '0', TOMORROW_MEMORY_STEWARD: '0', TOMORROW_RELATION_EXTRACT: '1' };
  const r = await maintainMemory({ actor, text: '做成pdf吧，跟老王说一声', trivialTurn: true, env, transport });
  assert.equal(r.calls, 0, '口令轮：0 次调用');
  assert.deepEqual(r.superseded, []);
  assert.ok(mem.list({ actor, scope: 'global' }).items.some((f) => /国航/.test(f.text) && f.expiresAt == null), '旧事实不动');
  const normal = await maintainMemory({ actor, text: '公司统一改签东航了，以后都坐东航', env, transport });
  assert.equal(normal.calls, 1, '正常陈述轮照常判过时');
  assert.match(prompts[0][0].content, /「过时」/);
});
