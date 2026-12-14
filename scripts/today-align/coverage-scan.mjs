#!/usr/bin/env node
// P0 全信息源关联 · coverage-scan（只读，2026-12-14 第七轮）
// 用法:
//   node scripts/today-align/coverage-scan.mjs --data D:\r3tmp\run7\a1-before-data --out docs\evidence\today-align-r7-20261214\p0\coverage-before.json
//   node scripts/today-align/coverage-scan.mjs --data <copy> --out <json> [--owner <ownerId>] [--md <md>]
// 只读：不写 --data 下任何文件、不创建目录；--apply 不接受（回填请用 p0-backfill.mjs）。
// 扫描逻辑与 GET /api/tomorrow/work/overview 共用 server/tomorrow/application/workOverview.js。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scanWorkCoverage, dataDirOf } from '../../server/tomorrow/application/workOverview.js';

function parseArgs(argv) {
  const out = { data: null, out: null, owner: null, md: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--data') out.data = argv[++i];
    else if (a === '--out') out.out = argv[++i];
    else if (a === '--owner') out.owner = argv[++i];
    else if (a === '--md') out.md = argv[++i];
    else if (a === '--apply') { console.error('coverage-scan 是只读扫描；回填请用 scripts/today-align/p0-backfill.mjs'); process.exit(2); }
    else if (a === '--help' || a === '-h') { console.log('usage: coverage-scan.mjs --data <dir> [--out <json>] [--md <md>] [--owner <id>]'); process.exit(0); }
    else { console.error('unknown arg: ' + a); process.exit(2); }
  }
  return out;
}

export function summarize(scan) {
  const pct = (c) => (c == null ? 'n/a' : (c * 100).toFixed(1) + '%');
  const lines = [];
  lines.push('# P0 coverage-scan 摘要（只读）');
  lines.push('');
  lines.push(`- generatedAt: ${scan.generatedAt}`);
  lines.push(`- dataDir: ${scan.dataDir}${scan.owner ? '（owner 过滤: ' + scan.owner + '）' : '（全量 accounts）'}`);
  lines.push(`- rulesVersion: ${scan.rulesVersion || 'r7'}（D1 conditional：必达节点=最终 curated 基线保留对象；归档/测试/owner=NULL 旧对象不计；保留旧 facts 允许 legacy 单列；fact.workRefs 仅工作引用事实必达；project.tasks 空壳归档；task 须真实来源）`);
  lines.push(`- gate: **${scan.gate.pass ? 'PASS' : 'FAIL'}**（${scan.gate.failing.join(', ') || '—'}）`);
  lines.push(`- requiredNodes: ${scan.coverage.requiredNodes}；ownerOrphan: ${scan.coverage.ownerOrphan}；sourceOrphan: ${scan.coverage.sourceOrphan}；orphan: ${scan.coverage.orphan}；legacy: ${scan.coverage.legacy}；explicit: ${scan.coverage.explicit}；derived: ${scan.coverage.derived}；crossOwner: ${scan.coverage.crossOwner}`);
  lines.push(`- requiredEdges: ${scan.coverage.requiredEdgeCovered}/${scan.coverage.requiredEdgeTotal} = ${pct(scan.coverage.requiredEdgeCoverage)}（${scan.gate.checks.find((c) => c.name === 'requiredEdges==100%').failingEdges.length} 条未满）`);
  if (scan.coverage.excluded) lines.push(`- excluded（归档/测试/非保留，不计必达）: ${Object.entries(scan.coverage.excluded).map(([k, v]) => k + '=' + v).join(', ')}`);
  lines.push('');
  lines.push('| 域 | total | ownerOk | orphan | ownerOrphan | sourceOrphan | legacy | explicit | derived | none | 必达 |');
  lines.push('|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|');
  for (const [name, d] of Object.entries(scan.domains)) {
    lines.push(`| ${name} | ${d.total} | ${d.ownerOk} | ${d.orphan} | ${d.ownerOrphan} | ${d.sourceOrphan} | ${d.legacy} | ${d.basis?.explicit ?? '-'} | ${d.basis?.derived ?? '-'} | ${d.basis?.none ?? '-'} | ${d.gateRequired !== false ? '是' : '否(单列)'} |`);
  }
  lines.push('');
  lines.push('## D1 conditional 明示');
  lines.push('');
  for (const [k, v] of Object.entries(scan.conditional || {})) lines.push(`- **${k}**: ${v}`);
  lines.push('');
  lines.push('## 必达边');
  lines.push('');
  lines.push('| 域 | 边 | covered/total | 覆盖率 | 必达 | 说明 |');
  lines.push('|---|---|---:|---:|---|---|');
  for (const e of scan.edges) {
    lines.push(`| ${e.domain} | ${e.edge} | ${e.covered}/${e.total} | ${e.coverage == null ? 'n/a' : pct(e.coverage)} | ${e.gateRequired ? '是' : '否'} | ${(e.note || '').replace(/\|/g, '/').slice(0, 110)} |`);
  }
  lines.push('');
  lines.push('## 缺口 Top / 样本');
  lines.push('');
  for (const g of scan.gaps.top) {
    lines.push(`- **${g.domain}** orphan=${g.orphan}（owner ${g.ownerOrphan} / source ${g.sourceOrphan}）gapCount=${g.gapCount}`);
    for (const s of (scan.gaps.samples[g.domain] || []).slice(0, 5)) lines.push(`  - \`${s.id}\` [${s.reason}] ${s.summary}`);
  }
  lines.push('');
  if (scan.unresolvedRefs.count) {
    lines.push(`## 未解析引用（${scan.unresolvedRefs.count}，样本）`);
    lines.push('');
    for (const u of scan.unresolvedRefs.samples.slice(0, 12)) lines.push(`- ${u.domain} \`${u.id}\` ${u.field} → \`${u.ref}\`（无法解析到 owner 内外对象；不计 crossOwner）`);
    lines.push('');
  }
  if (scan.warnings.length) {
    lines.push('## 读取告警');
    lines.push('');
    for (const w of scan.warnings) lines.push('- ' + w);
    lines.push('');
  }
  return lines.join('\n');
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.data) { console.error('缺少 --data <dir>'); process.exit(2); }
  const dir = dataDirOf(process.env, args.data);
  if (!fs.existsSync(dir)) { console.error('data dir 不存在: ' + dir); process.exit(2); }
  const scan = scanWorkCoverage({ dataDir: dir, owner: args.owner || null });
  const { nodes, ...report } = scan;
  report.nodeCounts = Object.fromEntries(Object.entries(nodes || {}).map(([k, v]) => [k, Array.isArray(v) ? v.length : 0]));
  const text = JSON.stringify(report, null, 2) + '\n';
  if (args.out) {
    const outPath = path.resolve(args.out);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, text, 'utf8');
    console.log('WROTE ' + outPath);
  }
  if (args.md) {
    const mdPath = path.resolve(args.md);
    fs.mkdirSync(path.dirname(mdPath), { recursive: true });
    fs.writeFileSync(mdPath, summarize(scan) + '\n', 'utf8');
    console.log('WROTE ' + mdPath);
  }
  console.log(summarize(scan));
  process.exit(scan.gate.pass ? 0 : 3);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
