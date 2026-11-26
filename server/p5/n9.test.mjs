import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openStore, applyDecision, recordFeedback, upsertPolicy } from './store.js';
import { enqueue, simulateRun } from './dispatch.js';
import { proposeUpdate } from './invalidate.js';

function tmpDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p5-n9-'));
  const dbPath = path.join(dir, 'p5.db');
  const db = openStore(dbPath);
  return { db, dir, dbPath };
}

const prop = { id: 'p1', eventIds: ['e1'], route: 'fast', action: 'card', reason: 'r', policyVersion: 'v1', status: 'proposed', approvalRequired: false, permissionsRequired: [], traceId: 't1' };
const trace = { id: 't1', correlationId: 'c1', eventId: 'e1', policyVersion: 'v1', status: 'ok', sourceType: 'rule', at: '2026-11-26T00:00:00.000Z' };

test('N9 边界：非法 proposal（坏 action）在存储层被拒，不落库', () => {
  const { db } = tmpDb();
  const r = applyDecision(db, { proposal: { ...prop, action: 'BAD' }, trace });
  assert.equal(r.ok, false);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM proposals').get().c, 0);
});

test('N9 事务：applyDecision 原子写入 proposal+trace', () => {
  const { db } = tmpDb();
  const r = applyDecision(db, { proposal: prop, trace });
  assert.equal(r.ok, true);
  assert.equal(r.created, true);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM proposals').get().c, 1);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM traces').get().c, 1);
});

test('N9 真实回滚：correlationId=BLOCK 通过校验、在事务内触发 RAISE → 全回滚', () => {
  const { db } = tmpDb();
  const r = applyDecision(db, { proposal: prop, trace: { ...trace, id: 't-b', correlationId: 'BLOCK' } });
  assert.equal(r.ok, false);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM proposals').get().c, 0, 'proposal 不应落库（真实回滚）');
  assert.equal(db.prepare('SELECT COUNT(*) c FROM traces').get().c, 0, 'trace 不应落库（真实回滚）');
});

test('N9 幂等重放：完全相同二次 applyDecision → duplicate:true，行数不变', () => {
  const { db } = tmpDb();
  applyDecision(db, { proposal: prop, trace });
  const r2 = applyDecision(db, { proposal: prop, trace: { ...trace } });
  assert.equal(r2.ok, true);
  assert.equal(r2.duplicate, true);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM proposals').get().c, 1);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM traces').get().c, 1);
});

test('N9 冲突：同 proposal id 换版本 → conflict 拒绝', () => {
  const { db } = tmpDb();
  applyDecision(db, { proposal: prop, trace });
  const r = applyDecision(db, { proposal: { ...prop, policyVersion: 'v2' }, trace: { ...trace, id: 't2' } });
  assert.equal(r.ok, false);
  assert.match(r.error, /conflict/);
});

test('N9 冲突：同 trace id 关联不同 proposal → conflict 拒绝', () => {
  const { db } = tmpDb();
  applyDecision(db, { proposal: prop, trace });
  const r = applyDecision(db, { proposal: { ...prop, id: 'p2' }, trace: { ...trace } });
  assert.equal(r.ok, false);
  assert.match(r.error, /conflict/);
});

test('N9 布控 fail-closed：proposed 入队被拒；approved 入队需有效授权人；重复执行被拒', () => {
  const { db } = tmpDb();
  assert.equal(enqueue(db, prop, { authorizedBy: 'u', dest: 'sim-queue' }).ok, false, 'proposed 不可入队');
  const approved = { ...prop, id: 'p2', status: 'approved' };
  assert.equal(enqueue(db, approved, { authorizedBy: '   ', dest: 'sim-queue' }).ok, false, '空白授权人被拒');
  assert.equal(enqueue(db, { ...approved, action: 'BAD' }, { authorizedBy: 'u', dest: 'sim-queue' }).ok, false, '非法 proposal 被拒');
  const r2 = enqueue(db, approved, { authorizedBy: 'u', dest: 'sim-queue' });
  assert.equal(r2.ok, true);
  const r3 = simulateRun(db, r2.queueId, { user: 'u' });
  assert.equal(r3.status, 'processed');
  const r4 = simulateRun(db, r2.queueId, { user: 'u' });
  assert.equal(r4.ok, false, '重复执行被拒');
});

test('N9 必更新幂等：同 dedupe_key 只落一条，第二次 duplicate=true', () => {
  const { db } = tmpDb();
  const a = proposeUpdate(db, { correlationId: 'c1', kind: 'invalidate', payload: { briefId: 'b1' }, version: 'v2', dedupeKey: 'c1-b1-v2' });
  const b = proposeUpdate(db, { correlationId: 'c1', kind: 'invalidate', payload: { briefId: 'b1' }, version: 'v2', dedupeKey: 'c1-b1-v2' });
  assert.equal(a.created, true);
  assert.equal(b.duplicate, true);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM updates').get().c, 1);
});


test('N9 载荷变体：任一字段不同 → conflict（不能当 duplicate）', () => {
  const { db } = tmpDb();
  applyDecision(db, { proposal: prop, trace });
  const variants = [
    ['action', { ...prop, action: 'ignore' }],
    ['status', { ...prop, status: 'approved' }],
    ['reason', { ...prop, reason: 'other' }],
    ['route', { ...prop, route: 'pool' }],
    ['eventIds', { ...prop, eventIds: ['e2'] }],
    ['policyVersion', { ...prop, policyVersion: 'v9' }],
    ['traceId', { ...prop, traceId: 'tx' }],
    ['approvalRequired', { ...prop, approvalRequired: true }],
    ['permissionsRequired', { ...prop, permissionsRequired: ['x'] }],
  ];
  for (const [name, v] of variants) {
    const r = applyDecision(db, { proposal: v, trace: name === 'traceId' ? { ...trace, id: 'tx' } : trace });
    assert.equal(r.ok, false, name + ' 变体应 conflict');
  }
});

test('N9 foreign trace：proposal 存在且全同，但传入的 trace 归属另一 proposal → conflict', () => {
  const { db } = tmpDb();
  applyDecision(db, { proposal: prop, trace });
  const other = { ...prop, id: 'pX', traceId: 'tX' };
  applyDecision(db, { proposal: other, trace: { ...trace, id: 'tX' } });
  const r = applyDecision(db, { proposal: prop, trace: { ...trace, id: 'tX' } });
  assert.equal(r.ok, false);
  assert.match(r.error, /conflict/);
});

test('N9 trace 载荷变体：同 trace id 但字段不同 → conflict（Codex P1-4）', () => {
  const { db } = tmpDb();
  applyDecision(db, { proposal: prop, trace });
  const variants = [
    ['correlationId', { ...trace, correlationId: 'cX' }],
    ['eventId', { ...trace, eventId: 'eX' }],
    ['policyVersion', { ...trace, policyVersion: 'v9' }],
    ['causedBy', { ...trace, causedBy: ['tx'] }],
    ['status', { ...trace, status: 'bad' }],
    ['sourceType', { ...trace, sourceType: 'llm' }],
    ['abstainReason', { ...trace, abstainReason: 'x' }],
    ['ref', { ...trace, ref: 'x' }],
  ];
  for (const [name, v] of variants) {
    const r = applyDecision(db, { proposal: prop, trace: v });
    assert.equal(r.ok, false, name + ' 变体应 conflict 而非 duplicate');
  }
});
test('N9 反馈与策略：recordFeedback / upsertPolicy 幂等落库', () => {
  const { db } = tmpDb();
  recordFeedback(db, { id: 'f1', decisionId: 'p1', kind: 'useful', policyVersion: 'v1', createdAt: '2026-11-26T00:00:00.000Z' });
  upsertPolicy(db, { version: 'v1', rules: [{ id: 'r1', effect: 'fast' }], source: 'rule', updatedAt: '2026-11-26T00:00:00.000Z' });
  assert.equal(db.prepare('SELECT COUNT(*) c FROM feedbacks').get().c, 1);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM policies').get().c, 1);
});