// P1-2 日期检索（2026-12-13，3.0「6 正则日期定位」的 Today 等价物）：
// 「昨天聊了什么 / 几号说过啥」→ 按业务日补回当天事实与原话，不再只靠词面重合。
// 用注入的 store/messages 假件验证，不启服务、不联网。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { searchOwnerMemory } from './memory/searchTool.js';

const NOW = Date.parse('2026-12-13T04:00:00Z'); // 周日（UTC，业务日 = Asia/Shanghai 12-13）
const FACT = { factId: 'f1', text: '周一写的待办', type: 'fact', subject: 'self', certainty: 'stated', createdAt: '2026-12-12T03:00:00Z', expiresAt: null };
const fakeStore = {
  search: () => ({ ok: true, items: [] }),
  // 与真实 store 同口径：profileSnapshot 返回全部生效条目（全局+主题+任务）
  profileSnapshot: () => ({ ok: true, state: { facts: [FACT] } }),
  list: ({ scope }) => ({ ok: true, items: scope === 'global' ? [FACT] : [] }),
  erasures: () => [],
};
const fakeMessages = {
  userEpisodes: () => [{ at: '2026-12-12T04:00:00Z', text: '昨天这句原话' }],
};

test('问「昨天聊了什么」→ 按业务日补回当天事实与原话', () => {
  const r = searchOwnerMemory('u', { query: '昨天聊了什么' }, { store: fakeStore, messages: fakeMessages, now: NOW });
  assert.equal(r.ok, true);
  assert.match(r.text, /记忆·2026-12-12/);
  assert.match(r.text, /周一写的待办/);
  assert.match(r.text, /昨天这句原话/);
});

test('问「明天开会」→ 日期定位到 12-14，无当天内容时不硬凑（不误报）', () => {
  const r = searchOwnerMemory('u', { query: '明天开会' }, { store: fakeStore, messages: fakeMessages, now: NOW });
  assert.equal(r.ok, true);
  assert.equal(r.text, '', '12-14 没有事实/原话，不得编造');
});

test('问「喜欢蓝色」→ 无日期，走原词面检索（空结果）', () => {
  const r = searchOwnerMemory('u', { query: '喜欢蓝色' }, { store: fakeStore, messages: fakeMessages, now: NOW });
  assert.equal(r.ok, true);
  assert.equal(r.text, '');
});
