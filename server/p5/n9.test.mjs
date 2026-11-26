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
  const bad = { ...prop, action: 'BAD' };
  const r = applyDecision(db, { proposal: bad, trace });
  assert.equal(r.ok, false);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM proposals').get().c, 0);
});

test('N9 事务：applyDecision 原子写入 proposal+trace', () => {
  const { db } = tmpDb();
  const r = applyDecision(db, { proposal: prop, trace });
  assert.equal(r.ok, true);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM proposals').get().c, 1);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM traces').get().c, 1);
});

test('N9 回滚：trace 触发 RAISE 错误 → 事务整体回滚，proposal 不落库', () => {
  const { db } = tmpDb();
  const badTrace = { ...trace, id: 't-bad', status: '', correlationId: '' };
  const r = applyDecision(db, { proposal: prop, trace: badTrace });
  assert.equal(r.ok, false);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM proposals').get().c, 0, 'proposal 不应落库（回滚）');
  assert.equal(db.prepare('SELECT COUNT(*) c FROM traces').get().c, 0, 'trace 不应落库（回滚）');
});

test('N9 幂等：同 proposal id 二次 applyDecision 不产生重复行', () => {
  const { db } = tmpDb();
  applyDecision(db, { proposal: prop, trace });
  applyDecision(db, { proposal: prop, trace: { ...trace, id: 't1' } });
  assert.equal(db.prepare('SELECT COUNT(*) c FROM proposals').get().c, 1);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM traces').get().c, 1);
});

test('N9 布控 fail-closed：proposed 状态入队被拒；approved 才能入队并模拟执行', () => {
  const { db } = tmpDb();
  const r1 = enqueue(db, prop, { authorizedBy: 'u', dest: 'sim-queue' });
  assert.equal(r1.ok, false, 'proposed 不可入队');
  const approved = { ...prop, id: 'p2', status: 'approved' };
  const r2 = enqueue(db, approved, { authorizedBy: 'u', dest: 'sim-queue' });
  assert.equal(r2.ok, true);
  const r3 = simulateRun(db, r2.queueId, { user: 'u' });
  assert.equal(r3.status, 'processed');
  const r4 = simulateRun(db, r2.queueId, { user: 'u' });
  assert.equal(r4.ok, false, '重复执行被拒（非 queued 态）');
});

test('N9 必更新幂等：同 dedupe_key 只落一条，第二次 duplicate=true', () => {
  const { db } = tmpDb();
  const a = proposeUpdate(db, { correlationId: 'c1', kind: 'invalidate', payload: { briefId: 'b1' }, version: 'v2', dedupeKey: 'c1-b1-v2' });
  const b = proposeUpdate(db, { correlationId: 'c1', kind: 'invalidate', payload: { briefId: 'b1' }, version: 'v2', dedupeKey: 'c1-b1-v2' });
  assert.equal(a.created, true);
  assert.equal(b.duplicate, true);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM updates').get().c, 1);
});

test('N9 重放：applyDecision 两遍后行数与首遍一致（无重复副作用）', () => {
  const { db } = tmpDb();
  applyDecision(db, { proposal: prop, trace });
  const c1 = db.prepare('SELECT COUNT(*) c FROM proposals').get().c;
  applyDecision(db, { proposal: prop, trace: { ...trace, id: 't1' } });
  const c2 = db.prepare('SELECT COUNT(*) c FROM proposals').get().c;
  assert.equal(c1, c2);
});

test('N9 反馈与策略：recordFeedback / upsertPolicy 幂等落库', () => {
  const { db } = tmpDb();
  recordFeedback(db, { id: 'f1', decisionId: 'p1', kind: 'useful', policyVersion: 'v1', createdAt: '2026-11-26T00:00:00.000Z' });
  upsertPolicy(db, { version: 'v1', rules: [{ id: 'r1', effect: 'fast' }], source: 'rule', updatedAt: '2026-11-26T00:00:00.000Z' });
  assert.equal(db.prepare('SELECT COUNT(*) c FROM feedbacks').get().c, 1);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM policies').get().c, 1);
});