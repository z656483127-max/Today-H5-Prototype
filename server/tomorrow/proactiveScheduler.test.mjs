// proactiveScheduler.test.mjs —— B1b #52 主动调度纯函数测试。
// 覆盖：pending 任务进推送队列、deferred 未到期不入/到期入、muted 不入、抑制表联动（命中主题转 suppressed）、
//       提问队列来自配额计数、tick 节拍字段、空输入、纯函数不 mutate。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildProactiveSnapshot, selectByStrategy } from './proactiveScheduler.js';

const NOW = '2026-11-28T10:00:00.000Z';

test('公平阈值含等号；同为超时时更早的先，未知时间与未来时间不冒充超时', () => {
  const now = Date.parse(NOW);
  const candidates = [
    { taskId: 'unknown', score: 20, queuedAt: null },
    { taskId: 'invalid', score: 20, queuedAt: 'invalid' },
    { taskId: 'future', score: 30, queuedAt: now + 1 },
    { taskId: 'threshold', score: 100, queuedAt: now - 1000 },
    { taskId: 'oldest', score: -1, queuedAt: new Date(now - 1001).toISOString() },
  ];
  const options = { strategy: 'aged_fairness', now, maxWaitMs: 1000, limit: 5 };
  assert.deepEqual(selectByStrategy(candidates, options).map((c) => c.taskId), ['oldest', 'threshold', 'future', 'unknown', 'invalid']);
  assert.deepEqual(selectByStrategy(candidates, { ...options, limit: 0 }), []);
});

test('pending 任务进推送队列；muted 永不调度', () => {
  const snap = buildProactiveSnapshot({
    tasks: [
      { id: 't1', topicKey: 'k1', state: 'pending', deferredUntil: null },
      { id: 't2', topicKey: 'k2', state: 'muted', deferredUntil: null },
    ],
    now: () => Date.parse(NOW),
  });
  assert.deepEqual(snap.pushQueue.map((x) => x.taskId), ['t1']);
  assert.equal(snap.pushQueue[0].type, 'push');
  assert.equal(snap.suppressed.length, 0);
});

test('pending 时窗：deferred 未到期不调度，到期后进入', () => {
  const base = { id: 't1', topicKey: 'k1', deferredUntil: '2026-11-28T12:00:00.000Z' };
  const early = buildProactiveSnapshot({ tasks: [{ ...base, state: 'deferred' }], now: () => Date.parse(NOW) });
  assert.equal(early.pushQueue.length, 0, '未到期不入');
  const late = buildProactiveSnapshot({ tasks: [{ ...base, state: 'deferred' }], now: () => Date.parse('2026-11-28T13:00:00.000Z') });
  assert.equal(late.pushQueue.length, 1, '到期后入');
  assert.equal(late.pushQueue[0].state, 'deferred');
});

test('抑制表联动：命中 topicKey 的推送转 suppressed（可查可改，不静默丢）', () => {
  const snap = buildProactiveSnapshot({
    tasks: [
      { id: 't1', topicKey: 'k1', state: 'pending', deferredUntil: null },
      { id: 't2', topicKey: 'k2', state: 'pending', deferredUntil: null },
    ],
    suppressions: ['k1'],
    now: () => Date.parse(NOW),
  });
  assert.deepEqual(snap.pushQueue.map((x) => x.taskId), ['t2']);
  assert.equal(snap.suppressed.length, 1);
  assert.deepEqual(snap.suppressed[0], { type: 'shielded', taskId: 't1', topicKey: 'k1', reason: '屏蔽链拦截（可查可改）' });
});

test('提问队列来自配额计数：accommodate 与 truth 理由不同', () => {
  const snap = buildProactiveSnapshot({
    quotaCounts: [
      { key: 'ka', topic: '联系王总', timesAsked: 2, phase: 'accommodate' },
      { key: 'kb', topic: '整理报表', timesAsked: 3, phase: 'truth' },
      { key: 'kc', topic: '从未问过', timesAsked: 0, phase: 'accommodate' },
    ],
    now: () => Date.parse(NOW),
  });
  assert.equal(snap.questionQueue.length, 2, 'timesAsked=0 不入');
  assert.equal(snap.questionQueue[0].type, 'ask');
  assert.equal(snap.questionQueue[0].reason, '配额内：迎合适配形式');
  assert.equal(snap.questionQueue[1].phase, 'truth');
  assert.equal(snap.questionQueue[1].reason, '第 3 次问同一主题：必须说真话');
});

test('tick 节拍接口：pending 计数与 nextEligibleAt', () => {
  const snap = buildProactiveSnapshot({
    tasks: [{ id: 't1', topicKey: 'k1', state: 'pending' }],
    quotaCounts: [{ key: 'k1', topic: 'x', timesAsked: 1, phase: 'accommodate' }],
    now: () => Date.parse(NOW),
  });
  assert.equal(snap.tick.pending, 2);
  assert.equal(snap.tick.nextEligibleAt, NOW);
  const empty = buildProactiveSnapshot({ now: () => Date.parse(NOW) });
  assert.equal(empty.tick.pending, 0);
  assert.equal(empty.tick.nextEligibleAt, null);
  assert.equal(empty.rule, '调度演示（规则版）· 有卡片调度器、无 user_state 守护');
});

test('空输入/非法条目安全；输入不被改写', () => {
  assert.deepEqual(buildProactiveSnapshot({}).pushQueue, []);
  const tasks = [{ id: 't1', topicKey: 'k1', state: 'pending' }];
  const frozen = JSON.stringify(tasks);
  buildProactiveSnapshot({ tasks, suppressions: ['k1'], now: () => Date.parse(NOW) });
  assert.equal(JSON.stringify(tasks), frozen);
  buildProactiveSnapshot({ tasks: [null, undefined, {}] });
});
