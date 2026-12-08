// sources.test.mjs —— TCK 信息源（任务卡③）：多源采集、单源失败不拖垮、sourceRuns 正确、
// conversation/memory/task 三个源各自的投影口径（顺序/过滤/截断/ID 可追溯）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { collectFacts, SOURCES } from './index.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tck-sources-'));
const messagesPath = path.join(dir, 'messages.json');
const conversationsPath = path.join(dir, 'conversations.json');
const memoryPath = path.join(dir, 'memory.json');
const ACTOR = 'demo-operator';

const env = {
  TOMORROW_MESSAGES_PATH: messagesPath,
  TOMORROW_CONVERSATIONS_PATH: conversationsPath,
  TOMORROW_MEMORY_PATH: memoryPath,
};

const baseEnv = () => ({ ...env });

test.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} });

function seedMessages() {
  fs.writeFileSync(messagesPath, JSON.stringify({
    version: 1,
    conversations: [
      {
        actor: ACTOR,
        conversationId: 'main',
        items: [
          { id: 'm1', role: 'user', text: '今天要交周报', ts: '2026-12-07T01:00:00.000Z' },
          { id: 'm2', role: 'assistant', text: '好的，我帮你梳理要点', ts: '2026-12-07T01:01:00.000Z' },
        ],
      },
      {
        actor: ACTOR,
        conversationId: 'conv-side1',
        items: [
          { id: 's1', role: 'user', text: '旁会话问题一', ts: '2026-12-07T02:00:00.000Z' },
          { id: 's2', role: 'assistant', text: '旁会话回答一', ts: '2026-12-07T02:01:00.000Z' },
        ],
      },
      { actor: 'someone-else', conversationId: 'conv-foreign', items: [{ id: 'f1', role: 'user', text: '别人的消息', ts: '2026-12-07T03:00:00.000Z' }] },
    ],
  }));
  fs.writeFileSync(conversationsPath, JSON.stringify({
    version: 1,
    conversations: [
      { conversationId: 'conv-side1', actor: ACTOR, title: '旁会话', topic: 'side', status: 'active', archived: false, createdAt: '2026-12-07T00:00:00.000Z', updatedAt: '2026-12-07T02:00:00.000Z' },
      { conversationId: 'conv-archived', actor: ACTOR, title: '已归档', topic: 'archived', status: 'archived', archived: true, createdAt: '2026-12-06T00:00:00.000Z', updatedAt: '2026-12-07T05:00:00.000Z' },
    ],
  }));
}

function seedMemory() {
  fs.writeFileSync(memoryPath, JSON.stringify({
    version: 1,
    facts: [
      { factId: 'fact-a', actor: ACTOR, text: '记忆甲', scope: 'global', theme: null, taskId: null, type: 'fact', expiresAt: null, createdAt: '2026-12-06T08:00:00.000Z', updatedAt: '2026-12-06T09:00:00.000Z' },
      { factId: 'fact-b', actor: ACTOR, text: '不该出现的禁忌', scope: 'global', theme: null, taskId: null, type: 'taboo', expiresAt: null, createdAt: '2026-12-06T08:00:00.000Z', updatedAt: '2026-12-06T10:00:00.000Z' },
      { factId: 'fact-c', actor: ACTOR, text: '已过期记忆', scope: 'global', theme: null, taskId: null, type: 'fact', expiresAt: 1760000000000, createdAt: '2026-12-06T08:00:00.000Z', updatedAt: '2026-12-06T11:00:00.000Z' },
      { factId: 'fact-d', actor: ACTOR, text: '记忆丁', scope: 'theme', theme: 'work', taskId: null, type: 'fact', expiresAt: null, createdAt: '2026-12-06T08:00:00.000Z', updatedAt: '2026-12-06T12:00:00.000Z' },
      { factId: 'fact-x', actor: 'other-actor', text: '他人记忆', scope: 'global', theme: null, taskId: null, type: 'fact', expiresAt: null, createdAt: '2026-12-06T08:00:00.000Z', updatedAt: '2026-12-06T13:00:00.000Z' },
    ],
  }));
}

const fakeTasks = {
  list({ ownerId, limit }) {
    assert.ok(limit > 0);
    return [
      { id: 't1', name: '写周报', description: '周五前完成', status: 'queued', taskType: 'plan', conversationId: null, createdAt: '2026-12-06T07:00:00.000Z' },
      { id: 't2', name: '买牛奶', description: null, status: 'done', taskType: 'task', conversationId: 'conv-side1', createdAt: '2026-12-06T06:00:00.000Z' },
    ];
  },
};

test('多源采集：按注册顺序汇聚、ID 可追溯、sourceRuns 计数正确', async () => {
  seedMessages();
  seedMemory();
  const { facts, sourceRuns } = await collectFacts({ actor: ACTOR, now: new Date('2026-12-07T06:00:00.000Z'), env: baseEnv(), stores: { tasks: fakeTasks } });
  assert.deepEqual(sourceRuns.map((r) => r.name), ['conversation', 'memory', 'task']);
  for (const run of sourceRuns) {
    assert.equal(run.ok, true);
    assert.equal(run.error, undefined);
    assert.ok(Number.isFinite(run.ms) && run.ms >= 0);
  }
  assert.equal(sourceRuns[0].count, 4, 'main 2 条 + 旁会话 2 条');
  assert.equal(sourceRuns[1].count, 2, '禁忌/过期/他人记忆不进素材');
  assert.equal(sourceRuns[2].count, 2);
  assert.equal(facts.length, 8);
  // 注册顺序：conversation → memory → task
  assert.equal(facts[0].id, 'conv:main:m2', '消息倒序（最新在前）');
  assert.equal(facts[0].kind, 'qa');
  assert.deepEqual(facts[0].ref, { conversationId: 'main', messageId: 'm2' });
  assert.equal(facts[2].id, 'conv:conv-side1:s2');
  assert.equal(facts[4].id, 'mem:fact-d', '记忆按 updatedAt 倒序');
  assert.equal(facts[4].kind, 'memory');
  assert.equal(facts[5].id, 'mem:fact-a');
  assert.equal(facts[6].id, 'task:t1');
  assert.equal(facts[6].kind, 'task');
  assert.deepEqual(facts[6].ref, { taskId: 't1' });
  assert.equal(facts[6].text, '写周报：周五前完成');
  assert.equal(facts[7].text, '买牛奶');
  for (const fact of facts) {
    assert.ok(typeof fact.id === 'string' && fact.id.length > 0, '每条事实都有全局唯一 ID');
    assert.ok(fact.occurredAt && Number.isFinite(Date.parse(fact.occurredAt)));
    assert.ok(fact.text.length <= 2000);
  }
});

test('单源失败不拖垮整体：conversation 存储损坏 → 记 sourceRuns，其余源照常', async () => {
  fs.writeFileSync(messagesPath, '{ broken json');
  fs.writeFileSync(conversationsPath, JSON.stringify({ version: 1, conversations: [] }));
  seedMemory();
  const { facts, sourceRuns } = await collectFacts({ actor: ACTOR, now: new Date('2026-12-07T06:00:00.000Z'), env: baseEnv(), stores: { tasks: fakeTasks } });
  assert.equal(sourceRuns.length, 3);
  const convRun = sourceRuns.find((r) => r.name === 'conversation');
  assert.equal(convRun.ok, false);
  assert.equal(convRun.count, 0);
  assert.ok(convRun.error.length > 0, '失败必须带 error');
  assert.equal(sourceRuns.find((r) => r.name === 'memory').ok, true);
  assert.equal(sourceRuns.find((r) => r.name === 'task').ok, true);
  assert.deepEqual(facts.map((f) => f.source), ['memory', 'memory', 'task', 'task']);
});

test('disabled 源：不调用 collect、记 skipped 运行、不影响其他源', async () => {
  seedMessages();
  seedMemory();
  const probe = { name: 'probe-disabled', enabled: () => false, collect: async () => { throw new Error('should not run'); } };
  SOURCES.push(probe);
  try {
    const { facts, sourceRuns } = await collectFacts({ actor: ACTOR, now: new Date('2026-12-07T06:00:00.000Z'), env: baseEnv(), stores: { tasks: fakeTasks } });
    const run = sourceRuns.find((r) => r.name === 'probe-disabled');
    assert.deepEqual({ ...run, ms: 0 }, { name: 'probe-disabled', ok: true, count: 0, skipped: true, ms: 0 });
    assert.ok(facts.length > 0);
  } finally {
    SOURCES.pop();
  }
});

test('conversation 源：main 优先、旁会话按 updatedAt 倒序、归档不读、limit 封顶、2000 字截断', async () => {
  const longText = '长'.repeat(2500);
  fs.writeFileSync(messagesPath, JSON.stringify({
    version: 1,
    conversations: [
      { actor: ACTOR, conversationId: 'main', items: [
        { id: 'm1', role: 'user', text: longText, ts: '2026-12-07T01:00:00.000Z' },
      ] },
      { actor: ACTOR, conversationId: 'conv-newer', items: [
        { id: 'n1', role: 'user', text: '较新旁会话', ts: '2026-12-07T04:00:00.000Z' },
      ] },
      { actor: ACTOR, conversationId: 'conv-older', items: [
        { id: 'o1', role: 'user', text: '较旧旁会话', ts: '2026-12-07T03:00:00.000Z' },
      ] },
      { actor: ACTOR, conversationId: 'conv-archived', items: [
        { id: 'a1', role: 'user', text: '归档会话不该出现', ts: '2026-12-07T05:00:00.000Z' },
      ] },
    ],
  }));
  fs.writeFileSync(conversationsPath, JSON.stringify({
    version: 1,
    conversations: [
      { conversationId: 'conv-newer', actor: ACTOR, title: '新', topic: 'n', status: 'active', archived: false, createdAt: '2026-12-07T00:00:00.000Z', updatedAt: '2026-12-07T04:00:00.000Z' },
      { conversationId: 'conv-older', actor: ACTOR, title: '旧', topic: 'o', status: 'active', archived: false, createdAt: '2026-12-07T00:00:00.000Z', updatedAt: '2026-12-07T03:00:00.000Z' },
      { conversationId: 'conv-archived', actor: ACTOR, title: '档', topic: 'a', status: 'archived', archived: true, createdAt: '2026-12-06T00:00:00.000Z', updatedAt: '2026-12-07T05:00:00.000Z' },
    ],
  }));
  fs.writeFileSync(memoryPath, JSON.stringify({ version: 1, facts: [] }));
  const { facts } = await collectFacts({ actor: ACTOR, now: new Date('2026-12-07T06:00:00.000Z'), env: baseEnv(), limit: 2, stores: { tasks: { list: () => [] } } });
  assert.equal(facts.length, 2);
  assert.equal(facts[0].id, 'conv:main:m1');
  assert.equal(facts[0].text.length, 2000);
  assert.equal(facts[1].id, 'conv:conv-newer:n1', 'limit 封顶在旁会话按 updatedAt 倒序补读');
  const unlimited = await collectFacts({ actor: ACTOR, now: new Date('2026-12-07T06:00:00.000Z'), env: baseEnv(), stores: { tasks: { list: () => [] } } });
  assert.ok(unlimited.facts.some((f) => f.id === 'conv:conv-older:o1'));
  assert.ok(!unlimited.facts.some((f) => f.id === 'conv:conv-archived:a1'), '归档会话不读');
});

test('memory 源：taboo/过期/他人不进素材，倒序与截断正确', async () => {
  fs.writeFileSync(messagesPath, JSON.stringify({ version: 1, conversations: [] }));
  fs.writeFileSync(conversationsPath, JSON.stringify({ version: 1, conversations: [] }));
  fs.writeFileSync(memoryPath, JSON.stringify({
    version: 1,
    facts: [
      { factId: 'fact-1', actor: ACTOR, text: '好'.repeat(2100), scope: 'global', theme: null, taskId: null, type: 'fact', expiresAt: null, createdAt: '2026-12-06T08:00:00.000Z', updatedAt: '2026-12-06T10:00:00.000Z' },
      { factId: 'fact-2', actor: ACTOR, text: 'taboo', scope: 'global', theme: null, taskId: null, type: 'taboo', expiresAt: null, createdAt: '2026-12-06T08:00:00.000Z', updatedAt: '2026-12-06T11:00:00.000Z' },
      { factId: 'fact-3', actor: ACTOR, text: 'expired', scope: 'global', theme: null, taskId: null, type: 'fact', expiresAt: 1700000000000, createdAt: '2026-12-06T08:00:00.000Z', updatedAt: '2026-12-06T12:00:00.000Z' },
      { factId: 'fact-4', actor: 'other', text: 'other', scope: 'global', theme: null, taskId: null, type: 'fact', expiresAt: null, createdAt: '2026-12-06T08:00:00.000Z', updatedAt: '2026-12-06T13:00:00.000Z' },
    ],
  }));
  const { facts } = await collectFacts({ actor: ACTOR, now: new Date('2026-12-07T06:00:00.000Z'), env: baseEnv(), stores: { tasks: { list: () => [] } } });
  assert.equal(facts.length, 1);
  assert.equal(facts[0].id, 'mem:fact-1');
  assert.equal(facts[0].text.length, 2000);
});

test('task 源：authn 开时按 actor 过滤 owner；默认读器走 store（demo 模式 ownerId=null）', async () => {
  fs.writeFileSync(messagesPath, JSON.stringify({ version: 1, conversations: [] }));
  fs.writeFileSync(conversationsPath, JSON.stringify({ version: 1, conversations: [] }));
  fs.writeFileSync(memoryPath, JSON.stringify({ version: 1, facts: [] }));
  const seen = [];
  const tasks = { list: (opts) => { seen.push(opts); return [{ id: 't9', name: '任务', description: '', status: 'queued', createdAt: '2026-12-06T07:00:00.000Z' }]; } };
  await collectFacts({ actor: ACTOR, now: new Date('2026-12-07T06:00:00.000Z'), env: { ...baseEnv(), TOMORROW_AUTHN_ENABLED: '1' }, stores: { tasks } });
  assert.deepEqual(seen[0], { ownerId: ACTOR, limit: 50 });
  await collectFacts({ actor: ACTOR, now: new Date('2026-12-07T06:00:00.000Z'), env: baseEnv(), stores: { tasks } });
  assert.deepEqual(seen[1], { ownerId: null, limit: 50 });
});
