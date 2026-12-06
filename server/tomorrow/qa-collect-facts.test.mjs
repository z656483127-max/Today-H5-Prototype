import '../../scripts/test-isolated-store.mjs';
// qa-collect-facts.test.mjs —— 11b QA 卡 v2 采集源（QA-ANSWER-PROTOCOL-20261206 第五/七.6）：
// answered → kind 'qa_answer'（问题+答案）；skipped/expired → kind 'qa_unanswered'；
// tck 源注册：QA_CARD_V2=1 才进采集（关 = 与既有 3 源口径逐字一致）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { askFacts } from './collect/facts/ask.js';
import { createAskStore, ASK_EXPIRE_MS } from './askStore.js';
import { collectFacts, BASE_SOURCES, QA_SOURCES } from '../tck/sources/index.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-collect-'));
const asksPath = path.join(dir, 'asks.json');
test.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} });

let clock = Date.parse('2026-12-07T00:00:00.000Z');
const store = () => createAskStore({ filePath: asksPath, now: () => clock });
const v2Ask = (title) => ({
  version: 2,
  questions: [{ qid: 'q1', type: 'select', title, options: [{ id: 'morning', label: '早上' }], allowOther: true, otherMaxLength: 500 }],
  skipLabel: '跳过', collects: null,
});

test('askFacts：answered → qa_answer（问题+答案）；skipped/expired → qa_unanswered；ID 可追溯', async () => {
  const s = store();
  s.record({ askId: 'ask_0000000000000001', actor: 'alice', conversationId: 'main', ask: v2Ask('想几点提醒你？') });
  s.answer({ askId: 'ask_0000000000000001', actor: 'alice', answers: [{ qid: 'q1', optionIds: ['morning'], other: '周末不要' }], messageId: 'm1', skipped: false });
  s.record({ askId: 'ask_0000000000000002', actor: 'alice', conversationId: 'main', ask: v2Ask('预算多少？') });
  s.answer({ askId: 'ask_0000000000000002', actor: 'alice', answers: null, messageId: null, skipped: true });
  s.record({ askId: 'ask_0000000000000003', actor: 'alice', conversationId: 'main', ask: v2Ask('老问题') });
  clock += ASK_EXPIRE_MS + 1000;
  const facts = await askFacts({ actor: 'alice', env: { TOMORROW_ASKS_PATH: asksPath }, store: store() });
  assert.deepEqual(facts.map((f) => f.kind).sort(), ['qa_answer', 'qa_unanswered', 'qa_unanswered']);
  const answered = facts.find((f) => f.kind === 'qa_answer');
  assert.equal(answered.text, '想几点提醒你？早上；其他：周末不要');
  assert.equal(answered.id, 'ask:ask_0000000000000001');
  assert.deepEqual(answered.ref, { askId: 'ask_0000000000000001' });
  assert.equal(answered.source, 'ask');
  const skipped = facts.find((f) => f.id === 'ask:ask_0000000000000002');
  assert.ok(skipped.text.includes('用户跳过'));
  const expired = facts.find((f) => f.id === 'ask:ask_0000000000000003');
  assert.ok(expired.text.includes('已过期'));
  for (const fact of facts) {
    assert.ok(fact.occurredAt && Number.isFinite(Date.parse(fact.occurredAt)));
    assert.ok(fact.text.length <= 2000);
  }
  // 他人记录不采集
  s.record({ askId: 'ask_0000000000000004', actor: 'bob', conversationId: 'main', ask: v2Ask('别人的') });
  const onlyAlice = await askFacts({ actor: 'alice', env: { TOMORROW_ASKS_PATH: asksPath } });
  assert.ok(!onlyAlice.some((f) => f.id === 'ask:ask_0000000000000004'));
});

test('tck 源注册：QA_CARD_V2 关 = 3 源逐字口径；开 = 追加 ask 源（enabled 且计 sourceRuns）', async () => {
  assert.equal(BASE_SOURCES.length, 3);
  assert.deepEqual(QA_SOURCES.map((x) => x.name), ['ask']);
  const env = {
    QA_CARD_V2: '0',
    TOMORROW_ASKS_PATH: asksPath,
    TOMORROW_MESSAGES_PATH: path.join(dir, 'messages.json'),
    TOMORROW_CONVERSATIONS_PATH: path.join(dir, 'conversations.json'),
    TOMORROW_MEMORY_PATH: path.join(dir, 'memory.json'),
  };
  fs.writeFileSync(env.TOMORROW_MESSAGES_PATH, JSON.stringify({ version: 1, conversations: [] }));
  fs.writeFileSync(env.TOMORROW_CONVERSATIONS_PATH, JSON.stringify({ version: 1, conversations: [] }));
  fs.writeFileSync(env.TOMORROW_MEMORY_PATH, JSON.stringify({ version: 1, facts: [] }));
  const off = await collectFacts({ actor: 'alice', now: new Date(), env });
  assert.deepEqual(off.sourceRuns.map((r) => r.name), ['conversation', 'memory', 'task']);
  const on = await collectFacts({ actor: 'alice', now: new Date(), env: { ...env, QA_CARD_V2: '1' } });
  assert.deepEqual(on.sourceRuns.map((r) => r.name), ['conversation', 'memory', 'task', 'ask']);
  assert.ok(on.sourceRuns.some((r) => r.name === 'ask' && r.ok === true && r.count > 0));
  // ask 源失败不拖垮整体：损坏存储 → sourceRuns 记失败，其余源照常
  const brokenDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-collect-broken-'));
  const brokenPath = path.join(brokenDir, 'asks.json');
  fs.writeFileSync(brokenPath, '{ broken');
  try {
    const mixed = await collectFacts({ actor: 'alice', now: new Date(), env: { ...env, QA_CARD_V2: '1', TOMORROW_ASKS_PATH: brokenPath } });
    const askRun = mixed.sourceRuns.find((r) => r.name === 'ask');
    assert.equal(askRun.ok, false);
    assert.ok(askRun.error.length > 0);
  } finally {
    try { fs.rmSync(brokenDir, { recursive: true, force: true }); } catch {}
  }
});
