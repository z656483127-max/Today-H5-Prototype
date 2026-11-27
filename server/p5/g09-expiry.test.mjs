// G09：审批过期（TTL）。expiresAtMs 为绝对 epoch 毫秒；null = 不过期。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'g09-'));
process.env.P5_STORE_PATH = path.join(dir, 'p5.sqlite');
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.P5_SESSION_SECRET = 'g09-secret';
fs.mkdirSync(path.join(dir, 'store'), { recursive: true });

const { openP5Store } = await import('./persist.js');
const { createApproval, recordApproval, canExecute, consumeExecution, consumeExecutionInTx } = await import('./approve.js');
const svc = await import('./proposalService.js');
const { jsonStore } = await import('../store/json.js');

const base = { id: 'prop-g09', eventIds: ['ev1'], route: 'fast', action: 'card', reason: 'r', policyVersion: 'v1', status: 'proposed', approvalRequired: true, permissionsRequired: [], traceId: 't1' };

test('G09 过期审批：recordApproval 拒绝、canExecute=false、consume 失败', () => {
  const db = openP5Store();
  const c = createApproval(db, { operationId: 'op-c1', proposalId: base.id, actor: 'alice', proposal: base, expiresAtMs: Date.now() - 1000 });
  assert.equal(c.ok, true);
  const r = recordApproval(db, { operationId: 'op-r1', proposalId: base.id, actor: 'alice', decision: 'approved', proposal: base });
  assert.equal(r.ok, false);
  assert.match(r.error, /expired/);
  assert.equal(canExecute(db, base.id), false);
  assert.equal(consumeExecution(db, { operationId: 'op-x1', proposalId: base.id }).ok, false);
  assert.equal(consumeExecutionInTx(db, { proposalId: base.id }).changes, 0);
});

test('G09 未过期审批：正常批准与执行', () => {
  const db = openP5Store();
  const id = 'prop-g09-b';
  const p = { ...base, id };
  createApproval(db, { operationId: 'op-c2', proposalId: id, actor: 'alice', proposal: p, expiresAtMs: Date.now() + 60_000 });
  const r = recordApproval(db, { operationId: 'op-r2', proposalId: id, actor: 'alice', decision: 'approved', proposal: p });
  assert.equal(r.ok, true);
  assert.equal(canExecute(db, id), true);
  assert.equal(consumeExecution(db, { operationId: 'op-x2', proposalId: id }).ok, true);
});

test('G09 默认不设过期：行为不变', () => {
  const db = openP5Store();
  const id = 'prop-g09-c';
  const p = { ...base, id };
  createApproval(db, { operationId: 'op-c3', proposalId: id, actor: 'alice', proposal: p });
  const r = recordApproval(db, { operationId: 'op-r3', proposalId: id, actor: 'alice', decision: 'approved', proposal: p });
  assert.equal(r.ok, true);
  assert.equal(canExecute(db, id), true);
});

test('G09 已批准后过期：decide 重试返回 expired，且不产生任务', () => {
  const db = openP5Store();
  const cid = 'g09-' + Math.random().toString(36).slice(2, 8);
  const r = svc.createProposalFromText({ text: '明天上午整理项目方案', actor: 'alice', correlationId: cid });
  assert.equal(r.ok, true);
  // 先把批准改成已过期
  const before = db.prepare('SELECT expires_at FROM approvals WHERE proposal_id=?').get(r.proposal.id);
  assert.equal(before.expires_at, null);
  const rec = recordApproval(db, { operationId: 'op-r4', proposalId: r.proposal.id, actor: 'alice', decision: 'approved', proposal: r.proposal });
  assert.equal(rec.ok, true);
  db.prepare('UPDATE approvals SET expires_at=? WHERE proposal_id=?').run(Date.now() - 1, r.proposal.id);
  const d = svc.decide({ operationId: 'op-d4', proposalId: r.proposal.id, actor: 'alice', decision: 'approved', proposal: r.proposal, taskStore: jsonStore });
  assert.equal(d.ok, false);
  assert.match(d.error, /expired/);
  assert.equal(jsonStore.tasks.get('task-' + r.proposal.id), null, '过期不产生任务');
});

test('G09 未过期 decide：正常执行一次', () => {
  const db = openP5Store();
  const cid = 'g09-' + Math.random().toString(36).slice(2, 8);
  const r = svc.createProposalFromText({ text: '明天上午整理项目方案', actor: 'alice', correlationId: cid });
  const d = svc.decide({ operationId: 'op-d5', proposalId: r.proposal.id, actor: 'alice', decision: 'approved', proposal: r.proposal, taskStore: jsonStore });
  assert.equal(d.ok, true);
  assert.ok(jsonStore.tasks.get('task-' + r.proposal.id));
});

test('F5 非法 expiry：字符串/Infinity/NaN 拒绝且不落库；0 视为已过期一致', () => {
  const db = openP5Store();
  for (const bad of ['bad', Infinity, NaN, -1, 1.5]) {
    const id = 'prop-g09-x-' + String(bad).replace(/\W/g, '');
    const p = { ...base, id };
    const c = createApproval(db, { operationId: 'op-cx-' + id, proposalId: id, actor: 'alice', proposal: p, expiresAtMs: bad });
    assert.equal(c.ok, false, 'expiry=' + String(bad));
    assert.match(c.error, /invalid expiry/);
    assert.equal(db.prepare('SELECT COUNT(*) c FROM approvals WHERE proposal_id=?').get(id).c, 0, '非法值不落库');
  }
  const id0 = 'prop-g09-zero';
  const p0 = { ...base, id: id0 };
  const c0 = createApproval(db, { operationId: 'op-c0', proposalId: id0, actor: 'alice', proposal: p0, expiresAtMs: 0 });
  assert.equal(c0.ok, true, '0 是合法输入（立即过期）');
  const r0 = recordApproval(db, { operationId: 'op-r0', proposalId: id0, actor: 'alice', decision: 'approved', proposal: p0 });
  assert.equal(r0.ok, false);
  assert.match(r0.error, /expired/);
  assert.equal(canExecute(db, id0), false);
});
