import '../../scripts/test-isolated-store.mjs';
// qa-multi-answer-injection.test.mjs —— inf INF-02 验收（2026-12-08）：
// QA 卡 v2 一张卡最多 3 题；修复前 askContextText 只取 questions[0]，多题作答后只有第 1 题的答案回注，
// 其余题的答案模型看不到（实测 3 题全答，下一轮模型说「怎么过/豆包带不带，我这边没收到你的选择」）。
// 冻结口径：所有已答的题都要回注；单题文案逐字不变（既有 qa-context-injection.test.mjs 的冻结断言）；
// 跳过的卡列出所有题目标题；没答案的题不回注。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { askContextText, prepareOwnerReply } from './chat/context.js';
import { createAskStore } from './askStore.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-multi-answer-'));
const asksPath = path.join(dir, 'asks.json');
const memoryPath = path.join(dir, 'memory.json');
fs.writeFileSync(memoryPath, JSON.stringify({ version: 1, facts: [] }));
const baseEnv = { QA_CARD_V2: '1', TOMORROW_ASKS_PATH: asksPath, TOMORROW_MEMORY_PATH: memoryPath, STORE_DATA_DIR: dir };
test.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} });

const ASK_ID = 'ask_00000000000000a1';
const MULTI_ASK = {
  version: 2,
  questions: [
    { qid: 'q1', type: 'select', title: '当天来回还是住一晚？', options: [{ id: 'daytrip', label: '当天来回' }], allowOther: true, otherMaxLength: 500 },
    { qid: 'q2', type: 'text', title: '怎么过去？', options: [], allowOther: false, otherMaxLength: 500 },
    { qid: 'q3', type: 'time', title: '几点出发？', options: [], allowOther: false, otherMaxLength: 500 },
  ],
  skipLabel: '跳过',
  collects: null,
};
const ANSWERS = [
  { qid: 'q1', optionIds: ['daytrip'], other: '顺便买点特产' },
  { qid: 'q2', text: '开车过去' },
  { qid: 'q3', time: '2026-12-09T09:00:00+08:00' },
];

function resetAsks() {
  try { fs.rmSync(asksPath, { force: true }); } catch {}
}
function seedMulti({ answers = ANSWERS, skipped = false } = {}) {
  resetAsks();
  const store = createAskStore({ filePath: asksPath });
  assert.equal(store.record({ askId: ASK_ID, actor: 'alice', conversationId: 'main', ask: MULTI_ASK }).ok, true);
  assert.equal(store.answer({ askId: ASK_ID, actor: 'alice', answers: skipped ? null : answers, messageId: 'm1', skipped }).ok, true);
}
const resolved = () => createAskStore({ filePath: asksPath }).recentResolved({ actor: 'alice', conversationId: 'main', limit: 5 }).items.slice().reverse();

test('INF-02 多题全回注：3 题作答 → 3 题答案全部进入提示段（修复前只有第 1 题）', () => {
  seedMulti();
  const text = askContextText(resolved());
  const lines = text.split('\n');
  assert.equal(lines.length, 3, text);
  assert.equal(lines[0], '用户已回答你的提问：「当天来回还是住一晚？」→ 当天来回（选项）；补充：顺便买点特产。');
  assert.equal(lines[1], '用户已回答你的提问：「怎么过去？」→ 开车过去（文字回答）。');
  assert.equal(lines[2], '用户已回答你的提问：「几点出发？」→ 2026-12-09T09:00:00+08:00（时间）。');
  assert.equal(text.includes('q1') || text.includes('q2') || text.includes('q3'), false, '不得把内部 qid 漏给模型');
});

test('INF-02 单题文案逐字不变（回归既有冻结口径）', () => {
  const single = {
    version: 2,
    questions: [{ qid: 'q1', type: 'select', title: '想几点提醒你？', options: [{ id: 'morning', label: '早上' }], allowOther: true, otherMaxLength: 500 }],
    skipLabel: '跳过',
    collects: null,
  };
  const record = { status: 'answered', ask: single, answers: [{ qid: 'q1', optionIds: ['morning'], other: '周末不要' }] };
  assert.equal(askContextText([record]), '用户已回答你的提问：「想几点提醒你？」→ 早上（选项）；补充：周末不要。');
  const skipped = { status: 'skipped', ask: single, answers: null };
  assert.equal(askContextText([skipped]), '用户跳过了：「想几点提醒你？」，不要再追问同一件事');
});

test('INF-02 跳过整张多题卡：所有题目标题都列出（减少重复追问）', () => {
  seedMulti({ skipped: true });
  const text = askContextText(resolved());
  assert.equal(text, '用户跳过了：「当天来回还是住一晚？」「怎么过去？」「几点出发？」' + '，不要再追问同一件事');
});

test('INF-02 只回注真的有答案的题：缺答案的题不编造', () => {
  seedMulti({ answers: [ANSWERS[0]] });
  const text = askContextText(resolved());
  const lines = text.split('\n');
  assert.equal(lines.length, 1, text);
  assert.match(lines[0], /当天来回还是住一晚/);
  assert.doesNotMatch(text, /怎么过去|几点出发/);
});

test('INF-02 注入：多题答案全部进入发给模型的 system 消息', () => {
  seedMulti();
  const oldEnv = { ...process.env };
  try {
    Object.assign(process.env, baseEnv);
    const out = prepareOwnerReply({ actor: 'alice', text: '继续吧', history: [{ role: 'user', content: '继续吧' }], taskTurns: [], replay: false, noTools: true, thinking: false, conversationId: 'main' });
    assert.equal(out.ok, true);
    const system = out.messages && out.messages[0] && out.messages[0].content;
    assert.ok(typeof system === 'string');
    for (const expected of [
      '用户已回答你的提问：「当天来回还是住一晚？」→ 当天来回（选项）；补充：顺便买点特产。',
      '用户已回答你的提问：「怎么过去？」→ 开车过去（文字回答）。',
      '用户已回答你的提问：「几点出发？」→ 2026-12-09T09:00:00+08:00（时间）。',
    ]) assert.ok(system.includes(expected), '缺少回注：' + expected);
  } finally {
    for (const key of Object.keys(process.env)) {
      if (key.startsWith('TOMORROW_') || key === 'QA_CARD_V2') {
        if (oldEnv[key] === undefined) delete process.env[key];
        else process.env[key] = oldEnv[key];
      }
    }
  }
});
