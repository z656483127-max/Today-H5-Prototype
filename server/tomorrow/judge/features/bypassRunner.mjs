// 旁路运行器：真实快照 → 5 语义特征报告（隔离评估，不碰生产裁决/存储/通知）
// 契约：BYPASS-EVAL.md（旁路产物写专用评估位置；不发通知、不占用户业务配额）
// 用法（隔离）：node server/tomorrow/judge/features/bypassRunner.js --tasks <json路径> --out <报告路径>
import { evaluateFeatures } from './semantics.mjs';
import { readFileSync, writeFileSync } from 'node:fs';

export function runBypass(tasks = [], { nowMs = Date.now() } = {}) {
  const rows = tasks.map(t => {
    const text = [t.name, t.description, t.title].filter(Boolean).join(' ');
    const result = evaluateFeatures({
      text,
      dueAt: t.dueAt ?? t.due ?? null,
      disposition: t.disposition ?? null,
      evidence: t.evidence ?? [],
      nowMs,
    });
    return {
      id: t.id ?? null,
      title: String(t.name || t.title || '').slice(0, 60),
      dueAt: t.dueAt ?? t.due ?? null,
      disposition: t.disposition ?? null,
      features: result.features,
      bindings: result.bindings,
    };
  });
  return {
    generatedAt: new Date(nowMs).toISOString(),
    fixedNowMs: nowMs,
    total: rows.length,
    distribution: summarize(rows),
    rows,
  };
}

function summarize(rows) {
  const count = (fn) => rows.filter(r => fn(r)).length;
  return {
    importance: { important: count(r => r.features.importance.value === 'important'), not_important: count(r => r.features.importance.value === 'not_important'), unknown: count(r => r.features.importance.value === 'unknown') },
    urgency: { overdue: count(r => r.features.urgency.value === 'overdue'), due_soon: count(r => r.features.urgency.value === 'due_soon'), scheduled: count(r => r.features.urgency.value === 'scheduled'), no_deadline: count(r => r.features.urgency.value === 'no_deadline'), unknown: count(r => r.features.urgency.value === 'unknown') },
    actionability: { actionable: count(r => r.features.actionability.value === 'actionable'), needs_info: count(r => r.features.actionability.value === 'needs_info'), unavailable: count(r => r.features.actionability.value === 'unavailable'), unknown: count(r => r.features.actionability.value === 'unknown') },
  };
}

// CLI 入口（隔离运行：只读输入 JSON，写指定输出路径）
if (process.argv[1] && process.argv[1].replace(/\\/g, '/').endsWith('bypassRunner.js')) {
  const args = process.argv.slice(2);
  const get = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
  const tasksPath = get('--tasks');
  const outPath = get('--out');
  if (!tasksPath || !outPath) {
    console.error('用法: node bypassRunner.js --tasks <json> --out <报告.json>');
    process.exit(1);
  }
  const tasks = JSON.parse(readFileSync(tasksPath, 'utf-8'));
  const report = runBypass(Array.isArray(tasks) ? tasks : (tasks.items || []), { nowMs: Date.now() });
  writeFileSync(outPath, JSON.stringify(report, null, 2), 'utf-8');
  console.log(`旁路报告已写: ${outPath}（${report.total} 条，重要性分布 ${JSON.stringify(report.distribution.importance)}）`);
}
