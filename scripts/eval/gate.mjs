#!/usr/bin/env node
// 评测接门禁（D3，2026-12-10）：成功率比上次下降 >3% → 报警。
// 口径：**先只报警，不拦**（进程恒 exit 0，除非 --strict）。理由写在 README-gate.md：
//   评测集是抽样语料 + 锁定的一轮事实，"掉 3 个点"既可能是真退化，也可能是新加样本的分布变化；
//   先让数字可见，等真机反馈把样本养稳了再谈拦截。
//
// 用法：
//   node scripts/eval/gate.mjs                        # 与冻结基线 scripts/eval/baseline.json 比
//   node scripts/eval/gate.mjs --against last.json    # 与任意一份历史报告比（"上次"）
//   node scripts/eval/gate.mjs --strict               # 报警时 exit 1（默认不拦，给以后切拦截用）
//   node scripts/eval/gate.mjs --json                 # 机器可读输出
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { runEval, HERE, BASELINE_FILE } from './run.mjs';

export const GATE_SCHEMA = 'tomorrow-eval-gate.v1';
// 告警阈值：成功率（绝对百分点）与编造率上升（绝对百分点）
export const SUCCESS_DROP_LIMIT = 0.03;
export const FABRICATION_RISE_LIMIT = 0.03;

const pp = (n) => (n === null || n === undefined ? 'n/a' : (n * 100).toFixed(1) + ' 个点');
const pct = (n) => (n === null || n === undefined ? 'n/a' : (n * 100).toFixed(1) + '%');

/** 纯函数：两份报告 → 门禁结论（便于单测，不读盘）。 */
export function compareReports(baseline, current) {
  const alarms = [];
  const b = baseline && baseline.metrics;
  const c = current && current.metrics;
  if (!b || !c) return { schema: GATE_SCHEMA, ok: false, alarms: [{ code: 'metrics_missing', message: '报告缺 metrics，无法比较' }], deltas: null };
  // 先按 1e-6 取整再比阈值：1 - 0.97 在双精度里是 0.030000000000000027，不取整会误报"超过 3 个点"
  const clean = (n) => Math.round(Number(n || 0) * 1e6) / 1e6;
  const successDrop = clean((b.successRate ?? 0) - (c.successRate ?? 0));
  const fabRise = clean((c.fabricationRate ?? 0) - (b.fabricationRate ?? 0));
  const correctDrop = clean((b.correctionRate ?? 0) - (c.correctionRate ?? 0));
  if (successDrop > SUCCESS_DROP_LIMIT) {
    alarms.push({
      code: 'success_drop',
      message: '成功率下降 ' + pp(successDrop) + '（' + pct(b.successRate) + ' → ' + pct(c.successRate) + '），超过 ' + pp(SUCCESS_DROP_LIMIT) + ' 阈值',
      detail: { baseline: b.successRate, current: c.successRate, drop: successDrop, limit: SUCCESS_DROP_LIMIT },
    });
  }
  if (fabRise > FABRICATION_RISE_LIMIT) {
    alarms.push({
      code: 'fabrication_rise',
      message: '编造率上升 ' + pp(fabRise) + '（' + pct(b.fabricationRate) + ' → ' + pct(c.fabricationRate) + '），超过 ' + pp(FABRICATION_RISE_LIMIT) + ' 阈值',
      detail: { baseline: b.fabricationRate, current: c.fabricationRate, rise: fabRise, limit: FABRICATION_RISE_LIMIT },
    });
  }
  if (correctDrop > SUCCESS_DROP_LIMIT) {
    alarms.push({
      code: 'correction_drop',
      message: '更正率下降 ' + pp(correctDrop) + '（' + pct(b.correctionRate) + ' → ' + pct(c.correctionRate) + '）：要么真编造变少了，要么守卫漏了——看用例明细判定',
      detail: { baseline: b.correctionRate, current: c.correctionRate, drop: correctDrop, limit: SUCCESS_DROP_LIMIT },
    });
  }
  return {
    schema: GATE_SCHEMA,
    ok: alarms.length === 0,
    alarms,
    blocking: false, // 本版只报警：不拦合并、不拦发布
    deltas: {
      successRate: { baseline: b.successRate, current: c.successRate, delta: (c.successRate ?? 0) - (b.successRate ?? 0) },
      fabricationRate: { baseline: b.fabricationRate, current: c.fabricationRate, delta: fabRise },
      correctionRate: { baseline: b.correctionRate, current: c.correctionRate, delta: (c.correctionRate ?? 0) - (b.correctionRate ?? 0) },
      avgCostYuan: { baseline: b.avgCostYuan, current: c.avgCostYuan, delta: (c.avgCostYuan ?? 0) - (b.avgCostYuan ?? 0) },
      // 基线不存耗时（不稳定），只有两边都有值时才给差值
      avgLatencyMs: {
        baseline: b.avgLatencyMs ?? null,
        current: c.avgLatencyMs ?? null,
        delta: (b.avgLatencyMs === null || b.avgLatencyMs === undefined || c.avgLatencyMs === null || c.avgLatencyMs === undefined) ? null : c.avgLatencyMs - b.avgLatencyMs,
      },
    },
  };
}

function readReport(file) {
  const target = path.resolve(file);
  if (!existsSync(target)) return null;
  try { return JSON.parse(readFileSync(target, 'utf8')); } catch { return null; }
}

function parseArgs(argv) {
  const options = { against: null, strict: false, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--strict') { options.strict = true; continue; }
    if (a === '--json') { options.json = true; continue; }
    if (a === '--against' && argv[i + 1] !== undefined) { options.against = argv[i + 1]; i += 1; continue; }
    throw new Error('用法: node scripts/eval/gate.mjs [--against <report.json>] [--strict] [--json]');
  }
  return options;
}

export function main(argv = process.argv.slice(2)) {
  const options = parseArgs(argv);
  const againstFile = options.against || path.join(HERE, BASELINE_FILE);
  const baseline = readReport(againstFile);
  if (!baseline) {
    const message = '找不到对照报告：' + path.resolve(againstFile) + '（先跑 node scripts/eval/run.mjs --save 冻结基线）';
    if (options.json) process.stdout.write(JSON.stringify({ schema: GATE_SCHEMA, ok: false, alarms: [{ code: 'baseline_missing', message }] }, null, 2) + '\n');
    else process.stdout.write('[gate] ' + message + '\n');
    return { ok: false, alarms: [{ code: 'baseline_missing', message }] };
  }
  const { report } = runEval({ generatedAt: new Date().toISOString() });
  const result = compareReports(baseline, report);
  result.against = path.relative(process.cwd(), path.resolve(againstFile)).replaceAll('\\', '/');
  result.current = report.metrics;
  if (options.json) {
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  } else {
    process.stdout.write('[gate] 对照 ' + result.against + '\n');
    process.stdout.write('[gate] 成功率 ' + pct(baseline.metrics.successRate) + ' → ' + pct(report.metrics.successRate)
      + '　编造率 ' + pct(baseline.metrics.fabricationRate) + ' → ' + pct(report.metrics.fabricationRate)
      + '　更正率 ' + pct(baseline.metrics.correctionRate) + ' → ' + pct(report.metrics.correctionRate) + '\n');
    if (result.ok) process.stdout.write('[gate] 无告警（阈值：成功率下降 > ' + pp(SUCCESS_DROP_LIMIT) + '）\n');
    else for (const a of result.alarms) process.stdout.write('[ALARM] ' + a.message + '\n');
    process.stdout.write('[gate] 口径：本版只报警不拦截（blocking=false）\n');
  }
  process.exitCode = options.strict && !result.ok ? 1 : 0;
  return result;
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  try { main(); } catch (error) {
    process.stderr.write(String((error && error.message) || error) + '\n');
    process.exitCode = 1;
  }
}
