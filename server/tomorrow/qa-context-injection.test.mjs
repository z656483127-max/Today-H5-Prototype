import '../../scripts/test-isolated-store.mjs';
// qa-context-injection.test.mjs —— 11b QA 卡 v2 上下文注入（QA-ANSWER-PROTOCOL-20261206 第五/七.5）：
// answered/skipped 两种提示文案出现在发给模型的 messages 里；开关关 = 不注入（旧行为逐字不变）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { askContextText, prepareOwnerReply } from './chat/context.js';
import { createAskStore } from './askStore.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-context-'));
const asksPath = path.join(dir, 'asks.json');
const memoryPath = path.join(dir, 'memory.json');
fs.writeFileSync(memoryPath, JSON.stringify({ version: 1, facts: [] }));
const baseEnv = { QA_CARD_V2: '1', TOMORROW_ASKS_PATH: asksPath, TOMORROW_MEMORY_PATH: memoryPath, STORE_DATA_DIR: dir };
test.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} });

const v2Ask = (title) => ({
  version: 2,
  questions: [{ qid: 'q1', type: 'select', title, options: [{ id: 'morning', label: '早上' }], allowOther: true, otherMaxLength: 500 }],
  skipLabel: '跳过', collects: null,
});

function seed() {
  const store = createAskStore({ filePath: asksPath });
  store.record({ askId: 'ask_0000000000000001', actor: 'alice', conversationId: 'main', ask: v2Ask('想几点提醒你？') });
  store.answer({ askId: 'ask_0000000000000001', actor: 'alice', answers: [{ qid: 'q1', optionIds: ['morning'], other: '周末不要' }], messageId: 'm1', skipped: false });
  store.record({ askId: 'ask_0000000000000002', actor: 'alice', conversationId: 'main', ask: v2Ask('预算多少？') });
  store.answer({ askId: 'ask_0000000000000002', actor: 'alice', answers: null, messageId: null, skipped: true });
}

test('askContextText：answered/skipped 两种提示文案（协议第五节 1 逐字口径）', () => {
  seed();
  const store = createAskStore({ filePath: asksPath });
  const items = store.recentResolved({ actor: 'alice', conversationId: 'main', limit: 5 }).items.slice().reverse();
  const text = askContextText(items);
  assert.ok(text.includes('用户已回答你的提问：「想几点提醒你？」→ 早上（选项）；补充：周末不要。'), text);
  assert.ok(text.includes('用户跳过了：「预算多少？」，不要再追问同一件事'), text);
});

test('注入：QA_CARD_V2=1 时提示文案进入发给模型的 system 消息；开关关 = 不注入', () => {
  seed();
  const oldEnv = { ...process.env };
  try {
    Object.assign(process.env, baseEnv);
    const history = [{ role: 'user', content: '继续吧' }];
    const on = prepareOwnerReply({ actor: 'alice', text: '继续吧', history, taskTurns: [], replay: false, noTools: true, thinking: false, conversationId: 'main' });
    assert.equal(on.ok, true);
    const system = on.messages && on.messages[0] && on.messages[0].content;
    assert.ok(typeof system === 'string' && system.includes('用户已回答你的提问：「想几点提醒你？」→ 早上（选项）；补充：周末不要。'), 'answered 提示注入');
    assert.ok(system.includes('用户跳过了：「预算多少？」，不要再追问同一件事'), 'skipped 提示注入');
    process.env.QA_CARD_V2 = '0';
    const off = prepareOwnerReply({ actor: 'alice', text: '继续吧', history, taskTurns: [], replay: false, noTools: true, thinking: false, conversationId: 'main' });
    const offSystem = off.messages && off.messages[0] && off.messages[0].content;
    assert.ok(!offSystem.includes('用户已回答你的提问'), '开关关不得注入');
    assert.ok(!offSystem.includes('用户跳过了'), '开关关不得注入');
    // 其他会话不受影响
    process.env.QA_CARD_V2 = '1';
    const other = prepareOwnerReply({ actor: 'alice', text: '继续吧', history, taskTurns: [], replay: false, noTools: true, thinking: false, conversationId: 'conv-other' });
    const otherSystem = other.messages && other.messages[0] && other.messages[0].content;
    assert.ok(!otherSystem.includes('想几点提醒你'), '跨会话不注入');
  } finally {
    for (const key of Object.keys(process.env)) {
      if (key.startsWith('TOMORROW_') || key === 'QA_CARD_V2') {
        if (oldEnv[key] === undefined) delete process.env[key];
        else process.env[key] = oldEnv[key];
      }
    }
  }
});
