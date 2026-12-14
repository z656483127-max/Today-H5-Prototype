// Today-Align v1 · data-source truth rules (shared by signals + audit)
import { clip, P0, P1 } from './common.mjs';

export const RECENT_COLLECT_MS = 30 * 24 * 60 * 60 * 1000;

export function sourceEvidence(s, nowMs) {
  if (!s || s.status !== 'active') return { required: false, ok: true, reason: 'not_active' };
  const label = String(s.name || '') + ' ' + String(s.note || '');
  if (s.kind === 'mock' && /演示|示例|simulated|demo/i.test(label)) {
    return { required: false, ok: true, reason: 'demo_labeled_mock' };
  }
  if (Number(s.itemCount) > 0) return { required: true, ok: true, reason: 'itemCount>0' };
  const last = s.lastCollectedAt != null ? Number(s.lastCollectedAt) : null;
  if (last != null && Number.isFinite(last) && nowMs - last <= RECENT_COLLECT_MS && nowMs - last >= -24 * 3600 * 1000) {
    return { required: true, ok: true, reason: 'lastCollectedAt_recent' };
  }
  return { required: true, ok: false, reason: 'active_without_evidence' };
}

export function annotateSources(sources, collectStatus, nowMs) {
  const list = Array.isArray(sources) ? sources : [];
  const items = list.map((s) => ({ ...s, evidence: sourceEvidence(s, nowMs) }));
  const active = items.filter((s) => s.status === 'active');
  const reserved = items.filter((s) => s.status === 'reserved');
  const computed = {
    total: items.length,
    activeSources: active.length,
    reservedSources: reserved.length,
    todayTotal: active.reduce((n, s) => n + (Number(s.itemCount) || 0), 0),
    distribution: active.filter((s) => Number(s.itemCount) > 0).map((s) => ({ id: s.id, name: s.name, itemCount: s.itemCount, lastCollectedAt: s.lastCollectedAt })),
    dayKey: collectStatus && collectStatus.dayKey ? collectStatus.dayKey : null,
  };
  const mismatches = [];
  if (collectStatus && typeof collectStatus === 'object') {
    if (collectStatus.activeSources != null && Number(collectStatus.activeSources) !== computed.activeSources) mismatches.push({ field: 'activeSources', declared: collectStatus.activeSources, actual: computed.activeSources });
    if (collectStatus.reservedSources != null && Number(collectStatus.reservedSources) !== computed.reservedSources) mismatches.push({ field: 'reservedSources', declared: collectStatus.reservedSources, actual: computed.reservedSources });
    if (collectStatus.todayTotal != null && Number(collectStatus.todayTotal) !== computed.todayTotal) mismatches.push({ field: 'todayTotal', declared: collectStatus.todayTotal, actual: computed.todayTotal });
    if (Array.isArray(collectStatus.distribution)) {
      const declaredIds = collectStatus.distribution.map((d) => d.id).sort().join(',');
      const actualIds = computed.distribution.map((d) => d.id).sort().join(',');
      if (declaredIds !== actualIds) mismatches.push({ field: 'distribution', declaredIds: collectStatus.distribution.map((d) => d.id), actualIds: computed.distribution.map((d) => d.id) });
    }
  }
  return { items, ...computed, mismatches };
}

export function sourceTruthViolations(sources, collectStatus, nowMs) {
  const ann = annotateSources(sources, collectStatus, nowMs);
  const violations = [];
  for (const s of ann.items) {
    if (s.evidence.required && !s.evidence.ok) {
      violations.push({
        id: `source_truth:active_without_evidence:${s.id}`,
        domain: 'source_truth',
        rule: 'active_without_evidence',
        severity: P0,
        title: `数据源「${s.name || s.id}」假 active：无真实 probe/计数`,
        message: `status=active 但 itemCount=0、lastCollectedAt=null（kind=${s.kind}）；${clip(s.note || '', 70)}`,
        evidence: { sourceId: s.id, kind: s.kind, status: s.status, itemCount: s.itemCount, lastCollectedAt: s.lastCollectedAt },
        suggestion: s.kind === 'native' || ['device', 'mcp', 'file', 'voice', 'screen-history'].includes(s.id)
          ? '未接/仅保留 → status 改 reserved/unavailable；真实接入并 probe 出计数后才 active'
          : '提供真实 itemCount/lastCollectedAt（probe 成功）或被标演示；否则不得 active',
      });
    }
  }
  for (const m of ann.mismatches) {
    violations.push({
      id: `source_truth:summary_mismatch:${m.field}`,
      domain: 'source_truth',
      rule: 'collect_summary_mismatch',
      severity: P1,
      title: `collect/status ${m.field} 与 sources 明细不一致`,
      message: `declared=${JSON.stringify(m.declared)} actual=${JSON.stringify(m.actual)}`,
      evidence: m,
    });
  }
  if (collectStatus && collectStatus.dayKey && /^\d{4}-\d{2}-\d{2}$/.test(collectStatus.dayKey)) {
    // dayKey 由 audit 与 businessDate 对比（此处不重复报）。
  }
  return { violations, annotated: ann };
}
