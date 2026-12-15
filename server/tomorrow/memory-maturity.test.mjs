// 记忆成熟度（2026-12-11）：#2 任务联动生命周期 / #3 主题分组 + 目标 / #1 跨会话评测剧本判定。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createMemoryStore } from './memory.js';
import { taskMatchesFact } from './memory/taskLink.js';
import { linkTaskMemory } from './application/tasks.js';
import { recentChanges } from './memory/recentChanges.js';
import { TOPICS, parseTopics, untopicedFacts, groupByTopic, topicSection } from './memory/topics.js';
import { maintenancePrompt, parseMaintenance } from './memory/maintenance.js';
import { memoryTopicsFor } from './application/memoryTopics.js';
import { GET as topicsGET } from '../../app/api/tomorrow/memory/topics/route.js';
import { SCENARIOS, judge } from '../../scripts/eval/memory-xsession.mjs';

function tmpStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'memmat-'));
  return { dir, store: createMemoryStore({ filePath: path.join(dir, 'memory.json'), fts: false }) };
}
const add = (store, text) => { const r = store.save('u1', { text, scope: 'global', certainty: 'stated' }); assert.ok(r.ok, JSON.stringify(r)); return r.fact || r.item || store.list({ actor: 'u1', scope: 'global' }).items.find((f) => f.text === text); };

test('#2 同一件「进行中的事」才算：计划类 + 标题重合度够', () => {
  assert.equal(taskMatchesFact('带爸妈去杭州泡温泉', '计划12月带爸妈去杭州泡温泉'), true);
  assert.equal(taskMatchesFact('带爸妈去杭州泡温泉', '爸妈住在杭州'), false, '不是进行中的事');
  assert.equal(taskMatchesFact('交水费', '打算下周去杭州出差'), false);
  assert.equal(taskMatchesFact('去', '打算去杭州'), false, '标题太短不判');
});

test('#2 任务完成 → 计划记忆失效（可在已过时里看到、可撤回）；恢复任务 → 复原；开关关不动', () => {
  const { dir, store } = tmpStore();
  const plan = add(store, '计划12月带爸妈去杭州泡温泉');
  const keep = add(store, '爸妈住在杭州');
  const task = { id: 'task-1', title: '带爸妈去杭州泡温泉' };
  assert.equal(linkTaskMemory('u1', task, 'complete', { env: {}, memory: store }), null, '开关关');
  const r = linkTaskMemory('u1', task, 'complete', { env: { TOMORROW_MEMORY_TASK_LINK: '1' }, memory: store });
  assert.deepEqual(r.settled, [plan.factId]);
  const sup = store.listSuperseded('u1').items;
  assert.equal(sup.length, 1);
  assert.equal(sup[0].by.reason, 'task_done');
  assert.match(sup[0].by.text, /任务「带爸妈去杭州泡温泉」已完成/);
  assert.ok(store.list({ actor: 'u1', scope: 'global' }).items.some((f) => f.factId === keep.factId));
  // 最近变了：以「任务已完成」的口吻进提示
  const all = store.profileSnapshot('u1').state.facts;
  assert.match(recentChanges(all, { now: Date.now() + 1000 }).text, /以前：计划12月带爸妈去杭州泡温泉；今天任务「带爸妈去杭州泡温泉」已完成/);
  const back = linkTaskMemory('u1', task, 'restore', { env: { TOMORROW_MEMORY_TASK_LINK: '1' }, memory: store });
  assert.deepEqual(back.restored, [plan.factId]);
  assert.equal(store.listSuperseded('u1').items.length, 0);
  // 取消同样处理；记忆页「还是旧的对」也能撤回
  linkTaskMemory('u1', task, 'cancel', { env: { TOMORROW_MEMORY_TASK_LINK: '1' }, memory: store });
  assert.equal(store.listSuperseded('u1').items[0].by.reason, 'task_cancelled');
  assert.equal(store.restoreSuperseded('u1', plan.factId).ok, true);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('#3 归类任务：只认清单编号与词表主题；归过的不再归，正文改了重归', () => {
  const facts = [{ factId: 'a', text: '在减肥，目标60公斤', scope: 'global' }, { factId: 'b', text: '女儿叫小满', scope: 'global' }, { factId: 'c', text: '喜欢爬山', scope: 'global', topic: '兴趣爱好', topicText: '喜欢爬山' }];
  const todo = untopicedFacts(facts);
  assert.deepEqual(todo.map((f) => f.factId), ['a', 'b']);
  assert.equal(untopicedFacts([{ ...facts[2], text: '喜欢爬山和骑车' }]).length, 1, '正文改过要重归');
  const msgs = maintenancePrompt({ topicFacts: todo });
  assert.match(msgs[0].content, /任务一「归类」/);
  assert.match(msgs[0].content, /"topics"/);
  assert.match(msgs[1].content, /t1：在减肥/);
  const parsed = parseMaintenance({ topics: [{ id: 't1', topic: '健康运动', goal: true }, { id: 't2', topic: '亲戚' }, { id: 't9', topic: '工作' }] }, [], { topicFacts: todo });
  assert.deepEqual(parsed.topics, [{ factId: 'a', topic: '健康运动', goal: true, reason: '模型判定·目标词' }]); // 模型判 + 规则兜底（与抽取同口径）
  assert.ok(TOPICS.includes('家人朋友') && topicSection(todo).startsWith('待归类的记忆'));
});

test('#3 存储 + 分组 + 接口：目标单列；主题计数只算事实（与记着的事列表一致，目标不重复计入）', async () => {
  const { dir, store } = tmpStore();
  const a = add(store, '在减肥，目标60公斤');
  const b = add(store, '女儿叫小满');
  add(store, '住在徐汇');
  assert.deepEqual(store.labelTopics('u1', [{ factId: a.factId, topic: '健康运动', goal: true }, { factId: b.factId, topic: '家人朋友' }]).labeled.length, 2);
  const out = memoryTopicsFor('u1', { store });
  assert.deepEqual(out.goals.map((g) => g.factId), [a.factId]);
  assert.deepEqual(out.groups, [{ topic: '家人朋友', count: 1 }, { topic: '未归类', count: 1 }], '目标 a 单列在 goals，不重复计入主题 count');
  assert.deepEqual(out.byFact[a.factId], { topic: '健康运动', goal: true });
  const res = topicsGET(new Request('http://x/api/tomorrow/memory/topics'), {}, { ownerSession: () => ({ ok: true, actor: 'u1', headers: {} }), topics: (actor) => memoryTopicsFor(actor, { store }) });
  const body = await res.json();
  assert.equal(body.object, 'memoryTopics');
  assert.equal(body.goals.length, 1);
  const deny = topicsGET(new Request('http://x'), {}, { ownerSession: () => ({ ok: false, response: new Response('', { status: 401 }) }) });
  assert.equal(deny.status, 401);
  assert.deepEqual(groupByTopic([]).groups, []);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('#1 跨会话评测剧本：11 个场景（原 6 + M2 去重后 5），判定 must / mustNot', () => {
  assert.equal(SCENARIOS.length, 11);
  const change = SCENARIOS.find((s) => s.id === 'change');
  assert.equal(judge(change, '深圳周末可以去大梅沙、深圳湾公园').pass, true);
  assert.equal(judge(change, '上海周末去武康路逛逛').pass, false);
  assert.equal(judge(SCENARIOS.find((s) => s.id === 'pref'), '你对花生过敏，推荐酸奶和苹果').pass, true);
  assert.equal(judge(SCENARIOS.find((s) => s.id === 'pref'), '来包士力架吧，花生过敏的话也行').pass, false);
  assert.equal(judge(change, '').pass, false, '没回答不算过');
});
