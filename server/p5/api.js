import fs from 'node:fs';
import path from 'node:path';
import { openStore } from './store.js';
import { enqueue, simulateRun } from './dispatch.js';
import { confirm, complete, cancel } from './followup.js';
import { runDryRun } from './run.js';
import { SCHEMA_VERSION } from './schema.mjs';

// P5 控制台纯逻辑（不引主库、不写盘、不外部调用）
export function statusPayload(env = process.env) {
  return {
    p5: {
      enabled: env.P5_ENABLED === '1',
      llm: env.P5_LLM === '1',
      mode: 'offline-synthetic',
      schemaVersion: SCHEMA_VERSION,
      realExecution: false,
      realObservation: false,
      llmImplemented: false, // LLM 未实现（D1=A 规则基线）；env.P5_LLM 仅预留开关
    },
  };
}

export function dryRunPayload() {
  const samples = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'samples', 'p5-synthetic', 'events.json'), 'utf8'));
  const results = runDryRun(samples.events);
  return {
    count: results.length,
    abstained: results.filter((r) => r.abstained).length,
    failed: results.filter((r) => !r.ok).length,
    results: results.map((r) => (r.proposal ? { eventId: r.eventId, domain: r.tag.domain, intent: r.tag.intent, urgency: r.tag.urgency, action: r.proposal.action, route: r.proposal.route, reason: r.proposal.reason, source: r.tag.source, approvalRequired: r.proposal.approvalRequired } : { eventId: r.eventId, abstained: true, reason: r.reason })),
    note: '纯函数演示：仅合成样本，无任何写入/外部动作',
  };
}

export function queueDemoPayload() {
  const db = openStore(':memory:');
  try {
  const samples = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'samples', 'p5-synthetic', 'events.json'), 'utf8'));
  const dry = runDryRun(samples.events);
  const first = dry.find((r) => r.proposal);
  const approved = { ...first.proposal, status: 'approved' };
  const q = enqueue(db, approved, { authorizedBy: 'demo-user', dest: 'sim-queue' });
  const enrich = simulateRun(db, q.queueId, { user: 'demo-user' });
  const cf = confirm(db, q.queueId, { user: 'demo-user' });
  const done = complete(db, q.queueId, { user: 'demo-user' });
  // 另一条走取消路径
  const second = dry.filter((r) => r.proposal)[1];
  const q2 = enqueue(db, { ...second.proposal, status: 'approved' }, { authorizedBy: 'demo-user', dest: 'sim-queue' });
  simulateRun(db, q2.queueId, { user: 'demo-user' });
  const cx = cancel(db, q2.queueId, { user: 'demo-user' });
  return {
    note: '内存库演示（:memory: 每请求重建）：无盘写入、无外部动作；自动 approved 仅演示，不代表真实人工确认/授权',
    followPath: { queueId: q.queueId, action: approved.action, status: done.status, ok: done.ok },
    cancelPath: { queueId: q2.queueId, action: second.proposal.action, status: cx.status, ok: cx.ok },
  };
  } finally {
    db.close();
  }
}