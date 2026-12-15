#!/usr/bin/env node
// Inventory and test contents are independently versioned. No automatic baseline acceptance.
//
// 门禁口径（cc 复核 ⑤，2026-12-08；cc 12-09 跨平台修正）：
//   ① tests === manifest.cases && todo === 0 && cancelled === 0 && pass + skipped + fail === cases
//      （manifest.cases 记**用例总数**）；原口径「cases 记通过数」随平台变：Windows 跳 POSIX-only、
//      Linux 跳 Windows-only，两边通过数不同，清单按 Windows 实测 3727 定稿后 Linux（云端/CI）恒红
//      （pass=3726 skip=2）。用例总数两边一致。
//   ② 平台固有 skip 只能来自白名单文件（Windows-only 与 POSIX-only 的文件都要登记）；
//   ③ skip 的测试文件必须 ⊆ manifest.allowedSkipFiles 白名单（JUnit reporter 定位文件归属），
//      白名单外的 skip 一律报错 —— 不再沿用 67e3224 的「skip 不阻塞」（任何新 skip 都能悄悄放行）。
//
// P0-1 已知失败白名单（2026-12-15，task-24；复盘「五、下轮必须改的」第 1 项）：
//   · 仍然跑全量 p5、仍然把全部失败（TAP）打印出来；只有「失败全部命中白名单（file + name 精确匹配）」
//     才允许 exit 0，并在汇总里逐条标 [known-baseline]；白名单外失败一律 exit 1（禁止静默新失败）。
//   · 白名单过期（条目对应的用例已不再失败/已修复）只打印 ⚠ stale 提示，不把门禁弄红；
//     显式指定的 --known-failures 文件不存在/非法、默认基线文件存在但非法 → fail-closed（exit 1）。
//   · 默认自动读取 scripts/ops/p5-known-failures.json（仅当文件存在；不存在时退回严格 fail=0）；
//     --known-failures <path> 显式指定基线；--no-known-failures 关闭基线（严格 fail=0，用于核对基线是否仍必要）；
//     --archtest 只跑 server/tomorrow/archtest/*.test.mjs 并用同一基线判定（CI 单独诊断用；不做 manifest 用例锚）。
//   · --check 语义不变：只校验 scripts/p5-manifest.json 清单/文件摘要/allowedSkipFiles，不跑测试、不读白名单。
//   · 匹配键 = 仓库相对 file + 测试用例完整 name（不按 TAP 序号、行号、错误文本或 contains 模糊匹配）。
//     测试改名/挪文件 → 旧条目 stale + 新失败按白名单外处理（强制显式更新基线）。
'use strict';

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { verify, environment } = require('./p5-integrity.cjs');
const { validateAllowedSkipFiles, assertSkippedFilesAllowed } = require('./p5-skip-gate.cjs');

const root = path.resolve(__dirname, '..');
const DEFAULT_KNOWN_FAILURES = path.join(__dirname, 'ops', 'p5-known-failures.json');
const ARCHTEST_GLOB = 'server/tomorrow/archtest/*.test.mjs';

const tapCount = (stdout, name) => {
  const match = String(stdout || '').match(new RegExp('^# ' + name + ' (\\d+)$', 'm'));
  return match ? Number(match[1]) : NaN;
};

function parseTapCounts(stdout) {
  return {
    tests: tapCount(stdout, 'tests'),
    pass: tapCount(stdout, 'pass'),
    skip: tapCount(stdout, 'skipped'),
    fail: tapCount(stdout, 'fail'),
    todo: tapCount(stdout, 'todo'),
    cancelled: tapCount(stdout, 'cancelled'),
  };
}

// Node TAP 在 Windows 上会把 location 里的反斜杠写成双反斜杠（'D:\\repo\\x.test.mjs:12:3'）；
// 统一还原成仓库相对路径（'/' 分隔），供白名单 file 字段精确匹配。
function locationToFile(location, rootDir = root) {
  let s = String(location || '').trim();
  if (!s) return '';
  s = s.replace(/:\d+:\d+$/, '');
  if (/^[A-Za-z]:\\\\/.test(s)) s = s.replace(/\\\\/g, '\\');
  const absolute = path.isAbsolute(s) ? path.resolve(s) : path.resolve(rootDir, s);
  return path.relative(rootDir, absolute).replaceAll('\\', '/');
}

// 解析 TAP 的 not ok 记录：name + location（→ 仓库相对 file）+ failureType。
// 只认 TAP 结果行；YAML 诊断块里缩进的 error/stack 文本不会被误当成用例名。
// 嵌套 describe/test 时 Node 会额外输出 failureType: 'subtestsFailed' 的父级汇总记录，这里保留该标记供门禁区分。
function parseTapFailures(stdout, { root: rootDir = root } = {}) {
  const lines = String(stdout || '').split(/\r?\n/);
  const failures = [];
  for (let i = 0; i < lines.length; i += 1) {
    const match = /^(\s*)not ok (\d+)(?:\s+-\s+(.*))?$/.exec(lines[i]);
    if (!match) continue;
    const number = Number(match[2]);
    const rawName = match[3] || '';
    const name = rawName.replace(/\s+#\s+(?:SKIP|TODO)\b.*$/i, '').trim();
    let location = '';
    let failureType = '';
    let j = i + 1;
    while (j < lines.length && lines[j].trim() !== '---'
      && !/^\s*(?:not )?ok \d+/.test(lines[j]) && !/^\s*# Subtest:/.test(lines[j])) j += 1;
    if (j < lines.length && lines[j].trim() === '---') {
      const yamlIndent = (lines[j].match(/^(\s*)/) || ['', ''])[1].length;
      j += 1;
      while (j < lines.length) {
        const line = lines[j];
        const indent = (line.match(/^(\s*)/) || ['', ''])[1].length;
        // TAP 的 '---' 与字段行（duration_ms/type/location/...）同缩进；'...' 也同缩进；
        // 错误文本更深。缩进小于 yamlIndent = 下一层/下一条 TAP 行；同缩进的 '...' = 块结束。
        if (indent < yamlIndent) break;
        if (indent === yamlIndent && line.trim() === '...') { j += 1; break; }
        const locationMatch = /^\s*location:\s*'(.*)'\s*$/.exec(line);
        if (locationMatch) location = locationMatch[1];
        const typeMatch = /^\s*failureType:\s*'([^']*)'\s*$/.exec(line);
        if (typeMatch) failureType = typeMatch[1];
        j += 1;
      }
    }
    failures.push({ number, name, file: locationToFile(location, rootDir), location, failureType });
    // 跳过已消费的 YAML 块（错误文本里若出现 "not ok N - ..." 行，不得被误当成新失败）。
    i = j - 1;
  }
  return failures;
}

function validateKnownFailures(doc) {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw Error('known-failures 必须是 JSON 对象');
  if (doc.object !== 'p5-known-failures') throw Error('known-failures.object 必须是 "p5-known-failures"');
  if (typeof doc.recordedAt !== 'string' || !doc.recordedAt.trim()) throw Error('known-failures 缺少 recordedAt（基线记录时间）');
  if (typeof doc.description !== 'string' || !doc.description.trim()) throw Error('known-failures 缺少 description（用途说明）');
  if (!Array.isArray(doc.entries)) throw Error('known-failures.entries 必须是数组（允许为空数组）');
  const seen = new Set();
  return doc.entries.map((entry, index) => {
    const where = 'known-failures.entries[' + index + ']';
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw Error(where + ' 必须是对象');
    for (const field of ['file', 'name', 'reason', 'owner', 'evidence']) {
      if (typeof entry[field] !== 'string' || !entry[field].trim()) throw Error(where + ' 缺少非空字符串字段 ' + field);
    }
    const file = entry.file.trim().replaceAll('\\', '/').replace(/^\.\//, '');
    if (!file || file.startsWith('/') || /^[A-Za-z]:/.test(file) || file.split('/').includes('..')) {
      throw Error(where + '.file 必须是仓库相对路径（不能是绝对路径或含 ..）: ' + JSON.stringify(entry.file));
    }
    const name = entry.name.trim();
    const key = file + ' :: ' + name;
    if (seen.has(key)) throw Error('known-failures 重复条目: ' + key);
    seen.add(key);
    return { file, name, reason: entry.reason.trim(), owner: entry.owner.trim(), evidence: entry.evidence.trim() };
  });
}

function readKnownFailures(filePath) {
  let text;
  try {
    text = fs.readFileSync(filePath, 'utf8');
  } catch (error) {
    throw Error('无法读取 known-failures 文件: ' + filePath + '（' + ((error && error.code) || (error && error.message)) + '）');
  }
  let doc;
  try {
    doc = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch (error) {
    throw Error('known-failures 不是合法 JSON: ' + filePath + '（' + error.message + '）');
  }
  return { path: filePath, entries: validateKnownFailures(doc) };
}

function displayPath(filePath) {
  const relative = path.relative(root, filePath).replaceAll('\\', '/');
  return relative && !relative.startsWith('..') ? relative : filePath;
}

function resolveKnownFailures(opts = {}, { defaultPath = DEFAULT_KNOWN_FAILURES } = {}) {
  if (opts.noKnownFailures) return { path: null, displayPath: null, entries: null, source: 'disabled' };
  if (opts.knownFailuresExplicit) {
    const resolved = path.resolve(opts.knownFailuresPath);
    const loaded = readKnownFailures(resolved);
    return { ...loaded, displayPath: displayPath(resolved), source: 'explicit' };
  }
  if (defaultPath && fs.existsSync(defaultPath)) {
    const loaded = readKnownFailures(defaultPath);
    return { ...loaded, displayPath: displayPath(defaultPath), source: 'default' };
  }
  return { path: null, displayPath: null, entries: null, source: 'none' };
}

// 失败归属判定（纯函数）：
//   · 叶子失败（非 subtestsFailed）按 file + name 精确匹配；
//   · 未命中 → unexpected（门禁非零）；命中 → known（known-baseline）；
//   · 父级 subtestsFailed 汇总只在叶子失败全部命中时视为已覆盖；只有汇总没有叶子 → 无法归属（fail-closed）；
//   · 白名单中未命中的条目 → stale（仅提示，不弄红）。
function matchFailures({ failures, knownEntries, failCount }) {
  const entries = Array.isArray(knownEntries) ? knownEntries : [];
  const derived = failures.filter((f) => f.failureType === 'subtestsFailed');
  const leaf = failures.filter((f) => f.failureType !== 'subtestsFailed');
  if (!Number.isSafeInteger(failCount) || failCount < 0) throw Error('TAP fail 计数非法: ' + JSON.stringify(failCount));
  if (failCount === 0) {
    if (failures.length !== 0) throw Error('TAP fail=0 但解析到 ' + failures.length + ' 条 not ok（失败归属无法核对）');
    return { known: [], unexpected: [], stale: entries.slice(), derived: [], leaf: [], failCount };
  }
  if (leaf.length === 0) {
    throw Error('TAP fail=' + failCount + ' 但只解析到 subtestsFailed 父级汇总、没有叶子失败用例（失败归属无法核对）');
  }
  if (leaf.length > failCount) {
    throw Error('TAP 失败用例归属无法核对：fail=' + failCount + '，叶子失败=' + leaf.length + '（多于 TAP 计数）');
  }
  if (derived.length === 0 && failures.length !== failCount) {
    throw Error('TAP 失败用例归属无法核对：fail=' + failCount + '，解析到 not ok=' + failures.length + ' 条');
  }
  if (failCount > leaf.length + derived.length) {
    throw Error('TAP 失败用例归属无法核对：fail=' + failCount + '，叶子失败=' + leaf.length + ' + 父级汇总=' + derived.length);
  }
  const byKey = new Map(entries.map((entry) => [entry.file + ' :: ' + entry.name, entry]));
  const known = [];
  const unexpected = [];
  const used = new Set();
  for (const failure of leaf) {
    const key = failure.file + ' :: ' + failure.name;
    const entry = byKey.get(key);
    if (entry) {
      known.push({ ...failure, entry });
      used.add(key);
    } else {
      unexpected.push(failure);
    }
  }
  const stale = entries.filter((entry) => !used.has(entry.file + ' :: ' + entry.name));
  return { known, unexpected, stale, derived, leaf, failCount };
}

function evaluateFailureGate({ failures, knownEntries, failCount }) {
  const match = matchFailures({ failures, knownEntries, failCount });
  return { ok: match.unexpected.length === 0, ...match };
}

function formatGateReport({ evaluation, counts, knownInfo, modeLabel, outOfScope = 0 }) {
  const lines = [];
  const baselineEnabled = Array.isArray(knownInfo.entries);
  lines.push('=== p5 失败门禁（' + modeLabel + '）===');
  lines.push('[tap] tests=' + counts.tests + ' pass=' + counts.pass + ' fail=' + counts.fail
    + ' skip=' + counts.skip + ' todo=' + counts.todo + ' cancelled=' + counts.cancelled);
  if (baselineEnabled) {
    lines.push('[known-failures] 基线: ' + (knownInfo.displayPath || knownInfo.path) + '（' + knownInfo.entries.length + ' 条；'
      + (knownInfo.source === 'explicit' ? '--known-failures 指定' : '默认自动读取') + '）');
  } else {
    lines.push('[known-failures] 未启用（' + (knownInfo.source === 'disabled'
      ? '--no-known-failures'
      : '未找到默认基线 ' + displayPath(DEFAULT_KNOWN_FAILURES) + ' 且未显式指定') + '）→ 严格 fail=0');
  }
  if (evaluation.known.length) {
    lines.push('[known-failures] 已知失败 known-baseline: ' + evaluation.known.length
      + ' 条（仍失败并已在上方 TAP 完整打印；不计入门禁失败）');
    for (const item of evaluation.known) lines.push('  - [known-baseline] ' + item.file + ' :: ' + item.name);
  }
  if (evaluation.unexpected.length) {
    lines.push('❌ 白名单外失败 unexpected: ' + evaluation.unexpected.length
      + ' 条（新失败或基线未登记；必须修复或显式登记并说明原因，禁止静默）');
    for (const item of evaluation.unexpected) {
      lines.push('  - [unexpected] ' + (item.file || '<unknown-file>') + ' :: ' + item.name);
    }
  }
  if (evaluation.derived.length) {
    lines.push('[known-failures] 父级汇总失败（subtestsFailed）: ' + evaluation.derived.length
      + ' 条；' + (evaluation.unexpected.length === 0 ? '其叶子失败全部命中基线，视为已覆盖' : '随白名单外叶子失败一起非零'));
  }
  if (baselineEnabled) {
    if (evaluation.stale.length) {
      lines.push('⚠ 基线过期/已不再失败 stale: ' + evaluation.stale.length + ' 条（建议清理；不会让门禁变红）');
      for (const entry of evaluation.stale) lines.push('  - [stale] ' + entry.file + ' :: ' + entry.name);
    } else {
      lines.push('[known-failures] 基线条目全部命中，无 stale');
    }
  }
  if (outOfScope > 0) {
    lines.push('[known-failures] 另有 ' + outOfScope + ' 条基线条目不在本模式范围，未参与匹配/stale 判定');
  }
  if (evaluation.ok) {
    lines.push('✅ p5 门禁通过：' + (counts.fail === 0 ? '无失败用例' : '失败 ' + counts.fail + ' 条全部命中已知基线')
      + '（known-baseline=' + evaluation.known.length + '，unexpected=0）');
  } else {
    lines.push('❌ p5 门禁失败：unexpected=' + evaluation.unexpected.length + ' 条（见上；失败明细见 TAP 输出）');
  }
  return lines;
}

function validateTapCounts(counts, expectedCases) {
  for (const key of ['tests', 'pass', 'skip', 'fail', 'todo', 'cancelled']) {
    if (!Number.isSafeInteger(counts[key])) throw Error('p5 TAP 输出缺少计数 # ' + key + '（无法核对用例总数）');
  }
  if (counts.todo !== 0) throw Error('p5 存在 todo 用例: todo=' + counts.todo + '（不允许用 todo 绕过门禁）');
  if (counts.cancelled !== 0) throw Error('p5 存在 cancelled 用例: cancelled=' + counts.cancelled + '（不完整运行）');
  if (expectedCases !== undefined) {
    if (counts.tests !== expectedCases) throw Error('p5 case count mismatch: ' + counts.tests + ' != ' + expectedCases);
  }
  if (counts.pass + counts.skip + counts.fail !== counts.tests) {
    throw Error('p5 incomplete/failed cases (pass=' + counts.pass + ' skip=' + counts.skip + ' fail=' + counts.fail
      + ' todo=' + counts.todo + ' tests=' + counts.tests + ')');
  }
  return counts;
}

// 跑全量 p5。TAP 报 stdout（人看逐条失败），JUnit 落临时文件（门禁据此把 skip 归到测试文件）。
// 返回 { exitCode, ... }，由 CLI 设置 process.exitCode（测试可直接调用本函数做夹具级端到端验证）。
function runFullP5(expected, opts = {}, ctx = {}) {
  if (!Number.isSafeInteger(expected.cases) || expected.cases < 1) throw Error('invalid case anchor');
  const rootDir = ctx.rootDir || root;
  const quiet = Boolean(ctx.quiet);
  const knownInfo = resolveKnownFailures(opts, { defaultPath: ctx.defaultKnownFailuresPath });
  const reportDir = fs.mkdtempSync(path.join(os.tmpdir(), 'p5-junit-'));
  const junitPath = path.join(reportDir, 'p5-junit.xml');
  let result;
  let junitXml = '';
  try {
    result = spawnSync(process.execPath, [
      '--test',
      '--test-reporter=tap', '--test-reporter-destination=stdout',
      '--test-reporter=junit', '--test-reporter-destination=' + junitPath,
      ...Object.keys(expected.files),
    ], { cwd: rootDir, env: environment(), encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    if (!quiet) {
      process.stdout.write(result.stdout || '');
      process.stderr.write(result.stderr || '');
    }
    if (result.error) throw result.error;
    if (fs.existsSync(junitPath)) junitXml = fs.readFileSync(junitPath, 'utf8');
  } finally {
    fs.rmSync(reportDir, { recursive: true, force: true });
  }

  const counts = validateTapCounts(parseTapCounts(result.stdout), expected.cases);
  if (result.status !== 0 && result.status !== 1) {
    throw Error('p5 进程异常退出（exit=' + result.status + '，fail=' + counts.fail + '）；不把异常退出当通过');
  }
  if (result.status === 1 && counts.fail === 0) {
    throw Error('p5 进程失败（exit=1）但 TAP fail=0（存在未归属的进程级失败，不能当作通过）');
  }
  assertSkippedFilesAllowed({ manifest: expected, junitXml, skipCount: counts.skip, root: rootDir });

  const failures = parseTapFailures(result.stdout, { root: rootDir });
  const evaluation = evaluateFailureGate({ failures, knownEntries: knownInfo.entries, failCount: counts.fail });
  const reportLines = formatGateReport({
    evaluation,
    counts,
    knownInfo,
    modeLabel: '全量 p5 · manifest ' + Object.keys(expected.files).length + ' files / ' + expected.cases + ' cases',
  });
  if (!quiet) for (const line of reportLines) console.log(line);
  return { exitCode: evaluation.ok ? 0 : 1, counts, failures, evaluation, knownInfo, reportLines };
}

// --archtest：只跑 archtest 子集并复用同一 known-failures 基线（CI 单独诊断用）。
// 不做 manifest 用例总数锚（权威全量门禁仍是默认模式）；但同样 fail-closed，不允许静默新失败。
function runArchtest(opts = {}, ctx = {}) {
  const rootDir = ctx.rootDir || root;
  const quiet = Boolean(ctx.quiet);
  const files = [...fs.globSync(ARCHTEST_GLOB, { cwd: rootDir })].map((p) => p.replaceAll('\\', '/')).sort();
  if (files.length === 0) throw Error('--archtest 未找到测试文件: ' + ARCHTEST_GLOB);
  const knownInfo = resolveKnownFailures(opts, { defaultPath: ctx.defaultKnownFailuresPath });
  const result = spawnSync(process.execPath, ['--test', '--test-reporter=tap', ...files], {
    cwd: rootDir, env: environment(), encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
  });
  if (!quiet) {
    process.stdout.write(result.stdout || '');
    process.stderr.write(result.stderr || '');
  }
  if (result.error) throw result.error;
  const counts = validateTapCounts(parseTapCounts(result.stdout));
  if (result.status !== 0 && result.status !== 1) {
    throw Error('archtest 进程异常退出（exit=' + result.status + '，fail=' + counts.fail + '）；不把异常退出当通过');
  }
  if (result.status === 1 && counts.fail === 0) {
    throw Error('archtest 进程失败（exit=1）但 TAP fail=0（存在未归属的进程级失败，不能当作通过）');
  }
  const failures = parseTapFailures(result.stdout, { root: rootDir });
  const scopedEntries = Array.isArray(knownInfo.entries)
    ? knownInfo.entries.filter((entry) => entry.file.startsWith('server/tomorrow/archtest/'))
    : null;
  const outOfScope = Array.isArray(knownInfo.entries) ? knownInfo.entries.length - scopedEntries.length : 0;
  const scopedInfo = { ...knownInfo, entries: scopedEntries };
  const evaluation = evaluateFailureGate({ failures, knownEntries: scopedEntries, failCount: counts.fail });
  const reportLines = formatGateReport({
    evaluation,
    counts,
    knownInfo: scopedInfo,
    modeLabel: 'archtest 子集 · ' + files.length + ' files',
    outOfScope,
  });
  if (!quiet) for (const line of reportLines) console.log(line);
  return { exitCode: evaluation.ok ? 0 : 1, counts, failures, evaluation, knownInfo, reportLines, files };
}

function parseCli(argv) {
  const opts = {
    check: false, archtest: false, help: false,
    knownFailuresPath: null, knownFailuresExplicit: false, noKnownFailures: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--check') opts.check = true;
    else if (token === '--archtest') opts.archtest = true;
    else if (token === '--no-known-failures') opts.noKnownFailures = true;
    else if (token === '--help' || token === '-h') opts.help = true;
    else if (token === '--known-failures' || token.startsWith('--known-failures=')) {
      const inline = token.startsWith('--known-failures=');
      const value = inline ? token.slice('--known-failures='.length) : argv[i + 1];
      if (!value || (!inline && value.startsWith('--'))) throw Error('参数 --known-failures 缺少文件路径');
      if (!inline) i += 1;
      if (opts.knownFailuresExplicit) throw Error('--known-failures 只能指定一次');
      opts.knownFailuresPath = value;
      opts.knownFailuresExplicit = true;
    } else {
      throw Error('未知参数: ' + token + '（支持 --check / --known-failures <path> / --no-known-failures / --archtest / --help）');
    }
  }
  if (opts.check && (opts.archtest || opts.knownFailuresExplicit || opts.noKnownFailures)) {
    throw Error('--check 只校验 manifest 清单，不能与 --archtest/--known-failures/--no-known-failures 同用');
  }
  if (opts.noKnownFailures && opts.knownFailuresExplicit) {
    throw Error('--known-failures 与 --no-known-failures 不能同时使用');
  }
  return opts;
}

function printUsage() {
  console.log([
    '用法: node scripts/run-p5.cjs [选项]',
    '',
    '  （无选项）                    跑全量 p5；默认自动读取 scripts/ops/p5-known-failures.json，仅白名单外失败非零退出',
    '  --known-failures <path>       显式指定已知失败白名单（文件缺失/格式非法 = exit 1）',
    '  --no-known-failures           关闭基线，严格 fail=0（用于核对白名单是否仍必要）',
    '  --archtest                    只跑 server/tomorrow/archtest/*.test.mjs，并复用同一基线判定（CI 单独诊断）',
    '  --check                       只校验 scripts/p5-manifest.json 清单/文件摘要/allowedSkipFiles（语义不变，不跑测试）',
    '  --help                        显示本帮助',
  ].join('\n'));
}

function main(argv = process.argv.slice(2)) {
  const opts = parseCli(argv);
  if (opts.help) {
    printUsage();
    return 0;
  }
  if (opts.archtest) {
    const result = runArchtest(opts);
    process.exitCode = result.exitCode;
    return result.exitCode;
  }
  const expected = require('./p5-manifest.json');
  verify(expected);
  validateAllowedSkipFiles(expected);
  if (opts.check) {
    console.log('p5 inventory verified: ' + Object.keys(expected.files).length + ' files / ' + expected.cases
      + ' cases / allowed skip files: ' + (expected.allowedSkipFiles.length ? expected.allowedSkipFiles.join(', ') : 'none'));
    return 0;
  }
  const result = runFullP5(expected, opts);
  process.exitCode = result.exitCode;
  return result.exitCode;
}

module.exports = {
  DEFAULT_KNOWN_FAILURES,
  ARCHTEST_GLOB,
  tapCount,
  parseTapCounts,
  locationToFile,
  parseTapFailures,
  validateKnownFailures,
  readKnownFailures,
  resolveKnownFailures,
  matchFailures,
  evaluateFailureGate,
  formatGateReport,
  validateTapCounts,
  runFullP5,
  runArchtest,
  parseCli,
  main,
};

if (require.main === module) {
  try {
    main();
  } catch (error) {
    console.error(error && error.message ? error.message : String(error));
    process.exitCode = 1;
  }
}
