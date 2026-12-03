// dynamics 单测：事件总线 + 回路注册（纯逻辑，无外部依赖）
// 目的：把"内测期临时接入"的动力学骨架钉住——谁改坏了，`node --test` 立刻报。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { on, once, publish, publishAsync, stats, clearAll, EVENTS } from './bus.js';
import { registerLoop, listLoops, setLoopEnabled, clearLoops } from './loops.js';

test('publish：订阅者收到 payload', () => {
  clearAll();
  let got = null;
  on('x.test', (p) => { got = p; });
  const r = publish('x.test', { n: 1 });
  assert.equal(got.n, 1);
  assert.equal(r.delivered, 1);
});

test('publish：无订阅者时 delivered=0，不抛错', () => {
  clearAll();
  const r = publish('x.none', {});
  assert.equal(r.delivered, 0);
});

test('publish：一个订阅者抛错不影响其他订阅者', () => {
  clearAll();
  let ok = 0;
  on('x.multi', () => { throw new Error('boom'); });
  on('x.multi', () => { ok++; });
  const r = publish('x.multi', {});
  assert.equal(ok, 1);
  assert.equal(r.delivered, 2);
  assert.equal(r.results[0].ok, false);
  assert.equal(r.results[1].ok, true);
});

test('once：只触发一次', () => {
  clearAll();
  let n = 0;
  once('x.once', () => { n++; });
  publish('x.once', {});
  publish('x.once', {});
  assert.equal(n, 1);
});

test('on：返回的退订函数生效', () => {
  clearAll();
  let n = 0;
  const off = on('x.off', () => { n++; });
  publish('x.off', {});
  off();
  publish('x.off', {});
  assert.equal(n, 1);
});

test('stats：报告订阅数', () => {
  clearAll();
  on('x.s1', () => {});
  on('x.s1', () => {});
  on('x.s2', () => {});
  const s = stats();
  assert.equal(s['x.s1'], 2);
  assert.equal(s['x.s2'], 1);
});

test('publishAsync：异步派发不阻塞', async () => {
  clearAll();
  let got = false;
  on('x.async', () => { got = true; });
  publishAsync('x.async', {});
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(got, true);
});

test('EVENTS：关键事件常量存在', () => {
  for (const k of ['CONVERSATION_TURN', 'MEMORY_CONFIRMED', 'TASK_CREATED', 'FEEDBACK_GIVEN',
    'CARD_DISPOSITIONED', 'SCENE_CHANGED', 'PROACTIVE_QUEUED']) {
    assert.equal(typeof EVENTS[k], 'string');
    assert.ok(EVENTS[k].length > 0);
  }
});

test('registerLoop：注册后事件触发处理器', () => {
  clearAll();
  clearLoops();
  let n = 0;
  registerLoop({
    id: 'test.loop',
    name: '测试回路',
    kind: 'reinforcing',
    subscriptions: [{ event: 'x.loop.event', handler: () => { n++; } }],
  });
  publish('x.loop.event', {});
  assert.equal(n, 1);
});

test('registerLoop：setLoopEnabled(false) 后不触发；re-enable 恢复', () => {
  clearAll();
  clearLoops();
  let n = 0;
  registerLoop({
    id: 'test.toggle',
    subscriptions: [{ event: 'x.toggle.event', handler: () => { n++; } }],
  });
  publish('x.toggle.event', {});
  assert.equal(n, 1);
  setLoopEnabled('test.toggle', false);
  publish('x.toggle.event', {});
  assert.equal(n, 1, '停用后不应再触发');
  setLoopEnabled('test.toggle', true);
  publish('x.toggle.event', {});
  assert.equal(n, 2, '重新启用后应恢复');
});

test('registerLoop：listLoops 返回状态', () => {
  clearAll();
  clearLoops();
  registerLoop({ id: 'test.list', subscriptions: [{ event: 'x.a', handler: () => {} }] });
  const list = listLoops();
  assert.equal(list.length, 1);
  assert.equal(list[0].id, 'test.list');
  assert.equal(list[0].enabled, true);
});

test('registerLoop：setLoopEnabled 对不存在回路返回错误', () => {
  const r = setLoopEnabled('不存在', true);
  assert.equal(r.ok, false);
});
