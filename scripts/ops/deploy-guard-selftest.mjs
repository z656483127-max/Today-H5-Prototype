// scripts/ops/deploy-guard-selftest.mjs —— 部署防误部署 + 发布留痕校验 自测
//
// 2026-12-15 旧 worktree 误部署事故后加固的独立自测。只读、不 build、不重启、不写生产：
//   A. releaseVersionMatches 单元正反例（7 位 banner vs 8 位 short / 40 位 full）
//   B. demo-sync.cjs CLI：release / match（合成日志放临时目录）正反例 + 旧契约字段冻结
//   C. sync-demo.ps1 静态门禁：默认源=wt-muse2、旧源不在可执行代码、-Src/-Dst/-* 参数、
//      CheckOnly 出口在 build/重启之前、release 校验不再拿 7 位与 8 位做全等比较
//   D. 真实 PowerShell -CheckOnly 集成（只读）：外部 clean 源拒绝、dirty 拒绝（即使 -AllowForeignSrc）、
//      wt-muse2 + -AllowDirty 预检通过（6/6 正反例）且不写 sync-demo.log/.env.local；稳定入口 wrapper 转发退出码
//
// 注意：文件名刻意不用 *.test.mjs —— 不进入 p5 测试清单（避免未登记测试导致 p5 inventory 报错）；
//       需要纳入 p5 时由 lead 统一登记 package.json + p5-manifest。
// 运行：node scripts/ops/deploy-guard-selftest.mjs
// 退出码：0 全过；1 有失败。
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..', '..');
const helperPath = path.join(here, 'demo-sync.cjs');
const syncScript = path.join(here, 'sync-demo.ps1');
const wrapperPath = process.argv.includes('--repo-wrapper') ? path.join(here, 'sync-muse2.ps1') : 'D:\\todaycap\\sync-muse2.ps1';
const canonicalSrc = 'D:\\todaycap\\wt-muse2';
const dstDir = 'D:\\chatgpt today验证路径\\demo-acceptance';
const syncLog = 'C:\\todaycap\\logs\\sync-demo.log';
const { releaseVersionMatches } = require('./demo-sync.cjs');

const FULL = 'fae71d3be3bace141ff9d70620b17f62b0a89c44';
const state = { pass: 0, fail: 0 };
function test(name, fn) {
  try {
    fn();
    state.pass += 1;
    console.log('[PASS] ' + name);
  } catch (error) {
    state.fail += 1;
    console.log('[FAIL] ' + name + ' :: ' + (error && error.message ? error.message : String(error)));
  }
}
function runNode(args) {
  return spawnSync(process.execPath, [helperPath, ...args], { encoding: 'utf8', windowsHide: true, timeout: 30000 });
}
function sha256File(file) {
  try {
    return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  } catch {
    return null;
  }
}
function git(cwd, args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, timeout: 30000 });
  assert.equal(r.status, 0, 'git ' + args.join(' ') + ' 失败: ' + (r.stderr || ''));
  return r.stdout;
}
function makeCleanForeignRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deploy-guard-foreign-'));
  git(dir, ['init', '--quiet']);
  git(dir, ['config', 'user.email', 'deploy-guard@test.invalid']);
  git(dir, ['config', 'user.name', 'deploy-guard']);
  fs.writeFileSync(path.join(dir, 'README.md'), 'fixture\n');
  git(dir, ['add', '-A']);
  git(dir, ['commit', '--quiet', '-m', 'fixture']);
  return dir;
}

// ---------------------------------------------------------------- A. 匹配函数单元
test('A1 正例: 7 位 banner 是 8 位 short / 40 位 full 的前缀', () => {
  assert.equal(releaseVersionMatches('fae71d3', 'fae71d3b'), true);
  assert.equal(releaseVersionMatches('fae71d3', FULL), true);
  assert.equal(releaseVersionMatches('fae71d3', 'fae71d3'), true);
  assert.equal(releaseVersionMatches('fae71d3b', 'fae71d3'), true, '前缀规则对称：较短者 >=7 位即可');
  assert.equal(releaseVersionMatches(' FAE71D3 ', 'fae71d3b'), true, 'trim + 小写归一');
});
test('A2 反例: 首 7 位不一致 / unknown / 过短 / 非 hex / 空值', () => {
  assert.equal(releaseVersionMatches('fae71d4', 'fae71d3b'), false);
  assert.equal(releaseVersionMatches('unknown', 'fae71d3b'), false);
  assert.equal(releaseVersionMatches('fae71d', 'fae71d3b'), false);
  assert.equal(releaseVersionMatches('fae71', 'fae71d3b'), false);
  assert.equal(releaseVersionMatches('fae71zz', 'fae71d3b'), false);
  assert.equal(releaseVersionMatches('fae71d3', 'unknown'), false);
  assert.equal(releaseVersionMatches('fae71d3', ''), false);
  assert.equal(releaseVersionMatches('', 'fae71d3b'), false);
  assert.equal(releaseVersionMatches(null, 'fae71d3b'), false);
});

// ---------------------------------------------------------------- B. CLI 正反例（合成日志）
const tmpLogDir = fs.mkdtempSync(path.join(os.tmpdir(), 'deploy-guard-log-'));
try {
  const log = path.join(tmpLogDir, 'view-out.log');
  fs.writeFileSync(log, [
    '[req] {"ts":"x","path":"/api/health"}',
    '[tomorrow-release] {"version":"aaa1111","flags":{}}',
    '(reparsed)',
    '[tomorrow-release] {"version":"fae71d3","flags":{}}',
    '[req] {"ts":"y","path":"/api/health"}',
    '',
  ].join('\n'), 'utf8');
  const logUnknown = path.join(tmpLogDir, 'unknown.log');
  fs.writeFileSync(logUnknown, '[tomorrow-release] {"version":"unknown","flags":{}}\n', 'utf8');
  const logExact = path.join(tmpLogDir, 'exact.log');
  fs.writeFileSync(logExact, '[tomorrow-release] {"version":"aaa1111","flags":{}}\n', 'utf8');

  test('B1 release 正例: 7 位 banner fae71d3 + 8 位 expected fae71d3b -> exit 0 / ok=true（旧契约字段不变）', () => {
    const r = runNode(['release', '--log', log, '--expect', 'fae71d3b']);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const parsed = JSON.parse(r.stdout.trim());
    assert.deepEqual(parsed, { ok: true, found: true, version: 'fae71d3', expected: 'fae71d3b', object: 'demo-release-version' });
    assert.deepEqual(Object.keys(parsed).sort(), ['expected', 'found', 'object', 'ok', 'version'], 'release 旧契约字段集合冻结');
  });
  test('B2 release 正例: 7 位 exact（旧测试口径 banner=aaa1111 expect=aaa1111 场景仍通过）', () => {
    const r = runNode(['release', '--log', logExact, '--expect', 'aaa1111']);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.deepEqual(JSON.parse(r.stdout.trim()), { ok: true, found: true, version: 'aaa1111', expected: 'aaa1111', object: 'demo-release-version' });
  });
  test('B3 release 反例: 首 7 位不一致 / expected=unknown -> exit 1 / ok=false', () => {
    for (const bad of ['fae71d4c', '38a8aa1c', 'unknown']) {
      const r = runNode(['release', '--log', log, '--expect', bad]);
      assert.equal(r.status, 1, 'expected=' + bad + ' 应 fail-closed: ' + r.stdout);
      assert.equal(JSON.parse(r.stdout.trim()).ok, false);
    }
  });
  test('B4 release 反例: banner=unknown / 日志不存在 -> exit 1', () => {
    const r1 = runNode(['release', '--log', logUnknown, '--expect', 'fae71d3b']);
    assert.equal(r1.status, 1, r1.stdout);
    assert.equal(JSON.parse(r1.stdout.trim()).ok, false);
    const r2 = runNode(['release', '--log', path.join(tmpLogDir, 'no-such.log'), '--expect', 'fae71d3b']);
    assert.equal(r2.status, 1, r2.stdout);
    const p2 = JSON.parse(r2.stdout.trim());
    assert.equal(p2.ok, false);
    assert.equal(p2.found, false);
  });
  test('B5 match 正反例: prefix/exact 通过；不一致/unknown/过短/非法 expected 退出 1', () => {
    const goodPrefix = runNode(['match', '--version', 'fae71d3', '--expect', 'fae71d3b']);
    assert.equal(goodPrefix.status, 0, goodPrefix.stdout + goodPrefix.stderr);
    assert.deepEqual(JSON.parse(goodPrefix.stdout.trim()), { ok: true, version: 'fae71d3', expected: 'fae71d3b', match: 'prefix', object: 'demo-release-match' });
    const goodExact = runNode(['match', '--version', 'fae71d3', '--expect', 'fae71d3']);
    assert.equal(goodExact.status, 0, goodExact.stdout);
    assert.equal(JSON.parse(goodExact.stdout.trim()).match, 'exact');
    for (const [version, expected] of [['fae71d4', 'fae71d3b'], ['unknown', 'fae71d3b'], ['fae71d', 'fae71d3b'], ['fae71d3', 'unknown']]) {
      const bad = runNode(['match', '--version', version, '--expect', expected]);
      assert.equal(bad.status, 1, `banner=${version} expect=${expected} 应 exit 1`);
      assert.equal(JSON.parse(bad.stdout.trim()).ok, false);
    }
  });
} finally {
  fs.rmSync(tmpLogDir, { recursive: true, force: true });
}

// ---------------------------------------------------------------- C. 静态门禁
const ps1 = fs.readFileSync(syncScript, 'utf8');
const codeLines = ps1.split(/\r?\n/).filter((line) => !line.trim().startsWith('#'));
const code = codeLines.join('\n');

test('C1 默认源/目标与参数：-Src 默认 wt-muse2、-Dst 默认实际部署目标；-AllowForeignSrc/-AllowDirty/-CheckOnly 存在', () => {
  assert.match(ps1, /\$Src\s*=\s*'D:\\todaycap\\wt-muse2'/, '-Src 默认必须是主工作树 wt-muse2');
  assert.match(ps1, /\$Dst\s*=\s*'D:\\chatgpt today验证路径\\demo-acceptance'/, '-Dst 默认保持实际部署目标');
  assert.match(code, /\$CANONICAL_SRC\s*=\s*'D:\\todaycap\\wt-muse2'/, '唯一允许的主工作树常量');
  for (const flag of ['AllowForeignSrc', 'AllowDirty', 'CheckOnly']) {
    assert.match(ps1, new RegExp('\\[switch\\]\\$' + flag), '缺少参数 -' + flag);
  }
});
test('C2 旧 worktree 不再出现在可执行代码 / 不再是默认源', () => {
  assert.equal(/Desktop\\Today-H5-Prototype/i.test(code), false, '可执行代码不得再引用旧 worktree');
  assert.equal(/\$SRC\s*=\s*'C:\\Users/i.test(code), false, '不得再把 SRC 默认指到 C:\\Users\\...');
  assert.match(code, /if \(\$SRC -ine \$canonicalNorm\)/, '必须检查 SRC 是否为主工作树');
  assert.match(code, /if \(\$SRC_DIRTY\)/, '必须检查 SRC dirty');
  assert.match(code, /if \(-not \$AllowForeignSrc\)/, '非主工作树默认拒绝，仅 -AllowForeignSrc 放行');
  assert.match(code, /if \(-not \$AllowDirty\)/, 'dirty 默认拒绝，仅 -AllowDirty 放行');
});
test('C3 helper/verifier 从实际 SRC 的 scripts\\ops 解析；BUILD_SHA 取实际 SRC 的 git rev-parse', () => {
  assert.match(code, /\$OPS_DIR = Join-Path \$SRC 'scripts\\ops'/);
  assert.match(code, /\$HELPER = Join-Path \$OPS_DIR 'runtime-switches\.ps1'/);
  assert.match(code, /\$syncHelper = Join-Path \$OPS_DIR 'demo-sync\.cjs'/);
  assert.match(code, /git -C \$SRC rev-parse --short HEAD/);
  assert.match(code, /git -C \$SRC rev-parse HEAD/);
});
test('C4 -CheckOnly 出口在同步/build/重启之前；预检不写 sync-demo.log', () => {
  // 精确锚定预检出口块（`if ($CheckOnly) {` 后换行），不要命中 216 行的单行日志提示。
  const exitMatch = /\nif \(\$CheckOnly\) \{\r?\n/.exec(ps1);
  const checkOnlyAt = exitMatch ? exitMatch.index + 1 : -1;
  const syncStartAt = ps1.indexOf('已同步 ');
  const buildAt = ps1.indexOf('npx next build');
  const restartAt = ps1.indexOf('# ---- 重启 3803 ----');
  assert.ok(checkOnlyAt > 0, '未找到 CheckOnly 出口');
  assert.ok(syncStartAt > checkOnlyAt, 'CheckOnly 出口必须在同步之前');
  assert.ok(buildAt > checkOnlyAt, 'CheckOnly 出口必须在 build 之前');
  assert.ok(restartAt > checkOnlyAt, 'CheckOnly 出口必须在重启之前');
  const checkBlock = ps1.slice(checkOnlyAt, ps1.indexOf('# ---------- 运行态开关固化', checkOnlyAt));
  assert.match(checkBlock, /exit 0/, 'CheckOnly 必须 exit 0 返回');
  assert.equal(/npx next build|Start-Process|Set-DemoBuildSha|Copy-Item/.test(checkBlock), false, 'CheckOnly 块内不得出现 build/重启/写 .env/复制动作');
  assert.match(ps1, /if \(-not \$CheckOnly(?: -and -not \$SmokeOnly)?\) \{ \$line \| Out-File/, 'Say 在 CheckOnly 下不得写日志');
});
test('C5 release 校验：使用 demo-sync.cjs 的 ok（前缀规则），不再拿 7 位 banner 与 8 位 short 做全等', () => {
  assert.equal(/\$release\.version -ne \$BUILD_SHA/.test(ps1), false, '必须移除旧的 7 位 vs 8 位全等比较');
  assert.match(ps1, /\$release\.ok -ne \$true/, '必须以 release.ok（releaseVersionMatches）为门禁');
  assert.match(ps1, /releaseVersionMatches/);
  assert.match(ps1, /\$BUILD_SHA_7 = \$BUILD_SHA\.Substring\(0, 7\)/);
  // 部署后校验锚点仍必须在重启之后（旧测试 demo-sync.test.mjs 冻结）
  const restartAt = ps1.indexOf('# ---- 重启 3803 ----');
  const releaseAnchorAt = ps1.search(/demo-sync\.cjs release|release\s+--log/);
  assert.ok(restartAt > 0 && releaseAnchorAt > restartAt, 'release --log 校验锚点必须在重启之后');
  // build verifier 调用锚点必须在 next build 之后、重启之前（verify-build.test.mjs 冻结）
  const buildAt = ps1.indexOf('npx next build');
  const verifierAt = ps1.indexOf('verify-build.cjs');
  assert.ok(verifierAt > buildAt && verifierAt < restartAt, 'verify-build.cjs 首个锚点必须在 build 之后、重启之前');
});
test('C6 稳定入口 D:\\todaycap\\sync-muse2.ps1 是薄封装（转发到 repo 脚本，不再维护第二份副本）', () => {
  assert.ok(fs.existsSync(wrapperPath), '缺少稳定入口 ' + wrapperPath);
  const wrapper = fs.readFileSync(wrapperPath, 'utf8');
  assert.match(wrapper, /wt-muse2\\scripts\\ops\\sync-demo\.ps1/, 'wrapper 必须转发到 repo 内唯一实现');
  assert.match(wrapper, /& \$script @args/, 'wrapper 必须原样转发参数');
  assert.match(wrapper, /exit \$LASTEXITCODE/, 'wrapper 必须透传退出码');
  assert.equal(/Desktop\\Today-H5-Prototype/i.test(wrapper), false, 'wrapper 不得引用旧 worktree');
  assert.equal(/\$Src\s*=\s*'C:\\Users/i.test(wrapper), false);
});

// ---------------------------------------------------------------- D. 真实 PowerShell -CheckOnly 集成（只读）
function psAvailable() {
  if (process.platform !== 'win32') return false;
  const probe = spawnSync('powershell.exe', ['-NoProfile', '-Command', 'exit 0'], { encoding: 'utf8', windowsHide: true, timeout: 20000 });
  return probe.status === 0;
}
function runCheckOnly(extraArgs, viaWrapper) {
  // 用 -Command 包一层 [Console]::OutputEncoding=UTF8，让 Node 管道能正确解码中文断言；同时透传退出码。
  const target = viaWrapper ? wrapperPath : syncScript;
  // 开关（以 - 开头）必须保持裸 token，否则会被 PowerShell 当成位置参数（如绑定到 $Src）；路径值再单引号包裹。
  const quotedArgs = extraArgs.map((a) => {
    const text = String(a);
    return text.startsWith('-') ? text : "'" + text.replace(/'/g, "''") + "'";
  }).join(' ');
  const cmd = "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; & '" + target.replace(/'/g, "''") + "' -CheckOnly " + quotedArgs + '; exit $LASTEXITCODE';
  return spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', cmd], {
    encoding: 'utf8', windowsHide: true, timeout: 120000, maxBuffer: 8 * 1024 * 1024,
  });
}

if (!psAvailable()) {
  console.log('[SKIP] D 组：当前平台没有可用的 Windows PowerShell（powershell.exe），仅执行 A/B/C 静态与单元自测');
} else {
  let foreignRepo = null;
  try {
    foreignRepo = makeCleanForeignRepo();
  } catch (error) {
    console.log('[SKIP] D 组：无法创建临时 git 夹具仓库: ' + error.message);
  }

  if (foreignRepo) {
    test('D1 外部 clean SRC（临时 git 仓）默认拒绝：exit 1，且在 helper/selftest 之前即被拒', () => {
      const r = runCheckOnly(['-Src', foreignRepo], false);
      assert.equal(r.status, 1, '外部源必须 exit 1；stdout=' + r.stdout.slice(0, 600) + ' stderr=' + r.stderr.slice(0, 300));
      assert.match(r.stdout, /\[src\]/, '必须打印 SRC 分支/HEAD/dirty 信息');
      assert.match(r.stdout, /dirty=False/, '必须打印 dirty 状态');
      assert.match(r.stdout, /不是唯一允许的主工作树/, '必须明确提示拒绝非主工作树');
      assert.equal(/\[release-selftest/.test(r.stdout), false, '外部源应在 selftest 之前被拒绝');
      assert.equal(/已同步 /.test(r.stdout), false, '绝不能进入同步');
    });

    test('D2 外部源 + dirty + -AllowForeignSrc：仍被 dirty 拒绝；仅 -AllowDirty 才过该门', () => {
      fs.writeFileSync(path.join(foreignRepo, 'dirty-probe.txt'), 'uncommitted\n');
      const r = runCheckOnly(['-Src', foreignRepo, '-AllowForeignSrc'], false);
      assert.equal(r.status, 1, 'dirty 必须 exit 1；stdout=' + r.stdout.slice(0, 600));
      assert.match(r.stdout, /\[src\]/, '必须打印 SRC 信息');
      assert.match(r.stdout, /dirty=True/, '必须打印 dirty=True');
      assert.match(r.stdout, /AllowForeignSrc/, '必须显示显式放行外部源');
      assert.match(r.stdout, /工作区 dirty/, '必须明确提示 dirty 拒绝');
      assert.equal(/\[release-selftest/.test(r.stdout), false, 'dirty 应在 selftest 之前被拒绝');
      assert.equal(/已同步 /.test(r.stdout), false, '绝不能进入同步');
    });
  }

  const envFile = path.join(dstDir, '.env.local');
  if (!fs.existsSync(canonicalSrc) || !fs.existsSync(dstDir) || !fs.existsSync(envFile)) {
    console.log('[SKIP] D3/D4：本机缺少 ' + canonicalSrc + ' 或 ' + dstDir + '（含 .env.local），跳过 wt-muse2 预检通过用例');
  } else {
    const shortSha = git(canonicalSrc, ['rev-parse', '--short', 'HEAD']).trim();
    const fullHead = git(canonicalSrc, ['rev-parse', 'HEAD']).trim();
    const status = git(canonicalSrc, ['status', '--porcelain']);
    const isDirty = status.trim().length > 0;

    test('D3 wt-muse2 -CheckOnly -AllowDirty：预检通过（exit 0）、6/6 正反例 PASS、且不写 sync-demo.log/.env.local', () => {
      const logBefore = sha256File(syncLog);
      const envBefore = sha256File(envFile);
      const r = runCheckOnly(['-AllowDirty'], false);
      assert.equal(r.status, 0, 'wt-muse2 预检必须通过；stdout=' + r.stdout.slice(-1600) + ' stderr=' + r.stderr.slice(0, 400));
      assert.match(r.stdout, /git 根=D:\\todaycap\\wt-muse2/i, 'SRC 必须解析为 wt-muse2');
      assert.match(r.stdout, new RegExp('short=' + shortSha), 'BUILD_SHA 必须来自实际 SRC 的 git rev-parse');
      assert.match(r.stdout, new RegExp('HEAD=' + fullHead), '必须打印完整 HEAD');
      assert.match(r.stdout, new RegExp('dirty=' + (isDirty ? 'True' : 'False')), '必须打印 dirty 真实状态');
      assert.equal((r.stdout.match(/\[release-selftest PASS\]/g) || []).length, 6, '正例 2 + 反例 4 必须 6/6 PASS');
      assert.match(r.stdout, /\[release-selftest\] 全部通过/);
      assert.match(r.stdout, /\[check-only\] 预检通过/);
      assert.match(r.stdout, /\[ops\] build-verifier=D:\\todaycap\\wt-muse2\\scripts\\ops\\verify-build\.cjs/i, 'verifier 必须在 wt-muse2 下找到');
      assert.match(r.stdout, /\[ops\] runtime-switches=D:\\todaycap\\wt-muse2\\scripts\\ops\\runtime-switches\.ps1/i, 'runtime-switches 必须在 wt-muse2 下找到');
      assert.equal(/\[check-only\] 已停止/.test(r.stdout), true);
      assert.equal(sha256File(syncLog), logBefore, 'CheckOnly 不得写 sync-demo.log');
      assert.equal(sha256File(envFile), envBefore, 'CheckOnly 不得改 .env.local');
    });

    if (fs.existsSync(wrapperPath)) {
      test('D4 稳定入口 wrapper：-CheckOnly 参数与退出码透传（wt-muse2 -AllowDirty -> 0；外部源 -> 1）', () => {
        const ok = runCheckOnly(['-AllowDirty'], true);
        assert.equal(ok.status, 0, 'wrapper 预检应 exit 0；stdout=' + ok.stdout.slice(-1200) + ' stderr=' + ok.stderr.slice(0, 300));
        assert.match(ok.stdout, /\[check-only\] 预检通过/);
        assert.equal((ok.stdout.match(/\[release-selftest PASS\]/g) || []).length, 6);
        if (foreignRepo) {
          const bad = runCheckOnly(['-Src', foreignRepo], true);
          assert.equal(bad.status, 1, 'wrapper 必须透传失败退出码');
          assert.match(bad.stdout, /不是唯一允许的主工作树/);
        }
      });
    }
  }
  if (foreignRepo) {
    try { fs.rmSync(foreignRepo, { recursive: true, force: true }); } catch { }
  }
}

console.log('');
console.log('=== deploy-guard selftest: PASS=' + state.pass + ' FAIL=' + state.fail + ' ===');
process.exitCode = state.fail === 0 ? 0 : 1;
