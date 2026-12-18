// demo-sync.cjs 回归（2026-12-07 部署留痕 + 中文路径修复）：
//   ① 根因复现：git ls-files 默认把非 ASCII 路径输出成 C 风格八进制转义（"docs/...\345\..."），
//      手工部署脚本直接拼路径 → 52 个中文/带圈号文件名的 docs/evals 从不进 demo；
//   ② 修复口径：listTracked 走 `git -c core.quotepath=false ls-files -z`，原样返回 UTF-8 路径；
//   ③ copyTracked 把中文文件逐字节复制到目标并复核（二次运行全 unchanged）；
//   ④ 真实主仓 docs/evals：全部 tracked 文件（含 ≥52 个非 ASCII 名）可同步且复核通过；
//   ⑤ releaseVersion 从 3803 启动日志解析 [tomorrow-release] version，供部署后校验
//      "线上 banner 版本 == 本次构建 SHA"；
//   ⑥ sync-demo.ps1 接线静态冻结：git rev-parse 取 SHA → fail-closed → docs/evals 同步 →
//      写 demo .env.local + 进程 env → 重启后校验 release banner → 部署清单留痕。
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const {
  listTracked, copyTracked, verifyTracked, releaseVersion, runPrune, runSnapshot,
} = require('./demo-sync.cjs');

const script = fileURLToPath(new URL('./demo-sync.cjs', import.meta.url));
const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
const syncDemo = path.join(repoRoot, 'scripts', 'ops', 'sync-demo.ps1');
const GIT_AVAILABLE = spawnSync('git', ['--version'], { encoding: 'utf8' }).status === 0;

function git(cwd, args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
  assert.equal(result.status, 0, 'git ' + args.join(' ') + ' 失败: ' + result.stderr);
  return result.stdout;
}

// 临时 git 仓库：中文/带圈号文件名 + docs/evals 之外的干扰文件
function makeFixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'demo-sync-src-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  git(root, ['init', '--quiet']);
  git(root, ['config', 'user.email', 'demo-sync@test.invalid']);
  git(root, ['config', 'user.name', 'demo-sync-test']);
  const files = {
    'docs/plan/中文路径回归-20261207.md': '# 中文文件\n',
    'docs/deliveries/cc-工作单③④-20261207-dsh.md': '# 带圈号 ③④\n',
    'evals/memory/REPORT-记忆基准100题-20261207.md': '# eval 报告\n',
    'docs/ascii/plain.md': '# plain ascii\n',
    'server/outside-scope.mjs': '// must not be listed\n',
  };
  for (const [rel, body] of Object.entries(files)) {
    const target = path.join(root, ...rel.split('/'));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, body);
  }
  git(root, ['add', '-A']);
  git(root, ['commit', '--quiet', '-m', 'fixture']);
  return root;
}

function tempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('① 根因复现：默认 git ls-files 把中文路径转义成八进制串（直接拼路径必失败）', (t) => {
  if (!GIT_AVAILABLE) return t.skip('git 不可用');
  const root = makeFixture(t);
  const raw = git(root, ['ls-files']);
  const quoted = raw.split('\n').filter((line) => line.startsWith('"'));
  assert.ok(quoted.length >= 3, '默认输出应包含引号包裹的转义路径');
  assert.ok(quoted.some((line) => /\\[0-7]{3}/.test(line)), '转义路径应含 \\NNN 八进制串');
  // 手工部署脚本的写法：把带引号/转义的字符串直接 join 到磁盘路径 → 文件不存在
  const naive = path.join(root, quoted[0]);
  assert.equal(fs.existsSync(naive), false, '带引号/转义的路径不是有效磁盘路径（52 个文件被漏掉的根因）');
});

test('② listTracked 用 core.quotepath=false + -z 返回原始中文路径（无引号/八进制转义）', (t) => {
  if (!GIT_AVAILABLE) return t.skip('git 不可用');
  const root = makeFixture(t);
  const files = listTracked(root, ['docs', 'evals']);
  assert.ok(files.includes('docs/plan/中文路径回归-20261207.md'), '中文路径必须原样返回');
  assert.ok(files.includes('docs/deliveries/cc-工作单③④-20261207-dsh.md'), '带圈号路径必须原样返回');
  for (const rel of files) {
    assert.equal(rel.startsWith('"'), false, '不得出现引号包裹路径: ' + rel);
    assert.equal(/\\[0-7]{3}/.test(rel), false, '不得出现八进制转义路径: ' + rel);
  }
  assert.equal(files.filter((rel) => /[^\x00-\x7F]/.test(rel)).length, 3, '3 个非 ASCII 文件全部列出');
  assert.equal(files.some((rel) => rel.startsWith('server/')), false, 'docs/evals 之外的 tracked 文件不进入同步清单');
  assert.equal(files.length, 4);
});

test('③ copyTracked 逐字节复制中文文件并复核（二次运行全部 unchanged）', (t) => {
  if (!GIT_AVAILABLE) return t.skip('git 不可用');
  const root = makeFixture(t);
  const dest = tempDir(t, 'demo-sync-dst-');
  const files = listTracked(root, ['docs', 'evals']);
  const first = copyTracked({ root, dest, files });
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(first.total, 4);
  assert.equal(first.copied, 4);
  assert.equal(first.unchanged, 0);
  assert.equal(first.nonAscii, 3);
  assert.equal(first.verified, 4);
  assert.deepEqual(first.missing, []);
  assert.deepEqual(first.mismatched, []);
  // 目标文件存在且内容逐字节一致
  for (const rel of files) {
    const src = fs.readFileSync(path.join(root, ...rel.split('/')));
    const dst = fs.readFileSync(path.join(dest, ...rel.split('/')));
    assert.deepEqual(dst, src, rel + ' 复制后字节应一致');
  }
  const second = copyTracked({ root, dest, files });
  assert.equal(second.ok, true);
  assert.equal(second.copied, 0, '二次运行不得重复复制');
  assert.equal(second.unchanged, 4);
  const verified = verifyTracked({ root, dest, files });
  assert.deepEqual(verified.missing, []);
  assert.deepEqual(verified.mismatched, []);
  assert.equal(verified.verified, 4);
  // CLI 契约（sync-demo.ps1 用 ConvertFrom-Json 解析 stdout 最后一行）：
  const cliDest = tempDir(t, 'demo-sync-cli-');
  const listed = spawnSync(process.execPath, [script, 'list', '--root', root, '--dirs', 'docs,evals'], { encoding: 'utf8' });
  assert.equal(listed.status, 0, listed.stdout + listed.stderr);
  assert.deepEqual(JSON.parse(listed.stdout.trim()), { ok: true, total: 4, nonAscii: 3 });
  const copiedCli = spawnSync(process.execPath, [script, 'copy', '--root', root, '--dest', cliDest, '--dirs', 'docs,evals'], { encoding: 'utf8' });
  assert.equal(copiedCli.status, 0, copiedCli.stdout + copiedCli.stderr);
  const cliSummary = JSON.parse(copiedCli.stdout.trim());
  assert.equal(cliSummary.ok, true);
  assert.equal(cliSummary.copied, 4);
  assert.equal(cliSummary.nonAscii, 3);
  assert.equal(cliSummary.verified, 4);
});

test('④ 真实主仓 docs/evals：全部 tracked 文件（含 ≥52 个非 ASCII 名）同步到临时目录并复核', (t) => {
  if (!GIT_AVAILABLE) return t.skip('git 不可用');
  const dest = tempDir(t, 'demo-sync-real-');
  const files = listTracked(repoRoot, ['docs', 'evals']);
  const nonAscii = files.filter((rel) => /[^\x00-\x7F]/.test(rel));
  assert.ok(nonAscii.length >= 52, '主仓 docs/evals 应有 ≥52 个非 ASCII 文件名（2026-12-07 实测 52 个），实际 ' + nonAscii.length);
  for (const rel of files) {
    assert.equal(/\\[0-7]{3}/.test(rel), false, '真实仓库也不得出现八进制转义路径: ' + rel);
  }
  const result = copyTracked({ root: repoRoot, dest, files });
  assert.equal(result.ok, true, '真实主仓 docs/evals 同步后复核失败: ' + JSON.stringify({ missing: result.missing, mismatched: result.mismatched }));
  assert.equal(result.missing.length, 0);
  assert.equal(result.mismatched.length, 0);
  assert.equal(result.nonAscii, nonAscii.length);
  // 逐个确认 52+ 个中文文件真的落到目标目录（不是只在清单里）
  for (const rel of nonAscii) {
    assert.ok(fs.existsSync(path.join(dest, ...rel.split('/'))), rel + ' 应已同步到目标目录');
  }
});

test('⑤ releaseVersion 取最后一条 [tomorrow-release]；CLI 在版本不匹配/缺日志时退出 1', (t) => {
  const log = path.join(tempDir(t, 'demo-sync-log-'), 'view-out.log');
  fs.writeFileSync(log, [
    '[req] {"ts":"x","path":"/api/health"}',
    '[tomorrow-release] {"version":"aaa1111","flags":{}}',
    '(reparsed)',
    '[tomorrow-release] {"version":"4314bb5","flags":{},"storage":{}}',
    '[req] {"ts":"y","path":"/api/health"}',
    '',
  ].join('\n'));
  const parsed = releaseVersion(log);
  assert.equal(parsed.found, true);
  assert.equal(parsed.version, '4314bb5', '必须取最后一条 banner');
  const ok = spawnSync(process.execPath, [script, 'release', '--log', log, '--expect', '4314bb5'], { encoding: 'utf8' });
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.deepEqual(JSON.parse(ok.stdout.trim()), { ok: true, found: true, version: '4314bb5', expected: '4314bb5', object: 'demo-release-version' });
  const mismatch = spawnSync(process.execPath, [script, 'release', '--log', log, '--expect', 'deadbee'], { encoding: 'utf8' });
  assert.equal(mismatch.status, 1, '版本不匹配必须 fail-closed');
  assert.equal(JSON.parse(mismatch.stdout.trim()).ok, false);
  const missing = spawnSync(process.execPath, [script, 'release', '--log', path.join(os.tmpdir(), 'no-such-view-out.log'), '--expect', '4314bb5'], { encoding: 'utf8' });
  assert.equal(missing.status, 1, '缺少启动日志必须 fail-closed');
  assert.equal(releaseVersion(path.join(os.tmpdir(), 'no-such-view-out.log')).found, false);
});

test('⑥ sync-demo.ps1 接线冻结：rev-parse 取 SHA → fail-closed → docs/evals 同步 → .env.local/进程 env 注入 → 重启后 release 校验 + 部署清单', () => {
  const ps1 = fs.readFileSync(syncDemo, 'utf8');
  const shaAt = ps1.search(/rev-parse\s+--short\s+HEAD/);
  assert.ok(shaAt > 0, 'sync-demo.ps1 必须用 git rev-parse --short HEAD 解析构建 SHA');
  const failClosedAt = ps1.search(/-notmatch\s+'\^\[0-9a-f\]\{7,40\}\$'/);
  assert.ok(failClosedAt > shaAt, 'SHA 解析失败必须 fail-closed（正则 7-40 hex 校验）');
  const helperAt = ps1.indexOf('demo-sync.cjs');
  assert.ok(helperAt > 0, 'sync-demo.ps1 必须调用 scripts/ops/demo-sync.cjs');
  const dirsAt = ps1.indexOf('docs,evals');
  assert.ok(dirsAt > helperAt, 'docs/evals 必须作为 tracked 清单交给同步器（中文路径安全）');
  // 注释里说明根因可以提 git ls-files；可执行代码不得再直接调用未加 -z 的版本。
  const codeOnly = ps1.split(/\r?\n/).filter((line) => !line.trim().startsWith('#')).join('\n');
  assert.equal(/git\s+ls-files(?!\s+-z)/.test(codeOnly), false, 'sync-demo.ps1 不得再直接使用未加 -z 的 git ls-files');
  const envAt = ps1.indexOf("SetEnvironmentVariable('TOMORROW_BUILD_SHA'");
  assert.ok(envAt > 0, '重启前必须注入 TOMORROW_BUILD_SHA 进程 env');
  const envFileAt = ps1.indexOf('TOMORROW_BUILD_SHA=');
  assert.ok(envFileAt > 0, '必须把 TOMORROW_BUILD_SHA 写进 demo .env.local（watchdog/start-all 重启后仍可追溯）');
  const restartAt = ps1.indexOf('# ---- 重启 3803 ----');
  assert.ok(restartAt > 0, '找得到重启锚点');
  assert.ok(shaAt < restartAt, 'SHA 解析必须在重启前');
  assert.ok(helperAt < restartAt, 'docs/evals 同步必须在重启前');
  assert.ok(envAt < restartAt, 'TOMORROW_BUILD_SHA 注入必须在重启前');
  const releaseAt = ps1.search(/demo-sync\.cjs release|release\s+--log/);
  assert.ok(releaseAt > restartAt, '重起后必须校验 [tomorrow-release] 的 version');
  const releaseBlock = ps1.slice(releaseAt, releaseAt + 2000);
  assert.match(releaseBlock, /exit 1/, 'release 校验失败必须 exit 1（不再"重启完就当成功"）');
    assert.ok(ps1.lastIndexOf('deploy-manifest.json') > releaseAt, '部署清单必须落盘留痕（deploy-manifest.json）');
    assert.match(ps1, /deploy-manifests\.jsonl/, '部署清单需追加历史（deploy-manifests.jsonl）');
    // 2026-12-18 真实事故：Get-ChildItem 的 -Path 把 [eventId]/[id] 当通配符，动态 API 路由从未同步到线上；
    // components/ 与根 server.js 也不在复制清单，导致线上跑 12/11 旧代码。必须使用 -LiteralPath 且覆盖这些路径。
    assert.match(ps1, /Get-ChildItem -LiteralPath \$srcDir -Recurse -File/, '源码递归复制必须用 -LiteralPath，避免方括号动态路由被通配符吞掉');
    assert.match(ps1, /Copy-Item -LiteralPath \$f\.FullName -Destination \$target -Force/, 'Copy-Item 源路径必须是 -LiteralPath，否则 [eventId] 复制仍被当通配符失败');
    assert.match(ps1, /\[IO\.Directory\]::CreateDirectory\(\$targetDir\)/, '目标目录创建不得经 PowerShell 通配符路径');
    assert.match(ps1, /\$dirs = @\([^\r\n]*'components'/, '同步目录必须包含 components');
    assert.match(ps1, /'server-3803\.js', 'server\.js'/, '根文件同步必须包含 server.js');
  });

// ---------------------------------------------------------------------------
// P0-3 / H2（2026-12-15）：部署增量删除（仓库删除清单） + 同步快照
//   ⑦ 回退场景：B3 文件在快照里 tracked:true；回退到父提交后 prune 删除 DST 的 B3 文件，运行数据/用户数据/受保护路径不动；
//   ⑧ 保守跳过：DST 被本地改过（hash 不符）→ 不删；快照里 untracked → 不删；坏快照/无基线 → 首轮安全不删；
//   ⑨ 部署 manifest 兜底：无快照时按上次部署 commit 的 git tracked 清单删除；dry-run 只出清单；
//   ⑩ CLI 契约：stdout 纯 ASCII 单行 JSON（中文路径转义）、报告 UTF-8、缺参 fail-closed。
// ---------------------------------------------------------------------------
function writeTree(base, files) {
  for (const [rel, body] of Object.entries(files)) {
    const target = path.join(base, ...rel.split('/'));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, body);
  }
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
}

function initRepo(root, files) {
  git(root, ['init', '--quiet']);
  git(root, ['config', 'user.email', 'demo-sync@test.invalid']);
  git(root, ['config', 'user.name', 'demo-sync-test']);
  writeTree(root, files);
  git(root, ['add', '-A']);
  git(root, ['commit', '--quiet', '-m', 'base']);
  return git(root, ['rev-parse', 'HEAD']).trim();
}

test('⑦ H2 回退：快照 tracked:true 的 B3 文件在仓库回退后被清理；运行数据/用户数据/受保护路径不动', (t) => {
  if (!GIT_AVAILABLE) return t.skip('git 不可用');
  const repo = tempDir(t, 'prune-h2-src-');
  const dst = tempDir(t, 'prune-h2-dst-');
  const baseFiles = {
    'app/admin/route.js': '// base admin\n',
    'app/tomorrow/page.js': '// base page\n',
    'server/tomorrow/chat/reply.js': '// base reply\n',
    'public/tomorrow.html': '<html>base</html>\n',
    'scripts/ops/sync-demo.ps1': '# base ops\n',
    'lib/foo.js': '// lib\n',
  };
  const headBase = initRepo(repo, baseFiles);
  const b3Additions = {
    'app/admin/config/route.js': '// B3 admin config\n',
    'app/admin/ops/route.js': '// B3 admin ops\n',
    'app/api/admin/config/route.js': '// B3 api config\n',
    'server/tomorrow/contracts/adminTunables.js': '// B3 tunables\n',
    'server/tomorrow/runtimeOverrides.js': '// B3 overrides\n',
    'server/tomorrow/application/adminConfig.js': '// B3 adminConfig\n',
    'server/tomorrow/adminConfig.test.mjs': '// B3 tests\n',
  };
  // B3 提交：6 个 B3 文件 + 测试文件 + 一个 tracked 的 public/downloads 文件（受保护，回退后也不得被通用删除）。
  writeTree(repo, { ...b3Additions, 'public/downloads/keep.html': '<html>tracked download</html>\n' });
  git(repo, ['add', '-A']);
  git(repo, ['commit', '--quiet', '-m', 'b3']);
  const snapshotPath = path.join(tempDir(t, 'prune-h2-snap-'), 'deploy-sync-snapshot.json');
  const snap = runSnapshot({ root: repo, snapshotPath });
  assert.equal(snap.ok, true);
  const snapshot = readJson(snapshotPath);
  for (const rel of Object.keys(b3Additions)) {
    assert.equal(snapshot.files[rel] && snapshot.files[rel].tracked, true, rel + ' 快照应记录 tracked:true');
  }
  assert.equal(snapshot.files['public/downloads/keep.html'].tracked, true);
  // 把 B3 工作树复制到 DST，并放入运行产物/用户数据/受保护文件。
  for (const dir of ['app', 'server', 'public', 'lib', 'scripts']) {
    fs.cpSync(path.join(repo, dir), path.join(dst, dir), { recursive: true });
  }
  writeTree(dst, {
    'server/tomorrow/generate/artifacts/abc/meta.json': '{"runtime":true}\n',
    'public/downloads/bridge-check.txt': 'runtime download\n',
    'public/ca.crt': 'cert\n',
    'scripts/ops/sync-demo.ps1.bak-p0fix': '# backup\n',
    'server/data/migrations/001_init.sql': 'CREATE TABLE t();\n',
    '.env.local': 'PORT=3803\n',
    '.next/BUILD_ID': 'stale-build\n',
    'data/app.sqlite': 'sqlite\n',
    'view-data/keep.sqlite': 'sqlite\n',
  });
  // 模拟回退到 B3 父提交：B3 文件从工作树消失。
  git(repo, ['reset', '--hard', '--quiet', headBase]);
  for (const rel of Object.keys(b3Additions)) {
    assert.equal(fs.existsSync(path.join(repo, ...rel.split('/'))), false, '回退后源码不应有 ' + rel);
    assert.equal(fs.existsSync(path.join(dst, ...rel.split('/'))), true, '清理前 DST 应有 ' + rel);
  }
  const reportPath = path.join(tempDir(t, 'prune-h2-report-'), 'deploy-prune-report.json');
  const result = runPrune({ root: repo, dest: dst, snapshotPath, manifestPath: '', reportPath });
  assert.equal(result.ok, true, JSON.stringify({ deleteErrors: result.deleteErrors, report: result.report }));
  const expectedDeleted = Object.keys(b3Additions).sort();
  assert.deepEqual(result.reportObject.deleted.sort(), expectedDeleted, '回退后应清理全部 B3 文件（含 adminConfig.test.mjs）');
  for (const rel of expectedDeleted) {
    assert.equal(fs.existsSync(path.join(dst, ...rel.split('/'))), false, rel + ' 应从 DST 删除');
  }
  // 父提交仍存在的文件 / 受保护文件 / 运行数据全部保留。
  for (const rel of [
    'app/admin/route.js', 'app/tomorrow/page.js', 'server/tomorrow/chat/reply.js', 'public/tomorrow.html',
    'public/downloads/keep.html',
    'server/tomorrow/generate/artifacts/abc/meta.json', 'public/downloads/bridge-check.txt', 'public/ca.crt',
    'scripts/ops/sync-demo.ps1.bak-p0fix', 'server/data/migrations/001_init.sql',
    '.env.local', '.next/BUILD_ID', 'data/app.sqlite', 'view-data/keep.sqlite',
  ]) {
    assert.equal(fs.existsSync(path.join(dst, ...rel.split('/'))), true, rel + ' 不得被误删');
  }
  const report = readJson(reportPath);
  assert.equal(report.summary.deleted, expectedDeleted.length);
  assert.equal(report.dryRun, false);
  assert.match(report.note, /只删除仓库已删除/);
  // 幂等：再跑一次不报错（B3 已不在 DST → missingInDest；不会误删其它）。
  const again = runPrune({ root: repo, dest: dst, snapshotPath, manifestPath: '', reportPath });
  assert.equal(again.ok, true);
  assert.equal(again.deleted, 0);
  assert.equal(again.missingInDest, expectedDeleted.length);
  assert.equal(fs.existsSync(path.join(dst, 'app/admin/route.js')), true);
});

test('⑧ 保守策略：DST 被本地改过/untracked 文件不删；坏快照与首轮无基线不删（安全报告）', (t) => {
  if (!GIT_AVAILABLE) return t.skip('git 不可用');
  const repo = tempDir(t, 'prune-conservative-src-');
  const dst = tempDir(t, 'prune-conservative-dst-');
  const headBase = initRepo(repo, { 'app/base.js': '// base\n' });
  writeTree(repo, { 'app/old.js': 'v1\n' });
  git(repo, ['add', 'app/old.js']);
  git(repo, ['commit', '--quiet', '-m', 'add old']);
  writeTree(repo, { 'app/untracked.txt': 'untracked source\n' }); // 不 add：快照 tracked:false
  const snapshotPath = path.join(tempDir(t, 'prune-conservative-snap-'), 'deploy-sync-snapshot.json');
  runSnapshot({ root: repo, snapshotPath });
  const snapshot = readJson(snapshotPath);
  assert.equal(snapshot.files['app/old.js'].tracked, true);
  assert.equal(snapshot.files['app/untracked.txt'].tracked, false, '未跟踪源码文件在快照里必须 tracked:false');
  // DST：old.js 被本地改过（与快照 sha256 不同）；untracked.txt 原样；base.js 保留。
  writeTree(dst, {
    'app/old.js': 'v2-local-hotfix\n',
    'app/untracked.txt': 'untracked source\n',
    'app/base.js': '// base\n',
  });
  // 回退/删除源码：old.js 随 git 回退消失；untracked 手动删除。
  git(repo, ['reset', '--hard', '--quiet', headBase]);
  fs.rmSync(path.join(repo, 'app', 'untracked.txt'));
  const reportPath = path.join(tempDir(t, 'prune-conservative-report-'), 'report.json');
  const first = runPrune({ root: repo, dest: dst, snapshotPath, manifestPath: '', reportPath });
  assert.equal(first.ok, true);
  assert.equal(first.deleted, 0, '被本地修改过的 DST 文件不得被删除');
  assert.deepEqual(first.reportObject.skipped.map((s) => [s.file, s.reason]).sort(), [
    ['app/old.js', 'modified-since-snapshot'],
    ['app/untracked.txt', 'untracked-in-snapshot'],
  ]);
  assert.equal(fs.existsSync(path.join(dst, 'app', 'old.js')), true, '本地热修文件保留');
  assert.equal(fs.existsSync(path.join(dst, 'app', 'untracked.txt')), true, 'untracked 文件保守保留');
  // 若 DST 与快照一致（未被本地改），同一文件可正常删除。
  fs.writeFileSync(path.join(dst, 'app', 'old.js'), 'v1\n');
  const second = runPrune({ root: repo, dest: dst, snapshotPath, manifestPath: '', reportPath });
  assert.equal(second.ok, true);
  assert.deepEqual(second.reportObject.deleted, ['app/old.js']);
  assert.equal(fs.existsSync(path.join(dst, 'app', 'old.js')), false);
  assert.equal(fs.existsSync(path.join(dst, 'app', 'untracked.txt')), true);
  // 坏快照：不删除任何东西（保守），报告 snapshotOk=false，交给下一轮 snapshot 覆盖修复。
  const brokenSnap = path.join(tempDir(t, 'prune-broken-snap-'), 'bad.json');
  fs.writeFileSync(brokenSnap, '{ not json');
  writeTree(dst, { 'app/orphan.js': '// orphan in dst\n' });
  const broken = runPrune({ root: repo, dest: dst, snapshotPath: brokenSnap, manifestPath: '', reportPath });
  assert.equal(broken.ok, true);
  assert.equal(broken.snapshotOk, false);
  assert.equal(broken.snapshotError, 'unreadable-or-invalid-json');
  assert.equal(broken.deleted, 0);
  assert.equal(fs.existsSync(path.join(dst, 'app', 'orphan.js')), true);
  // 首轮：快照与 manifest 都不存在 → 不删除任何文件（保留首轮安全）。
  const firstRun = runPrune({
    root: repo, dest: dst, snapshotPath: path.join(dst, 'no-such-snapshot.json'), manifestPath: path.join(dst, 'no-such-manifest.json'), reportPath,
  });
  assert.equal(firstRun.ok, true);
  assert.equal(firstRun.candidates, 0);
  assert.equal(firstRun.deleted, 0);
  assert.equal(firstRun.snapshotExists, false);
  assert.equal(firstRun.deployHead, null);
  assert.equal(fs.existsSync(path.join(dst, 'app', 'orphan.js')), true);
});

test('⑨ 部署 manifest 兜底（无快照）：按上次部署 commit 的 tracked 清单删除；dry-run 只出清单；manifest 非法不删', (t) => {
  if (!GIT_AVAILABLE) return t.skip('git 不可用');
  const repo = tempDir(t, 'prune-manifest-src-');
  const dst = tempDir(t, 'prune-manifest-dst-');
  const head1 = initRepo(repo, {
    'app/old.js': '// old\n', 'app/keep.js': '// keep\n', 'public/tomorrow.html': '<html>v1</html>\n',
  });
  git(repo, ['rm', '--quiet', 'app/old.js']);
  writeTree(repo, { 'app/new.js': '// new\n' });
  git(repo, ['add', '-A']);
  git(repo, ['commit', '--quiet', '-m', 'drop old add new']);
  writeTree(dst, {
    'app/old.js': '// old\n', 'app/keep.js': '// keep\n', 'public/tomorrow.html': '<html>v1</html>\n',
    'server/tomorrow/generate/artifacts/a/payload': 'runtime\n',
    '.env.local': 'PORT=3803\n', '.next/BUILD_ID': 'x\n', 'data/a.sqlite': 'x\n',
  });
  const work = tempDir(t, 'prune-manifest-work-');
  const manifestPath = path.join(work, 'deploy-manifest.json');
  fs.writeFileSync(manifestPath, JSON.stringify({ object: 'tomorrow-deploy-manifest', source: { head: head1 } }, null, 2));
  const reportPath = path.join(work, 'report.json');
  // 先 dry-run：清单出现但不删除。
  const dry = runPrune({ root: repo, dest: dst, snapshotPath: path.join(work, 'none.json'), manifestPath, reportPath, dryRun: true });
  assert.equal(dry.ok, true);
  assert.equal(dry.dryRun, true);
  assert.equal(dry.deleted, 0);
  assert.deepEqual(dry.reportObject.wouldDelete, ['app/old.js']);
  assert.equal(fs.existsSync(path.join(dst, 'app', 'old.js')), true, 'dry-run 不得删除');
  // 正式：删除 app/old.js；keep/new 与运行数据保留。
  const real = runPrune({ root: repo, dest: dst, snapshotPath: path.join(work, 'none.json'), manifestPath, reportPath });
  assert.equal(real.ok, true);
  assert.deepEqual(real.reportObject.deleted, ['app/old.js']);
  assert.equal(fs.existsSync(path.join(dst, 'app', 'old.js')), false);
  assert.equal(fs.existsSync(path.join(dst, 'app', 'keep.js')), true);
  assert.equal(fs.existsSync(path.join(dst, 'server/tomorrow/generate/artifacts/a/payload')), true);
  assert.equal(fs.existsSync(path.join(dst, '.env.local')), true);
  assert.equal(fs.existsSync(path.join(dst, 'data/a.sqlite')), true);
  assert.equal(real.reportObject.baseline.deployManifest.head, head1);
  assert.equal(real.reportObject.baseline.deployManifest.trackedAtHead >= 3, true);
  // manifest head 非法：不删除（不猜测），但报告里明确 deployManifestError。
  writeTree(dst, { 'app/old.js': '// old\n' });
  const badManifest = path.join(work, 'bad-manifest.json');
  fs.writeFileSync(badManifest, JSON.stringify({ source: { head: 'not-a-sha' } }));
  const bad = runPrune({ root: repo, dest: dst, snapshotPath: path.join(work, 'none.json'), manifestPath: badManifest, reportPath });
  assert.equal(bad.ok, true);
  assert.equal(bad.candidates, 0);
  assert.equal(bad.deleted, 0);
  assert.equal(bad.deployManifestError, 'manifest-invalid-head');
  assert.equal(fs.existsSync(path.join(dst, 'app', 'old.js')), true, 'manifest 非法时保守不删');
});

test('⑩ CLI：snapshot/prune 单行纯 ASCII JSON（中文路径转义）+ 报告 UTF-8 + 缺参 fail-closed', (t) => {
  if (!GIT_AVAILABLE) return t.skip('git 不可用');
  const repo = tempDir(t, 'prune-cli-src-');
  const dst = tempDir(t, 'prune-cli-dst-');
  initRepo(repo, { 'app/keep.js': '// keep\n', 'app/旧文件.js': '// 中文文件名\n' });
  const work = tempDir(t, 'prune-cli-work-');
  const snapshotPath = path.join(work, 'snapshot.json');
  const reportPath = path.join(work, 'report.json');
  const snapRun = spawnSync(process.execPath, [script, 'snapshot', '--root', repo, '--snapshot', snapshotPath], { encoding: 'utf8' });
  assert.equal(snapRun.status, 0, snapRun.stdout + snapRun.stderr);
  assert.match(snapRun.stdout.trim(), /^[\x20-\x7E]+$/, 'snapshot stdout 必须纯 ASCII（PS 5.1 读取安全）');
  const snapSummary = JSON.parse(snapRun.stdout.trim());
  assert.equal(snapSummary.ok, true);
  assert.equal(snapSummary.object, 'demo-sync-snapshot');
  assert.equal(snapSummary.snapshot, snapshotPath);
  assert.match(snapSummary.sourceHead, /^[0-9a-f]{40}$/);
  assert.equal(snapSummary.files, 2);
  assert.equal(snapSummary.tracked, 2);
  assert.equal(fs.existsSync(snapshotPath), true);
  // 删除源码（模拟仓库删除/回退）→ prune 删 DST。
  fs.rmSync(path.join(repo, 'app', '旧文件.js'));
  writeTree(dst, { 'app/keep.js': '// keep\n', 'app/旧文件.js': '// 中文文件名\n' });
  const dryRun = spawnSync(process.execPath, [script, 'prune', '--root', repo, '--dest', dst, '--snapshot', snapshotPath, '--report', reportPath, '--dry-run'], { encoding: 'utf8' });
  assert.equal(dryRun.status, 0, dryRun.stdout + dryRun.stderr);
  assert.match(dryRun.stdout.trim(), /^[\x20-\x7E]+$/, 'prune stdout 必须纯 ASCII（中文路径以 \\uXXXX 转义）');
  const drySummary = JSON.parse(dryRun.stdout.trim());
  assert.equal(drySummary.ok, true);
  assert.equal(drySummary.dryRun, true);
  assert.equal(drySummary.wouldDelete, 1);
  assert.equal(drySummary.deleted, 0);
  assert.equal(fs.existsSync(path.join(dst, 'app', '旧文件.js')), true);
  const realRun = spawnSync(process.execPath, [script, 'prune', '--root', repo, '--dest', dst, '--snapshot', snapshotPath, '--report', reportPath], { encoding: 'utf8' });
  assert.equal(realRun.status, 0, realRun.stdout + realRun.stderr);
  assert.match(realRun.stdout.trim(), /^[\x20-\x7E]+$/);
  assert.equal(JSON.parse(realRun.stdout.trim()).deleted, 1);
  assert.equal(fs.existsSync(path.join(dst, 'app', '旧文件.js')), false, '中文路径 B3/旧文件应被清理');
  const report = readJson(reportPath);
  assert.deepEqual(report.deleted, ['app/旧文件.js']);
  assert.equal(report.summary.deleted, 1);
  // 缺参：exit 1，stderr 为 ASCII JSON error（fail-closed）。
  const missing = spawnSync(process.execPath, [script, 'prune', '--root', repo], { encoding: 'utf8' });
  assert.equal(missing.status, 1);
  assert.equal(JSON.parse(missing.stderr.trim()).ok, false);
  assert.match(missing.stderr.trim(), /^[\x20-\x7E]+$/);
  const badDirs = spawnSync(process.execPath, [script, 'snapshot', '--root', repo, '--snapshot', snapshotPath, '--dirs', 'server,outside'], { encoding: 'utf8' });
  assert.equal(badDirs.status, 1);
  assert.match(JSON.parse(badDirs.stderr.trim()).error, /只允许同步目录/);
});

test('⑪ P0-2/P0-3 接线冻结：-SmokeOnly 只跑 smoke（不 build/不重启/不写日志）；-Full 在 build 前 prune+snapshot、release 后 smoke、失败 exit 1；manifest 落 prune/snapshot/smoke', () => {
  const ps1 = fs.readFileSync(syncDemo, 'utf8');
  const at = (pattern) => {
    const index = ps1.search(pattern);
    assert.ok(index >= 0, '找不到锚点: ' + pattern);
    return index;
  };
  const buildAt = at(/npx next build/);
  const restartAt = at(/# ---- 重启 3803 ----/);
  const manifestAt = at(/\$manifest = \[ordered\]@\{/);
  const releaseAt = at(/demo-sync\.cjs release|release\s+--log/);
  const pruneAt = at(/'prune', '--root', \$SRC/);
  const snapshotAt = at(/'snapshot', '--root', \$SRC/);
  const smokeAt = at(/\$smokeOut = & \$NODE \$smokeHelper --base \$SmokeBase/);

  // -SmokeOnly：入口在同步开始之前；只调用 deploy-smoke；块内不得出现 build/重启/同步/写日志。
  assert.match(ps1, /\[switch\]\$SmokeOnly/);
  assert.match(ps1, /\[string\]\$SmokeBase = 'http:\/\/127\.0\.0\.1:3803'/);
  const smokeOnlyStart = at(/if \(\$SmokeOnly\) \{/);
  const syncStart = at(/Say '=== 同步开始 ==='/);
  assert.ok(smokeOnlyStart < syncStart, '-SmokeOnly 必须在任何同步/安全门禁之前短路');
  const smokeOnlyBlock = ps1.slice(smokeOnlyStart, syncStart);
  assert.match(smokeOnlyBlock, /deploy-smoke\.mjs/);
  assert.match(smokeOnlyBlock, /--base \$SmokeBase --timeout \(\[string\]\$SmokeTimeout\)/);
  assert.match(smokeOnlyBlock, /exit 0/);
  assert.doesNotMatch(smokeOnlyBlock, /npx next build|build-classic|Start-Process|Copy-Item|Remove-Item|Set-Content|Out-File|Invoke-WebRequest/,
    '-SmokeOnly 不得 build/复制/删除/重启/写文件');
  const sayDef = ps1.slice(at(/function Say\(/), at(/function Get-LastJsonLine/));
  assert.match(sayDef, /-not \$CheckOnly -and -not \$SmokeOnly/, '-SmokeOnly 与 -CheckOnly 一样不写 sync-demo.log');
  assert.match(ps1, /-not \$CheckOnly -and -not \$SmokeOnly -and -not \(Test-Path \$LOGDIR\)/, '-SmokeOnly 不创建日志目录');

  // P0-3：prune + snapshot 在复制/B0 清理之后、build 之前；B0 特判保留；docs/evals 同步仍在。
  const b0At = at(/\[B0\] 清理 DST 旧工作台文件/);
  const docsAt = at(/同步 docs\/evals（tracked 清单/);
  assert.ok(b0At < pruneAt && pruneAt < docsAt && snapshotAt < docsAt, 'prune/snapshot 应在 B0 清理之后、docs/evals 之前');
  assert.ok(pruneAt < buildAt && snapshotAt < buildAt, 'prune/snapshot 必须在 build 之前（build 失败后回退也能清理）');
  assert.ok(pruneAt < snapshotAt, '先 prune 再写快照');
  const pruneSectionAt = at(/\$syncDirsCsv = 'public,server/);
  assert.ok(b0At < pruneSectionAt && pruneSectionAt < pruneAt, 'prune 段（路径/开关变量）应在 B0 清理之后、prune 调用之前');
  const pruneBlock = ps1.slice(pruneSectionAt, buildAt);
  assert.match(pruneBlock, /deploy-prune-report\.json/);
  assert.match(pruneBlock, /deploy-sync-snapshot\.json/);
  assert.match(pruneBlock, /deploy-manifest\.json/);
  assert.match(pruneBlock, /不 build\/不重启/);
  assert.match(pruneBlock, /exit 1/);
  assert.match(pruneBlock, /--deploy-manifest/);
  assert.match(pruneBlock, /--report/);
  assert.match(ps1, /Get-Content -LiteralPath \$pruneReportPath -Raw -Encoding UTF8/, '删除清单应读回 UTF-8 报告并写入日志');
  // CheckOnly 出口早于 prune/snapshot/build（只读预检不得触发任何清理）。
  const checkOnlyEnd = at(/\[check-only\] 已停止：未同步\/未 build\/未重启\/未写 \.env\.local/);
  assert.ok(checkOnlyEnd < pruneAt, '-CheckOnly 必须在 prune/snapshot 前退出');

  // P0-2：-Full 在重启+release 校验之后、部署清单之前跑真实 smoke；失败 exit 1；manifest 记录 smoke。
  assert.ok(smokeAt > releaseAt, 'smoke 必须在发布留痕校验之后');
  assert.ok(smokeAt < manifestAt && restartAt < smokeAt, 'smoke 必须在重启后、写部署清单前');
  const smokeBlock = ps1.slice(smokeAt, manifestAt);
  assert.match(smokeBlock, /--json/);
  assert.match(smokeBlock, /smokeReport\.ok -ne \$true/);
  assert.match(smokeBlock, /exit 1/);
  assert.match(smokeBlock, /不写部署清单/);
  assert.doesNotMatch(smokeBlock, /npx next build|Start-Process|Copy-Item/, 'smoke 块不得 build/重启/同步');
  assert.match(ps1, /\$smokeHelper = Join-Path \$OPS_DIR 'deploy-smoke\.mjs'/);
  assert.match(ps1, /Name = 'deploy-smoke\.mjs'; Path = \$smokeHelper/, 'ops 预检必须包含 deploy-smoke.mjs（缺失拒绝）');
  // manifest 落 prune / snapshot / smoke 摘要。
  const manifestBlock = ps1.slice(manifestAt, at(/\$utf8NoBom = New-Object/));
  for (const needle of ['prune = [ordered]@{', 'snapshot = [ordered]@{', 'smoke = [ordered]@{', 'deletedFiles = @($pruneDeletedFiles)', 'report = $pruneReportPath', 'credentialsMode', 'probes = @(', 'sessionProbe = $sessionState']) {
    assert.ok(manifestBlock.includes(needle), 'deploy manifest 缺少 ' + needle);
  }
  // -CheckOnly 显示 active override；ops 预检含 runtime-overrides.cjs（H1）。
  assert.match(ps1, /Name = 'runtime-overrides\.cjs'; Path = \$overrideHelper/);
  assert.match(ps1, /\[overrides\] active hot-override:/);
});
