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
const { listTracked, copyTracked, verifyTracked, releaseVersion } = require('./demo-sync.cjs');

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
});
