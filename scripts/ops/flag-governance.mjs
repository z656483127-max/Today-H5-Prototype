#!/usr/bin/env node
// G4 治理层 · 开关生命周期巡检（运维/CI 人看的入口；门禁测试是 server/tomorrow/flag-governance.test.mjs）。
//
// 用法：
//   node scripts/ops/flag-governance.mjs                 # 人看的报告；有错误/告警 → 退出码 1
//   node scripts/ops/flag-governance.mjs --json          # 机器读（CI/看板）
//   node scripts/ops/flag-governance.mjs --today=2027-01-10   # 演练「那天会红什么」
//   node scripts/ops/flag-governance.mjs --registry=D:/tmp/registry.json  # 审计另一份登记（测试/预演）
//   node scripts/ops/flag-governance.mjs --warn           # 只告警不失败（本地自查用）
//
// 口径（docs/plan/开关治理-20261211.md）：
//   · stage=ga 超过 governance.gaRemovalDeadlineDays（默认 30）天没删开关代码 → ga_removal_due；
//   · reviewBy 已过 → review_overdue；
//   · 缺 stage/owner/since/reviewBy、stage/owner 非法、since 未来、reviewBy 不晚于 since → 结构错误。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { auditRegistry, stageSummary, STAGES, utcToday } from '../../server/tomorrow/contracts/flagGovernance.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

function usage() {
  console.log('usage: node scripts/ops/flag-governance.mjs [--json] [--warn] [--today=YYYY-MM-DD] [--registry=<path>]');
}

function parseArgs(argv) {
  const opts = { json: false, warn: false, today: utcToday(), registry: path.join(ROOT, 'docs', 'env-registry.json') };
  for (const arg of argv) {
    if (arg === '--json') opts.json = true;
    else if (arg === '--warn') opts.warn = true;
    else if (arg === '--help' || arg === '-h') { usage(); process.exit(0); }
    else if (arg.startsWith('--today=')) opts.today = arg.slice('--today='.length);
    else if (arg.startsWith('--registry=')) opts.registry = path.resolve(arg.slice('--registry='.length));
    else { console.error('unknown argument: ' + arg); usage(); process.exit(2); }
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(opts.today)) { console.error('--today 必须是 YYYY-MM-DD'); process.exit(2); }
  return opts;
}

const opts = parseArgs(process.argv.slice(2));
let registry;
try {
  registry = JSON.parse(fs.readFileSync(opts.registry, 'utf8'));
} catch (error) {
  console.error('读取 registry 失败：' + error.message);
  process.exit(2);
}

const report = auditRegistry(registry, { today: opts.today });
const byStage = stageSummary(registry);
const result = {
  ok: report.ok,
  today: report.today,
  registry: opts.registry,
  featureFlags: report.counts.total,
  byStage,
  gaRemovalDeadlineDays: report.gaRemovalDeadlineDays,
  errors: report.errors,
  alarms: report.alarms,
};

if (opts.json) {
  console.log(JSON.stringify(result, null, 2));
} else {
  console.log('[flag-governance] ' + report.counts.total + ' 个功能开关 · ' + report.today
    + ' · ga 删除期限 ' + report.gaRemovalDeadlineDays + ' 天');
  console.log('  stage: ' + STAGES.map((stage) => stage + '=' + byStage[stage]).join(' · '));
  if (!report.errors.length) console.log('  结构：OK（stage/owner/since/reviewBy 全齐）');
  for (const item of report.errors) console.log('  ✖ ' + item.code + ' · ' + item.message);
  if (!report.alarms.length) console.log('  到期：无（reviewBy 都在未来）；ga 无超期未删');
  for (const item of report.alarms) console.log('  ⚠ ' + item.code + ' · ' + item.message);
  if (!report.ok) console.log('结论：不通过（先处理上面的 ✖/⚠，再跑 p5 全量）');
  else console.log('结论：通过');
}

if (!report.ok && !opts.warn) process.exitCode = 1;
