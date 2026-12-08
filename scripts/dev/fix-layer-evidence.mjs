// 改代码后 layer-review.json 的 evidenceLine 行号漂移 → 按 evidence 原文重新定位行号（cc 开发经验，交接 DSH）。
// 用法：node scripts/dev/fix-layer-evidence.mjs   只修行号；evidence 那行代码本身被改掉了的，会列为 MISSING，需手工改 evidence。
import fs from 'node:fs';
const p = 'server/tomorrow/archtest/layer-review.json';
const rows = JSON.parse(fs.readFileSync(p, 'utf8'));
const moved = []; const missing = [];
for (const r of rows) {
  let lines; try { lines = fs.readFileSync(r.file, 'utf8').split('\n'); } catch { continue; }
  const ev = String(r.evidence || '').trim();
  if (r.evidenceLine && (lines[r.evidenceLine - 1] || '').trim() === ev) continue;
  const at = lines.findIndex((l) => l.trim() === ev);
  if (at >= 0) { moved.push([r.file, r.evidenceLine, at + 1]); r.evidenceLine = at + 1; } else missing.push(r.file);
}
fs.writeFileSync(p, JSON.stringify(rows, null, 2) + '\n');
console.log('moved', JSON.stringify(moved)); if (missing.length) console.log('MISSING（手工改 evidence）', missing.join(', '));
