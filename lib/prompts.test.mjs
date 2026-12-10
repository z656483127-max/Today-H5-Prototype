// C1 提示词分层：静态前缀与动态上下文分离（XAgent 契约）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PERSONA, systemPrompt, dynamicContext } from './prompts.js';

test('systemPrompt 返回纯静态前缀（不含时间/称呼/记忆插值）', () => {
  const s = systemPrompt();
  assert.equal(s, PERSONA, 'systemPrompt 等于静态 PERSONA');
  assert.ok(!s.includes('当前时间'), '不含时间');
  assert.ok(!s.includes('用户称呼'), '不含称呼');
  assert.ok(!s.includes('关于用户的记忆'), '不含记忆段');
});

test('dynamicContext 单独携带时间/称呼/记忆', () => {
  const d = dynamicContext({
    settings: { userName: '测试用户', agentName: 'Today' },
    memories: [{ domain: 'work', kind: 'fact', content: '喜欢番茄' }],
    nowText: '2026-11-27 18:00',
  });
  assert.ok(d.includes('当前时间：2026-11-27 18:00'));
  assert.ok(d.includes('用户称呼：测试用户'));
  assert.ok(d.includes('你的名字：Today'));
  assert.ok(d.includes('喜欢番茄'));
});

test('动态内容变化不影响静态前缀（前缀缓存可复用）', () => {
  const a = dynamicContext({ settings: { userName: 'A', agentName: 'X' }, memories: [], nowText: 't1' });
  const b = dynamicContext({ settings: { userName: 'B', agentName: 'Y' }, memories: [{ domain: 'life', kind: 'fact', content: 'x' }], nowText: 't2' });
  assert.notEqual(a, b, '动态段随输入变化');
  assert.equal(systemPrompt(), systemPrompt(), '静态前缀恒定');
});

// ga26 B4（2026-12-10）：旧人设写「聊天里你不能直接建提醒」与已接线的 task_create 事实相反，
// 模型据此拒绝建任务。能力声明必须与工具事实一致。
test('能力声明与 task_create 事实一致：聊天里能直接建任务，不再自称不能建', () => {
  const s = systemPrompt();
  assert.match(s, /聊天里\*\*能直接建\*\*/);
  assert.doesNotMatch(s, /聊天里你\*\*不能\*\*直接建提醒/);
  assert.match(s, /不要\*\*说「聊天里没法建/);
});
