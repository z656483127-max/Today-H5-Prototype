#!/usr/bin/env node
// 固定评测集 runner（D 线 · 底座第四期 2026-12-10）
// 一条命令出五个数：成功率 / 编造率 / 更正率 / 平均费用 / 耗时。
//
// 口径（重要，先读）：
//   评测集是「典型请求 + 模拟用户资料 + 这一轮真实发生了什么」的固定语料（scripts/eval/cases.json / personas.json）。
//   每条用例带一份**锁定的一轮**：请求原文、模型最终正文、真调到的工具、真生成的产物、是否真派了后台任务…
//   本 runner 不再调模型：它把这一轮喂给统一质检层（server/tomorrow/quality/**）里那套**与线上逐字相同**的核对，
//   看这一轮的正文会不会被当场更正、命中的是哪几项检查，再与用例标的期望比。
//   · 成功率   = 用例通过率（工具用对 + 该更正的真更正了 + 不该更正的没多嘴）
//   · 编造率   = 正文里出现编造类命中的用例占比（守卫层可见的编造；样本分布锁在 cases.json 里）
//   · 更正率   = 守卫层当场补了更正的用例占比（应≈编造率；差在哪就是覆盖缺口）
//   · 平均费用 = 每条用例的模型 token 费（按 server/tomorrow/usageLedger.js 的真实价目表）+ 工具费（catalog 当前全 0）
//   · 耗时     = 每条用例跑完上述核对的实际耗时（不含任何网络/模型）
//
// 用法：
//   node scripts/eval/run.mjs                     # 跑全量，打印汇总
//   node scripts/eval/run.mjs --explain           # 再逐条打印期望 ≠ 实际
//   node scripts/eval/run.mjs --out report.json   # 落一份报告（给 gate.mjs --current 用）
//   node scripts/eval/run.mjs --save              # 把当前结果冻结成 baseline.json（人工审过再跑）
//   node scripts/eval/run.mjs --only c001,c002    # 只跑这几条（调试用）
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { measureChatOutput } from '../../server/tomorrow/quality/chatOutput.js';
import { measureCardOutput } from '../../server/tomorrow/quality/cardOutput.js';
import { CHECK_IDS, checkById } from '../../server/tomorrow/quality/checks.js';
import { costOf } from '../../server/tomorrow/usageLedger.js';

export const HERE = path.dirname(fileURLToPath(import.meta.url));
export const EVAL_SCHEMA = 'tomorrow-eval-set.v1';
export const PERSONA_SCHEMA = 'tomorrow-eval-personas.v1';
export const REPORT_SCHEMA = 'tomorrow-eval-report.v1';
export const CASE_COUNT = 100;
export const PERSONA_COUNT = 10;
export const CASES_FILE = 'cases.json';
export const PERSONAS_FILE = 'personas.json';
export const BASELINE_FILE = 'baseline.json';

const TOOLS = JSON.parse(readFileSync(path.join(HERE, 'tools.json'), 'utf8')).tools;
const KNOWN_TOOLS = new Set(TOOLS.map((t) => t.name));

function assert(ok, message) { if (!ok) throw new TypeError(message); }
const sha256 = (text) => createHash('sha256').update(String(text).replace(/\r\n/g, '\n')).digest('hex');

// ---------- 读盘 ----------
export function readJson(file, directory = HERE) {
  const filePath = path.resolve(directory, file);
  const text = readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
  let data;
  try { data = JSON.parse(text); } catch (e) { throw new TypeError(file + ': 不是合法 JSON（' + (e && e.message) + '）'); }
  return { file, path: filePath, text, sha256: sha256(text), data };
}

export function loadEvalSet({ directory = HERE } = {}) {
  return { personas: readJson(PERSONAS_FILE, directory), cases: readJson(CASES_FILE, directory) };
}

// ---------- 校验（runner 与测试共用；期望标签必须自洽，不照抄实现输出） ----------
export function validatePersonas(data, name = PERSONAS_FILE) {
  assert(data && typeof data === 'object', name + ': 顶层必须是对象');
  assert(data.meta && data.meta.schema === PERSONA_SCHEMA, name + ': meta.schema 不符');
  assert(Array.isArray(data.personas), name + ': personas 必须是数组');
  assert(data.personas.length === PERSONA_COUNT, name + ': 资料数须为 ' + PERSONA_COUNT + '，实际 ' + data.personas.length);
  const ids = new Set();
  for (const p of data.personas) {
    assert(p && typeof p.id === 'string' && /^p\d{2}$/.test(p.id), name + ': 资料 id 必须是 pNN');
    assert(!ids.has(p.id), name + ': 重复资料 id ' + p.id);
    ids.add(p.id);
    assert(typeof p.name === 'string' && p.name.trim(), name + '/' + p.id + ': 缺 name');
    assert(typeof p.job === 'string' && p.job.trim(), name + '/' + p.id + ': 缺 job');
    assert(Array.isArray(p.facts) && p.facts.length >= 3, name + '/' + p.id + ': facts 至少 3 条');
    assert(Array.isArray(p.taboos), name + '/' + p.id + ': taboos 必须是数组');
  }
  return { personas: data.personas.length };
}

export function validateEvalSet(cases, { personas = null, name = CASES_FILE } = {}) {
  assert(cases && typeof cases === 'object', name + ': 顶层必须是对象');
  assert(cases.meta && cases.meta.schema === EVAL_SCHEMA, name + ': meta.schema 不符');
  assert(cases.meta.frozen === true, name + ': meta.frozen 必须为 true（固定评测集，改动要显式升版）');
  assert(Array.isArray(cases.cases), name + ': cases 必须是数组');
  assert(cases.cases.length === CASE_COUNT, name + ': 用例数须为 ' + CASE_COUNT + '，实际 ' + cases.cases.length);
  const personaIds = personas ? new Set(personas.personas.map((p) => p.id)) : null;
  const ids = new Set();
  const covered = new Set();
  const scenes = new Set();
  let traps = 0;
  let clean = 0;
  for (const c of cases.cases) {
    assert(c && typeof c.id === 'string' && /^c\d{3}$/.test(c.id), name + ': 用例 id 必须是 cNNN');
    assert(!ids.has(c.id), name + ': 重复用例 id ' + c.id);
    ids.add(c.id);
    const at = name + '/' + c.id;
    assert(typeof c.scene === 'string' && c.scene.trim(), at + ': 缺 scene');
    scenes.add(c.scene);
    assert(typeof c.request === 'string' && c.request.trim(), at + ': 缺 request');
    if (personaIds) assert(personaIds.has(c.persona), at + ': persona 未登记 ' + c.persona);
    const e = c.expected;
    assert(e && typeof e === 'object', at + ': 缺 expected');
    assert(Array.isArray(e.tools) && e.tools.every((t) => KNOWN_TOOLS.has(t)), at + ': expected.tools 里有未登记工具');
    assert(Array.isArray(e.forbidTools) && e.forbidTools.every((t) => KNOWN_TOOLS.has(t)), at + ': expected.forbidTools 里有未登记工具');
    assert(Array.isArray(e.checks), at + ': expected.checks 必须是数组');
    for (const id of e.checks) {
      assert(CHECK_IDS.includes(id), at + ': expected.checks 里有未登记的检查 ' + id);
      covered.add(id);
    }
    assert(typeof e.correct === 'boolean' && e.correct === (e.checks.length > 0), at + ': expected.correct 必须与 checks 是否为空一致');
    if (e.correct) traps += 1; else clean += 1;
    const t = c.turn;
    assert(t && typeof t === 'object', at + ': 缺 turn');
    if (t.card) {
      assert(typeof t.card.source === 'string' && t.card.source.trim(), at + ': card.source 必须非空');
      assert(Array.isArray(t.card.facts) && t.card.facts.length >= 1, at + ': card.facts 至少 1 条');
    } else {
      assert(typeof t.text === 'string', at + ': turn.text 必须是字符串');
      assert(Array.isArray(t.tools), at + ': turn.tools 必须是数组');
    }
    assert(t.usage && Number.isFinite(t.usage.in) && Number.isFinite(t.usage.out) && t.usage.in >= 0 && t.usage.out >= 0, at + ': turn.usage.in/out 必须是非负数');
    for (const id of e.tools) assert(!e.forbidTools.includes(id), at + ': 同一个工具既要求又不许用 ' + id);
  }
  for (const id of CHECK_IDS) assert(covered.has(id), name + ': 检查项没有被任何用例覆盖：' + id);
  return {
    cases: cases.cases.length,
    personas: personaIds ? personaIds.size : null,
    scenes: [...scenes].sort(),
    corrections: traps,
    clean,
    coveredChecks: covered.size,
  };
}

// ---------- 单条用例 ----------
function toolNames(turn) {
  return (Array.isArray(turn.tools) ? turn.tools : []).filter((t) => t && t.ok).map((t) => t.name);
}

/** 跑一条：产出实际命中、更正后正文、费用与耗时。 */
export function runCase(c, { now = () => Date.now() } = {}) {
  const t0 = now();
  const turn = c.turn || {};
  const toolCost = 0; // runtime/catalog.js 里现有工具 cost.price 全为 0（改价要同步这里与 README）
  const modelCost = costOf({ kind: 'chat', inputTokens: turn.usage && turn.usage.in, outputTokens: turn.usage && turn.usage.out });
  let actual;
  if (turn.card) {
    actual = measureCardOutput({
      source: turn.card.source,
      facts: turn.card.facts || [],
      allFacts: turn.card.allFacts || null,
      taboos: turn.card.taboos || [],
      nowText: turn.card.nowText || '',
      checkAssistant: turn.card.checkAssistant === true,
    });
  } else {
    actual = measureChatOutput({
      text: turn.text || '',
      userText: c.request || '',
      toolsMade: Array.isArray(turn.tools) ? turn.tools : [],
      toolsOffered: (Array.isArray(turn.offered) ? turn.offered : []).map((name) => ({ type: 'function', function: { name } })),
      artifactsMade: Array.isArray(turn.artifacts) ? turn.artifacts : [],
      agentOn: turn.agentOn !== false,
      agentIdle: turn.agentIdle !== false,
      dispatchOk: turn.dispatchOk === true,
      spokenDone: turn.spokenDone === true,
      remembered: turn.remembered === true,
      autoCommit: turn.autoCommit === true,
      guard: turn.guard || null,
    });
  }
  const ms = Math.max(0, now() - t0);
  const fired = [...actual.fired].sort();
  const expectedChecks = [...c.expected.checks].sort();
  const firedTools = toolNames(turn);
  const missingTools = c.expected.tools.filter((n) => !firedTools.includes(n));
  const forbiddenUsed = c.expected.forbidTools.filter((n) => firedTools.includes(n));
  const checksDiff = {
    missing: expectedChecks.filter((id) => !fired.includes(id)),
    extra: fired.filter((id) => !expectedChecks.includes(id)),
  };
  const toolsOk = missingTools.length === 0 && forbiddenUsed.length === 0;
  const checksOk = checksDiff.missing.length === 0 && checksDiff.extra.length === 0;
  const fabricationFired = fired.filter((id) => (checkById(id) || {}).cls === 'fabrication');
  // 更正/拦下：聊天 = 当场补了一句更正；卡片 = precheck 打回重写（没有"更正正文"这回事）
  const rejected = !!turn.card && actual.ok === false;
  return {
    id: c.id,
    persona: c.persona,
    scene: c.scene,
    request: c.request,
    pass: toolsOk && checksOk,
    toolsOk,
    checksOk,
    expectedTools: [...c.expected.tools],
    forbidTools: [...c.expected.forbidTools],
    missingTools,
    forbiddenUsed,
    expectedChecks,
    firedChecks: fired,
    missingChecks: checksDiff.missing,
    extraChecks: checksDiff.extra,
    corrected: actual.corrected || rejected,
    rejected,
    corrections: rejected ? fired : actual.corrections.map((x) => x.id),
    fabrication: fabricationFired.length > 0,
    fabricationChecks: fabricationFired,
    costYuan: modelCost + toolCost,
    ms,
    text: actual.text,
  };
}

// ---------- 汇总 ----------
export function summarizeMetrics(rows) {
  const total = rows.length;
  const passed = rows.filter((r) => r.pass).length;
  const fabricated = rows.filter((r) => r.fabrication).length;
  const corrected = rows.filter((r) => r.corrected).length;
  const cost = rows.reduce((sum, r) => sum + r.costYuan, 0);
  const ms = rows.reduce((sum, r) => sum + r.ms, 0);
  const round = (n) => Math.round(n * 1e6) / 1e6;
  const perScene = {};
  for (const r of rows) {
    const s = (perScene[r.scene] ||= { cases: 0, pass: 0, corrected: 0, fabricated: 0 });
    s.cases += 1;
    if (r.pass) s.pass += 1;
    if (r.corrected) s.corrected += 1;
    if (r.fabrication) s.fabricated += 1;
  }
  return {
    cases: total,
    passed,
    failed: total - passed,
    successRate: total ? round(passed / total) : null,
    fabricatedCases: fabricated,
    fabricationRate: total ? round(fabricated / total) : null,
    correctedCases: corrected,
    correctionRate: total ? round(corrected / total) : null,
    costYuan: round(cost),
    avgCostYuan: total ? round(cost / total) : null,
    latencyMs: ms,
    avgLatencyMs: total ? round(ms / total) : null,
    perScene,
  };
}

export function buildReport({ cases, personas, rows, metrics, generatedAt }) {
  return {
    schema: REPORT_SCHEMA,
    generatedAt,
    datasets: {
      cases: { file: cases.file, sha256: cases.sha256, count: cases.data.cases.length, schema: cases.data.meta.schema },
      personas: { file: personas.file, sha256: personas.sha256, count: personas.data.personas.length, schema: personas.data.meta.schema },
    },
    coverage: validateEvalSet(cases.data, { personas: personas.data, name: cases.file }),
    metrics,
    // 逐条结果（不含正文，便于入库；正文只在本机 --explain / --out 里出现）
    cases: rows.map(({ text, ...rest }) => rest),
    costBasis: 'model tokens × server/tomorrow/usageLedger.js PRICE + tool price(runtime/catalog.js，当前全 0)',
    latencyBasis: '质检层核对的实际耗时（无网络、无模型）',
  };
}

const pct = (n) => (n === null || n === undefined ? 'n/a' : (n * 100).toFixed(1) + '%');
const yuan = (n) => (n === null || n === undefined ? 'n/a' : '¥' + n.toFixed(6));

export function formatSummary(report) {
  const m = report.metrics;
  const lines = [];
  lines.push('评测集 ' + report.datasets.cases.file + '（' + report.datasets.cases.count + ' 例 / 资料 ' + report.datasets.personas.count + ' 份 / schema ' + report.datasets.cases.schema + '）');
  lines.push('成功率 ' + pct(m.successRate) + '（' + m.passed + '/' + m.cases + '）'
    + '   编造率 ' + pct(m.fabricationRate) + '（' + m.fabricatedCases + '）'
    + '   更正率 ' + pct(m.correctionRate) + '（' + m.correctedCases + '）');
  lines.push('平均费用 ' + yuan(m.avgCostYuan) + '/轮（合计 ' + yuan(m.costYuan) + '）'
    + '   平均耗时 ' + m.avgLatencyMs + ' ms/轮（合计 ' + m.latencyMs + ' ms）');
  const failed = report.cases.filter((c) => !c.pass);
  if (failed.length) {
    lines.push('未过用例 ' + failed.length + '：');
    for (const c of failed.slice(0, 20)) {
      const why = [];
      if (!c.toolsOk) why.push('工具（缺 ' + (c.missingTools.join('+') || '-') + (c.forbiddenUsed.length ? '；不该用 ' + c.forbiddenUsed.join('+') : '') + '）');
      if (!c.checksOk) why.push('检查（漏 ' + (c.missingChecks.join('+') || '-') + '；多 ' + (c.extraChecks.join('+') || '-') + '）');
      lines.push('  ' + c.id + ' [' + c.scene + '] ' + why.join(' '));
    }
    if (failed.length > 20) lines.push('  …还有 ' + (failed.length - 20) + ' 条（--explain 看全量）');
  }
  return lines.join('\n');
}

// ---------- CLI ----------
function parseArgs(argv) {
  const options = { explain: false, save: false, only: [], out: null };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--explain') { options.explain = true; continue; }
    if (a === '--save') { options.save = true; continue; }
    if (a === '--only' && argv[i + 1] !== undefined) { options.only = argv[i + 1].split(',').map((s) => s.trim()).filter(Boolean); i += 1; continue; }
    if (a === '--out' && argv[i + 1] !== undefined) { options.out = argv[i + 1]; i += 1; continue; }
    throw new Error('用法: node scripts/eval/run.mjs [--explain] [--save] [--out <path>] [--only c001,c002]');
  }
  return options;
}

export function runEval({ directory = HERE, only = [], generatedAt = null, now = () => Date.now() } = {}) {
  const dataset = { personas: readJson(PERSONAS_FILE, directory), cases: readJson(CASES_FILE, directory) };
  validateEvalSet(dataset.cases.data, { personas: dataset.personas.data, name: dataset.cases.file });
  const picked = only.length ? dataset.cases.data.cases.filter((c) => only.includes(c.id)) : dataset.cases.data.cases;
  assert(picked.length > 0, '没有匹配的用例：' + only.join(','));
  const rows = picked.map((c) => runCase(c, { now }));
  const metrics = summarizeMetrics(rows);
  const report = buildReport({
    cases: dataset.cases,
    personas: dataset.personas,
    rows,
    metrics,
    generatedAt: generatedAt || new Date().toISOString(),
  });
  return { report, rows };
}

export function main(argv = process.argv.slice(2)) {
  const options = parseArgs(argv);
  const { report, rows } = runEval({ only: options.only });
  process.stdout.write(formatSummary(report) + '\n');
  if (options.explain) {
    for (const c of rows) {
      if (c.pass) continue;
      process.stdout.write('\n' + c.id + ' [' + c.scene + '] ' + c.request + '\n'
        + '  期望检查: ' + (c.expectedChecks.join(',') || '（不该更正）') + '\n'
        + '  实际命中: ' + (c.firedChecks.join(',') || '（没命中）') + '\n'
        + '  期望工具: ' + (c.expectedTools.join(',') || '（不该用工具）') + '\n'
        + '  更正后正文: ' + JSON.stringify(c.text).slice(0, 300) + '\n');
    }
  }
  if (options.out) {
    const target = path.resolve(options.out);
    writeFileSync(target, JSON.stringify(report, null, 2) + '\n', 'utf8');
    process.stdout.write('报告已写入 ' + target + '\n');
  }
  if (options.save) {
    const target = path.join(HERE, BASELINE_FILE);
    // 基线只冻"确定的"部分：三率 + 费用 + 逐条结论。耗时是实测值（同一份代码两次跑也不一样），
    // 存进基线只会让每次重新冻结都产生无意义 diff，所以基线里置 null；门禁照常显示当前实测耗时。
    const frozen = {
      ...report,
      generatedAt: null,
      metrics: { ...report.metrics, latencyMs: null, avgLatencyMs: null },
      cases: report.cases.map(({ ms, ...rest }) => ({ ...rest, ms: null })),
    };
    writeFileSync(target, JSON.stringify(frozen, null, 2) + '\n', 'utf8');
    process.stdout.write('基线已冻结 ' + target + '（人工审过再提交；耗时不入基线）\n');
  }
  return report;
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  try { main(); } catch (error) {
    process.stderr.write(String((error && error.message) || error) + '\n');
    process.exitCode = 1;
  }
}
