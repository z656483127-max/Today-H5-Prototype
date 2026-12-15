#!/usr/bin/env node
// Today-Align v1 · 内容 & 对齐体检（只读）。
// CLI:
//   node scripts/today-align/audit.mjs --owner beta05 --data <STORE_DATA_DIR> [--base http://127.0.0.1:PORT]
//        [--json <path>] [--strict] [--trend] [--trend-from <prev.json>] [--authn <authn.sqlite>] [--now <ISO>]
//        [--root <repo-root>] [--fixture <fixture.json>] [--quiet]
// 退出码：0 = gate pass；1 = gate fail；2 = 用法/加载错误。非零 = 不达标。
// 只读：文件/SQLite 以只读打开；HTTP 仅 GET + authn/login 建立会话；不写 store、不调用写接口、不触发模型。
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  DEFAULT_ROOT, SCRIPTS_DIR, nowMs, businessDateOf, loadAllowlist, ensureDir,
} from './lib/common.mjs';
import { loadStore, loginBase, defaultAuthnFor } from './lib/store.mjs';
import { scanStaticSurfaces } from './lib/staticScan.mjs';
import { evaluateAll, summarize, DOMAIN_ORDER, DOMAIN_META } from './lib/rules.mjs';
import { checkEnvGate } from './env-snapshot.mjs';

// D1 conditional fact.workRefs（A1 侧只读核算，与 P0 coverage-scan 同口径）：
// 仅「被工作对象引用（task memoryRefs/artifact sources/sections.sourceRefs）或带 taskId」的 fact 必达 workRefs；
// 其余（爸爸钓鱼/家庭偏好等）informational，不要求造 workRef；legacy 单列不算 sourceOrphan。
export function computeD1FactWorkRefs(store) {
  const facts = store.facts || [];
  const factIds = new Set(facts.map((f) => f.factId));
  const refs = new Map(); // factId -> Set(workRef)
  const add = (fid, ref) => { if (!fid || !String(fid).startsWith('fact-')) return; if (!refs.has(fid)) refs.set(fid, new Set()); refs.get(fid).add(ref); };
  for (const a of store.artifacts || []) {
    for (const s of a.sources || []) { if (s.type === 'memory' || s.type === 'fact') add(s.factId || s.id, 'artifact:' + a.hash); }
    for (const sec of a.sections || []) for (const r of sec.sourceRefs || []) add(r, 'artifact:' + a.hash + '#' + (sec.id || sec.title || ''));
  }
  for (const t of store.tasks || []) {
    const res = t.result || {};
    const lists = [res.memoryRefs, res.memoryLinks, res.memoryRefIds].filter(Array.isArray);
    for (const list of lists) for (const x of list) add(typeof x === 'string' ? x : (x && (x.factId || x.id || x.ref)), 'task:' + t.id);
    if (t.taskId) { /* taskId only on facts, handled below */ }
  }
  for (const f of facts) if (f.taskId) add(f.factId, 'task:' + f.taskId);
  const referenced = [...refs.keys()];
  const covered = referenced.filter((fid) => factIds.has(fid) && refs.get(fid) && refs.get(fid).size > 0);
  const informational = facts.filter((f) => !refs.has(f.factId)).map((f) => f.factId);
  const danglingRefFacts = referenced.filter((fid) => !factIds.has(fid)); // 被工作对象引用但 fact 不存在（如 curate 归档后残留）
  return {
    rule: 'D1 conditional fact.workRefs (只工作引用事实必达；其余 informational；不造 workRef)',
    totalFacts: facts.length,
    requiredCount: referenced.length,
    coveredCount: covered.length,
    informationalCount: informational.length,
    danglingWorkRefFacts: danglingRefFacts,
    workRefs: Object.fromEntries(referenced.slice(0, 40).map((fid) => [fid, [...refs.get(fid)]])),
    verified: danglingRefFacts.length === 0,
    note: '由 A1 audit 独立从 task memoryRefs/artifact sources/sections.sourceRefs/taskId 反推；P0 coverage-scan 的 fact.workRefs 应为 conditional gateRequired=false（只对 required 集合）；audit 未修改 coverage-scan。',
  };
}

export function parseArgs(argv = process.argv.slice(2)) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      const next = argv[i + 1];
      if (next == null || next.startsWith('--')) out[k] = true;
      else { out[k] = next; i += 1; }
    } else out._.push(a);
  }
  return out;
}

function readTrend(paths) {
  for (const p of paths) {
    if (!p) continue;
    try {
      if (fs.existsSync(p)) return { path: p, data: JSON.parse(fs.readFileSync(p, 'utf8')) };
    } catch { /* ignore */ }
  }
  return null;
}

function computeTrend(prev, report) {
  if (!prev || !prev.data) return { available: false, note: 'no previous report to compare' };
  const before = prev.data;
  const domains = {};
  for (const d of DOMAIN_ORDER) {
    const b = before.domains && before.domains[d];
    const a = report.domains[d];
    if (!b || !a) continue;
    domains[d] = { beforeScore: b.score, afterScore: a.score, scoreDelta: a.score - b.score, beforeViolations: b.total, afterViolations: a.total, violationsDelta: a.total - b.total };
  }
  return {
    available: true, from: prev.path, previousGeneratedAt: before.generatedAt || null,
    previousScore: before.score, scoreDelta: report.score - (before.score || 0),
    previousGate: before.gate || null, gateChanged: (before.gate || null) !== report.gate,
    previousTotals: before.totals ? { violations: before.totals.violations, p0: before.totals.p0, p1: before.totals.p1, passed: before.totals.passed, failed: before.totals.failed } : null,
    domains,
  };
}

export async function runAudit(opts = {}) {
  const root = path.resolve(opts.root || DEFAULT_ROOT);
  const now = nowMs(opts.now || Date.now());
  const dataDir = opts.dataDir ? path.resolve(opts.dataDir) : null;
  const base = opts.base ? String(opts.base).replace(/\/+$/, '') : null;
  const authnPath = opts.authnPath ? path.resolve(opts.authnPath) : defaultAuthnFor(dataDir);
  const strict = !!opts.strict;
  const fixturePath = opts.fixturePath ? path.resolve(opts.fixturePath) : null;

  // modules used by getWorkTrace read STORE_DATA_DIR at call time; set before loading store/trace.
  if (dataDir) {
    process.env.STORE_DATA_DIR = dataDir;
    if (!process.env.STORE_BACKEND) process.env.STORE_BACKEND = 'sqlite';
  }

  let cookie = opts.cookie || '';
  let baseLogin = null;
  if (base && !cookie && !fixturePath) {
    baseLogin = await loginBase(base, opts);
    cookie = baseLogin.cookie || '';
  }

  const store = await loadStore({
    root, owner: opts.owner || 'beta05', now, dataDir, base, authnPath, cookie,
    fixturePath, fixture: opts.fixture || null,
  });
  if (baseLogin && !baseLogin.ok) store.baseErrors.push('authn/login: ' + (baseLogin.error || 'failed'));

  const allowlist = loadAllowlist(root);
  const publicFiles = (store.fixture && store.fixture.publicFiles) || null;
  const staticScan = scanStaticSurfaces({ root, publicFiles, allowlist });

  let router = null, routerPath = null, routerError = null;
  try {
    routerPath = path.join(root, 'server/tomorrow/intentRouter.js');
    router = await import(pathToFileURL(routerPath).href);
  } catch (e) { routerError = String((e && e.message) || e).slice(0, 200); }

  // 测试/seed 任务判定必须复用产品同一口径（title+name+description+result.sourceText+result.title），避免只看标题漏报（假绿）。
  let productIsTestTask = null, taskQualityError = null;
  try {
    const tqPath = path.join(root, 'server/tomorrow/taskQuality.js');
    if (fs.existsSync(tqPath)) {
      const tq = await import(pathToFileURL(tqPath).href);
      if (typeof tq.isTestTask === 'function') productIsTestTask = tq.isTestTask;
    }
  } catch (e) { taskQualityError = String((e && e.message) || e).slice(0, 160); }
  const ctx = { root, now, strict, router, routerPath: routerError ? null : routerPath, routerError, staticScan, publicFiles, allowlist, warnings: [], isTestTaskFn: productIsTestTask };
  const domains = await evaluateAll(store, ctx);
  const d1FactWorkRefs = computeD1FactWorkRefs(store);
  domains.cross_reads.stats.d1FactWorkRefs = d1FactWorkRefs;
  if (d1FactWorkRefs.danglingWorkRefFacts.length) {
    domains.cross_reads.violations.push({
      id: 'cross_reads:d1_workref_fact_missing', domain: 'cross_reads', rule: 'd1_workref_fact_missing', severity: 'p0',
      title: `工作对象引用了不存在的 fact（D1 workRefs 条件必达）：${d1FactWorkRefs.danglingWorkRefFacts.length}`,
      message: d1FactWorkRefs.danglingWorkRefFacts.slice(0, 8).join(', '), evidence: { dangling: d1FactWorkRefs.danglingWorkRefFacts },
      suggestion: 'curate 不得归档被存活 artifact/task 引用的 fact；或同步清理工作对象引用',
    });
    domains.cross_reads.total = domains.cross_reads.violations.length;
    domains.cross_reads.p0 = domains.cross_reads.violations.filter((v) => v.severity === 'p0').length;
    domains.cross_reads.p1 = domains.cross_reads.violations.filter((v) => v.severity === 'p1').length;
    domains.cross_reads.score = Math.max(0, 100 - Math.min(100, domains.cross_reads.violations.reduce((n, v) => n + (v.penalty != null ? v.penalty : (v.severity === 'p0' ? 25 : v.severity === 'p1' ? 10 : 4)), 0)));
  }
  const summary = summarize(domains, store, ctx);

  // E1 Gate env：prod-like critical flags + runtime-switches + live flags/feed-batches（fixture 模式不适用，不参与红证 gate）
  let envGate;
  if (store.fixtureMode) envGate = { schemaVersion: 'today-align-envgate-v1', status: 'not_applicable', reason: 'fixture mode: E1 env gate applies to real Gate/after audits only', failures: [] };
  else if (opts.skipEnvCheck) envGate = { schemaVersion: 'today-align-envgate-v1', status: 'not_applicable', reason: '--skip-env-check', failures: [] };
  else {
    envGate = await checkEnvGate({
      root, base, cookie: opts.cookie || cookie, env: process.env, now,
      expectedDayKey: store.businessDate,
      switchesPath: opts.switchesPath || null,
      envSnapshotPath: opts.envSnapshotPath || null,
      envPs1Path: opts.envPs1Path || null,
    });
    if (envGate.status !== 'pass') {
      summary.gateReasons.push('env_gate: ' + (envGate.failures || []).slice(0, 8).join(' | '));
      summary.gate = 'fail';
    }
  }
  if (envGate.status === 'fail') summary.totals.envGateFailures = (envGate.failures || []).length;

  // top violations (p0 first)
  const topViolations = [];
  for (const d of DOMAIN_ORDER) {
    for (const v of domains[d].violations) topViolations.push({ domain: d, id: v.id, rule: v.rule, severity: v.severity, title: v.title || v.message || v.rule });
  }
  topViolations.sort((a, b) => String(a.severity).localeCompare(String(b.severity)) || a.domain.localeCompare(b.domain));

  const report = {
    schemaVersion: 'today-align-audit-v1',
    generatedAt: new Date().toISOString(),
    now: new Date(now).toISOString(),
    businessDate: businessDateOf(now),
    base: base || null,
    dataDir: dataDir || null,
    root,
    owner: store.owner,
    ownerAlias: store.ownerAlias || null,
    ownerSource: store.ownerSource || null,
    version: store.version,
    versionFull: store.versionFull,
    fixture: store.fixtureMode,
    strict,
    domains,
    totals: summary.totals,
    score: summary.score,
    gate: summary.gate,
    gateReasons: summary.gateReasons,
    topViolations: topViolations.slice(0, 40),
    envGate: { status: envGate.status, source: envGate.source || null, snapshot: envGate.snapshot || null, expected: envGate.expected || null, failures: envGate.failures || [], allowedOverrides: envGate.allowedOverrides || [], checks: envGate.checks || [], liveProbe: envGate.liveProbe || null, reason: envGate.reason || null, d1: { factWorkRefs: { conditional: true, rule: d1FactWorkRefs.rule, requiredCount: d1FactWorkRefs.requiredCount, coveredCount: d1FactWorkRefs.coveredCount, informationalCount: d1FactWorkRefs.informationalCount, totalFacts: d1FactWorkRefs.totalFacts, verified: d1FactWorkRefs.verified } } },
    d1: { factWorkRefs: { conditional: true, rule: d1FactWorkRefs.rule, requiredCount: d1FactWorkRefs.requiredCount, coveredCount: d1FactWorkRefs.coveredCount, informationalCount: d1FactWorkRefs.informationalCount, totalFacts: d1FactWorkRefs.totalFacts, danglingWorkRefFacts: d1FactWorkRefs.danglingWorkRefFacts, verified: d1FactWorkRefs.verified, note: d1FactWorkRefs.note } },
    allowlist: {
      path: allowlist.path ? path.relative(root, allowlist.path).replace(/\\/g, '/') : null,
      version: allowlist.version, note: allowlist.note,
      entries: allowlist.entries,
      applied: staticScan.exemptionsApplied || [],
      rejected: staticScan.exemptionsRejected || [],
    },
    coverage: Object.fromEntries(DOMAIN_ORDER.map((d) => [d, domains[d].coverage])),
    dataMode: {
      dataDir, base, fixture: store.fixtureMode, authnPath: authnPath || null,
      baseLogin: baseLogin ? { ok: baseLogin.ok, error: baseLogin.error || null, username: baseLogin.username || null } : null,
      baseErrors: store.baseErrors, loadWarnings: store.loadWarnings,
      suggestionProbe: store.suggestionProbe || null,
      routerError,
      taskQualityProbe: { productIsTestTaskReused: !!productIsTestTask, error: taskQualityError },
      trace: store.coverage.trace || null,
      tasks: store.coverage.tasks || null,
      facts: store.coverage.facts || null,
      artifacts: store.coverage.artifacts || null,
    },
    limits: [
      'E1 Gate env：必须提供 env 快照（--env-snapshot 或 --env-ps1，或 env TODAY_ALIGN_ENV_SNAPSHOT）；缺关键 production flags（FEED_BATCHES=1/CARD_SCHEMA_V2=1/...）或 live flags/feed-batches 不对 → gate fail。fixture 模式不适用（红证只测规则）。',
      'D1 conditional fact.workRefs：仅被工作对象引用/带 taskId 的 fact 必达 workRefs；其余 informational，不造 workRef；详见 report.d1 与 docs。',
      '只读体检：不修改 store/不调用写接口；--base 仅 GET（+ authn/login 建会话）。',
      '规则见 docs/plan/今天对齐标准-v1.md；allowlist 逐条明示原因，不允许将未修项塞入。',
      'brief/insights/candidates/collect/suggestions 的 live 读口需 --base；artifacts 细粒度 sections 需 --data（列表 API 不投影 sections）。',
      '工作材料无关源为可解释启发式（标题/关联任务 bigram 零重合 或 命中测试/系统/命令式黑名单），报告附带判定依据。',
    ],
  };

  // trend
  if (opts.trend) {
    const prev = readTrend([opts.trendFrom, opts.jsonPath]);
    report.trend = computeTrend(prev, report);
  }

  return { report, store, ctx, staticScan };
}

export function toMarkdown(report) {
  const lines = [];
  lines.push(`# Today-Align audit · ${report.ownerAlias || report.owner}`);
  lines.push('');
  lines.push(`- generatedAt: ${report.generatedAt} · businessDate: ${report.businessDate} · version: ${report.version}`);
  lines.push(`- mode: ${report.fixture ? 'fixture' : (report.base ? (report.dataDir ? 'hybrid data+base' : 'base-only') : 'data-only')} · dataDir: ${report.dataDir || '-'} · base: ${report.base || '-'}`);
  lines.push(`- **gate=${report.gate} · score=${report.score} · violations=${report.totals.violations} (p0=${report.totals.p0}, p1=${report.totals.p1}) · domains failed=${report.totals.failed}/${report.totals.domains}**`);
  if (report.envGate) {
    lines.push(`- E1 envGate: **${report.envGate.status}** · snapshot: ${report.envGate.snapshot ? report.envGate.snapshot.keyCount + ' keys @ ' + (report.envGate.snapshot.path || report.envGate.source) : 'missing'} · live: ${report.envGate.liveProbe && report.envGate.liveProbe.checks ? report.envGate.liveProbe.checks.map((c) => c.name + ':' + (c.pass ? 'ok' : 'FAIL')).join(', ') : 'n/a'}`);
    for (const f of (report.envGate.failures || []).slice(0, 8)) lines.push(`  - envGate FAIL: ${f}`);
  }
  if (report.d1 && report.d1.factWorkRefs) {
    const d = report.d1.factWorkRefs;
    lines.push(`- D1 fact.workRefs conditional: required=${d.requiredCount} covered=${d.coveredCount} informational=${d.informationalCount} total=${d.totalFacts} verified=${d.verified}`);
  }
  lines.push('');
  lines.push('| domain | score | violations | p0 | p1 | coverage |');
  lines.push('|---|---:|---:|---:|---:|---|');
  for (const d of DOMAIN_ORDER) {
    const x = report.domains[d];
    lines.push(`| ${d} | ${x.score} | ${x.total} | ${x.p0} | ${x.p1} | ${x.coverage.complete ? 'ok' : 'INCOMPLETE'} |`);
  }
  lines.push('');
  lines.push('## Violations (top 40)');
  lines.push('');
  if (!report.topViolations.length) lines.push('_none_');
  for (const v of report.topViolations) lines.push(`- [${v.severity}] **${v.domain}** · \`${v.rule}\` · ${v.title}`);
  lines.push('');
  lines.push('## Gate reasons');
  lines.push('');
  for (const r of report.gateReasons || []) lines.push('- ' + r);
  if (!report.gateReasons || !report.gateReasons.length) lines.push('- (none)');
  lines.push('');
  lines.push('## Allowlist');
  lines.push('');
  lines.push(`- path: ${report.allowlist.path || '-'} · entries: ${report.allowlist.entries.length} · applied: ${report.allowlist.applied.length} · rejected: ${report.allowlist.rejected.length}`);
  for (const a of report.allowlist.applied.slice(0, 20)) lines.push(`  - applied \`${a.entryId}\` ${a.file}:${a.line} — ${a.reason}`);
  for (const r of report.allowlist.rejected.slice(0, 20)) lines.push(`  - rejected \`${r.entryId}\` ${r.file}:${r.line} — ${r.why}`);
  lines.push('');
  return lines.join('\n') + '\n';
}

function printSummary(report) {
  const out = [];
  out.push(`Today-Align audit · owner=${report.owner}${report.ownerAlias ? ` (${report.ownerAlias})` : ''} · mode=${report.fixture ? 'fixture' : (report.base ? (report.dataDir ? 'hybrid data+base' : 'base-only') : 'data-only')}`);
  out.push(`generatedAt=${report.generatedAt} businessDate=${report.businessDate} version=${report.version} gate=${report.gate} score=${report.score}`);
  if (report.envGate) {
    out.push(`E1 envGate=${report.envGate.status}${report.envGate.snapshot ? ` (${report.envGate.snapshot.keyCount} keys @ ${report.envGate.snapshot.path || report.envGate.source})` : ''}${report.envGate.liveProbe && report.envGate.liveProbe.checks ? ` live=[${report.envGate.liveProbe.checks.map((c) => c.name + ':' + (c.pass ? 'ok' : 'FAIL')).join(', ')}]` : ''}`);
    for (const f of (report.envGate.failures || []).slice(0, 8)) out.push('  envGate FAIL: ' + f);
  }
  if (report.d1 && report.d1.factWorkRefs) {
    const d = report.d1.factWorkRefs;
    out.push(`D1 fact.workRefs conditional: required=${d.requiredCount} covered=${d.coveredCount} informational=${d.informationalCount} total=${d.totalFacts} verified=${d.verified}`);
  }
  out.push('domains:');
  for (const d of DOMAIN_ORDER) {
    const x = report.domains[d];
    out.push(`  ${d.padEnd(20)} score=${String(x.score).padStart(3)} violations=${String(x.total).padStart(3)} p0=${x.p0} p1=${x.p1} coverage=${x.coverage.complete ? 'ok' : 'INCOMPLETE'}`);
  }
  if (report.topViolations.length) {
    out.push('top violations:');
    for (const v of report.topViolations.slice(0, 16)) out.push(`  [${v.severity}] ${v.domain} · ${v.title}`);
  }
  if (report.gateReasons.length) {
    out.push('gateReasons:');
    for (const r of report.gateReasons) out.push('  - ' + r);
  }
  if (report.trend) out.push(`trend: ${report.trend.available ? `score ${report.trend.previousScore} → ${report.score} (${report.trend.scoreDelta >= 0 ? '+' : ''}${report.trend.scoreDelta})` : report.trend.note}`);
  console.log(out.join('\n'));
}

async function main() {
  const args = parseArgs();
  const opts = {
    owner: args.owner || 'beta05',
    dataDir: args.data || null,
    base: args.base || null,
    authnPath: args.authn || null,
    jsonPath: args.json || null,
    mdPath: args.md || null,
    strict: !!args.strict,
    trend: !!args.trend,
    trendFrom: args['trend-from'] || null,
    root: args.root || null,
    fixturePath: args.fixture || null,
    now: args.now || null,
    envSnapshotPath: args['env-snapshot'] || null,
    envPs1Path: args['env-ps1'] || (args['env-ps1'] === true ? null : null),
    switchesPath: args.switches || null,
    skipEnvCheck: !!args['skip-env-check'],
    coverageJsonPath: args['coverage-json'] || null,
    quiet: !!args.quiet,
  };
  if (!opts.dataDir && !opts.base && !opts.fixturePath) {
    const guesses = ['D:/r3tmp/run7/after-data', 'D:/r3tmp/run7/a1-before-data', 'D:/r3tmp/run7/before-data'];
    const found = guesses.find((p) => fs.existsSync(path.join(p, 'app.sqlite')));
    if (found) opts.dataDir = found;
  }
  if (!opts.dataDir && !opts.base && !opts.fixturePath) {
    console.error('audit: 需要 --data <STORE_DATA_DIR> 或 --base <url> 或 --fixture <json>（只读）');
    process.exit(2);
  }
  if (opts.base && !opts.dataDir && !opts.fixturePath) {
    // base-only 仍可跑，但依赖原始 sections 的域会明确 incomplete（不会假绿）。
  }
  let result;
  try {
    result = await runAudit(opts);
  } catch (e) {
    console.error('audit failed:', (e && e.stack) || e);
    process.exit(2);
  }
  const { report } = result;
  if (opts.jsonPath) {
    const abs = path.resolve(opts.jsonPath);
    ensureDir(path.dirname(abs));
    fs.writeFileSync(abs, JSON.stringify(report, null, 2) + '\n');
    if (!opts.quiet) console.error(`audit: wrote ${abs}`);
  }
  if (opts.mdPath) {
    const abs = path.resolve(opts.mdPath);
    ensureDir(path.dirname(abs));
    fs.writeFileSync(abs, toMarkdown(report));
    if (!opts.quiet) console.error(`audit: wrote ${abs}`);
  }
  if (!opts.quiet) printSummary(report);
  process.exit(report.gate === 'pass' ? 0 : 1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main();
}

export { DOMAIN_ORDER, DOMAIN_META };
