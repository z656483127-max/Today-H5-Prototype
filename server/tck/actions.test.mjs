import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TCK_ACTIONS, ACTION_DISPATCH, ACTION_DISTRIBUTION, validateAction, isDispatchable } from './actions.mjs';

test('TCK 动作类型冻结：三种类型存在，dispatch 表齐', () => {
  assert.deepEqual(Object.values(TCK_ACTIONS).sort(), ['chat.composer.fill', 'connector.navigate', 'web.open'].sort());
  assert.equal(Object.keys(ACTION_DISPATCH).length, 3);
});

test('TCK 分布：fill 47 / navigate 1 / open 4（OBS-static 静态计数）', () => {
  assert.equal(ACTION_DISTRIBUTION['chat.composer.fill'], 47);
  assert.equal(ACTION_DISTRIBUTION['connector.navigate'], 1);
  assert.equal(ACTION_DISTRIBUTION['web.open'], 4);
});

test('TCK 校验：web.open 需 url；composer.fill 需 text≤4000', () => {
  assert.equal(validateAction({ type: 'web.open', url: 'https://x' }).ok, true);
  assert.equal(validateAction({ type: 'web.open' }).ok, false);
  assert.equal(validateAction({ type: 'chat.composer.fill', text: 'hi' }).ok, true);
  assert.equal(validateAction({ type: 'chat.composer.fill', text: 'x'.repeat(4001) }).ok, false);
  assert.equal(validateAction({ type: 'bad' }).ok, false);
});

test('TCK fail-closed：所有动作当前不可派发（执行器未实现，0 执行）', () => {
  const r1 = isDispatchable({ type: 'web.open', url: 'https://x' });
  const r2 = isDispatchable({ type: 'chat.composer.fill', text: 'hi' });
  assert.equal(r1.ok, false); assert.match(r1.reason, /not implemented/);
  assert.equal(r2.ok, false); assert.match(r2.reason, /not implemented/);
  assert.equal(Object.values(ACTION_DISPATCH).filter((e) => e.exec).length, 0, '0 个执行器');
});