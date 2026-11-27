// TM0 边界测试：服务层身份必需（TM0-02）+ 跨库崩溃窗口恢复（TM0-05）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const ROOT = process.cwd();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm0-'));
process.env.P5_STORE_PATH = path.join(dir, 'p5.sqlite');
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.P5_SESSION_SECRET = 'tm0-test-secret';
fs.mkdirSync(path.join(dir, 'store'), { recursive: true });

const svc = await import('../p5/proposalService.js');
const { jsonStore } = await import('../store/json.js');
const { openP5Store } = await import('../p5/persist.js');
const { createApproval, recordApproval } = await import('../p5/approve.js');

const TEXT = '明天上午整理项目方案，下午联系供应商确认报价';

function mkProposal(cid, actor = 'alice') {
  const r = svc.createProposalFromText({ text: TEXT, actor, correlationId: cid });
  assert.equal(r.ok, true);
  return r.proposal;
}

test('TM0-02 feedbackLoop：undefined/空串/空白/非字符串 actor 均拒绝', () => {
  const p = mkProposal('tm0-fb');
  for (const actor of [undefined, null, '', '   ', 123]) {
    const r = svc.feedbackLoop({ feedbackId: 'f-x', proposalId: p.id, kind: 'not_interested', actor });
    assert.equal(r.ok, false, 'actor=' + JSON.stringify(actor));
    assert.match(r.error, /actor required/);
  }
});

test('TM0-02 traceOf：缺 actor 拒绝；跨 owner 拒绝；合法 owner 通过', () => {
  const cid = 'tm0-tr';
  const p = mkProposal(cid);
  assert.match(svc.traceOf(cid, jsonStore, undefined).error, /actor required/);
  assert.match(svc.traceOf(cid, jsonStore, 'bob').error, /not authorized/);
  const ok = svc.traceOf(cid, jsonStore, 'alice');
  assert.equal(ok.ok, true);
  assert.equal(ok.proposal.id, p.id);
});

test('TM0-05 崩溃窗口：任务已物化但 P5 未提交 → 重启后重试不重复、状态一致', () => {
  const cid = 'tm0-crash';
  const p = mkProposal(cid);
  const db = openP5Store();
  const rec = recordApproval(db, { operationId: 'op-crash-approve', proposalId: p.id, actor: 'alice', decision: 'approved', proposal: p });
  assert.equal(rec.ok, true);

  // 子进程：真实物化任务后立即退出（模拟跨库提交窗口崩溃），不进入 P5 事务
  const child = path.join(dir, 'crash-child.mjs');
  const urls = {
    persist: 'file:///' + path.join(ROOT, 'server/p5/persist.js').replaceAll('\\', '/'),
    svc: 'file:///' + path.join(ROOT, 'server/p5/proposalService.js').replaceAll('\\', '/'),
    approve: 'file:///' + path.join(ROOT, 'server/p5/approve.js').replaceAll('\\', '/'),
    store: 'file:///' + path.join(ROOT, 'server/store/json.js').replaceAll('\\', '/'),
  };
  fs.writeFileSync(child, [
    "const { jsonStore } = await import(" + JSON.stringify(urls.store) + ");",
    "const { openP5Store } = await import(" + JSON.stringify(urls.persist) + ");",
    "const svc = await import(" + JSON.stringify(urls.svc) + ");",
    "const { recordApproval } = await import(" + JSON.stringify(urls.approve) + ");",
    "const TEXT = " + JSON.stringify(TEXT) + ";",
    "const proposal = svc.proposalFromText(TEXT, " + JSON.stringify(cid) + ");",
    "const db = openP5Store();",
    "recordApproval(db, { operationId: 'op-crash-approve', proposalId: proposal.id, actor: 'alice', decision: 'approved', proposal });",
    "const crashing = { tasks: { ...jsonStore.tasks, create: (f) => { jsonStore.tasks.create(f); process.exit(77); } } };",
    "svc.simulateExecute({ proposal, actor: 'alice', taskStore: crashing });",
    "console.log('SHOULD_NOT_REACH');",
  ].join('\n'), 'utf8');

  const run = spawnSync(process.execPath, [child], { env: process.env, encoding: 'utf8' });
  assert.equal(run.status, 77, 'child should exit at crash point: ' + run.stdout + run.stderr);

  // 崩溃后状态：任务已物化；审批未消费；无执行轨迹
  const db2 = openP5Store();
  const row = db2.prepare('SELECT consumed_at FROM approvals WHERE proposal_id=?').get(p.id);
  assert.equal(row.consumed_at, null, '崩溃时审批未消费（P5 事务未提交）');
  const traces = db2.prepare("SELECT COUNT(*) c FROM traces WHERE decision_id=? AND source_type='simulated-executor'").get(p.id).c;
  assert.equal(traces, 0, '崩溃时无执行轨迹');
  const before = jsonStore.tasks.list({ limit: 50 });
  assert.equal(before.length, 1, '任务已物化 1 条（崩溃窗口内）');

  // 重启后重试：不重复、消费一次、轨迹 1 条
  const d = svc.decide({ operationId: 'op-crash-retry', proposalId: p.id, actor: 'alice', decision: 'approved', proposal: p, taskStore: jsonStore });
  assert.equal(d.ok, true, JSON.stringify(d));
  const after = jsonStore.tasks.list({ limit: 50 });
  assert.equal(after.length, 1, '重试不重复创建任务');
  const row2 = db2.prepare('SELECT consumed_at FROM approvals WHERE proposal_id=?').get(p.id);
  assert.ok(row2.consumed_at, '重试后审批被消费');
  const traces2 = db2.prepare("SELECT COUNT(*) c FROM traces WHERE decision_id=? AND source_type='simulated-executor'").get(p.id).c;
  assert.equal(traces2, 1, '重试后执行轨迹 1 条');
});
