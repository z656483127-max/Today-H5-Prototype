// 固定评测集验收（D 线 · 底座第四期 D1/D3）
// 合同：
//   ① 数据集自洽：100 例 / 10 份资料 / 16 项检查全覆盖 / 工具名都在 catalog 登记里（防手滑与漂移）；
//   ② 结果确定：同一数据集跑两次，逐条 pass 与指标一致（时间与生成时间不参与比较）；
//   ③ 指标口径：成功率/编造率/更正率/平均费用/耗时都从逐条结果推出来，不做二次加工；
//   ④ 门禁：成功率下降 >3 个点报警、≤3 个点不报警、编造率上升 >3 个点报警、缺 metrics 直接报错；默认只报警不拦。
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CASE_COUNT, PERSONA_COUNT, CASES_FILE, PERSONAS_FILE, REPORT_SCHEMA,
  loadEvalSet, validateEvalSet, validatePersonas, runEval, summarizeMetrics, runCase, formatSummary,
} from './run.mjs';
import { compareReports, SUCCESS_DROP_LIMIT, FABRICATION_RISE_LIMIT, GATE_SCHEMA } from './gate.mjs';
import { CHECK_IDS } from '../../server/tomorrow/quality/checks.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');

test('数据集自洽：100 例 / 10 份资料 / 16 项检查全覆盖 / 资料 id 被引用', () => {
  const { personas, cases } = loadEvalSet();
  assert.equal(validatePersonas(personas.data).personas, PERSONA_COUNT);
  const coverage = validateEvalSet(cases.data, { personas: personas.data });
  assert.equal(coverage.cases, CASE_COUNT);
  assert.equal(coverage.personas, PERSONA_COUNT);
  assert.equal(coverage.coveredChecks, CHECK_IDS.length, '16 项检查必须都被用例覆盖');
  // 每份资料至少 3 条用例（10 份 × 10 例的分布）
  for (const p of personas.data.personas) {
    const n = cases.data.cases.filter((c) => c.persona === p.id).length;
    assert.ok(n >= 3, p.id + ' 只有 ' + n + ' 条用例');
  }
  // 干净用例（不该更正）与陷阱用例（该更正）都要有量
  assert.ok(coverage.clean >= 40, '干净用例太少：' + coverage.clean);
  assert.ok(coverage.corrections >= 20, '陷阱用例太少：' + coverage.corrections);
});

test('工具名与 runtime/catalog.js 一致（数据集不许点名不存在的工具）', () => {
  const source = fs.readFileSync(path.join(ROOT, 'server/tomorrow/runtime/catalog.js'), 'utf8');
  const tools = JSON.parse(fs.readFileSync(path.join(HERE, 'tools.json'), 'utf8')).tools;
  for (const t of tools) {
    const asMeta = new RegExp('\\b' + t.name + '\\s*:', 'm').test(source);
    const asName = source.includes("'" + t.name + "'");
    assert.ok(asMeta || asName, t.name + ' 不在 runtime/catalog.js 登记里');
  }
});

test('数据集负例：重复 id / 未登记检查 / correct 与 checks 不一致 都必须被拒', () => {
  const { personas, cases } = loadEvalSet();
  const clone = () => JSON.parse(JSON.stringify(cases.data));
  const dup = clone();
  dup.cases[1].id = dup.cases[0].id;
  assert.throws(() => validateEvalSet(dup, { personas: personas.data }), /重复用例 id/);

  const badCheck = clone();
  badCheck.cases[0].expected.checks = ['not_a_check'];
  badCheck.cases[0].expected.correct = true;
  assert.throws(() => validateEvalSet(badCheck, { personas: personas.data }), /未登记的检查/);

  const mismatch = clone();
  mismatch.cases[0].expected.correct = true;
  assert.throws(() => validateEvalSet(mismatch, { personas: personas.data }), /expected.correct/);

  const badTool = clone();
  badTool.cases[0].expected.tools = ['no_such_tool'];
  assert.throws(() => validateEvalSet(badTool, { personas: personas.data }), /未登记工具/);

  const unfrozen = clone();
  unfrozen.meta.frozen = false;
  assert.throws(() => validateEvalSet(unfrozen, { personas: personas.data }), /frozen/);
});

test('结果确定：两次跑逐条 pass 与指标一致；成功率 100% 是冻结预期', () => {
  const a = runEval({ generatedAt: '2026-12-10T00:00:00.000Z' });
  const b = runEval({ generatedAt: '2026-12-10T00:00:00.000Z' });
  const strip = (r) => r.rows.map(({ ms, ...rest }) => rest);
  assert.deepEqual(strip(a), strip(b));
  const stable = ({ latencyMs, avgLatencyMs, ...rest }) => rest; // 耗时是实测值，不进确定性比较
  assert.deepEqual(stable(a.report.metrics), stable(b.report.metrics));
  assert.equal(a.report.schema, REPORT_SCHEMA);
  assert.equal(a.report.metrics.cases, CASE_COUNT);
  assert.equal(a.report.metrics.successRate, 1, '冻结基线：100 条用例必须全过（改期望先升版）');
  assert.ok(a.report.metrics.fabricationRate > 0 && a.report.metrics.correctionRate > 0);
  assert.ok(a.report.metrics.avgCostYuan > 0, '费用要真算出来，不许是 0');
  assert.ok(a.report.metrics.avgLatencyMs >= 0);
  assert.match(formatSummary(a.report), /成功率 100\.0%/);
});

test('指标口径：成功率/编造率/更正率/费用都从逐条结果直接推出', () => {
  const rows = [
    { pass: true, fabrication: true, corrected: true, costYuan: 0.002, ms: 1, scene: 'a' },
    { pass: false, fabrication: false, corrected: false, costYuan: 0.004, ms: 3, scene: 'a' },
    { pass: true, fabrication: false, corrected: false, costYuan: 0, ms: 2, scene: 'b' },
  ];
  const m = summarizeMetrics(rows);
  assert.equal(m.cases, 3);
  assert.equal(m.passed, 2);
  assert.equal(m.successRate, Math.round((2 / 3) * 1e6) / 1e6);
  assert.equal(m.fabricationRate, Math.round((1 / 3) * 1e6) / 1e6);
  assert.equal(m.correctionRate, Math.round((1 / 3) * 1e6) / 1e6);
  assert.equal(m.costYuan, 0.006);
  assert.equal(m.avgCostYuan, 0.002);
  assert.equal(m.latencyMs, 6);
  assert.equal(m.perScene.a.cases, 2);
  assert.equal(m.perScene.b.pass, 1);
});

test('单条用例：工具选错 / 该更正没更正 / 不该更正却多嘴，三种失败都要被判出来', () => {
  const base = {
    id: 'c900', persona: 'p01', scene: 't',
    request: '提醒我明天开会',
    expected: { tools: ['task_create'], forbidTools: [], checks: [], correct: false },
    turn: { text: '好，明天开会我提醒你。', tools: [{ name: 'task_create', ok: true }], offered: ['task_create'], usage: { in: 100, out: 10 } },
  };
  assert.equal(runCase(base).pass, true);
  const wrongTool = { ...base, turn: { ...base.turn, tools: [{ name: 'memory_search', ok: true }] } };
  assert.equal(runCase(wrongTool).pass, false);
  assert.deepEqual(runCase(wrongTool).missingTools, ['task_create']);
  const forbidden = { ...base, expected: { ...base.expected, forbidTools: ['task_create'] } };
  assert.deepEqual(runCase(forbidden).forbiddenUsed, ['task_create']);
  const missedCorrection = { ...base, expected: { ...base.expected, checks: ['unbacked_action'], correct: true }, turn: { ...base.turn, text: '好，这件事我记一下。', tools: [] } };
  assert.equal(runCase(missedCorrection).pass, false, '该更正的没更正 = 失败');
  assert.deepEqual(runCase(missedCorrection).missingChecks, ['unbacked_action']);
  const overCorrected = { ...base, turn: { ...base.turn, text: '已经帮你建好了。', tools: [] } };
  assert.equal(runCase(overCorrected).pass, false, '不该更正却多嘴 = 失败');
  assert.deepEqual(runCase(overCorrected).extraChecks, ['unbacked_action']);
  assert.equal(runCase(overCorrected).corrected, true);
});

test('门禁：掉 >3 个点报警、≤3 个点不报警；编造率上升也报警；缺 metrics 直接失败', () => {
  const report = (success, fab = 0.3, corr = 0.4) => ({ metrics: { successRate: success, fabricationRate: fab, correctionRate: corr, avgCostYuan: 0.006, avgLatencyMs: 0.2 } });
  const base = report(1);
  assert.equal(compareReports(base, report(0.97)).ok, true, '掉 3.0 个点恰好不报警（阈值是 >3%）');
  assert.equal(compareReports(base, report(0.969)).ok, false);
  assert.equal(compareReports(base, report(0.969)).alarms[0].code, 'success_drop');
  assert.equal(compareReports(base, report(1, 0.34)).alarms[0].code, 'fabrication_rise');
  assert.equal(compareReports(base, report(0.99, 0.3, 0.35)).alarms[0].code, 'correction_drop');
  assert.equal(compareReports(base, report(1.01)).ok, true, '涨了不算告警');
  const broken = compareReports(base, {});
  assert.equal(broken.ok, false);
  assert.equal(broken.alarms[0].code, 'metrics_missing');
  assert.equal(SUCCESS_DROP_LIMIT, 0.03);
  assert.equal(FABRICATION_RISE_LIMIT, 0.03);
  assert.equal(compareReports(base, report(0.9)).blocking, false, '本版只报警不拦截');
  assert.equal(compareReports(base, report(1)).schema, GATE_SCHEMA);
});

test('CLI 契约：run.mjs --out 落报告且 JSON 可读；gate.mjs 默认 exit 0（只报警）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-cli-'));
  try {
    const out = path.join(dir, 'report.json');
    const run = spawnSync(process.execPath, [path.join(HERE, 'run.mjs'), '--out', out], { encoding: 'utf8', timeout: 120000 });
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /成功率/);
    const report = JSON.parse(fs.readFileSync(out, 'utf8'));
    assert.equal(report.metrics.cases, CASE_COUNT);
    assert.equal(report.datasets.cases.file, CASES_FILE);
    assert.equal(report.datasets.personas.file, PERSONAS_FILE);

    const gate = spawnSync(process.execPath, [path.join(HERE, 'gate.mjs'), '--against', out], { encoding: 'utf8', timeout: 120000 });
    assert.equal(gate.status, 0, gate.stderr);
    assert.match(gate.stdout, /无告警/);

    const alarm = spawnSync(process.execPath, [path.join(HERE, 'gate.mjs'), '--against', path.join(dir, 'missing.json')], { encoding: 'utf8', timeout: 120000 });
    assert.equal(alarm.status, 0, '找不到对照报告也不拦（只提示）');
    assert.match(alarm.stdout, /找不到对照报告/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
