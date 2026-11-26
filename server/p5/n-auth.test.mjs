import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openStore } from './store.js';
import { issueSession, verifySession } from './auth.js';
import { createApproval, recordApproval, revokeApproval, canExecute, consumeExecution, enqueueGuarded } from './approve.js';
import { simulateRun } from './dispatch.js';

function tmpDbPath() { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p5-auth-')); return path.join(dir, 'p5.db'); }
const SEC = 'test-secret';

test('B 会话：签发/验签/篡改/过期/缺头 全拒', () => {
  const t = issueSession('alice', { secret: SEC, now: 1000, ttlMs: 60e3 });
  assert.equal(verifySession(t, { secret: SEC, now: 2000 }).actor, 'alice');
  assert.equal(verifySession(t + 'x', { secret: SEC, now: 2000 }).ok, false);
  assert.equal(verifySession('', { secret: SEC }).ok, false);
  assert.equal(verifySession(t, { secret: 'other', now: 2000 }).ok, false);
  assert.equal(verifySession(t, { secret: SEC, now: 1000 + 60e3 + 1 }).ok, false, '过期');
});

test('B 迁移：pending→approved→revoked 单向；revoked 后不可 approve/执行', () => {
  const db = openStore(tmpDbPath());
  assert.equal(createApproval(db, { operationId: 'c1', proposalId: 'p1', actor: 'alice' }).ok, true);
  assert.equal(recordApproval(db, { operationId: 'a1', proposalId: 'p1', actor: 'alice', decision: 'approved' }).ok, true);
  assert.equal(canExecute(db, 'p1'), true);
  assert.equal(recordApproval(db, { operationId: 'a2', proposalId: 'p1', actor: 'alice', decision: 'rejected' }).ok, false, '已 approved 不可再 reject');
  assert.equal(revokeApproval(db, { operationId: 'r1', proposalId: 'p1', actor: 'alice' }).ok, true);
  assert.equal(canExecute(db, 'p1'), false, 'revoked 不可执行');
  assert.equal(revokeApproval(db, { operationId: 'r2', proposalId: 'p1', actor: 'alice' }).ok, false, '重复 revoke 拒');
});

test('B 迁移：rejected 终态，不可再 approve', () => {
  const db = openStore(tmpDbPath());
  createApproval(db, { operationId: 'c1', proposalId: 'p1', actor: 'alice' });
  assert.equal(recordApproval(db, { operationId: 'a1', proposalId: 'p1', actor: 'alice', decision: 'rejected' }).ok, true);
  assert.equal(recordApproval(db, { operationId: 'a2', proposalId: 'p1', actor: 'alice', decision: 'approved' }).ok, false);
  assert.equal(canExecute(db, 'p1'), false);
});

test('B 幂等：同 operationId 同载荷→原结果；异载荷→conflict', () => {
  const db = openStore(tmpDbPath());
  createApproval(db, { operationId: 'c1', proposalId: 'p1', actor: 'alice' });
  const r1 = recordApproval(db, { operationId: 'a1', proposalId: 'p1', actor: 'alice', decision: 'approved' });
  const r2 = recordApproval(db, { operationId: 'a1', proposalId: 'p1', actor: 'alice', decision: 'approved' });
  assert.equal(r1.ok, true);
  assert.equal(r2.duplicate, true, '同载荷重试返回原结果');
  const r3 = recordApproval(db, { operationId: 'a1', proposalId: 'p1', actor: 'alice', decision: 'rejected' });
  assert.equal(r3.ok, false);
  assert.match(r3.error, /conflict/, '异载荷同 opId → conflict');
});

test('B 竞争：双连接并发 approve，恰一个成功', () => {
  const p = tmpDbPath();
  const c1 = openStore(p); const c2 = openStore(p);
  createApproval(c1, { operationId: 'c1', proposalId: 'p1', actor: 'alice' });
  const a = recordApproval(c1, { operationId: 'x1', proposalId: 'p1', actor: 'alice', decision: 'approved' });
  const b = recordApproval(c2, { operationId: 'x2', proposalId: 'p1', actor: 'alice', decision: 'approved' });
  const wins = [a, b].filter((r) => r.ok).length;
  const loses = [a, b].filter((r) => !r.ok).length;
  assert.equal(wins, 1, '恰一个成功');
  assert.equal(loses, 1, '另一个 conflict');
});

test('B 竞争：revoke 与 execute 条件写，revoke 后 execute 受影响行=0', () => {
  const p = tmpDbPath();
  const c1 = openStore(p); const c2 = openStore(p);
  createApproval(c1, { operationId: 'c1', proposalId: 'p1', actor: 'alice' });
  recordApproval(c1, { operationId: 'a1', proposalId: 'p1', actor: 'alice', decision: 'approved' });
  assert.equal(revokeApproval(c1, { operationId: 'r1', proposalId: 'p1', actor: 'alice' }).ok, true);
  const ex = consumeExecution(c2, { operationId: 'e1', proposalId: 'p1' });
  assert.equal(ex.ok, false, 'revoke 后 execute 失败');
  assert.match(ex.error, /revoked|not approved/);
});

test('B 执行竞争：正常 approve 后 execute 成功一次，二次拒', () => {
  const db = openStore(tmpDbPath());
  createApproval(db, { operationId: 'c1', proposalId: 'p1', actor: 'alice' });
  recordApproval(db, { operationId: 'a1', proposalId: 'p1', actor: 'alice', decision: 'approved' });
  assert.equal(consumeExecution(db, { operationId: 'e1', proposalId: 'p1' }).ok, true);
  assert.equal(consumeExecution(db, { operationId: 'e2', proposalId: 'p1' }).ok, false, '二次 execute 拒');
});

test('B 受控入队：approvalRequired 未 approve → 拒；已 approve → 可入队', () => {
  const db = openStore(tmpDbPath());
  const prop = { id: 'p1', eventIds: ['e1'], route: 'fast', action: 'card', reason: 'r', policyVersion: 'v1', status: 'proposed', approvalRequired: true, permissionsRequired: [], traceId: 't1' };
  assert.equal(enqueueGuarded(db, prop, { actor: 'alice' }).ok, false, '未 approve 拒');
  createApproval(db, { operationId: 'c1', proposalId: 'p1', actor: 'alice' });
  recordApproval(db, { operationId: 'a1', proposalId: 'p1', actor: 'alice', decision: 'approved' });
  const q = enqueueGuarded(db, prop, { actor: 'alice' });
  assert.equal(q.ok, true);
  const r = simulateRun(db, q.queueId, { user: 'alice' });
  assert.equal(r.status, 'processed');
});