// evals.test.mjs —— 判断/分类离线评估集 + 对照 runner 的验收（round5 独立评估骨架）。
// 隔离：只读 server/tomorrow/evals/ 下两个冻结 JSON；不读生产 store、不写业务数据、不联网、零模型调用。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  DATASET_FILES,
  HOLDOUT_BASELINE_FILE,
  HOLDOUT_FILE,
  HOLDOUT_REPORT_FILE,
  HOLDOUT_SCHEMA,
  HOLDOUT_STATE_FILE,
  MODE_ORDER,
  REPORT_SCHEMA,
  REPORT_GENERATED_AT,
  VERDICT_ORDER,
  IMPORTANCE_ORDER,
  CODE_CATEGORY,
  UNKNOWN,
  buildHoldoutReport,
  buildReport,
  contractRoute,
  contractVerdict,
  diffReports,
  loadCandidate,
  loadDatasets,
  loadHoldout,
  readDatasetFile,
  readHoldoutState,
  runClassifyEval,
  runJudgeEval,
  sealOfHoldout,
  serializeReport,
  sha256Text,
  summaryOf,
  validateClassifyDataset,
  validateJudgeDataset,
  verifyHoldoutSeal,
} from './evals/runner.mjs';
import { AXES } from './judge/classify/index.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const BASELINE_FILE = path.join(HERE, 'evals', 'baseline-report.json');
const datasets = loadDatasets();
const REPORT = buildReport({ datasets });

function throwsMessage(fn, pattern) {
  assert.throws(fn, (error) => error instanceof Error && pattern.test(error.message));
}
function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

// ---------------- 评估集：格式与覆盖 ----------------
test('judge eval set: 30-50 cases, 4 verdicts, 3 importances, all categories, labels self-consistent with INPUT-MAP rev4', () => {
  const summary = validateJudgeDataset(datasets.judge.data);
  assert.equal(datasets.judge.file, DATASET_FILES.judge);
  assert.equal(summary.cases, 30);
  assert.ok(summary.cases >= 30 && summary.cases <= 50);
  assert.deepEqual(Object.keys(summary.verdicts), VERDICT_ORDER);
  for (const verdict of VERDICT_ORDER) assert.ok(summary.verdicts[verdict] >= 5, `verdict ${verdict} 覆盖不足`);
  for (const importance of IMPORTANCE_ORDER) assert.ok(summary.importances[importance] >= 8, `importance ${importance} 覆盖不足`);
  assert.equal(summary.unknownImportanceCases, 12);
  assert.ok(summary.categories.relation >= 5 && summary.categories.timing >= 5 && summary.categories.capacity >= 5 && summary.categories.context >= 5 && summary.categories.all_fit >= 5);
  assert.deepEqual(Object.keys(summary.codes), Object.keys(CODE_CATEGORY));
  for (const code of Object.keys(CODE_CATEGORY)) assert.ok(summary.codes[code] >= 1, `reason code ${code} 未覆盖`);
  assert.ok(summary.kinds.task >= 20 && summary.kinds.event >= 5, 'task/event 两类输入都要覆盖');
  // 每条标签都可由「INPUT-MAP rev4 真值表」独立推出；改标签必须同时过契约与冻结哈希。
  for (const c of datasets.judge.data.cases) {
    assert.deepEqual(contractVerdict(c.item, c.params, c.expectedImportance), c.expected, c.id);
  }
});

test('classify eval set: 30-50 cases, material covers 5 domains × 8 kinds × 4 intents × 4 urgencies, contract route self-consistent', () => {
  const summary = validateClassifyDataset(datasets.classify.data);
  assert.equal(datasets.classify.file, DATASET_FILES.classify);
  assert.equal(summary.cases, 34);
  assert.equal(summary.blocks.material, 26);
  assert.equal(summary.blocks.contract, 8);
  assert.equal(summary.unknownAxes, 12);
  for (const axis of Object.keys(AXES)) {
    assert.deepEqual(Object.keys(summary.materialCoverage[axis]), AXES[axis], `material 轴 ${axis} 覆盖不完整`);
    for (const value of AXES[axis]) assert.ok(summary.materialCoverage[axis][value] >= 1, `${axis}=${value} 覆盖不足`);
  }
  for (const c of datasets.classify.data.cases.filter((item) => item.block === 'contract')) {
    assert.deepEqual(contractRoute(c.expected), {
      status: c.expectedRoute.status,
      route: c.expectedRoute.route,
      actions: c.expectedRoute.actions,
    }, c.id);
  }
});

test('eval set labels are byte-frozen through the committed baseline report hashes', () => {
  assert.equal(REPORT.datasets.judge.sha256, sha256Text(fs.readFileSync(datasets.judge.path, 'utf8')));
  assert.equal(REPORT.datasets.classify.sha256, sha256Text(fs.readFileSync(datasets.classify.path, 'utf8')));
  const baseline = JSON.parse(fs.readFileSync(BASELINE_FILE, 'utf8'));
  assert.equal(baseline.datasets.judge.sha256, REPORT.datasets.judge.sha256);
  assert.equal(baseline.datasets.classify.sha256, REPORT.datasets.classify.sha256);
  assert.equal(baseline.datasets.judge.cases, 30);
  assert.equal(baseline.datasets.classify.cases, 34);
});

test('runner output is deterministic (fixed report clock, no wall clock, no I/O side effects)', () => {
  const first = serializeReport(buildReport({ datasets }));
  const originalNow = Date.now;
  try {
    Date.now = () => 0;
    const frozen = serializeReport(buildReport({ datasets }));
    Date.now = () => 4102444800000;
    const late = serializeReport(buildReport({ datasets }));
    assert.equal(first, frozen);
    assert.equal(first, late);
  } finally {
    Date.now = originalNow;
  }
  assert.equal(REPORT.generatedAt, REPORT_GENERATED_AT);
  assert.equal(REPORT.schema, REPORT_SCHEMA);
});

// ---------------- 基线记录（committed baseline-report.json） ----------------
test('committed baseline report reproduces byte-for-byte from the frozen eval sets', () => {
  const committed = fs.readFileSync(BASELINE_FILE, 'utf8').replace(/\r\n/g, '\n');
  assert.equal(serializeReport(REPORT), committed);
});

test('judge baseline: legacy 27/30, tristate 30/30, adoption fixes exactly the 3 remaining unknown-boundary verdicts', () => {
  const summary = summaryOf(REPORT);
  assert.equal(summary.judge.legacyVerdictAccuracy, 27 / 30);
  assert.equal(summary.judge.tristateVerdictAccuracy, 1);
  assert.equal(summary.judge.tristateImprovements, 3);
  assert.equal(summary.judge.tristateRegressions, 0);
  const legacyVerdictErrors = REPORT.judge.modes.legacy.errors.filter((error) => error.mismatched.verdict);
  assert.deepEqual(legacyVerdictErrors.map((error) => error.id).sort(), ['je-024', 'je-029', 'je-030']);
  assert.equal(REPORT.judge.modes.tristate.errors.length, 0);
  // legacy 不可能表达的第三态：所有 legacy 错例都必须落在 unknown 边界，且诊断可解释。
  const unknownCaseIds = datasets.judge.data.cases.filter((c) => c.expectedImportance === UNKNOWN).map((c) => c.id).sort();
  assert.deepEqual(REPORT.judge.modes.legacy.errors.map((error) => error.id).sort(), unknownCaseIds);
  for (const error of REPORT.judge.modes.legacy.errors) {
    assert.equal(error.diagnosis, 'legacy_has_no_third_state', error.id);
    assert.equal(error.mismatched.importance, true);
  }
});

test('classify baseline: text-only 1/26 exact (no text inference yet), supplied contract 8/8 labels + 8/8 routes', () => {
  const summary = summaryOf(REPORT);
  assert.equal(summary.classify.materialExactMatch, 1 / 26);
  assert.equal(summary.classify.materialAxisAccuracy, 12 / 104);
  assert.equal(summary.classify.contractExactMatch, 1);
  assert.equal(summary.classify.contractLabelAccuracy, 1);
  assert.equal(summary.classify.contractRouteAccuracy, 1);
  assert.equal(REPORT.classify.material.exactMatchCount, 1);
  assert.equal(REPORT.classify.contract.exactMatchCount, 8);
  // material 块唯一全对样本：四轴均 unknown 的『不猜』样本。
  assert.deepEqual(REPORT.classify.material.perAxis.domain.perLabel.unknown, { support: 2, predicted: 26, correct: 2, recall: 1, precision: 2 / 26 });
});

test('per-class/confusion metrics are internally consistent for every mode and axis', () => {
  for (const mode of MODE_ORDER) {
    const report = REPORT.judge.modes[mode];
    assert.equal(report.evaluated, 30);
    let confusionTotal = 0;
    for (const expected of VERDICT_ORDER) {
      const row = report.confusion[expected];
      assert.deepEqual(Object.keys(row), VERDICT_ORDER);
      assert.equal(Object.values(row).reduce((sum, n) => sum + n, 0), report.perVerdict[expected].support);
      confusionTotal += Object.values(row).reduce((sum, n) => sum + n, 0);
    }
    assert.equal(confusionTotal, 30);
    const correct = VERDICT_ORDER.reduce((sum, verdict) => sum + report.perVerdict[verdict].correct, 0);
    assert.equal(report.verdictAccuracy, correct / 30);
    // errors 覆盖 verdict/code/category/importance 四类偏差；判错条数必须与准确率互补。
    assert.equal(report.errors.filter((error) => error.mismatched.verdict).length, 30 - correct);
    assert.ok(report.errors.length >= 30 - correct);
    for (const error of report.errors) {
      assert.ok(Object.values(error.mismatched).some(Boolean));
      assert.equal(error.mismatched.verdict || error.mismatched.code || error.mismatched.category || error.mismatched.importance, true);
    }
    for (const verdict of VERDICT_ORDER) {
      const entry = report.perVerdict[verdict];
      assert.equal(entry.recall, entry.support ? entry.correct / entry.support : null);
      assert.equal(entry.precision, entry.predicted ? entry.correct / entry.predicted : null);
    }
  }
  for (const block of [REPORT.classify.material, REPORT.classify.contract]) {
    for (const axis of Object.keys(AXES)) {
      const labels = [...AXES[axis], UNKNOWN];
      const entry = block.perAxis[axis];
      assert.deepEqual(Object.keys(entry.confusion), labels);
      const rowTotal = Object.values(entry.confusion).reduce((sum, row) => sum + Object.values(row).reduce((n, m) => n + m, 0), 0);
      assert.equal(rowTotal, block.evaluated);
      assert.equal(entry.accuracy, Object.values(entry.perLabel).reduce((sum, item) => sum + item.correct, 0) / block.evaluated);
    }
  }
  assert.equal(REPORT.classify.material.errors.length, 26 - 1);
  assert.equal(REPORT.classify.contract.errors.length, 0);
});

// ---------------- runner 能力：候选注入 / CLI ----------------
test('candidate injection: same eval set can compare a different judge/classify implementation', () => {
  const fixedVerdict = { verdict: 'keep', code: 'ALL_FIT', importance: 'important' };
  const fixedLabels = { domain: 'work', kind: 'task', intent: 'act', urgency: 'today' };
  const judgeReport = runJudgeEval(datasets.judge.data, { impl: () => ({ ...fixedVerdict }), importance: () => 'important' });
  assert.equal(judgeReport.modes.legacy.verdictAccuracy, 10 / 30);
  assert.equal(judgeReport.modes.tristate.verdictAccuracy, 10 / 30);
  assert.equal(judgeReport.modes.legacy.errors.filter((error) => error.mismatched.verdict).length, 30 - 10);

  const classifyReport = runClassifyEval(datasets.classify.data, {
    classify: () => ({ ...fixedLabels }),
    route: () => ({ status: 'proposed', route: 'act_non_now', actions: ['card'] }),
  });
  assert.equal(classifyReport.material.evaluated, 26);
  assert.equal(classifyReport.material.errors.length, 25);
  assert.equal(classifyReport.contract.evaluated, 8);
  // 固定标签下路由全错（除 contract 里恰为 act+非 now 的样本外均为不一致），只验证对照统计可用。
  assert.ok(classifyReport.contract.routeAccuracy >= 0 && classifyReport.contract.routeAccuracy <= 1);
});

test('candidate module loading rejects missing/invalid modules without touching production state', async () => {
  await assert.rejects(() => loadCandidate(path.join(os.tmpdir(), 'tomorrow-eval-missing-candidate.mjs')), /不存在|ENOENT|Cannot find/);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tomorrow-eval-candidate-'));
  try {
    const empty = path.join(dir, 'empty.mjs');
    fs.writeFileSync(empty, 'export const nothing = 1;\n');
    await assert.rejects(() => loadCandidate(empty), /judge4 或 classifyItem/);
    const stub = path.join(dir, 'stub.mjs');
    fs.writeFileSync(stub, "export function classifyItem(){return {domain:'work',kind:'task',intent:'act',urgency:'today'};}\n");
    const candidate = await loadCandidate(stub);
    assert.equal(candidate.judge4, null);
    assert.equal(typeof candidate.classifyItem, 'function');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI writes a deterministic report, refuses silent overwrite, and accepts --force', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tomorrow-eval-cli-'));
  const out = path.join(dir, 'report.json');
  const run = (...args) => spawnSync(process.execPath, ['server/tomorrow/evals/runner.mjs', ...args], { cwd: ROOT, encoding: 'utf8' });
  try {
    const first = run('--out', out);
    assert.equal(first.status, 0, first.stderr);
    const reportText = fs.readFileSync(out, 'utf8').replace(/\r\n/g, '\n');
    assert.equal(reportText, serializeReport(REPORT));
    const summary = JSON.parse(first.stdout.trim());
    assert.equal(summary.written, out);
    assert.equal(summary.judge.tristateVerdictAccuracy, 1);

    const second = run('--out', out);
    assert.notEqual(second.status, 0);
    assert.match(second.stderr, /--force/);

    const forced = run('--out', out, '--force');
    assert.equal(forced.status, 0, forced.stderr);
    assert.equal(fs.readFileSync(out, 'utf8').replace(/\r\n/g, '\n'), reportText);

    const stdoutRun = run();
    assert.equal(stdoutRun.status, 0, stdoutRun.stderr);
    assert.equal(stdoutRun.stdout.replace(/\r\n/g, '\n'), reportText);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------- 校验器反例：数据坏掉时必须失败，不静默跑分 ----------------
test('validator rejects bad judge data instead of silently scoring', () => {
  const good = datasets.judge.data;
  throwsMessage(() => validateJudgeDataset({ ...clone(good), cases: good.cases.slice(0, 5) }), /30-50/);
  const duplicate = clone(good);
  duplicate.cases[1].id = duplicate.cases[0].id;
  throwsMessage(() => validateJudgeDataset(duplicate), /重复 id/);
  const badVerdict = clone(good);
  badVerdict.cases[0].expected.verdict = 'hide';
  throwsMessage(() => validateJudgeDataset(badVerdict), /verdict 非法|INPUT-MAP/);
  const unlabeled = clone(good);
  unlabeled.cases[0].expected = { verdict: 'keep', code: 'ALL_FIT', category: 'all_fit', reasonGroup: 'REL_TOO_FAR' };
  throwsMessage(() => validateJudgeDataset(unlabeled), /reasonGroup/);
  const missingImportance = clone(good);
  delete missingImportance.cases[0].expectedImportance;
  throwsMessage(() => validateJudgeDataset(missingImportance), /expectedImportance/);
  const wrongItem = clone(good);
  wrongItem.cases[0].item.ctx = ['客厅'];
  throwsMessage(() => validateJudgeDataset(wrongItem), /item\.ctx/);
});

test('validator rejects bad classify data, partial axis coverage and unreviewed routes', () => {
  const good = datasets.classify.data;
  throwsMessage(() => validateClassifyDataset({ ...clone(good), cases: good.cases.slice(0, 5) }), /30-50/);
  const missingKind = clone(good);
  missingKind.cases = missingKind.cases.filter((c) => !(c.block === 'material' && c.expected.kind === 'insight'));
  throwsMessage(() => validateClassifyDataset(missingKind), /未覆盖 kind/);
  const badAxis = clone(good);
  badAxis.cases[0].expected.domain = 'finance';
  throwsMessage(() => validateClassifyDataset(badAxis), /expected\.domain/);
  const badRoute = clone(good);
  const contractCase = badRoute.cases.find((c) => c.block === 'contract');
  contractCase.expectedRoute = { status: 'proposed', route: 'batch_card', actions: [] };
  throwsMessage(() => validateClassifyDataset(badRoute), /expectedRoute/);
});

test('frozen dataset files are read from the evals directory only and keep declared ids/counts', () => {
  const judge = readDatasetFile(DATASET_FILES.judge, path.join(HERE, 'evals'));
  assert.equal(judge.sha256, REPORT.datasets.judge.sha256);
  assert.ok(judge.data.meta.frozen);
  assert.equal(judge.data.cases.length, 30);
  const classify = readDatasetFile(DATASET_FILES.classify, path.join(HERE, 'evals'));
  assert.equal(classify.sha256, REPORT.datasets.classify.sha256);
  assert.ok(classify.data.meta.frozen);
  assert.equal(classify.data.cases.length, 34);
  assert.equal(datasets.judge.data.cases.filter((c) => c.id.startsWith('je-')).length, 30);
  assert.equal(datasets.classify.data.cases.filter((c) => c.block === 'material').length, 26);
});

// ---------------- 盲测 holdout（P0-3）：密封 / 抽取 / 单跑 / 基线快照 ----------------
const HOLDOUT_PATH = path.join(HERE, 'evals', HOLDOUT_FILE);
const HOLDOUT_BASELINE_PATH = path.join(HERE, 'evals', HOLDOUT_BASELINE_FILE);
const HOLDOUT_STATE_PATH = path.join(HERE, 'evals', HOLDOUT_STATE_FILE);

test('holdout: sealed file exists, seal verifies, content is byte-frozen through its sha256', () => {
  const holdout = loadHoldout();
  assert.equal(holdout.file, HOLDOUT_FILE);
  assert.ok(verifyHoldoutSeal(holdout.data));
  assert.equal(holdout.data.meta.schema, HOLDOUT_SCHEMA);
  assert.equal(holdout.data.meta.frozen, true);
  assert.equal(holdout.sha256, sha256Text(fs.readFileSync(HOLDOUT_PATH, 'utf8')));
  assert.equal(sealOfHoldout(holdout.data), holdout.data.seal.sha256);
  // 破坏密封必须被拒绝：改一个标签而不重建 seal → 校验失败。
  const tampered = JSON.parse(JSON.stringify(holdout.data));
  tampered.judge.cases[0].expected.verdict = 'keep';
  assert.ok(!verifyHoldoutSeal(tampered));
});

test('holdout: 12 judge + 14 classify cases with zero overlap with dev sets, labels self-consistent', () => {
  const holdout = loadHoldout();
  const judgeCases = holdout.data.judge.cases;
  const classifyCases = holdout.data.classify.cases;
  assert.equal(judgeCases.length, 12);
  assert.equal(classifyCases.length, 14);
  assert.equal(classifyCases.filter((c) => c.block === 'material').length, 8);
  assert.equal(classifyCases.filter((c) => c.block === 'contract').length, 6);
  // 开发集与盲测零重叠：盲测不参与日常调参，日常跑分不泄漏盲测答案。
  const devJudgeIds = new Set(datasets.judge.data.cases.map((c) => c.id));
  const devClassifyIds = new Set(datasets.classify.data.cases.map((c) => c.id));
  for (const c of judgeCases) assert.ok(!devJudgeIds.has(c.id), `judge 重叠 ${c.id}`);
  for (const c of classifyCases) assert.ok(!devClassifyIds.has(c.id), `classify 重叠 ${c.id}`);
  // 盲测标签仍由同一真值表/路由表自洽推出（禁止照抄实现输出）。
  for (const c of judgeCases) {
    assert.deepEqual(contractVerdict(c.item, c.params, c.expectedImportance), c.expected, c.id);
  }
  for (const c of classifyCases.filter((item) => item.block === 'contract')) {
    assert.deepEqual(contractRoute(c.expected), {
      status: c.expectedRoute.status,
      route: c.expectedRoute.route,
      actions: c.expectedRoute.actions,
    }, c.id);
  }
  // 盲测覆盖 4 verdict / 3 重要度 / 两类块，才配做发布门禁。
  const verdicts = new Set(judgeCases.map((c) => c.expected.verdict));
  const importances = new Set(judgeCases.map((c) => c.expectedImportance));
  for (const v of VERDICT_ORDER) assert.ok(verdicts.has(v), `holdout 缺 verdict ${v}`);
  for (const i of IMPORTANCE_ORDER) assert.ok(importances.has(i), `holdout 缺 importance ${i}`);
});

test('holdout: committed holdout-baseline-report.json reproduces byte-for-byte (seal-time snapshot at 87d62a7)', () => {
  const committed = fs.readFileSync(HOLDOUT_BASELINE_PATH, 'utf8').replace(/\r\n/g, '\n');
  assert.equal(serializeReport(buildHoldoutReport()), committed);
  const report = JSON.parse(committed);
  assert.equal(report.schema, 'tomorrow-holdout-report.v1');
  assert.equal(report.generatedAt, REPORT_GENERATED_AT);
  assert.equal(report.datasets.holdout.judgeCases, 12);
  assert.equal(report.datasets.holdout.classifyCases, 14);
  assert.equal(report.seal.sha256, sha256Text(fs.readFileSync(HOLDOUT_PATH, 'utf8')));
  // 密封快照记录的是基线行为：legacy 在 unknown 边界 4 条错例（含 3 条 verdict 错），tristate 全对，contract 全对。
  assert.equal(report.judge.modes.legacy.errors.length, 4);
  assert.equal(report.judge.modes.legacy.errors.filter((e) => e.mismatched.verdict).length, 3);
  assert.equal(report.judge.modes.tristate.errors.length, 0);
  assert.equal(report.classify.contract.errors.length, 0);
});

test('holdout: single-run state is committed unconsumed; runner marks consumed exactly once and refuses replay', () => {
  // 生产状态文件：未消费时 runs=0；已消费时报告必须存在且哈希一致（发布后 CI 仍绿）。
  const committedState = readHoldoutState();
  assert.ok(fs.existsSync(HOLDOUT_STATE_PATH));
  if (!committedState.completed) {
    assert.equal(committedState.runs, 0);
  } else {
    const committedReport = path.join(HERE, 'evals', HOLDOUT_REPORT_FILE);
    assert.ok(fs.existsSync(committedReport), '状态已消费但 holdout-report.json 缺失');
    assert.equal(committedState.reportSha256, sha256Text(fs.readFileSync(committedReport, 'utf8')));
  }
  // 真实单跑由发布流程在仓库内执行；测试用临时目录，不消耗生产盲测。
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tomorrow-eval-holdout-'));
  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'tomorrow-eval-holdout-bad-'));
  try {
    fs.copyFileSync(HOLDOUT_PATH, path.join(dir, HOLDOUT_FILE));
    fs.copyFileSync(HOLDOUT_BASELINE_PATH, path.join(dir, HOLDOUT_BASELINE_FILE));
    fs.writeFileSync(path.join(dir, HOLDOUT_STATE_FILE), JSON.stringify({ schema: 'tomorrow-holdout-state.v1', completed: false, runs: 0 }) + '\n');
    const run = (...args) => spawnSync(process.execPath, ['server/tomorrow/evals/runner.mjs', ...args], { cwd: ROOT, encoding: 'utf8' });
    const first = run('--holdout', '--holdout-dir', dir);
    assert.equal(first.status, 0, first.stderr);
    const firstOut = JSON.parse(first.stdout.trim());
    assert.equal(firstOut.holdout, 'consumed');
    assert.equal(firstOut.seal, 'verified');
    assert.equal(firstOut.diff.gate.passed, true);
    assert.equal(firstOut.diff.regressions.length, 0);
    assert.equal(firstOut.diff.divergences.length, 0);
    const state = JSON.parse(fs.readFileSync(path.join(dir, HOLDOUT_STATE_FILE), 'utf8'));
    assert.equal(state.completed, true);
    assert.equal(state.runs, 1);
    const reportWritten = fs.readFileSync(path.join(dir, HOLDOUT_REPORT_FILE), 'utf8').replace(/\r\n/g, '\n');
    assert.equal(reportWritten, serializeReport(buildHoldoutReport({ holdout: loadHoldout({ directory: dir }) })));
    assert.equal(state.reportSha256, sha256Text(reportWritten));
    // 第二次运行：拒绝（不能边优化边反复看同一盲测）。
    const second = run('--holdout', '--holdout-dir', dir);
    assert.notEqual(second.status, 0);
    assert.match(second.stderr, /已跑过|重复/);
    // 密封被破坏：拒绝（篡改即失败，不静默跑分）。
    fs.copyFileSync(HOLDOUT_BASELINE_PATH, path.join(dir2, HOLDOUT_BASELINE_FILE));
    fs.writeFileSync(path.join(dir2, HOLDOUT_STATE_FILE), JSON.stringify({ schema: 'tomorrow-holdout-state.v1', completed: false, runs: 0 }) + '\n');
    const bad = JSON.parse(fs.readFileSync(HOLDOUT_PATH, 'utf8'));
    bad.classify.cases[0].expected.domain = 'finance';
    fs.writeFileSync(path.join(dir2, HOLDOUT_FILE), JSON.stringify(bad, null, 2) + '\n');
    const tamperRun = run('--holdout', '--holdout-dir', dir2);
    assert.notEqual(tamperRun.status, 0);
    assert.match(tamperRun.stderr, /密封/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(dir2, { recursive: true, force: true });
  }
});

// ---------------- 跨版本 diff（--baseline 门禁内核） ----------------
test('diffReports: current implementation vs committed baseline → zero improvements/regressions/divergences, gate passes', () => {
  const baseline = JSON.parse(fs.readFileSync(BASELINE_FILE, 'utf8'));
  const diff = diffReports(baseline, REPORT);
  assert.equal(diff.gate.passed, true);
  assert.equal(diff.gate.regressions, 0);
  assert.equal(diff.gate.divergences, 0);
  assert.equal(diff.improvements.length, 0);
  assert.equal(diff.regressions.length, 0);
  assert.equal(diff.divergences.length, 0);
  assert.deepEqual(diff.judge.legacy, { improvements: 0, regressions: 0 });
  assert.deepEqual(diff.classify.contract, { improvements: 0, regressions: 0 });
});

test('diffReports: fixes of baseline errors are improvements, breakages are regressions (both listed)', () => {
  const baseline = JSON.parse(fs.readFileSync(BASELINE_FILE, 'utf8'));
  // 候选 A：恒 keep —— 基线错例（je-024/029/030 期望 keep）被修好 → 改善；其余非 keep 期望全部变错 → 退步。
  const alwaysKeep = buildReport({
    datasets,
    judgeImpl: () => ({ verdict: 'keep', code: 'ALL_FIT', importance: 'important' }),
    importanceImpl: () => 'important',
  });
  const diffKeep = diffReports(baseline, alwaysKeep);
  assert.equal(diffKeep.gate.passed, false);
  assert.deepEqual(diffKeep.improvements.filter((e) => e.scope === 'judge.legacy').map((e) => e.id).sort(), ['je-024', 'je-029', 'je-030']);
  assert.equal(diffKeep.regressions.filter((e) => e.scope === 'judge.legacy').length, 30 - 10);
  // 候选 B：恒 drop —— 零改善、全退步。
  const alwaysDrop = buildReport({
    datasets,
    judgeImpl: () => ({ verdict: 'drop', code: 'REL_TOO_FAR', importance: 'important' }),
    importanceImpl: () => 'important',
  });
  const diffDrop = diffReports(baseline, alwaysDrop);
  assert.equal(diffDrop.gate.passed, false);
  assert.equal(diffDrop.improvements.length, 0);
  // 退步 = 基线对→当前错：27 条基线正确里，5 条 drop 期望仍对，3 条基线错例（keep 期望）不计退步 → 22。
  assert.equal(diffDrop.regressions.filter((e) => e.scope === 'judge.legacy').length, 22);
});

test('diffReports: classify candidate flips are tracked per axis and per route', () => {
  const baseline = JSON.parse(fs.readFileSync(BASELINE_FILE, 'utf8'));
  const fixedLabels = { domain: 'work', kind: 'task', intent: 'act', urgency: 'today' };
  const candidate = buildReport({
    datasets,
    classifyImpl: () => ({ ...fixedLabels }),
    routeImpl: () => ({ status: 'proposed', route: 'act_non_now', actions: ['card'] }),
  });
  const diff = diffReports(baseline, candidate);
  assert.equal(diff.gate.passed, false);
  // material：m01 与固定标签恰好一致（基线错→当前对 = 改善）；m31（全 unknown 的“不猜”样本）由对变错 = 退步。
  assert.deepEqual(diff.improvements.filter((e) => e.scope === 'classify.material').map((e) => e.id), ['ce-m01']);
  assert.deepEqual(diff.regressions.filter((e) => e.scope === 'classify.material').map((e) => e.id), ['ce-m31']);
  // contract：基线 8/8 全对，固定标签+固定路由全部失配 = 8 条退步。
  assert.equal(diff.regressions.filter((e) => e.scope === 'classify.contract').length, 8);
});

test('diffReports: dataset drift (tampered dev set) is a divergence and fails the gate', () => {
  const baseline = JSON.parse(fs.readFileSync(BASELINE_FILE, 'utf8'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tomorrow-eval-drift-'));
  try {
    fs.copyFileSync(datasets.judge.path, path.join(dir, DATASET_FILES.judge));
    fs.copyFileSync(datasets.classify.path, path.join(dir, DATASET_FILES.classify));
    const tampered = JSON.parse(fs.readFileSync(path.join(dir, DATASET_FILES.judge), 'utf8'));
    tampered.cases[0].text = '改过的文本，hash 必然漂移';
    fs.writeFileSync(path.join(dir, DATASET_FILES.judge), JSON.stringify(tampered, null, 2) + '\n');
    const current = buildReport({ datasets: loadDatasets({ directory: dir }) });
    const diff = diffReports(baseline, current);
    assert.equal(diff.gate.passed, false);
    assert.ok(diff.divergences.some((d) => d.reason === 'dataset_drift' && d.scope === 'datasets.judge'));
    // 数据集漂移时逐条对照被禁止：只报告背离，不产出误导性的改善/退步清单。
    assert.equal(diff.judge.legacy.improvements, 0);
    assert.equal(diff.judge.legacy.regressions, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------- P0-3 发布/CI 门禁（--baseline regressions=0，背离即失败；盲测密封与单跑标记一致） ----------------
test('gate: committed dev baseline passes --baseline with regressions=0 and divergences=0 (exit 0)', () => {
  const run = spawnSync(process.execPath, ['server/tomorrow/evals/runner.mjs', '--baseline', 'server/tomorrow/evals/baseline-report.json'], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  const diff = JSON.parse(run.stdout.trim());
  assert.equal(diff.schema, 'tomorrow-evals-diff.v1');
  assert.equal(diff.gate.passed, true);
  assert.equal(diff.gate.regressions, 0);
  assert.equal(diff.gate.divergences, 0);
  assert.equal(diff.gate.improvements, 0);
  assert.ok(Array.isArray(diff.improvements));
  assert.ok(Array.isArray(diff.regressions));
  assert.ok(Array.isArray(diff.divergences));
});

test('gate: a regressing judge candidate fails --baseline with non-zero exit and a regression list', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tomorrow-eval-gate-candidate-'));
  try {
    const candidatePath = path.join(dir, 'candidate-always-drop.mjs');
    fs.writeFileSync(candidatePath, "export function judge4(){return {verdict:'drop',code:'REL_TOO_FAR',importance:'important'};}\n");
    const run = spawnSync(process.execPath, ['server/tomorrow/evals/runner.mjs', '--candidate', candidatePath, '--baseline', 'server/tomorrow/evals/baseline-report.json'], { cwd: ROOT, encoding: 'utf8' });
    assert.notEqual(run.status, 0, '退步必须让门禁失败（非零退出）');
    const diff = JSON.parse(run.stdout.trim());
    assert.equal(diff.gate.passed, false);
    assert.ok(diff.gate.regressions > 0);
    assert.ok(diff.regressions.some((entry) => entry.scope === 'judge.legacy'));
    assert.ok(diff.regressions.some((entry) => entry.scope === 'judge.tristate'));
    // 每条退步都必须给出 id 与 from→to，才能归因。
    for (const entry of diff.regressions) {
      assert.ok(entry.id && entry.expected && entry.from && entry.to, JSON.stringify(entry));
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('gate: a fixing candidate must still fail when it also introduces regressions (只放行 zero 退步+zero 背离)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tomorrow-eval-gate-fix-'));
  try {
    // 恒 keep 修好 je-024/029/030，但同时引入 20 条退步 → 仍失败；改善清单也要如实输出。
    const candidatePath = path.join(dir, 'candidate-always-keep.mjs');
    fs.writeFileSync(candidatePath, "export function judge4(){return {verdict:'keep',code:'ALL_FIT',importance:'important'};}\n");
    const run = spawnSync(process.execPath, ['server/tomorrow/evals/runner.mjs', '--candidate', candidatePath, '--baseline', 'server/tomorrow/evals/baseline-report.json'], { cwd: ROOT, encoding: 'utf8' });
    assert.notEqual(run.status, 0);
    const diff = JSON.parse(run.stdout.trim());
    assert.ok(diff.gate.regressions > 0, '有退步就不得放行，即使同时存在改善');
    assert.ok(diff.improvements.length > 0, '改善清单也要如实输出');
    assert.equal(diff.gate.passed, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('gate: divergence fails the gate even without regressions (背离即失败)', () => {
  // 用一个与冻结基线不匹配的“基线”文件（数据集 sha 漂移）验证：diff 报告 dataset_drift 且 gate 失败。
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tomorrow-eval-gate-drift-'));
  try {
    const staleBaseline = path.join(dir, 'stale-baseline.json');
    const baseline = JSON.parse(fs.readFileSync(BASELINE_FILE, 'utf8'));
    baseline.datasets.judge.sha256 = '0'.repeat(64);
    fs.writeFileSync(staleBaseline, JSON.stringify(baseline, null, 2) + '\n');
    const run = spawnSync(process.execPath, ['server/tomorrow/evals/runner.mjs', '--baseline', staleBaseline], { cwd: ROOT, encoding: 'utf8' });
    assert.notEqual(run.status, 0, '背离必须让门禁失败');
    const diff = JSON.parse(run.stdout.trim());
    assert.equal(diff.gate.passed, false);
    assert.ok(diff.divergences.some((d) => d.reason === 'dataset_drift'));
    assert.equal(diff.gate.divergences, diff.divergences.length);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('gate: holdout seal is intact and the single-run marker is consistent (never silently re-runnable)', () => {
  const holdout = loadHoldout();
  assert.ok(verifyHoldoutSeal(holdout.data), '盲测密封被破坏：门禁必须红');
  assert.equal(holdout.data.meta.frozen, true);
  assert.equal(holdout.sha256, sha256Text(fs.readFileSync(HOLDOUT_PATH, 'utf8')));
  // 密封快照必须与盲测文件绑定（防止换文件偷换基线）。
  const snapshot = JSON.parse(fs.readFileSync(HOLDOUT_BASELINE_PATH, 'utf8'));
  assert.equal(snapshot.seal.sha256, holdout.sha256, 'holdout-baseline-report.json 与盲测文件解绑');
  // 状态一致性：未消费 → 不得存在遗留报告；已消费 → 报告必须存在且哈希与标记一致。
  const state = readHoldoutState();
  const reportPath = path.join(HERE, 'evals', HOLDOUT_REPORT_FILE);
  if (state.completed) {
    assert.ok(fs.existsSync(reportPath), '盲测已标记 consumed 但 holdout-report.json 缺失');
    assert.equal(state.reportSha256, sha256Text(fs.readFileSync(reportPath, 'utf8')));
  } else {
    assert.equal(state.runs, 0);
  }
  assert.ok(fs.existsSync(HOLDOUT_STATE_PATH));
});

test('gate: --baseline refuses a missing baseline file instead of silently passing', () => {
  const run = spawnSync(process.execPath, ['server/tomorrow/evals/runner.mjs', '--baseline', 'server/tomorrow/evals/does-not-exist-report.json'], { cwd: ROOT, encoding: 'utf8' });
  assert.notEqual(run.status, 0);
  assert.match(run.stderr, /不存在/);
});

test('baseline summary is reported (console) for CI/review records', () => {
  const summary = summaryOf(REPORT);
  console.info(JSON.stringify({
    datasets: {
      judge: { file: REPORT.datasets.judge.file, sha256: REPORT.datasets.judge.sha256, cases: REPORT.datasets.judge.cases },
      classify: { file: REPORT.datasets.classify.file, sha256: REPORT.datasets.classify.sha256, cases: REPORT.datasets.classify.cases },
    },
    baseline: summary,
    judgeDiagnoses: [...new Set(REPORT.judge.modes.legacy.errors.map((error) => error.diagnosis))],
  }));
  assert.equal(typeof summary.judge.legacyVerdictAccuracy, 'number');
  assert.deepEqual([...new Set(REPORT.judge.modes.legacy.errors.map((error) => error.diagnosis))], ['legacy_has_no_third_state']);
});
