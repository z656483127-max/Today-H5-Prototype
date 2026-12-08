// qa-frozen-key.test.mjs —— 11b QA 卡 v2 冻结契约（QA-ANSWER-PROTOCOL-20261206 第七节 4）：
// 提交答案后消息存储里该条用户消息键集仍恰为 {id, role, text, ts, seq}
// （复用 ds-wire-e1 的既有结构口径：结构化答案另存提问-答复记录，消息协议零改动）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createMessageStore } from './messageStore.js';
import { createAskStore } from './askStore.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-frozen-key-'));
test.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} });

const USER_MESSAGE_KEYS = ['id', 'role', 'text', 'ts', 'seq'];
const preview = (list) => '{' + list.join(', ') + '}';

test('冻结：QA 答案回传后消息存储的用户消息键集仍恰为 {id, role, text, ts, seq}', () => {
  const messages = createMessageStore({ filePath: path.join(dir, 'messages.json') });
  const saved = messages.append({ actor: 'alice', conversationId: 'main', id: 'm_frozen_1', role: 'user', text: '想几点提醒你？早上；其他：周末不要' });
  assert.equal(saved.ok, true);
  const before = messages.list({ actor: 'alice', conversationId: 'main' });
  assert.equal(before.items.length, 1);
  assert.deepEqual(
    Object.keys(before.items[0]).sort(),
    [...USER_MESSAGE_KEYS].sort(),
    '❌ 冻结：答案回传前用户消息键集必须仍为 ' + preview(USER_MESSAGE_KEYS) + '，实际=' + preview(Object.keys(before.items[0]).sort()),
  );
  // 结构化答案走独立"提问-答复记录"：askId 关联 messageId，消息键集零改动。
  const asks = createAskStore({ filePath: path.join(dir, 'asks.json') });
  const askId = 'ask_0000000000000001';
  asks.record({
    askId, actor: 'alice', conversationId: 'main',
    ask: { version: 2, questions: [{ qid: 'q1', type: 'select', title: '想几点提醒你？', options: [{ id: 'morning', label: '早上' }], allowOther: true, otherMaxLength: 500 }], skipLabel: '跳过', collects: null },
  });
  const answered = asks.answer({ askId, actor: 'alice', messageId: before.items[0].id, answers: [{ qid: 'q1', optionIds: ['morning'], other: '周末不要' }], skipped: false });
  assert.equal(answered.ok, true);
  const after = messages.list({ actor: 'alice', conversationId: 'main' });
  assert.equal(after.items.length, 1);
  assert.deepEqual(
    Object.keys(after.items[0]).sort(),
    [...USER_MESSAGE_KEYS].sort(),
    '❌ 冻结：答案回传后用户消息键集必须仍为 ' + preview(USER_MESSAGE_KEYS) + '（结构化答案不得混入消息），实际=' + preview(Object.keys(after.items[0]).sort()),
  );
  assert.equal(after.items[0].text, '想几点提醒你？早上；其他：周末不要');
});
