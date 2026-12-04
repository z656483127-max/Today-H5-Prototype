// 留出集评估：特征层输出 vs 冻结期望标签（逐例结果+错误数量，不写统计显著）
// 血缘纪律：holdout.json 冻结后只评不改；本脚本只读
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { evaluateFeatures } from './semantics.js';

const here = dirname(fileURLToPath(import.meta.url));
const holdout = JSON.parse(readFileSync(join(here, 'holdout.json'), 'utf-8'));
const fixedNow = Date.parse(holdout.fixedNowMs);

function runCase(c) {
  const inp = c.input || {};
  const feats = evaluateFeatures({
    text: inp.text,
    dueAt: inp.dueAt,
    owner: inp.owner,
    identityKey: inp.identityKey,
    contentHash: inp.contentHash,
    history: inp.history,
    evidence: inp.evidence,
    gaps: inp.gaps,
    toolsAvailable: inp.toolsAvailable,
    nowMs: fixedNow,
  });
  return feats.features;
}

test('留出集：30 例逐例对比（不写统计显著，只给逐例结果与错误数）', () => {
  const errors = [];
  for (const c of holdout.cases) {
    const feats = runCase(c);
    for (const [field, expected] of Object.entries(c.expected)) {
      const map = { importance: feats.importance.value, urgency: feats.urgency.value, novelty: feats.novelty.value, actionability: feats.actionability.value, evidenceStatus: feats.evidenceStatus.value };
      if (map[field] !== expected) {
        errors.push({ id: c.id, field, expected, actual: map[field], input: JSON.stringify(c.input).slice(0, 80) });
      }
    }
  }
  if (errors.length) {
    console.error('留出集错误明细：');
    for (const e of errors) console.error(`  ${e.id} ${e.field}: 期望=${e.expected} 实际=${e.actual} | ${e.input}`);
  }
  assert.equal(errors.length, 0, `留出集错误 ${errors.length} 处（详见明细）`);
});

test('留出集冻结纪律：meta.frozen 必须 true（期望标签冻结后不改）', () => {
  assert.equal(holdout.meta.frozen, true);
  assert.ok(holdout.meta.version >= 1);
});
