import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openStore, applyDecision, upsertPolicy } from './store.js';
import { evolvePolicy, applyFeedbackLoop, policyRoute } from './loop.js';

function tmpDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p5-n11-'));
  const db = openStore(path.join(dir, 'p5.db'));
  return { db };
}
const prop = { id: 'p1', eventIds: ['e1'], route: 'fast', action: 'card', reason: 'r', policyVersion: 'v1', status: 'proposed', approvalRequired: false, permissionsRequired: [], traceId: 't1' };
const trace = { id: 't1', correlationId: 'c1', eventId: 'e1', policyVersion: 'v1', status: 'ok', sourceType: 'rule', at: '2026-11-26T00:00:00.000Z' };
const policyV1 = { version: 'v1', rules: [{ id: 'r1', effect: 'fast' }], source: 'rule', updatedAt: '2026-11-26T00:00:00.000Z' };

test('N11 完整闭环：V1 决策 → 反馈(not_interested) → 策略 V2 → 再决策 V2（trace 因果链）', () => {
  const { db } = tmpDb();
  applyDecision(db, { proposal: prop, trace });
  upsertPolicy(db, policyV1);
  const r = applyFeedbackLoop(db, {
    proposal: prop, trace,
    feedback: { id: 'f1', decisionId: prop.id, kind: 'not_interested', policyVersion: 'v1', createdAt: '2026-11-26T01:00:00.000Z' },
    currentPolicy: policyV1,
  });
  assert.equal(r.ok, true);
  assert.equal(r.policyChanged, true);
  assert.equal(r.newPolicyVersion, 'v2');
  assert.equal(r.reDecision.policyVersion, 'v2');
  assert.equal(r.reDecision.route, 'pool', 'fast 应被降为 pool');
  assert.equal(r.applied.ok, true);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM policies').get().c, 2, 'v1+v2');
  assert.equal(db.prepare("SELECT caused_by FROM traces WHERE id='trace2-t1'").get().caused_by, JSON.stringify(['t1']));
  assert.equal(db.prepare("SELECT policy_version FROM traces WHERE id='trace2-t1'").get().policy_version, 'v2', 'trace2 版本应为 v2');
});

test('N11 策略未变：useful 反馈 → 不演化，记录 no_change', () => {
  const { db } = tmpDb();
  const r = applyFeedbackLoop(db, {
    proposal: prop, trace,
    feedback: { id: 'f1', decisionId: prop.id, kind: 'useful', policyVersion: 'v1', createdAt: '2026-11-26T01:00:00.000Z' },
    currentPolicy: policyV1,
  });
  assert.equal(r.ok, true);
  assert.equal(r.policyChanged, false);
  assert.match(r.reason, /no_change/);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM policies').get().c, 0, '不新增策略');
});

test('N11 关联校验：feedback.decisionId 不匹配 → 拒绝，不演化', () => {
  const { db } = tmpDb();
  const r = applyFeedbackLoop(db, {
    proposal: prop, trace,
    feedback: { id: 'f1', decisionId: 'pX', kind: 'not_interested', policyVersion: 'v1', createdAt: '2026-11-26T01:00:00.000Z' },
    currentPolicy: policyV1,
  });
  assert.equal(r.ok, false);
  assert.match(r.error, /decisionId/);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM policies').get().c, 0);
});

test('N11 拒绝更新：report 反馈 → 拒绝演化（fail-closed）', () => {
  const { db } = tmpDb();
  const r = applyFeedbackLoop(db, {
    proposal: prop, trace,
    feedback: { id: 'f1', decisionId: prop.id, kind: 'report', policyVersion: 'v1', createdAt: '2026-11-26T01:00:00.000Z' },
    currentPolicy: policyV1,
  });
  assert.equal(r.ok, true);
  assert.equal(r.policyChanged, false);
  assert.match(r.reason, /rejected/);
});

test('N11 幂等：同 feedback id 二次回流 → 不重复演化/不重复再决策', () => {
  const { db } = tmpDb();
  applyDecision(db, { proposal: prop, trace });
  upsertPolicy(db, policyV1);
  const fb = { id: 'f1', decisionId: prop.id, kind: 'not_interested', policyVersion: 'v1', createdAt: '2026-11-26T01:00:00.000Z' };
  const r1 = applyFeedbackLoop(db, { proposal: prop, trace, feedback: fb, currentPolicy: policyV1 });
  const r2 = applyFeedbackLoop(db, { proposal: prop, trace, feedback: { ...fb, kind: 'useful' }, currentPolicy: policyV1 });
  assert.equal(r1.ok, true);
  assert.equal(r2.duplicate, true, '同 feedback id 改载荷 → duplicate，不二次演化');
  assert.equal(db.prepare('SELECT COUNT(*) c FROM feedbacks').get().c, 1, '反馈只落一条');
  assert.equal(db.prepare('SELECT COUNT(*) c FROM policies').get().c, 2, '策略只到 v2，不生成 v3');
  assert.equal(db.prepare("SELECT COUNT(*) c FROM proposals WHERE id='prop2-p1'").get().c, 1, '再决策只落一条');
});

test('N11 回滚：再决策冲突（trace 被占）→ 策略已写但再决策失败被显式返回', () => {
  const { db } = tmpDb();
  applyDecision(db, { proposal: prop, trace });
  upsertPolicy(db, policyV1);
  // 占住 trace2-t1
  applyDecision(db, { proposal: { ...prop, id: 'pX' }, trace: { ...trace, id: 'trace2-t1' } });
  const r = applyFeedbackLoop(db, {
    proposal: prop, trace,
    feedback: { id: 'f1', decisionId: prop.id, kind: 'not_interested', policyVersion: 'v1', createdAt: '2026-11-26T01:00:00.000Z' },
    currentPolicy: policyV1,
  });
  assert.equal(r.ok, false, '冲突 → 外层必须失败');
  assert.match(r.error, /conflict/);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM feedbacks').get().c, 0, '反馈应回滚');
  assert.equal(db.prepare('SELECT COUNT(*) c FROM policies').get().c, 1, '策略 v2 应回滚（仅剩 v1）');
});