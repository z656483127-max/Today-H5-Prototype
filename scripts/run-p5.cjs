// Inventory and test contents are independently versioned. No automatic baseline acceptance.
//
// 门禁口径（cc 复核 ⑤，2026-12-08；cc 12-09 跨平台修正）：
//   ① tests === manifest.cases && fail === 0 && todo === 0 && pass + skipped === cases（manifest.cases 记**用例总数**）；
//      原口径「cases 记通过数」随平台变：Windows 跳 POSIX-only、Linux 跳 Windows-only，两边通过数不同，
//      清单按 Windows 实测 3727 定稿后 Linux（云端/CI）恒红（pass=3726 skip=2）。用例总数两边一致。
//   ② 平台固有 skip 只能来自白名单文件（Windows-only 与 POSIX-only 的文件都要登记）；
//   ③ skip 的测试文件必须 ⊆ manifest.allowedSkipFiles 白名单（JUnit reporter 定位文件归属），
//      白名单外的 skip 一律报错 —— 不再沿用 67e3224 的「skip 不阻塞」（任何新 skip 都能悄悄放行）。
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { verify, environment } = require('./p5-integrity.cjs');
const { validateAllowedSkipFiles, assertSkippedFilesAllowed } = require('./p5-skip-gate.cjs');

const root = path.resolve(__dirname, '..');

const tapCount = (stdout, name) => {
  const match = String(stdout || '').match(new RegExp('^# ' + name + ' (\\d+)$', 'm'));
  return match ? Number(match[1]) : NaN;
};

// 跑全量 p5。TAP 报 stdout（人看汇总/失败行），JUnit 落临时文件（门禁据此把 skip 归到测试文件）。
function runP5(expected) {
  if (!Number.isSafeInteger(expected.cases) || expected.cases < 1) throw Error('invalid case anchor');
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
    ], { cwd: root, env: environment(), encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    process.stdout.write(result.stdout || '');
    process.stderr.write(result.stderr || '');
    if (result.error) throw result.error;
    if (fs.existsSync(junitPath)) junitXml = fs.readFileSync(junitPath, 'utf8');
  } finally {
    fs.rmSync(reportDir, { recursive: true, force: true });
  }

  const count = tapCount(result.stdout, 'tests');
  const passN = tapCount(result.stdout, 'pass');
  const skipN = tapCount(result.stdout, 'skipped');
  const failN = tapCount(result.stdout, 'fail');
  const todoN = tapCount(result.stdout, 'todo');
  if (!Number.isSafeInteger(passN) || !Number.isSafeInteger(skipN) || failN !== 0 || todoN !== 0 || passN + skipN !== expected.cases) {
    throw Error('p5 incomplete/failed cases (pass=' + passN + ' skip=' + skipN + ' fail=' + failN + ' todo=' + todoN + ' cases=' + expected.cases + ')');
  }
  if (count !== expected.cases) throw Error('p5 case count mismatch: ' + count + ' != ' + expected.cases);
  assertSkippedFilesAllowed({ manifest: expected, junitXml, skipCount: skipN, root });
  process.exitCode = result.status ?? 1;
}

try {
  const expected = require('./p5-manifest.json');
  verify(expected);
  validateAllowedSkipFiles(expected);
  if (process.argv.includes('--check')) {
    console.log('p5 inventory verified: ' + Object.keys(expected.files).length + ' files / ' + expected.cases
      + ' cases / allowed skip files: ' + (expected.allowedSkipFiles.length ? expected.allowedSkipFiles.join(', ') : 'none'));
  } else {
    runP5(expected);
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
