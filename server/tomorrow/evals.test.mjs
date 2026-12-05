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
  MODE_ORDER,
  REPORT_SCHEMA,
  REPORT_GENERATED_AT,
  VERDICT_ORDER,
  IMPORTANCE_ORDER,
  CODE_CATEGORY,
  UNKNOWN,
  buildReport,
  contractRoute,
  contractVerdict,
  loadCandidate,
  loadDatasets,
  readDatasetFile,
  runClassifyEval,
  runJudgeEval,
  serializeReport,
  sha256Text,
  summaryOf,
  validateClassifyDataset,
  validateJudgeDataset,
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
  assert.equal(summary.cases, 42);
  assert.ok(summary.cases >= 30 && summary.cases <= 50);
  assert.deepEqual(Object.keys(summary.verdicts), VERDICT_ORDER);
  for (const verdict of VERDICT_ORDER) assert.ok(summary.verdicts[verdict] >= 5, `verdict ${verdict} 覆盖不足`);
  for (const importance of IMPORTANCE_ORDER) assert.ok(summary.importances[importance] >= 8, `importance ${importance} 覆盖不足`);
  assert.equal(summary.unknownImportanceCases, 16);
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
  assert.equal(summary.cases, 48);
  assert.equal(summary.blocks.material, 34);
  assert.equal(summary.blocks.contract, 14);
  assert.ok(summary.unknownAxes >= 10, '显式 unknown 轴样本不足');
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
  assert.equal(baseline.datasets.judge.cases, 42);
  assert.equal(baseline.datasets.classify.cases, 48);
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

test('judge baseline: legacy 36/42, tristate 42/42, adoption fixes exactly the 6 unknown-boundary verdicts', () => {
  const summary = summaryOf(REPORT);
  assert.equal(summary.judge.legacyVerdictAccuracy, 36 / 42);
  assert.equal(summary.judge.tristateVerdictAccuracy, 1);
  assert.equal(summary.judge.tristateImprovements, 6);
  assert.equal(summary.judge.tristateRegressions, 0);
  const legacyVerdictErrors = REPORT.judge.modes.legacy.errors.filter((error) => error.mismatched.verdict);
  assert.deepEqual(legacyVerdictErrors.map((error) => error.id).sort(), ['je-018', 'je-024', 'je-025', 'je-028', 'je-029', 'je-030']);
  assert.equal(REPORT.judge.modes.tristate.errors.length, 0);
  // legacy 不可能表达的第三态：所有 legacy 错例都必须落在 unknown 边界，且诊断可解释。
  const unknownCaseIds = datasets.judge.data.cases.filter((c) => c.expectedImportance === UNKNOWN).map((c) => c.id).sort();
  assert.deepEqual(REPORT.judge.modes.legacy.errors.map((error) => error.id).sort(), unknownCaseIds);
  for (const error of REPORT.judge.modes.legacy.errors) {
    assert.equal(error.diagnosis, 'legacy_has_no_third_state', error.id);
    assert.equal(error.mismatched.importance, true);
  }
});

test('classify baseline: text-only 1/34 exact (no text inference yet), supplied contract 14/14 labels + 14/14 routes', () => {
  const summary = summaryOf(REPORT);
  assert.equal(summary.classify.materialExactMatch, 1 / 34);
  assert.equal(summary.classify.materialAxisAccuracy, 13 / 136);
  assert.equal(summary.classify.contractExactMatch, 1);
  assert.equal(summary.classify.contractLabelAccuracy, 1);
  assert.equal(summary.classify.contractRouteAccuracy, 1);
  assert.equal(REPORT.classify.material.exactMatchCount, 1);
  assert.equal(REPORT.classify.contract.exactMatchCount, 14);
  // material 块唯一全对样本：四轴均 unknown 的『不猜』样本。
  assert.deepEqual(REPORT.classify.material.perAxis.domain.perLabel.unknown, { support: 2, predicted: 34, correct: 2, recall: 1, precision: 2 / 34 });
});

test('per-class/confusion metrics are internally consistent for every mode and axis', () => {
  for (const mode of MODE_ORDER) {
    const report = REPORT.judge.modes[mode];
    assert.equal(report.evaluated, 42);
    let confusionTotal = 0;
    for (const expected of VERDICT_ORDER) {
      const row = report.confusion[expected];
      assert.deepEqual(Object.keys(row), VERDICT_ORDER);
      assert.equal(Object.values(row).reduce((sum, n) => sum + n, 0), report.perVerdict[expected].support);
      confusionTotal += Object.values(row).reduce((sum, n) => sum + n, 0);
    }
    assert.equal(confusionTotal, 42);
    const correct = VERDICT_ORDER.reduce((sum, verdict) => sum + report.perVerdict[verdict].correct, 0);
    assert.equal(report.verdictAccuracy, correct / 42);
    // errors 覆盖 verdict/code/category/importance 四类偏差；判错条数必须与准确率互补。
    assert.equal(report.errors.filter((error) => error.mismatched.verdict).length, 42 - correct);
    assert.ok(report.errors.length >= 42 - correct);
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
  assert.equal(REPORT.classify.material.errors.length, 34 - 1);
  assert.equal(REPORT.classify.contract.errors.length, 0);
});

// ---------------- runner 能力：候选注入 / CLI ----------------
test('candidate injection: same eval set can compare a different judge/classify implementation', () => {
  const fixedVerdict = { verdict: 'keep', code: 'ALL_FIT', importance: 'important' };
  const fixedLabels = { domain: 'work', kind: 'task', intent: 'act', urgency: 'today' };
  const judgeReport = runJudgeEval(datasets.judge.data, { impl: () => ({ ...fixedVerdict }), importance: () => 'important' });
  assert.equal(judgeReport.modes.legacy.verdictAccuracy, 16 / 42);
  assert.equal(judgeReport.modes.tristate.verdictAccuracy, 16 / 42);
  assert.equal(judgeReport.modes.legacy.errors.filter((error) => error.mismatched.verdict).length, 42 - 16);

  const classifyReport = runClassifyEval(datasets.classify.data, {
    classify: () => ({ ...fixedLabels }),
    route: () => ({ status: 'proposed', route: 'act_non_now', actions: ['card'] }),
  });
  assert.equal(classifyReport.material.evaluated, 34);
  assert.equal(classifyReport.material.errors.length, 33);
  assert.equal(classifyReport.contract.evaluated, 14);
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
  assert.equal(judge.data.cases.length, 42);
  const classify = readDatasetFile(DATASET_FILES.classify, path.join(HERE, 'evals'));
  assert.equal(classify.sha256, REPORT.datasets.classify.sha256);
  assert.ok(classify.data.meta.frozen);
  assert.equal(classify.data.cases.length, 48);
  assert.equal(datasets.judge.data.cases.filter((c) => c.id.startsWith('je-')).length, 42);
  assert.equal(datasets.classify.data.cases.filter((c) => c.block === 'material').length, 34);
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
