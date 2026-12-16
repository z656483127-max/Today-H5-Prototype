// scripts/ops/p5-gate.test.mjs —— P0-1 p5 已知失败白名单门禁验收（task-24）
//
// 合同：
//   ① 默认/显式基线：失败全部命中 file+name 精确条目 → exit 0，逐条标 [known-baseline]；
//   ② 白名单外失败 → exit 1（与已知失败并存时也非零；禁止静默新失败）；
//   ③ 基线过期/已不再失败 → ⚠ stale 提示，但不弄红；显式基线缺失/非法 → fail-closed；
//   ④ --no-known-failures 与“默认基线缺失” → 严格 fail=0；默认基线存在则自动读取；
//   ⑤ 嵌套 describe/subtestsFailed 汇总：叶子全部命中视为覆盖；只有汇总没有叶子 → 归属失败；
//   ⑥ 计数核对：tests/pass/skip/fail/todo/cancelled 与 manifest.cases 对不上 → 归属失败；
//   ⑦ --check 语义不变：只校验清单、不跑测试、不读白名单；--help / 参数组合 fail-closed；
//   ⑧ --archtest 子集复用同一基线（仅 archtest 范围条目参与匹配/stale）。
//
// 端到端用例用临时夹具测试文件 + 临时基线调用 runFullP5/runArchtest（不跑全量 p5、不改仓库测试）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const gate = require('../run-p5.cjs');

const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
const runP5 = path.join(repoRoot, 'scripts', 'run-p5.cjs');
const FLAT = 'flat.test.mjs';
const NESTED = 'nested.test.mjs';

const FLAT_TEST = [
  "import test from 'node:test';",
  "import assert from 'node:assert/strict';",
  "test('known flat fail', () => { assert.equal(1, 2); });",
  "test('flat passes', () => {});",
  '',
].join('\n');

const NESTED_TEST = [
  "import { describe, it } from 'node:test';",
  "import assert from 'node:assert/strict';",
  "describe('suite', () => {",
  "  it('known nested fail', () => { assert.equal(1, 2); });",
  "  it('nested pass', () => {});",
  '});',
  '',
].join('\n');

function tempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeFixture(t, files) {
  const dir = tempDir(t, 'p5-gate-fixture-');
  for (const [rel, body] of Object.entries(files)) {
    const target = path.join(dir, ...rel.split('/'));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, body);
  }
  return dir;
}

function knownDoc(entries) {
  return {
    object: 'p5-known-failures',
    schemaVersion: 1,
    recordedAt: '2026-12-15',
    description: 'p5-gate 测试夹具基线',
    entries,
  };
}

function entry(file, name, extra = {}) {
  return { file, name, reason: '夹具已知失败', owner: 'test', evidence: 'fixture', ...extra };
}

function writeBaseline(t, entries) {
  const file = path.join(tempDir(t, 'p5-gate-baseline-'), 'known-failures.json');
  fs.writeFileSync(file, JSON.stringify(knownDoc(entries), null, 2));
  return file;
}

const manifest = (cases, files) => ({
  cases,
  files: Object.fromEntries(files.map((file) => [file, 'fixture-hash'])),
  allowedSkipFiles: [],
});

function fixedOpts(baselinePath) {
  return { knownFailuresPath: baselinePath, knownFailuresExplicit: true };
}

test('① TAP 失败解析：Windows 路径反转义、父级 subtestsFailed、错误文本里的 not ok 不误判', () => {
  // 用当前平台真实 root 构造 location；Windows 上按 Node TAP 行为把反斜杠写成双反斜杠（与真实日志一致）。
  const rootDir = path.resolve(os.tmpdir(), 'p5-tap-root');
  const tapLocation = (rel) => {
    const absolute = path.join(rootDir, ...rel.split('/'));
    return (process.platform === 'win32' ? absolute.replace(/\\/g, '\\\\') : absolute) + ':12:3';
  };
  const tap = [
    'TAP version 13',
    '# [agentTaskBudget] 超额拒绝 ...',
    'not ok 7 - weather 文案',
    '  ---',
    '  duration_ms: 1.2',
    "  type: 'test'",
    "  location: '" + tapLocation('lib/a.test.mjs') + "'",
    "  failureType: 'testCodeFailure'",
    '  error: |-',
    '    expected: 1',
    '    not ok 999 - 这是错误文本，不是新失败',
    '    actual: 2',
    '  ...',
    'ok 8 - fine',
    'not ok 9 - suite parent',
    '  ---',
    "  location: '" + tapLocation('lib/a.test.mjs') + "'",
    "  failureType: 'subtestsFailed'",
    "  error: '1 subtest failed'",
    '  ...',
    'not ok 10 - 无 failureType 的失败',
    '  ---',
    "  location: '" + tapLocation('server/x.test.mjs') + "'",
    "  error: 'boom'",
    '  ...',
  ].join('\n');
  const failures = gate.parseTapFailures(tap, { root: rootDir });
  assert.equal(failures.length, 3, '错误文本里缩进的 not ok 不得被误当成新失败');
  assert.deepEqual(
    failures.map((f) => ({ number: f.number, name: f.name, file: f.file, failureType: f.failureType })),
    [
      { number: 7, name: 'weather 文案', file: 'lib/a.test.mjs', failureType: 'testCodeFailure' },
      { number: 9, name: 'suite parent', file: 'lib/a.test.mjs', failureType: 'subtestsFailed' },
      { number: 10, name: '无 failureType 的失败', file: 'server/x.test.mjs', failureType: '' },
    ],
  );
  assert.equal(gate.locationToFile(path.join(rootDir, 'a.test.mjs') + ':1:2', rootDir), 'a.test.mjs');
  // Windows 上再直接验证一次双反斜杠解码（Linux 上没有盘符路径语义，不硬造）。
  if (process.platform === 'win32') {
    const winTap = path.join(rootDir, 'sub', 'b.test.mjs').replace(/\\/g, '\\\\') + ':3:4';
    assert.equal(gate.locationToFile(winTap, rootDir), 'sub/b.test.mjs');
  }
});

test('② 白名单格式校验：合法条目通过；缺字段/重复/绝对路径/.. 拒绝；仓库基线可加载', () => {
  const ok = gate.validateKnownFailures(knownDoc([entry('a.test.mjs', 'case')]));
  assert.equal(ok.length, 1);
  assert.deepEqual(ok[0], {
    file: 'a.test.mjs', name: 'case', reason: '夹具已知失败', owner: 'test', evidence: 'fixture',
  });
  for (const field of ['file', 'name', 'reason', 'owner', 'evidence']) {
    assert.throws(
      () => gate.validateKnownFailures(knownDoc([{ ...entry('a.test.mjs', 'case'), [field]: '' }])),
      new RegExp(field), '缺少 ' + field + ' 必须拒绝',
    );
  }
  assert.throws(() => gate.validateKnownFailures(knownDoc([entry('a.test.mjs', 'case'), entry('a.test.mjs', 'case')])), /重复条目/);
  for (const badFile of ['/abs/a.test.mjs', 'C:/abs/a.test.mjs', '../a.test.mjs', 'a/../b.test.mjs']) {
    assert.throws(() => gate.validateKnownFailures(knownDoc([entry(badFile, 'case')])), /仓库相对路径|file/, badFile + ' 必须拒绝');
  }
  assert.throws(() => gate.validateKnownFailures({ ...knownDoc([]), object: 'other' }), /object/);
  assert.throws(() => gate.validateKnownFailures({ ...knownDoc([]), recordedAt: '' }), /recordedAt/);
  assert.throws(() => gate.validateKnownFailures({ ...knownDoc([]), entries: 'x' }), /entries/);
  assert.throws(() => gate.validateKnownFailures(null), /JSON 对象/);
  // 仓库真实基线：可加载、file+name 唯一；基线归零（fail=0）是合法/目标状态，不再要求至少 1 条。
  const real = gate.readKnownFailures(gate.DEFAULT_KNOWN_FAILURES);
  assert.ok(Array.isArray(real.entries), '仓库基线 entries 必须是数组');
  assert.equal(new Set(real.entries.map((e) => e.file + ' :: ' + e.name)).size, real.entries.length);
  for (const item of real.entries) assert.match(item.file, /\.test\.mjs$/);
});

test('③ 白名单内失败 → exit 0 且标 known-baseline（TAP 仍完整输出）', (t) => {
  const rootDir = writeFixture(t, { [FLAT]: FLAT_TEST });
  const baseline = writeBaseline(t, [entry(FLAT, 'known flat fail')]);
  const result = gate.runFullP5(manifest(2, [FLAT]), fixedOpts(baseline), { rootDir, quiet: true });
  assert.equal(result.exitCode, 0, '白名单内失败应放行');
  assert.equal(result.counts.fail, 1);
  assert.equal(result.counts.tests, 2);
  assert.equal(result.evaluation.known.length, 1);
  assert.equal(result.evaluation.unexpected.length, 0);
  assert.equal(result.evaluation.stale.length, 0);
  const text = result.reportLines.join('\n');
  assert.match(text, /known-baseline: 1 条/);
  assert.match(text, /\[known-baseline\] flat\.test\.mjs :: known flat fail/);
  assert.match(text, /✅ p5 门禁通过/);
  assert.doesNotMatch(text, /\[unexpected\]/);
});

test('④ 白名单外失败 → exit 1（与已知失败并存也非零，禁止静默新失败）', (t) => {
  const rootDir = writeFixture(t, { [FLAT]: FLAT_TEST });
  // 基线只登记了 passing 用例 → 真正的失败是白名单外；passing 条目同时变成 stale。
  const staleOnly = writeBaseline(t, [entry(FLAT, 'flat passes')]);
  const bad = gate.runFullP5(manifest(2, [FLAT]), fixedOpts(staleOnly), { rootDir, quiet: true });
  assert.equal(bad.exitCode, 1);
  assert.equal(bad.evaluation.unexpected.length, 1);
  assert.equal(bad.evaluation.unexpected[0].name, 'known flat fail');
  assert.equal(bad.evaluation.stale.length, 1);
  const text = bad.reportLines.join('\n');
  assert.match(text, /\[unexpected\] flat\.test\.mjs :: known flat fail/);
  assert.match(text, /❌ p5 门禁失败/);
  // 已知失败 + 另一条新失败：两条都出现，exit 1。
  const root2 = writeFixture(t, {
    [FLAT]: FLAT_TEST.replace("test('flat passes', () => {});", "test('new surprise failure', () => { assert.equal(2, 3); });"),
  });
  const baseline = writeBaseline(t, [entry(FLAT, 'known flat fail')]);
  const mixed = gate.runFullP5(manifest(2, [FLAT]), fixedOpts(baseline), { rootDir: root2, quiet: true });
  assert.equal(mixed.exitCode, 1);
  assert.equal(mixed.evaluation.known.length, 1);
  assert.equal(mixed.evaluation.unexpected.length, 1);
  assert.equal(mixed.evaluation.unexpected[0].name, 'new surprise failure');
  assert.equal(mixed.evaluation.stale.length, 0);
});

test('⑤ stale 提示不弄红：不再失败的条目（passing/已删除）只告警，exit 0', (t) => {
  const rootDir = writeFixture(t, { [FLAT]: FLAT_TEST });
  const baseline = writeBaseline(t, [
    entry(FLAT, 'known flat fail'),
    entry(FLAT, 'flat passes'),
    entry('gone-removed.test.mjs', 'old case'),
  ]);
  const result = gate.runFullP5(manifest(2, [FLAT]), fixedOpts(baseline), { rootDir, quiet: true });
  assert.equal(result.exitCode, 0, 'stale 只提示，不弄红');
  assert.equal(result.evaluation.known.length, 1);
  assert.equal(result.evaluation.unexpected.length, 0);
  assert.deepEqual(result.evaluation.stale.map((e) => e.file + ' :: ' + e.name).sort(), [
    'flat.test.mjs :: flat passes',
    'gone-removed.test.mjs :: old case',
  ]);
  const text = result.reportLines.join('\n');
  assert.match(text, /⚠ 基线过期\/已不再失败 stale: 2 条/);
  assert.match(text, /\[stale\] flat\.test\.mjs :: flat passes/);
  assert.match(text, /\[stale\] gone-removed\.test\.mjs :: old case/);
  assert.match(text, /✅ p5 门禁通过/);
});

test('⑥ 严格模式/基线缺失/基线非法：全部失败按 unexpected；显式或默认基线损坏 fail-closed', (t) => {
  const rootDir = writeFixture(t, { [FLAT]: FLAT_TEST });
  const baseline = writeBaseline(t, [entry(FLAT, 'known flat fail')]);
  const strict = gate.runFullP5(manifest(2, [FLAT]), { noKnownFailures: true }, { rootDir, quiet: true, defaultKnownFailuresPath: baseline });
  assert.equal(strict.exitCode, 1, '--no-known-failures 必须回到严格 fail=0');
  assert.equal(strict.evaluation.unexpected.length, 1);
  assert.match(strict.reportLines.join('\n'), /--no-known-failures/);
  const missingDefault = gate.runFullP5(manifest(2, [FLAT]), {}, {
    rootDir, quiet: true, defaultKnownFailuresPath: path.join(rootDir, 'no-such-known-failures.json'),
  });
  assert.equal(missingDefault.exitCode, 1, '默认基线缺失时不自动放行');
  assert.equal(missingDefault.knownInfo.source, 'none');
  assert.match(missingDefault.reportLines.join('\n'), /未启用/);
  assert.throws(() => gate.resolveKnownFailures(fixedOpts(path.join(rootDir, 'missing.json'))), /无法读取 known-failures/);
  const broken = path.join(tempDir(t, 'p5-gate-broken-'), 'broken.json');
  fs.writeFileSync(broken, '{ not json');
  assert.throws(() => gate.resolveKnownFailures(fixedOpts(broken)), /不是合法 JSON/);
  const badShape = path.join(tempDir(t, 'p5-gate-shape-'), 'bad.json');
  fs.writeFileSync(badShape, JSON.stringify({ object: 'p5-known-failures', recordedAt: 'x', description: 'x', entries: [{ file: FLAT }] }));
  assert.throws(() => gate.resolveKnownFailures(fixedOpts(badShape)), /缺少非空字符串字段/);
});

test('⑦ 默认自动读取基线：文件存在即生效（source=default），可用显式路径覆盖', (t) => {
  const rootDir = writeFixture(t, { [FLAT]: FLAT_TEST });
  const baseline = writeBaseline(t, [entry(FLAT, 'known flat fail')]);
  const auto = gate.runFullP5(manifest(2, [FLAT]), {}, { rootDir, quiet: true, defaultKnownFailuresPath: baseline });
  assert.equal(auto.exitCode, 0);
  assert.equal(auto.knownInfo.source, 'default');
  assert.match(auto.reportLines.join('\n'), /默认自动读取/);
  // 显式路径优先于默认路径：显式给空基线 → 失败不外放。
  const empty = writeBaseline(t, []);
  const explicit = gate.runFullP5(manifest(2, [FLAT]), fixedOpts(empty), { rootDir, quiet: true, defaultKnownFailuresPath: baseline });
  assert.equal(explicit.exitCode, 1);
  assert.equal(explicit.knownInfo.source, 'explicit');
  assert.match(explicit.reportLines.join('\n'), /--known-failures 指定/);
});

test('⑧ 嵌套 describe/subtestsFailed：叶子命中基线 → exit 0；仅汇总无叶子 → 归属失败', (t) => {
  const rootDir = writeFixture(t, { [NESTED]: NESTED_TEST });
  const baseline = writeBaseline(t, [entry(NESTED, 'known nested fail')]);
  // Node TAP：describe 内 2 个 it → # tests 2 / fail 1；not ok 行含叶子 + suite 汇总（failCount=1）。
  const result = gate.runFullP5(manifest(2, [NESTED]), fixedOpts(baseline), { rootDir, quiet: true });
  assert.equal(result.counts.fail, 1);
  assert.equal(result.counts.tests, 2);
  assert.equal(result.evaluation.known.length, 1);
  assert.equal(result.evaluation.derived.length, 1, '应有 1 条 subtestsFailed 父级汇总');
  assert.equal(result.exitCode, 0, '叶子命中基线时父级汇总视为已覆盖');
  assert.match(result.reportLines.join('\n'), /父级汇总失败（subtestsFailed）: 1 条；其叶子失败全部命中基线/);
  // 只有汇总、没有叶子：无法归属 → fail-closed。
  assert.throws(
    () => gate.matchFailures({
      failures: [{ number: 1, name: 'suite', file: NESTED, failureType: 'subtestsFailed' }],
      knownEntries: [entry(NESTED, 'known nested fail')],
      failCount: 1,
    }),
    /没有叶子失败用例/,
  );
});

test('⑨ 计数/归属核对 fail-closed：缺计数、todo/cancelled、用例数不符、失败数对不上都拒绝', () => {
  const base = { tests: 2, pass: 1, skip: 0, fail: 1, todo: 0, cancelled: 0 };
  assert.deepEqual(gate.validateTapCounts({ ...base }, 2), { ...base });
  assert.throws(() => gate.validateTapCounts({ ...base, tests: NaN }, 2), /缺少计数 # tests/);
  assert.throws(() => gate.validateTapCounts({ ...base, todo: 1 }, 2), /todo/);
  assert.throws(() => gate.validateTapCounts({ ...base, cancelled: 1 }, 2), /cancelled/);
  assert.throws(() => gate.validateTapCounts({ ...base, tests: 3 }, 2), /case count mismatch/);
  assert.throws(() => gate.validateTapCounts({ ...base, fail: 0, pass: 1 }, 2), /incomplete\/failed cases/);
  const failure = { number: 1, name: 'fail', file: FLAT, failureType: 'testCodeFailure' };
  const entries = [entry(FLAT, 'fail')];
  assert.equal(gate.matchFailures({ failures: [failure], knownEntries: entries, failCount: 1 }).known.length, 1);
  assert.throws(
    () => gate.matchFailures({ failures: [failure], knownEntries: entries, failCount: 2 }),
    /归属无法核对/,
  );
  assert.throws(
    () => gate.matchFailures({ failures: [failure], knownEntries: entries, failCount: 0 }),
    /fail=0 但解析到 1 条 not ok/,
  );
  assert.throws(
    () => gate.matchFailures({
      failures: [failure, { ...failure, number: 2, name: 'second' }],
      knownEntries: [entry(FLAT, 'fail')],
      failCount: 1,
    }),
    /叶子失败=2（多于 TAP 计数）/,
  );
  // 空基线 + 无失败 → 通过。
  assert.equal(gate.evaluateFailureGate({ failures: [], knownEntries: entries, failCount: 0 }).ok, true);
  assert.equal(gate.evaluateFailureGate({ failures: [failure], knownEntries: [], failCount: 1 }).ok, false);
});

test('⑩ CLI：--check 仍只校验清单不读白名单；--help；非法参数组合 fail-closed', () => {
  assert.deepEqual(gate.parseCli(['--check']), {
    check: true, archtest: false, help: false, knownFailuresPath: null, knownFailuresExplicit: false, noKnownFailures: false,
  });
  assert.equal(gate.parseCli(['--known-failures', 'a.json']).knownFailuresPath, 'a.json');
  assert.equal(gate.parseCli(['--known-failures=b.json']).knownFailuresPath, 'b.json');
  assert.equal(gate.parseCli(['--no-known-failures']).noKnownFailures, true);
  assert.equal(gate.parseCli(['--archtest']).archtest, true);
  assert.throws(() => gate.parseCli(['--known-failures']), /缺少文件路径/);
  assert.throws(() => gate.parseCli(['--known-failures', '--no-known-failures']), /缺少文件路径/);
  assert.throws(() => gate.parseCli(['--what']), /未知参数/);
  assert.throws(() => gate.parseCli(['--check', '--known-failures', 'a.json']), /--check 只校验 manifest/);
  assert.throws(() => gate.parseCli(['--check', '--no-known-failures']), /--check 只校验 manifest/);
  assert.throws(() => gate.parseCli(['--known-failures', 'a.json', '--no-known-failures']), /不能同时使用/);
  const help = spawnSync(process.execPath, [runP5, '--help'], { encoding: 'utf8' });
  assert.equal(help.status, 0, help.stdout + help.stderr);
  assert.match(help.stdout, /--known-failures/);
  assert.match(help.stdout, /--no-known-failures/);
  assert.match(help.stdout, /--check/);
  assert.doesNotMatch(help.stdout, /=== p5 失败门禁/);
  // --check 只做清单校验：不会进入失败门禁汇总，也不会因 --known-failures 缺失而报错（参数本身禁止混用）。
  const check = spawnSync(process.execPath, [runP5, '--check'], { encoding: 'utf8' });
  assert.doesNotMatch(check.stdout + check.stderr, /=== p5 失败门禁/);
  assert.doesNotMatch(check.stdout + check.stderr, /known-baseline|\[stale\]|\[unexpected\]/);
  if (check.status === 0) {
    assert.match(check.stdout, /^p5 inventory verified: \d+ files \/ \d+ cases \/ allowed skip files:/m);
  } else {
    // 新增测试文件尚未登记进 package.json/p5TestFiles + p5-manifest 时，--check 只报清单不一致（预期中间态）。
    assert.match(check.stderr + check.stdout, /unregistered tests|p5 integrity mismatch/);
  }
  assert.equal(check.status === 0 || check.status === 1, true);
});

test('⑪ --archtest 子集复用基线：仅 archtest 范围条目参与匹配/stale；新失败仍非零', (t) => {
  const rootDir = writeFixture(t, {
    'server/tomorrow/archtest/a.test.mjs': FLAT_TEST,
  });
  const baseline = path.join(tempDir(t, 'p5-gate-arch-'), 'known.json');
  fs.writeFileSync(baseline, JSON.stringify(knownDoc([
    entry('server/tomorrow/archtest/a.test.mjs', 'known flat fail'),
    entry('server/tomorrow/other.test.mjs', 'outside scope'),
  ]), null, 2));
  const ok = gate.runArchtest(fixedOpts(baseline), { rootDir, quiet: true });
  assert.equal(ok.exitCode, 0);
  assert.equal(ok.counts.fail, 1);
  assert.equal(ok.evaluation.known.length, 1);
  assert.equal(ok.evaluation.stale.length, 0, '范围外条目不算 archtest stale');
  const text = ok.reportLines.join('\n');
  assert.match(text, /archtest 子集/);
  assert.match(text, /另有 1 条基线条目不在本模式范围/);
  // 基线不含 archtest 失败 → 非零。
  const missing = path.join(tempDir(t, 'p5-gate-arch2-'), 'known.json');
  fs.writeFileSync(missing, JSON.stringify(knownDoc([entry('server/tomorrow/other.test.mjs', 'outside scope')]), null, 2));
  const bad = gate.runArchtest(fixedOpts(missing), { rootDir, quiet: true });
  assert.equal(bad.exitCode, 1);
  assert.equal(bad.evaluation.unexpected.length, 1);
  assert.match(bad.reportLines.join('\n'), /\[unexpected\] server\/tomorrow\/archtest\/a\.test\.mjs :: known flat fail/);
});
