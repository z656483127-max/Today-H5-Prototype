// capabilities/registry.js —— 能力部件注册表（2026-12-01）
// 契约见《能力部件嫁接设计》：每个部件 meta/probe/run/describe；注册表聚合 + enabled 过滤。
// 红线：部件失败显式（不抛不编）；付费部件默认关。
import { searchCapability } from './search/index.js';
import { embedCapability } from './embed/index.js';
import { searchPaidCapability } from './search-paid/index.js';
import { knowledgeSourceCapability } from './knowledge-source/index.js';
import { schedulerCapability } from './scheduler/index.js';
import { connectorCapability } from './connector/index.js';
import { healthSourceCapability } from './health-source/index.js';
import { executorCapability } from './executor/index.js';
import { nightlyRunnerCapability } from './nightly-runner/index.js';

const CAPABILITIES = [searchCapability, embedCapability, searchPaidCapability, knowledgeSourceCapability, schedulerCapability, connectorCapability, healthSourceCapability, executorCapability, nightlyRunnerCapability];

export function listCapabilities() {
  return CAPABILITIES.map((c) => ({
    id: c.meta.id,
    kind: c.meta.kind,
    label: c.meta.label,
    cost: c.meta.cost,
    enabled: !!c.meta.enabled,
  }));
}

export function getCapability(id) {
  return CAPABILITIES.find((c) => c.meta.id === id) || null;
}

// 健康自查：所有部件逐个 probe，返回汇总（失败显式）
export async function probeAll() {
  const out = [];
  for (const c of CAPABILITIES) {
    try {
      const r = await c.probe();
      out.push({ id: c.meta.id, ok: !!(r && r.ok), detail: (r && r.detail) || '' });
    } catch (e) {
      out.push({ id: c.meta.id, ok: false, detail: 'probe 异常：' + String((e && e.message) || e) });
    }
  }
  return { ok: out.every((x) => x.ok), items: out };
}
