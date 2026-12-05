// runner.mjs —— 判断层/分类层离线评估 runner（round5 独立评估集骨架）。
// 纯离线：只读同目录两个 JSON 评估集，调用现成纯函数 judge4 / importanceOf / classifyItem /
// routeClassification；不读生产 store、不写业务数据、不联网、不执行任何动作、零模型调用。
// 设计口径见同目录 README.md（加样本 / 基线-候选对照 / 冻结规则）。
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { judge4, importanceOf, isValidParams } from '../judge/judge4.js';
import { REASONS } from '../judge/reasons/catalog.js';
import { classifyItem, routeClassification, AXES } from '../judge/classify/index.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));

export const DATASET_FILES = Object.freeze({
  judge: 'judge-eval-set.json',
  classify: 'classify-eval-set.json',
});
export const REPORT_SCHEMA = 'tomorrow-evals-report.v1';
// 固定报告时钟：相同数据集+相同实现必须逐字节产出相同报告（不得用 Date.now）。
export const REPORT_GENERATED_AT = '2026-12-05T00:00:00.000Z';

export const VERDICT_ORDER = Object.freeze(['keep', 'reform', 'defer', 'drop']);
export const IMPORTANCE_ORDER = Object.freeze(['important', 'not_important', 'unknown']);
export const CATEGORY_ORDER = Object.freeze(['relation', 'timing', 'capacity', 'context', 'all_fit']);
export const MODE_ORDER = Object.freeze(['legacy', 'tristate']);
export const ITEM_CAP_ORDER = Object.freeze(['low', 'mid', 'high']);
export const ITEM_CTX = Object.freeze(['工作', '通勤', '居家', '休息']);
export const ITEM_REL_ORDER = Object.freeze(['core', 'mid', 'low']);
export const UNKNOWN = 'unknown';

export const CODE_CATEGORY = Object.freeze({
  REL_TOO_FAR: 'relation',
  TIMING_NO: 'timing',
  CAP_OVER_IMPORTANT: 'capacity',
  CAP_OVER: 'capacity',
  CTX_MISMATCH_IMPORTANT: 'context',
  CTX_MISMATCH: 'context',
  CAP_TIGHT: 'capacity',
  TIMING_LATER: 'timing',
  ALL_FIT: 'all_fit',
});
const RANK = Object.freeze({
  cap: Object.freeze({ low: 1, mid: 2, high: 3 }),
  capacity: Object.freeze({ ok: 3, tight: 2, full: 1 }),
  relation: Object.freeze({ core: 3, mid: 2, low: 1 }),
});
const CONTEXT_LABEL = Object.freeze({ work: '工作', commute: '通勤', home: '居家', rest: '休息' });
const ROUTE_ACTIONS = Object.freeze({
  batch_card: Object.freeze(['card']),
  act_now: Object.freeze(['card', 'notify', 'todo']),
  act_non_now: Object.freeze(['card']),
  question: Object.freeze(['ask']),
  record: Object.freeze(['memory', 'diary']),
});

// ---------- 读文件与哈希 ----------
export function normalizedText(text) {
  return String(text).replace(/\r\n/g, '\n');
}
export function sha256Text(text) {
  return createHash('sha256').update(normalizedText(text)).digest('hex');
}
export function readDatasetFile(file, directory = HERE) {
  const filePath = path.resolve(directory, file);
  const text = readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
  return { file, path: filePath, text, sha256: sha256Text(text), data: JSON.parse(text) };
}
export function loadDatasets({ directory = HERE } = {}) {
  return {
    judge: readDatasetFile(DATASET_FILES.judge, directory),
    classify: readDatasetFile(DATASET_FILES.classify, directory),
  };
}

// ---------- 契约口径（独立于实现，用于校验评估集标签自洽） ----------
// INPUT-MAP rev4 分支真值表：只按 (item, params, importance) 推结论，不参考 judge4 输出。
export function contractVerdict(item, params, importance) {
  const decide = (verdict, code) => ({
    verdict,
    code,
    category: CODE_CATEGORY[code],
    reasonGroup: REASONS[code].group,
  });
  if (RANK.relation[item.rel] < RANK.relation[params.relation]) return decide('drop', 'REL_TOO_FAR');
  if (params.timing === 'no') return decide('defer', 'TIMING_NO');
  if (RANK.cap[item.cap] > RANK.capacity[params.capacity]) {
    return decide(importance === 'important' ? 'reform' : 'defer', importance === 'important' ? 'CAP_OVER_IMPORTANT' : 'CAP_OVER');
  }
  if (!(item.ctx || []).includes(CONTEXT_LABEL[params.context])) {
    return decide(importance === 'important' ? 'reform' : 'defer', importance === 'important' ? 'CTX_MISMATCH_IMPORTANT' : 'CTX_MISMATCH');
  }
  if (params.capacity !== 'ok' && importance === 'not_important') return decide('reform', 'CAP_TIGHT');
  if (params.timing === 'later' && importance === 'not_important') return decide('reform', 'TIMING_LATER');
  return decide('keep', 'ALL_FIT');
}

// CLASSIFY-MAP 路由表：只按标签组合推动作提案（不含禁提/屏蔽门禁与冷却，评估集不注入）。
export function contractRoute(labels, { nThreshold = null, feedback = null } = {}) {
  const known = Object.entries(AXES).every(([axis, values]) => values.includes(labels?.[axis]));
  if (!known) return { status: 'pending_confirmation', route: null, actions: [] };
  if (Number.isSafeInteger(nThreshold) && nThreshold > 0 && feedback?.kind === labels.kind &&
    Number.isSafeInteger(feedback.dislikes) && feedback.dislikes >= nThreshold) {
    return { status: 'proposed', route: 'cooldown', actions: ['reduce_quota', 'cooldown'] };
  }
  if (labels.intent === 'inform' && ['news', 'weather'].includes(labels.kind)) return { status: 'proposed', route: 'batch_card', actions: [...ROUTE_ACTIONS.batch_card] };
  if (labels.intent === 'act') return labels.urgency === 'now'
    ? { status: 'proposed', route: 'act_now', actions: [...ROUTE_ACTIONS.act_now] }
    : { status: 'proposed', route: 'act_non_now', actions: [...ROUTE_ACTIONS.act_non_now] };
  if (labels.intent === 'decide') return { status: 'proposed', route: 'question', actions: [...ROUTE_ACTIONS.question] };
  if (labels.intent === 'record') return { status: 'proposed', route: 'record', actions: [...ROUTE_ACTIONS.record] };
  return { status: 'pending_confirmation', route: null, actions: [] };
}

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
function assert(condition, message) {
  if (!condition) throw new TypeError(message);
}
function axesOf(value) {
  return Object.fromEntries(Object.keys(AXES).map((axis) => [axis, value?.[axis] ?? null]));
}

// ---------- 评估集格式校验（runner 与测试共用） ----------
export function validateJudgeDataset(data, name = DATASET_FILES.judge) {
  assert(isPlainObject(data), `${name}: 顶层必须是对象`);
  assert(data.meta?.schema === 'tomorrow-judge-eval-set.v1', `${name}: meta.schema 不符`);
  assert(data.meta?.frozen === true, `${name}: meta.frozen 必须为 true`);
  assert(Array.isArray(data.cases), `${name}: cases 必须是数组`);
  assert(data.cases.length >= 30 && data.cases.length <= 50, `${name}: 样本数须在 30-50，实际 ${data.cases.length}`);
  const ids = new Set();
  const verdictCount = Object.fromEntries(VERDICT_ORDER.map((v) => [v, 0]));
  const importanceCount = Object.fromEntries(IMPORTANCE_ORDER.map((v) => [v, 0]));
  const categoryCount = Object.fromEntries(CATEGORY_ORDER.map((v) => [v, 0]));
  const kindCount = { task: 0, event: 0 };
  const codeCount = Object.fromEntries(Object.keys(CODE_CATEGORY).map((code) => [code, 0]));
  for (const c of data.cases) {
    assert(isPlainObject(c) && typeof c.id === 'string' && c.id, `${name}: 存在缺少字符串 id 的样本`);
    assert(!ids.has(c.id), `${name}: 重复 id ${c.id}`);
    ids.add(c.id);
    const where = `${name}/${c.id}`;
    assert(c.kind === 'task' || c.kind === 'event', `${where}: kind 只能是 task/event`);
    assert(typeof c.text === 'string' && c.text.trim(), `${where}: text 必须是非空字符串`);
    assert(isPlainObject(c.item), `${where}: item 必须是对象`);
    assert(ITEM_CAP_ORDER.includes(c.item.imp), `${where}: item.imp 非法`);
    assert(ITEM_CAP_ORDER.includes(c.item.cap), `${where}: item.cap 非法`);
    assert(ITEM_REL_ORDER.includes(c.item.rel), `${where}: item.rel 非法`);
    assert(Array.isArray(c.item.ctx) && c.item.ctx.length > 0 && c.item.ctx.every((x) => ITEM_CTX.includes(x)), `${where}: item.ctx 非法`);
    assert(isValidParams(c.params), `${where}: params 不是合法四参数`);
    assert(IMPORTANCE_ORDER.includes(c.expectedImportance), `${where}: expectedImportance 非法`);
    assert(isPlainObject(c.expected), `${where}: expected 必须是对象`);
    assert(VERDICT_ORDER.includes(c.expected.verdict), `${where}: expected.verdict 非法`);
    assert(Object.hasOwn(CODE_CATEGORY, c.expected.code), `${where}: expected.code 必须是 judge4 分支理由码`);
    assert(CATEGORY_ORDER.includes(c.expected.category), `${where}: expected.category 非法`);
    assert(c.expected.reasonGroup === REASONS[c.expected.code].group, `${where}: expected.reasonGroup 与理由码目录不一致`);
    // 标签自洽：期望必须能由 INPUT-MAP rev4 真值表独立推出（防止照抄实现或手滑）。
    const derived = contractVerdict(c.item, c.params, c.expectedImportance);
    assert(JSON.stringify(derived) === JSON.stringify(c.expected), `${where}: 期望与 INPUT-MAP rev4 真值表不一致 ${JSON.stringify(derived)}`);
    // item.imp 代表上游规则标签：legacy 模式只把 high 当 important，保证 unknown 样本的 legacy 差异是设计出来的。
    if (c.expectedImportance === 'important') assert(c.item.imp === 'high', `${where}: important 样本 item.imp 应为 high`);
    if (c.expectedImportance !== 'important') assert(c.item.imp !== 'high', `${where}: 非 important 样本 item.imp 不应为 high`);
    verdictCount[c.expected.verdict] += 1;
    importanceCount[c.expectedImportance] += 1;
    categoryCount[c.expected.category] += 1;
    kindCount[c.kind] += 1;
    codeCount[c.expected.code] = (codeCount[c.expected.code] || 0) + 1;
  }
  assert(VERDICT_ORDER.every((v) => verdictCount[v] > 0), `${name}: 必须覆盖 4 种 verdict`);
  assert(IMPORTANCE_ORDER.every((v) => importanceCount[v] > 0), `${name}: 必须覆盖 important/not_important/unknown 三种重要度`);
  return {
    cases: data.cases.length,
    verdicts: verdictCount,
    importances: importanceCount,
    categories: categoryCount,
    kinds: kindCount,
    codes: codeCount,
    unknownImportanceCases: importanceCount.unknown,
  };
}

export function validateClassifyDataset(data, name = DATASET_FILES.classify) {
  assert(isPlainObject(data), `${name}: 顶层必须是对象`);
  assert(data.meta?.schema === 'tomorrow-classify-eval-set.v1', `${name}: meta.schema 不符`);
  assert(data.meta?.frozen === true, `${name}: meta.frozen 必须为 true`);
  assert(Array.isArray(data.cases), `${name}: cases 必须是数组`);
  assert(data.cases.length >= 30 && data.cases.length <= 50, `${name}: 样本数须在 30-50，实际 ${data.cases.length}`);
  const ids = new Set();
  const blocks = { material: [], contract: [] };
  for (const c of data.cases) {
    assert(isPlainObject(c) && typeof c.id === 'string' && c.id, `${name}: 存在缺少字符串 id 的样本`);
    assert(!ids.has(c.id), `${name}: 重复 id ${c.id}`);
    ids.add(c.id);
    const where = `${name}/${c.id}`;
    assert(c.block === 'material' || c.block === 'contract', `${where}: block 只能是 material/contract`);
    assert(isPlainObject(c.expected), `${where}: expected 必须是对象`);
    for (const axis of Object.keys(AXES)) {
      const value = c.expected[axis];
      assert(value === UNKNOWN || AXES[axis].includes(value), `${where}: expected.${axis} 非法 (${value})`);
    }
    if (c.block === 'material') {
      assert(typeof c.text === 'string' && c.text.trim(), `${where}: material.text 必须非空`);
      blocks.material.push(c);
    } else {
      assert(isPlainObject(c.input), `${where}: contract.input 必须是对象`);
      assert(isPlainObject(c.expectedRoute), `${where}: contract.expectedRoute 必须是对象`);
      assert(['proposed', 'pending_confirmation', 'blocked'].includes(c.expectedRoute.status), `${where}: expectedRoute.status 非法`);
      assert(Array.isArray(c.expectedRoute.actions), `${where}: expectedRoute.actions 必须是数组`);
      const derived = contractRoute(c.expected);
      assert(JSON.stringify(derived) === JSON.stringify({ status: c.expectedRoute.status, route: c.expectedRoute.route, actions: c.expectedRoute.actions }), `${where}: expectedRoute 与 CLASSIFY-MAP 路由表不一致 ${JSON.stringify(derived)}`);
      blocks.contract.push(c);
    }
  }
  // material 必须覆盖 5 域 × 8 类型 × 4 意图 × 4 紧迫的每个取值（unknown 单独出现也算覆盖不足）。
  const coverage = {};
  for (const axis of Object.keys(AXES)) {
    const seen = new Set(blocks.material.map((c) => c.expected[axis]));
    const missing = AXES[axis].filter((value) => !seen.has(value));
    assert(missing.length === 0, `${name}: material 未覆盖 ${axis} 取值 ${missing.join('/')}`);
    coverage[axis] = Object.fromEntries(AXES[axis].map((value) => [value, blocks.material.filter((c) => c.expected[axis] === value).length]));
  }
  assert(blocks.contract.length >= 8, `${name}: contract 样本过少`);
  return {
    cases: data.cases.length,
    blocks: { material: blocks.material.length, contract: blocks.contract.length },
    materialCoverage: coverage,
    unknownAxes: blocks.material.reduce((n, c) => n + Object.keys(AXES).filter((axis) => c.expected[axis] === UNKNOWN).length, 0),
  };
}

// ---------- 指标 ----------
function metricsFor(rows, labels) {
  const confusion = {};
  for (const expected of labels) {
    confusion[expected] = {};
    for (const predicted of labels) confusion[expected][predicted] = 0;
  }
  let correct = 0;
  for (const row of rows) {
    assert(labels.includes(row.expected) && labels.includes(row.actual), `指标输入出现未登记标签 ${row.expected}->${row.actual}`);
    confusion[row.expected][row.actual] += 1;
    if (row.expected === row.actual) correct += 1;
  }
  const perClass = {};
  for (const label of labels) {
    const support = rows.filter((row) => row.expected === label).length;
    const predicted = rows.filter((row) => row.actual === label).length;
    const hit = rows.filter((row) => row.expected === label && row.actual === label).length;
    perClass[label] = {
      support,
      predicted,
      correct: hit,
      recall: support ? hit / support : null,
      precision: predicted ? hit / predicted : null,
    };
  }
  return { total: rows.length, correct, accuracy: rows.length ? correct / rows.length : null, confusion, perClass };
}

function judgeModeOptions(mode, text) {
  return mode === 'tristate' ? { importanceMode: 'tristate', text } : { importanceMode: 'legacy' };
}

function predictionOf(c, mode, { impl = judge4, importance = importanceOf } = {}) {
  const options = judgeModeOptions(mode, c.text);
  const result = impl(c.item, c.params, options);
  assert(isPlainObject(result), `${c.id}/${mode}: 判断实现未返回对象`);
  assert(VERDICT_ORDER.includes(result.verdict), `${c.id}/${mode}: 判断实现返回非法 verdict ${result?.verdict}`);
  const actualImportance = result.importance ?? importance(c.item, options);
  const category = CODE_CATEGORY[result.code] ?? null;
  const reasonGroup = Object.hasOwn(REASONS, result.code) ? REASONS[result.code].group : null;
  return { verdict: result.verdict, code: result.code, category, reasonGroup, importance: actualImportance };
}

function diagnosisOf(c, mode, actual) {
  if (actual.importance !== c.expectedImportance) {
    if (mode === 'legacy' && c.expectedImportance === 'unknown') return 'legacy_has_no_third_state';
    return 'importance_extraction_mismatch';
  }
  if (actual.verdict !== c.expected.verdict) return 'verdict_branch_mismatch';
  return 'reason_category_mismatch';
}

const CODE_LABELS = Object.freeze([...Object.keys(CODE_CATEGORY), 'unknown_code']);
const CATEGORY_LABELS = Object.freeze([...CATEGORY_ORDER, 'unclassified']);

export function runJudgeEval(dataset, { impl = judge4, importance = importanceOf } = {}) {
  validateJudgeDataset(dataset);
  const rowsByMode = {};
  const modes = {};
  for (const mode of MODE_ORDER) {
    const rows = [];
    const errors = [];
    for (const c of dataset.cases) {
      const actual = predictionOf(c, mode, { impl, importance });
      const mismatched = {
        verdict: actual.verdict !== c.expected.verdict,
        code: actual.code !== c.expected.code,
        category: actual.category !== c.expected.category,
        importance: actual.importance !== c.expectedImportance,
      };
      rows.push({ id: c.id, expected: c.expected, expectedImportance: c.expectedImportance, actual, mismatched });
      if (Object.values(mismatched).some(Boolean)) {
        errors.push({
          id: c.id,
          kind: c.kind,
          text: c.text,
          mode,
          expected: {
            verdict: c.expected.verdict,
            code: c.expected.code,
            category: c.expected.category,
            importance: c.expectedImportance,
          },
          actual: {
            verdict: actual.verdict,
            code: actual.code,
            category: actual.category,
            importance: actual.importance,
          },
          mismatched,
          diagnosis: diagnosisOf(c, mode, actual),
          why: c.why,
        });
      }
    }
    rowsByMode[mode] = rows;
    const verdictMetrics = metricsFor(rows.map((row) => ({ expected: row.expected.verdict, actual: row.actual.verdict })), VERDICT_ORDER);
    const codeMetrics = metricsFor(rows.map((row) => ({
      expected: row.expected.code,
      actual: CODE_LABELS.includes(row.actual.code) ? row.actual.code : 'unknown_code',
    })), CODE_LABELS);
    const categoryMetrics = metricsFor(rows.map((row) => ({
      expected: row.expected.category,
      actual: row.actual.category ?? 'unclassified',
    })), CATEGORY_LABELS);
    const importanceMetrics = metricsFor(rows.map((row) => ({ expected: row.expectedImportance, actual: row.actual.importance })), IMPORTANCE_ORDER);
    modes[mode] = {
      mode,
      evaluated: rows.length,
      verdictAccuracy: verdictMetrics.accuracy,
      codeAccuracy: codeMetrics.accuracy,
      categoryAccuracy: categoryMetrics.accuracy,
      importanceAccuracy: importanceMetrics.accuracy,
      perVerdict: verdictMetrics.perClass,
      confusion: verdictMetrics.confusion,
      importanceConfusion: importanceMetrics.confusion,
      errors,
    };
  }
  const comparison = { improvements: [], regressions: [], sameCorrect: 0, sameWrong: 0, verdictChanges: [] };
  for (const c of dataset.cases) {
    const legacyRow = rowsByMode.legacy.find((row) => row.id === c.id);
    const tristateRow = rowsByMode.tristate.find((row) => row.id === c.id);
    const legacyCorrect = !legacyRow.mismatched.verdict;
    const tristateCorrect = !tristateRow.mismatched.verdict;
    if (legacyCorrect && tristateCorrect) comparison.sameCorrect += 1;
    else if (!legacyCorrect && !tristateCorrect) comparison.sameWrong += 1;
    else if (!legacyCorrect && tristateCorrect) comparison.improvements.push(c.id);
    else comparison.regressions.push(c.id);
    if (legacyRow.actual.verdict !== tristateRow.actual.verdict) {
      comparison.verdictChanges.push({ id: c.id, legacy: legacyRow.actual.verdict, tristate: tristateRow.actual.verdict });
    }
  }
  return {
    modes,
    comparison,
    coverage: validateJudgeDataset(dataset),
  };
}

export function runClassifyEval(dataset, { classify = classifyItem, route = routeClassification } = {}) {
  validateClassifyDataset(dataset);
  const materialCases = dataset.cases.filter((c) => c.block === 'material');
  const contractCases = dataset.cases.filter((c) => c.block === 'contract');

  const materialRows = materialCases.map((c) => {
    const actual = classify({ text: c.text });
    const actualLabels = axesOf(actual);
    const mismatchedAxes = Object.keys(AXES).filter((axis) => actualLabels[axis] !== c.expected[axis]);
    return { id: c.id, text: c.text, expected: c.expected, actual: actualLabels, mismatchedAxes };
  });
  const materialPerAxis = {};
  for (const axis of Object.keys(AXES)) {
    materialPerAxis[axis] = metricsFor(
      materialRows.map((row) => ({ expected: row.expected[axis], actual: row.actual[axis] })),
      [...AXES[axis], UNKNOWN],
    );
  }
  const materialAxisCorrect = materialRows.reduce((sum, row) => sum + Object.keys(AXES).length - row.mismatchedAxes.length, 0);
  const material = {
    mode: 'text_only',
    evaluated: materialRows.length,
    axisAccuracy: materialRows.length ? materialAxisCorrect / (materialRows.length * Object.keys(AXES).length) : null,
    exactMatch: materialRows.length ? materialRows.filter((row) => row.mismatchedAxes.length === 0).length / materialRows.length : null,
    exactMatchCount: materialRows.filter((row) => row.mismatchedAxes.length === 0).length,
    perAxis: Object.fromEntries(Object.keys(AXES).map((axis) => [axis, {
      accuracy: materialPerAxis[axis].accuracy,
      perLabel: materialPerAxis[axis].perClass,
      confusion: materialPerAxis[axis].confusion,
    }])),
    errors: materialRows.filter((row) => row.mismatchedAxes.length).map((row) => ({
      id: row.id,
      text: row.text,
      expected: row.expected,
      actual: row.actual,
      mismatchedAxes: row.mismatchedAxes,
    })),
  };

  const contractRows = contractCases.map((c) => {
    const actual = classify(c.input);
    const actualLabels = axesOf(actual);
    const mismatchedAxes = Object.keys(AXES).filter((axis) => actualLabels[axis] !== c.expected[axis]);
    const actualRoute = route(actual);
    const routeMatches = actualRoute?.status === c.expectedRoute.status &&
      (actualRoute?.route ?? null) === c.expectedRoute.route &&
      JSON.stringify(actualRoute?.actions ?? null) === JSON.stringify(c.expectedRoute.actions);
    return { id: c.id, expected: c.expected, actual: actualLabels, mismatchedAxes, expectedRoute: c.expectedRoute, actualRoute, routeMatches };
  });
  const contractPerAxis = {};
  for (const axis of Object.keys(AXES)) {
    contractPerAxis[axis] = metricsFor(
      contractRows.map((row) => ({ expected: row.expected[axis], actual: row.actual[axis] })),
      [...AXES[axis], UNKNOWN],
    );
  }
  const contractLabelCorrect = contractRows.reduce((sum, row) => sum + Object.keys(AXES).length - row.mismatchedAxes.length, 0);
  const contract = {
    mode: 'supplied',
    evaluated: contractRows.length,
    labelAccuracy: contractRows.length ? contractLabelCorrect / (contractRows.length * Object.keys(AXES).length) : null,
    exactMatch: contractRows.length ? contractRows.filter((row) => row.mismatchedAxes.length === 0).length / contractRows.length : null,
    exactMatchCount: contractRows.filter((row) => row.mismatchedAxes.length === 0).length,
    routeAccuracy: contractRows.length ? contractRows.filter((row) => row.routeMatches).length / contractRows.length : null,
    perAxis: Object.fromEntries(Object.keys(AXES).map((axis) => [axis, {
      accuracy: contractPerAxis[axis].accuracy,
      perLabel: contractPerAxis[axis].perClass,
      confusion: contractPerAxis[axis].confusion,
    }])),
    errors: contractRows.filter((row) => row.mismatchedAxes.length || !row.routeMatches).map((row) => ({
      id: row.id,
      expected: row.expected,
      actual: row.actual,
      mismatchedAxes: row.mismatchedAxes,
      expectedRoute: row.expectedRoute,
      actualRoute: { status: row.actualRoute?.status ?? null, route: row.actualRoute?.route ?? null, actions: row.actualRoute?.actions ?? null },
      routeMatches: row.routeMatches,
    })),
  };

  return { material, contract, coverage: validateClassifyDataset(dataset) };
}

export function buildReport({
  datasets = loadDatasets(),
  judgeImpl = judge4,
  importanceImpl = importanceOf,
  classifyImpl = classifyItem,
  routeImpl = routeClassification,
} = {}) {
  const judge = runJudgeEval(datasets.judge.data, { impl: judgeImpl, importance: importanceImpl });
  const classify = runClassifyEval(datasets.classify.data, { classify: classifyImpl, route: routeImpl });
  return {
    schema: REPORT_SCHEMA,
    generatedAt: REPORT_GENERATED_AT,
    datasets: {
      judge: {
        file: datasets.judge.file,
        sha256: datasets.judge.sha256,
        cases: datasets.judge.data.cases.length,
        schema: datasets.judge.data.meta.schema,
        createdAt: datasets.judge.data.meta.createdAt,
      },
      classify: {
        file: datasets.classify.file,
        sha256: datasets.classify.sha256,
        cases: datasets.classify.data.cases.length,
        schema: datasets.classify.data.meta.schema,
        createdAt: datasets.classify.data.meta.createdAt,
      },
    },
    judge: {
      contractRef: datasets.judge.data.meta.contract,
      modes: judge.modes,
      comparison: judge.comparison,
      coverage: judge.coverage,
    },
    classify: {
      contractRef: datasets.classify.data.meta.contract,
      material: classify.material,
      contract: classify.contract,
      coverage: classify.coverage,
    },
  };
}

export function serializeReport(report) {
  return JSON.stringify(report, null, 2) + '\n';
}

// ---------- 候选注入（基线/候选同集对照） ----------
export async function loadCandidate(modulePath) {
  const resolved = path.resolve(modulePath);
  assert(existsSync(resolved), `候选模块不存在: ${resolved}`);
  const module = await import(pathToFileURL(resolved).href);
  const candidate = {
    judge4: typeof module.judge4 === 'function' ? module.judge4 : null,
    importanceOf: typeof module.importanceOf === 'function' ? module.importanceOf : null,
    classifyItem: typeof module.classifyItem === 'function' ? module.classifyItem : null,
    routeClassification: typeof module.routeClassification === 'function' ? module.routeClassification : null,
  };
  assert(candidate.judge4 || candidate.classifyItem, '候选模块必须导出 judge4 或 classifyItem 函数');
  return candidate;
}

// ---------- CLI ----------
export function summaryOf(report) {
  return {
    judge: {
      legacyVerdictAccuracy: report.judge.modes.legacy.verdictAccuracy,
      tristateVerdictAccuracy: report.judge.modes.tristate.verdictAccuracy,
      tristateImprovements: report.judge.comparison.improvements.length,
      tristateRegressions: report.judge.comparison.regressions.length,
    },
    classify: {
      materialExactMatch: report.classify.material.exactMatch,
      materialAxisAccuracy: report.classify.material.axisAccuracy,
      contractExactMatch: report.classify.contract.exactMatch,
      contractLabelAccuracy: report.classify.contract.labelAccuracy,
      contractRouteAccuracy: report.classify.contract.routeAccuracy,
    },
  };
}

export async function main(argv = process.argv.slice(2)) {
  const options = {};
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (flag === '--force') { options.force = true; continue; }
    if ((flag === '--out' || flag === '--candidate') && argv[i + 1] !== undefined) {
      options[flag.slice(2)] = argv[i + 1];
      i += 1;
      continue;
    }
    throw new Error('用法: node server/tomorrow/evals/runner.mjs [--out <path> [--force]] [--candidate <module.mjs>]');
  }
  let overrides = {};
  if (options.candidate) {
    const candidate = await loadCandidate(options.candidate);
    overrides = {
      judgeImpl: candidate.judge4 ?? judge4,
      importanceImpl: candidate.importanceOf ?? importanceOf,
      classifyImpl: candidate.classifyItem ?? classifyItem,
      routeImpl: candidate.routeClassification ?? routeClassification,
    };
  }
  const report = buildReport({ datasets: loadDatasets(), ...overrides });
  const reportText = serializeReport(report);
  if (options.out) {
    const target = path.resolve(options.out);
    if (existsSync(target) && !options.force) throw new Error(`报告已存在，需 --force 才覆盖: ${target}`);
    writeFileSync(target, reportText, 'utf8');
    process.stdout.write(JSON.stringify({ written: target, ...summaryOf(report) }) + '\n');
    return report;
  }
  process.stdout.write(reportText);
  return report;
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  main().catch((error) => {
    process.stderr.write(String(error?.message ?? error) + '\n');
    process.exitCode = 1;
  });
}
