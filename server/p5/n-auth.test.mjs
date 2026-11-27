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
const prop = { id: 'p1', eventIds: ['e1'], route: 'fast', action: 'card', reason: 'r', policyVersion: 'v1', status: 'proposed', approvalRequired: true, permissionsRequired: [], traceId: 't1' };
const C = (db, id, actor, proposal, approvers) => createApproval(db, { operationId: 'c-' + id, proposalId: id, actor, reason: 'demo', proposal: proposal || { ...prop, id }, approvers });
const D = (db, id, actor, decision, proposal) => recordApproval(db, { operationId: 'a-' + id + '-' + decision, proposalId: id, actor, decision, proposal: proposal || { ...prop, id } });

test('B 会话：签发/验签/篡改/过期/缺头/缺secret 全拒', () => {
  const t = issueSession('alice', { secret: SEC, now: 1000, ttlMs: 60e3 });
  assert.equal(verifySession(t, { secret: SEC, now: 2000 }).actor, 'alice');
  assert.equal(verifySession(t + 'x', { secret: SEC, now: 2000 }).ok, false);
  assert.equal(verifySession('', { secret: SEC }).ok, false);
  assert.equal(verifySession(t, { secret: 'other', now: 2000 }).ok, false);
  assert.equal(verifySession(t, { secret: SEC, now: 1000 + 60e3 + 1 }).ok, false, '过期');
  assert.equal(issueSession('alice'), null, '缺 secret 拒绝签发');
  assert.equal(verifySession(t).ok, false, '缺 secret 拒绝验签');
  assert.equal(verifySession(t).error, 'secret not configured');
});

test('B 迁移：pending→approved→revoked 单向；revoked 后不可 approve/执行', () => {
  const db = openStore(tmpDbPath());
  assert.equal(C(db, 'p1', 'alice', prop).ok, true);
  assert.equal(D(db, 'p1', 'alice', 'approved', prop).ok, true);
  assert.equal(canExecute(db, 'p1'), true);
  assert.equal(D(db, 'p1', 'alice', 'rejected', prop).ok, false, '已 approved 不可再 reject');
  assert.equal(revokeApproval(db, { operationId: 'r1', proposalId: 'p1', actor: 'alice', proposal: prop }).ok, true);
  assert.equal(canExecute(db, 'p1'), false, 'revoked 不可执行');
  assert.equal(revokeApproval(db, { operationId: 'r2', proposalId: 'p1', actor: 'alice', proposal: prop }).ok, false, '重复 revoke 拒');
});

test('B 迁移：rejected 终态，不可再 approve', () => {
  const db = openStore(tmpDbPath());
  C(db, 'p1', 'alice', prop);
  assert.equal(D(db, 'p1', 'alice', 'rejected', prop).ok, true);
  assert.equal(D(db, 'p1', 'alice', 'approved', prop).ok, false);
  assert.equal(canExecute(db, 'p1'), false);
});

test('B 幂等：同 operationId 同载荷→原结果；异载荷→conflict', () => {
  const db = openStore(tmpDbPath());
  C(db, 'p1', 'alice', prop);
  const r1 = D(db, 'p1', 'alice', 'approved', prop);
  const r2 = recordApproval(db, { operationId: 'a-p1-approved', proposalId: 'p1', actor: 'alice', decision: 'approved', proposal: prop });
  assert.equal(r1.ok, true);
  assert.equal(r2.duplicate, true, '同载荷重试返回原结果');
  const r3 = recordApproval(db, { operationId: 'a-p1-approved', proposalId: 'p1', actor: 'alice', decision: 'rejected', proposal: prop });
  assert.equal(r3.ok, false);
  assert.match(r3.error, /conflict/, '异载荷同 opId → conflict');
});

test('W1 资源权限：bob 无权批准 alice 的审批 → 拒绝（无委托）', () => {
  const db = openStore(tmpDbPath());
  C(db, 'p1', 'alice', prop);
  const r = D(db, 'p1', 'bob', 'approved', prop);
  assert.equal(r.ok, false);
  assert.match(r.error, /not authorized/);
  assert.equal(canExecute(db, 'p1'), false);
});

test('W1 委托：approvers=[bob] 时 bob 可批准', () => {
  const db = openStore(tmpDbPath());
  C(db, 'p1', 'alice', prop, ['bob']);
  assert.equal(D(db, 'p1', 'bob', 'approved', prop).ok, true);
  assert.equal(canExecute(db, 'p1'), true);
});

test('W1 载荷绑定：批准后改动作 → 旧批准失效（subject_hash 不符）', () => {
  const db = openStore(tmpDbPath());
  C(db, 'p1', 'alice', prop);
  const changed = { ...prop, action: 'ignore' };
  const r = D(db, 'p1', 'alice', 'approved', changed);
  assert.equal(r.ok, false);
  assert.match(r.error, /different payload/);
});

test('W1 撤销权限：非 owner/非委托人撤销 → 拒绝', () => {
  const db = openStore(tmpDbPath());
  C(db, 'p1', 'alice', prop);
  D(db, 'p1', 'alice', 'approved', prop);
  const r = revokeApproval(db, { operationId: 'r1', proposalId: 'p1', actor: 'bob', proposal: prop });
  assert.equal(r.ok, false);
  assert.match(r.error, /not authorized/);
});

test('B 竞争：双连接并发 approve，恰一个成功', () => {
  const p = tmpDbPath();
  const c1 = openStore(p); const c2 = openStore(p);
  C(c1, 'p1', 'alice', prop);
  const a = recordApproval(c1, { operationId: 'x1', proposalId: 'p1', actor: 'alice', decision: 'approved', proposal: prop });
  const b = recordApproval(c2, { operationId: 'x2', proposalId: 'p1', actor: 'alice', decision: 'approved', proposal: prop });
  const wins = [a, b].filter((r) => r.ok).length;
  const loses = [a, b].filter((r) => !r.ok).length;
  assert.equal(wins, 1, '恰一个成功');
  assert.equal(loses, 1, '另一个 conflict');
});

test('B 竞争：revoke 与 execute 条件写，revoke 后 execute 受影响行=0', () => {
  const p = tmpDbPath();
  const c1 = openStore(p); const c2 = openStore(p);
  C(c1, 'p1', 'alice', prop);
  D(c1, 'p1', 'alice', 'approved', prop);
  assert.equal(revokeApproval(c1, { operationId: 'r1', proposalId: 'p1', actor: 'alice', proposal: prop }).ok, true);
  const ex = consumeExecution(c2, { operationId: 'e1', proposalId: 'p1' });
  assert.equal(ex.ok, false, 'revoke 后 execute 失败');
});

test('B 执行竞争：正常 approve 后 execute 成功一次，二次拒', () => {
  const db = openStore(tmpDbPath());
  C(db, 'p1', 'alice', prop);
  D(db, 'p1', 'alice', 'approved', prop);
  assert.equal(consumeExecution(db, { operationId: 'e1', proposalId: 'p1' }).ok, true);
  assert.equal(consumeExecution(db, { operationId: 'e2', proposalId: 'p1' }).ok, false, '二次 execute 拒');
});

test('B 受控入队：approvalRequired 未 approve 拒；已 approve 且 owner 才可入队', () => {
  const db = openStore(tmpDbPath());
  assert.equal(enqueueGuarded(db, prop, { actor: 'alice' }).ok, false, '未 approve 拒');
  C(db, 'p1', 'alice', prop);
  D(db, 'p1', 'alice', 'approved', prop);
  assert.equal(enqueueGuarded(db, prop, { actor: 'bob' }).ok, false, '非 owner 不可入队');
  const q = enqueueGuarded(db, prop, { actor: 'alice' });
  assert.equal(q.ok, true);
  const r = simulateRun(db, q.queueId, { user: 'alice' });
  assert.equal(r.status, 'processed');
});