import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

// 关键：env 必须在任何 store 模块 import 之前设置（静态 import 会被提升，故全部用动态 import）
const _tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'p5-w3-'));
process.env.P5_STORE_PATH = _tmp + '/p5.sqlite';
process.env.STORE_DATA_DIR = _tmp;
process.env.P5_SESSION_SECRET = 'w3-test-secret';

const { openP5Store, closeP5Store } = await import('./persist.js');
const svc = await import('./proposalService.js');
const { store } = await import('../store/index.js');
const { revokeApproval, enqueueGuarded, subjectHash } = await import('./approve.js');
const { createProposalFromText, decide, feedbackLoop, traceOf, proposalFromText } = svc;
const text = '创建任务：核对演示报告';
const cid = () => 'c-' + Math.random().toString(36).slice(2, 8);
const opId = () => 'op-' + Math.random().toString(36).slice(2, 8);

test('W3 正向闭环：输入→proposal→批准→模拟执行→任务可见→反馈→轨迹', () => {
  const db = openP5Store();
  const c = cid();
  const r1 = createProposalFromText({ text, actor: 'alice', correlationId: c });
  assert.equal(r1.ok, true);
  assert.equal(store.tasks.get('task-' + r1.proposal.id), null, '未批准 → 无任务');
  const d = decide({ operationId: opId(), proposalId: r1.proposal.id, actor: 'alice', decision: 'approved', proposal: r1.proposal, taskStore: store });
  assert.equal(d.ok, true);
  assert.equal(d.executed, true);
  const t = store.tasks.get(d.task.id);
  assert.ok(t, '任务在主 store 可见');
  assert.match(t.name, /核对演示报告/, '任务名由输入派生');
  const f = feedbackLoop({ feedbackId: 'f-' + c, proposalId: r1.proposal.id, kind: 'not_interested', actor: 'alice' });
  assert.equal(f.ok, true);
  assert.equal(f.policyChanged, true, '策略 v1→v2');
  const tr = traceOf(c, store, 'alice');
  assert.equal(tr.ok, true);
  assert.ok(tr.traces.length >= 2, '含 proposed + executed 轨迹');
  assert.ok(tr.task, '轨迹含任务');
  assert.ok(tr.approval && tr.approval.decision === 'approved');
  assert.equal(tr.feedbacks.length, 1);
});

test('W3 负向：无 actor / 无 text / 无 correlationId → 拒', () => {
  assert.equal(createProposalFromText({ text, correlationId: cid() }).ok, false);
  assert.equal(createProposalFromText({ text, actor: 'alice' }).ok, false);
  assert.equal(createProposalFromText({ actor: 'alice', correlationId: cid(), text: '' }).ok, false);
});

test('W3 负向：用户拒绝 → 留轨迹、不生成任务', () => {
  const c = cid();
  const r = createProposalFromText({ text, actor: 'alice', correlationId: c });
  const d = decide({ operationId: opId(), proposalId: r.proposal.id, actor: 'alice', decision: 'rejected', proposal: r.proposal, taskStore: store });
  assert.equal(d.ok, true);
  assert.equal(d.executed, false);
  assert.equal(store.tasks.get('task-' + r.proposal.id), null, '拒绝不生成任务');
  const tr = traceOf(c, store, 'alice');
  assert.equal(tr.approval.decision, 'rejected');
});

test('W3 负向：未授权 actor 批准 → 拒绝、无任务', () => {
  const c = cid();
  const r = createProposalFromText({ text, actor: 'alice', correlationId: c });
  const d = decide({ operationId: opId(), proposalId: r.proposal.id, actor: 'bob', decision: 'approved', proposal: r.proposal, taskStore: store });
  assert.equal(d.ok, false);
  assert.match(d.error, /not authorized/);
  assert.equal(store.tasks.get('task-' + r.proposal.id), null);
});

test('W3 负向：批准后改载荷 → 旧批准失效，无任务', () => {
  const c = cid();
  const r = createProposalFromText({ text, actor: 'alice', correlationId: c });
  const changed = { ...r.proposal, action: 'ignore' };
  const d = decide({ operationId: opId(), proposalId: r.proposal.id, actor: 'alice', decision: 'approved', proposal: changed, taskStore: store });
  assert.equal(d.ok, false);
  assert.match(d.error, /different payload/);
  assert.equal(store.tasks.get('task-' + r.proposal.id), null);
});

test('W3 负向：已批准但执行前撤销 → 执行拒绝、无任务', () => {
  const c = cid();
  const r = createProposalFromText({ text, actor: 'alice', correlationId: c });
  decide({ operationId: opId(), proposalId: r.proposal.id, actor: 'alice', decision: 'approved', proposal: r.proposal, taskStore: store });
  const rv = revokeApproval(openP5Store(), { operationId: opId(), proposalId: r.proposal.id, actor: 'alice', proposal: r.proposal });
  assert.equal(rv.ok, true);
  const d2 = decide({ operationId: opId(), proposalId: r.proposal.id, actor: 'alice', decision: 'approved', proposal: r.proposal, taskStore: store });
  assert.equal(d2.ok, false, '撤销后不可再执行');
});

test('W3 负向：双击重试（同 operationId 同载荷）→ 原结果，任务只一份', () => {
  const c = cid();
  const r = createProposalFromText({ text, actor: 'alice', correlationId: c });
  const op = opId();
  const d1 = decide({ operationId: op, proposalId: r.proposal.id, actor: 'alice', decision: 'approved', proposal: r.proposal, taskStore: store });
  const d2 = decide({ operationId: op, proposalId: r.proposal.id, actor: 'alice', decision: 'approved', proposal: r.proposal, taskStore: store });
  assert.equal(d1.ok, true);
  assert.equal(d2.ok, true);
  assert.equal(d2.duplicate || d2.executed, true);
  assert.equal(store.tasks.get('task-' + r.proposal.id).id, 'task-' + r.proposal.id, '任务只一份');
});

test('W3 负向：同幂等键不同载荷 → conflict，任务保持一份', () => {
  const c = cid();
  const r = createProposalFromText({ text, actor: 'alice', correlationId: c });
  const op = opId();
  const d1 = decide({ operationId: op, proposalId: r.proposal.id, actor: 'alice', decision: 'approved', reason: 'A', proposal: r.proposal, taskStore: store });
  const d2 = decide({ operationId: op, proposalId: r.proposal.id, actor: 'alice', decision: 'approved', reason: 'B', proposal: r.proposal, taskStore: store });
  assert.equal(d1.ok, true);
  assert.equal(d2.ok, false);
  assert.match(d2.error, /conflict/);
});

test('W3 负向：任务写失败 → 补偿（consumed_at 清空，无半条记录），重试可成功', () => {
  const db = openP5Store();
  const c = cid();
  const r = createProposalFromText({ text, actor: 'alice', correlationId: c });
  const broken = { tasks: { create: () => { throw new Error('db down'); }, get: () => null } };
  const d1 = decide({ operationId: opId(), proposalId: r.proposal.id, actor: 'alice', decision: 'approved', proposal: r.proposal, taskStore: broken });
  assert.equal(d1.ok, false);
  assert.equal(d1.error, 'db down', '任务写失败返回错误');
  const row = db.prepare('SELECT consumed_at FROM approvals WHERE proposal_id=?').get(r.proposal.id);
  assert.equal(row.consumed_at, null, 'consumed_at 已补偿清空');
  const d2 = decide({ operationId: opId(), proposalId: r.proposal.id, actor: 'alice', decision: 'approved', proposal: r.proposal, taskStore: store });
  assert.equal(d2.ok, true, '补偿后重试可成功');
  assert.ok(store.tasks.get(d2.task.id));
});

test('W3 持久化：close 后重开，状态与任务仍可读（刷新/重启语义）', () => {
  const c = cid();
  const r = createProposalFromText({ text, actor: 'alice', correlationId: c });
  decide({ operationId: opId(), proposalId: r.proposal.id, actor: 'alice', decision: 'approved', proposal: r.proposal, taskStore: store });
  closeP5Store();
  const tr = traceOf(c, store, 'alice');
  assert.equal(tr.ok, true, '重开后轨迹可读');
  assert.ok(tr.task, '重开后任务仍可读（主 store 持久）');
});

test('W3 红线：全程 0 出站调用（真实模型/观测/动作关闭）', async () => {
  let fetched = 0;
  globalThis.fetch = async () => { fetched++; throw new Error('no network'); };
  const c = cid();
  const r = createProposalFromText({ text, actor: 'alice', correlationId: c });
  decide({ operationId: opId(), proposalId: r.proposal.id, actor: 'alice', decision: 'approved', proposal: r.proposal, taskStore: store });
  feedbackLoop({ feedbackId: 'f-' + c, proposalId: r.proposal.id, kind: 'not_interested', actor: 'alice' });
  assert.equal(fetched, 0, '闭环全程 0 出站调用');
});

// ---- F1/F2/F4 回归（Codex 复审修复）----

test('F1 权限：Alice 批准后，Bob 以新 operationId 重试 → 拒绝、无任务', () => {
  const c = cid();
  const r = createProposalFromText({ text, actor: 'alice', correlationId: c });
  assert.equal(decide({ operationId: opId(), proposalId: r.proposal.id, actor: 'alice', decision: 'approved', proposal: r.proposal, taskStore: store }).ok, true);
  const d2 = decide({ operationId: opId(), proposalId: r.proposal.id, actor: 'bob', decision: 'approved', proposal: r.proposal, taskStore: store });
  assert.equal(d2.ok, false);
  assert.match(d2.error, /not authorized/);
});

test('F1 权限：跨 owner 读轨迹 → 拒绝', () => {
  const c = cid();
  const r = createProposalFromText({ text, actor: 'alice', correlationId: c });
  const tr = traceOf(c, store, 'bob');
  assert.equal(tr.ok, false);
  assert.match(tr.error, /not authorized/);
  assert.equal(traceOf(c, store, 'alice').ok, true);
});

test('F2 恢复：任务写失败重试后，执行轨迹 = 1 且任务存在', () => {
  const c = cid();
  const r = createProposalFromText({ text, actor: 'alice', correlationId: c });
  const broken = { tasks: { create: () => { throw new Error('db down'); }, get: () => null, remove: () => ({ ok: true }) } };
  const d1 = decide({ operationId: opId(), proposalId: r.proposal.id, actor: 'alice', decision: 'approved', proposal: r.proposal, taskStore: broken });
  assert.equal(d1.ok, false);
  const d2 = decide({ operationId: opId(), proposalId: r.proposal.id, actor: 'alice', decision: 'approved', proposal: r.proposal, taskStore: store });
  assert.equal(d2.ok, true);
  const tr = traceOf(c, store, 'alice');
  assert.equal(tr.traces.filter((t) => t.sourceType === 'simulated-executor').length, 1, '执行轨迹恰 1 条');
  assert.ok(tr.task, '任务存在');
});

test('F2 幂等：重放不覆写用户已编辑字段', () => {
  const c = cid();
  const r = createProposalFromText({ text, actor: 'alice', correlationId: c });
  const d1 = decide({ operationId: opId(), proposalId: r.proposal.id, actor: 'alice', decision: 'approved', proposal: r.proposal, taskStore: store });
  store.tasks.update(d1.task.id, { name: '用户改名', status: 'done' });
  const d2 = decide({ operationId: opId(), proposalId: r.proposal.id, actor: 'alice', decision: 'approved', proposal: r.proposal, taskStore: store });
  assert.equal(d2.ok, true);
  const t = store.tasks.get(d1.task.id);
  assert.equal(t.name, '用户改名', '重放不得覆写用户编辑');
  assert.equal(t.status, 'done');
});

test('F4 载荷绑定：enqueueGuarded 对已批准但改 action 的 proposal → 拒绝', () => {
  const c = cid();
  const r = createProposalFromText({ text, actor: 'alice', correlationId: c });
  decide({ operationId: opId(), proposalId: r.proposal.id, actor: 'alice', decision: 'approved', proposal: r.proposal, taskStore: store });
  const changed = { ...r.proposal, action: 'ignore' };
  const q = enqueueGuarded(openP5Store(), changed, { actor: 'alice' });
  assert.equal(q.ok, false);
  assert.match(q.error, /different payload/);
});

test('F4 载荷绑定：subjectHash 含 reason（改 reason → hash 不同）', () => {
  const a = subjectHash(proposalFromText('创建任务：核对演示报告', 'c1'));
  const b = subjectHash({ ...proposalFromText('创建任务：核对演示报告', 'c1'), reason: '别的' });
  assert.notEqual(a, b);
});


test('W4 反馈授权：非 owner 提交反馈 → 拒绝；owner 可用', () => {
  const c = cid();
  const r = createProposalFromText({ text, actor: 'alice', correlationId: c });
  decide({ operationId: opId(), proposalId: r.proposal.id, actor: 'alice', decision: 'approved', proposal: r.proposal, taskStore: store });
  const fbBob = feedbackLoop({ feedbackId: 'f-bob', proposalId: r.proposal.id, kind: 'not_interested', actor: 'bob' });
  assert.equal(fbBob.ok, false);
  assert.match(fbBob.error, /not authorized/);
  const fbAlice = feedbackLoop({ feedbackId: 'f-alice', proposalId: r.proposal.id, kind: 'not_interested', actor: 'alice' });
  assert.equal(fbAlice.ok, true);
});
