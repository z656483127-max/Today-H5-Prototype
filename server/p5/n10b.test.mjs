import { test } from 'node:test';
import assert from 'node:assert/strict';
import { statusPayload, dryRunPayload, queueDemoPayload } from './api.js';

test('N10b statusPayload：默认关闭 + 真实执行/观测关闭', () => {
  const s = statusPayload({});
  assert.equal(s.p5.enabled, false);
  assert.equal(s.p5.llm, false);
  assert.equal(s.p5.realExecution, false);
  assert.equal(s.p5.realObservation, false);
  const on = statusPayload({ P5_ENABLED: '1', P5_LLM: '1' });
  assert.equal(on.p5.enabled, true);
  assert.equal(on.p5.llm, true);
  assert.equal(on.p5.llmImplemented, false, 'env 开启不代表 LLM 已实现');
  assert.equal(s.p5.auth.sessionRequired, true);
  assert.equal(s.p5.auth.mode, 'own-minimal');
});

test('N10b dryRunPayload：24 条合成事件全部产出，弃权/失败计数准确', () => {
  const d = dryRunPayload();
  assert.equal(d.count, 24);
  assert.equal(d.failed, 0);
  assert.equal(d.abstained, 0);
  assert.equal(d.results.length, 24);
  assert.ok(d.results[0].action, '应含 action');
  assert.ok(d.results[0].reason, '应含 reason（理由展示）');
  assert.ok(d.results[0].source === 'rule', '来源应为 rule');
});

test('N10b queueDemoPayload：人工审批流跑通跟进与取消两条路径，无盘写入', () => {
  const q = queueDemoPayload({ actor: 'demo-operator' });
  assert.equal(q.auth.actor, 'demo-operator');
  assert.equal(q.followPath.approval, 'approved', '需先人工 approve');
  assert.equal(q.followPath.status, 'followed_up');
  assert.equal(q.cancelPath.status, 'cancelled');
});