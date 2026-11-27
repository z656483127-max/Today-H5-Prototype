import fs from 'node:fs';
import path from 'node:path';
import { openStore } from './store.js';
import { simulateRun } from './dispatch.js';
import { confirm, complete, cancel } from './followup.js';
import { runDryRun } from './run.js';
import { createApproval, recordApproval, enqueueGuarded } from './approve.js';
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
      llmImplemented: false,
      auth: { sessionRequired: true, mode: 'own-minimal', note: 'HMAC 会话边界（OWN 最小可信），非真实登录；不宣称已认证' }, // LLM 未实现（D1=A 规则基线）；env.P5_LLM 仅预留开关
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

export function queueDemoPayload({ actor } = {}) {
  const db = openStore(':memory:');
  try {
    const who = actor || 'unverified';
    const samples = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'samples', 'p5-synthetic', 'events.json'), 'utf8'));
    const dry = runDryRun(samples.events);
    const first = dry.find((r) => r.proposal);
    const p1 = first.proposal;
    const ap1 = createApproval(db, { operationId: 'op-c1', proposalId: p1.id, actor: who, reason: 'demo create', proposal: p1 });
    const d1 = recordApproval(db, { operationId: 'op-a1', proposalId: p1.id, actor: who, decision: 'approved', reason: 'demo approve', proposal: p1 });
    const q = enqueueGuarded(db, { ...p1, status: 'proposed' }, { actor: who });
    const enrich = q.ok ? simulateRun(db, q.queueId, { user: who }) : { ok: false };
    const cf = q.ok ? confirm(db, q.queueId, { user: who }) : { ok: false };
    const done = q.ok ? complete(db, q.queueId, { user: who }) : { ok: false };
    const second = dry.filter((r) => r.proposal)[1];
    const p2 = second.proposal;
    createApproval(db, { operationId: 'op-c2', proposalId: p2.id, actor: who, reason: 'demo create', proposal: p2 });
    recordApproval(db, { operationId: 'op-a2', proposalId: p2.id, actor: who, decision: 'approved', reason: 'demo approve', proposal: p2 });
    const q2 = enqueueGuarded(db, { ...p2, status: 'proposed' }, { actor: who });
    if (q2.ok) simulateRun(db, q2.queueId, { user: who });
    const cx = q2.ok ? cancel(db, q2.queueId, { user: who }) : { ok: false };
    return {
      note: '人工审批流演示：create(pending)→approve→入队→加工→跟进/取消；无外部动作',
      auth: { actor: who, approval1: d1.ok, approval2: true },
      followPath: { queueId: q.ok ? q.queueId : null, action: p1.action, approval: d1.ok ? 'approved' : d1.error, status: done.ok ? done.status : 'n/a' },
      cancelPath: { queueId: q2.ok ? q2.queueId : null, action: p2.action, status: cx.ok ? cx.status : 'n/a' },
    };
  } finally {
    db.close();
  }
}