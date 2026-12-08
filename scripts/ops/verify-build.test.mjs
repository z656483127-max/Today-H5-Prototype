// verify-build.test.mjs —— build 完整性校验器（scripts/ops/verify-build.cjs）的单元测试 + sync-demo 接线检查。
//
// 覆盖两类回归：
//   1) 完整 build 通过；缺 BUILD_ID / chunks 空 / 关键 manifest 缺失 / manifest 写一半 /
//      app 与 static 产物空 / 运行时入口空 → 逐项失败（半成品不上线）。
//   2) sync-demo.ps1 必须在 next build 成功之后、重启 3803 之前调用校验器，失败 exit 1。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { verifyBuild } = require('./verify-build.cjs');

const script = fileURLToPath(new URL('./verify-build.cjs', import.meta.url));
const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
const syncDemo = path.join(repoRoot, 'scripts', 'ops', 'sync-demo.ps1');

// 一个"完整 build"的最小形状：目录/文件齐 + manifest 语义最小字段齐（语义与真实 .next 一致）。
const MANIFEST_BODY = {
  'prerender-manifest.json': { version: 4, routes: {}, dynamicRoutes: {}, notFoundRoutes: [], preview: {} },
  'routes-manifest.json': { version: 3, redirects: [], headers: [], rewrites: [] },
  'build-manifest.json': { pages: {}, polyfillFiles: [] },
  'app-build-manifest.json': { pages: { '/page': [] } },
  'react-loadable-manifest.json': {},
  'required-server-files.json': { version: 1, config: {}, files: [] },
  'server/app-paths-manifest.json': { '/page': 'app/page.js' },
};

function scaffold(t, mutate) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-build-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const next = path.join(root, '.next');
  fs.mkdirSync(path.join(next, 'server', 'chunks'), { recursive: true });
  fs.mkdirSync(path.join(next, 'server', 'app'), { recursive: true });
  fs.mkdirSync(path.join(next, 'static'), { recursive: true });
  fs.writeFileSync(path.join(next, 'BUILD_ID'), 'testBuildId123456\n');
  fs.writeFileSync(path.join(next, 'server', 'chunks', 'main-abc.js'), 'console.log(1);\n');
  fs.writeFileSync(path.join(next, 'server', 'app', 'page.js'), 'module.exports = {};\n');
  fs.writeFileSync(path.join(next, 'static', 'chunk-abc.js'), 'console.log(2);\n');
  fs.writeFileSync(path.join(next, 'server', 'webpack-runtime.js'), '(function(){})();\n');
  for (const [rel, body] of Object.entries(MANIFEST_BODY)) fs.writeFileSync(path.join(next, rel), JSON.stringify(body));
  mutate?.(next, root);
  return root;
}

const failedLabels = (result) => result.checks.filter((c) => !c.ok).map((c) => c.label);

test('完整 build 通过：BUILD_ID/chunks/关键 manifest/app/static 齐全', (t) => {
  const root = scaffold(t);
  const result = verifyBuild(root);
  assert.equal(result.ok, true, result.errors.join('; '));
  assert.equal(result.buildId, 'testBuildId123456');
  assert.deepEqual(result.errors, []);
  assert.equal(result.checks.filter((c) => c.ok).length, result.checks.length);
});

test('BUILD_ID 缺失 / 空白 → 失败并点名', (t) => {
  const missing = verifyBuild(scaffold(t, (next) => fs.rmSync(path.join(next, 'BUILD_ID'))));
  assert.equal(missing.ok, false);
  assert.ok(failedLabels(missing).includes('BUILD_ID'));
  const blank = verifyBuild(scaffold(t, (next) => fs.writeFileSync(path.join(next, 'BUILD_ID'), '  \n')));
  assert.equal(blank.ok, false);
  assert.ok(blank.errors.some((e) => e.startsWith('BUILD_ID:')));
});

test('server/chunks 缺失或为空 → 失败（半成品 build 的典型特征）', (t) => {
  const missing = verifyBuild(scaffold(t, (next) => fs.rmSync(path.join(next, 'server', 'chunks'), { recursive: true })));
  assert.equal(missing.ok, false);
  assert.ok(failedLabels(missing).includes('server/chunks'));
  const empty = verifyBuild(scaffold(t, (next) => fs.rmSync(path.join(next, 'server', 'chunks', 'main-abc.js'))));
  assert.equal(empty.ok, false);
  assert.ok(empty.errors.some((e) => e.startsWith('server/chunks:')));
});

test('只有 BUILD_ID 的"中断 build" → 多项失败（不会只报一处就放过）', (t) => {
  const root = scaffold(t, (next, base) => {
    fs.rmSync(base, { recursive: true, force: true }); // 模拟 build 刚开始就被 kill
    fs.mkdirSync(path.join(base, '.next'), { recursive: true });
    fs.writeFileSync(path.join(base, '.next', 'BUILD_ID'), 'halfwayBuild0000');
  });
  const result = verifyBuild(root);
  assert.equal(result.ok, false);
  for (const label of ['server/chunks', 'server/app', 'static', 'prerender-manifest.json', 'required-server-files.json']) {
    assert.ok(failedLabels(result).includes(label), '应报 ' + label + '，实际：' + failedLabels(result).join(','));
  }
});

test('关键 manifest 缺失（prerender-manifest.json）→ 失败', (t) => {
  const result = verifyBuild(scaffold(t, (next) => fs.rmSync(path.join(next, 'prerender-manifest.json'))));
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => e.startsWith('prerender-manifest.json:')));
});

test('manifest 写了一半（非法 JSON / 空对象结构）→ 失败', (t) => {
  const truncated = verifyBuild(scaffold(t, (next) => fs.writeFileSync(path.join(next, 'prerender-manifest.json'), '{"version":4,"routes":{')));
  assert.equal(truncated.ok, false);
  assert.ok(truncated.errors.some((e) => e.startsWith('prerender-manifest.json:') && e.includes('JSON')));
  const wrongShape = verifyBuild(scaffold(t, (next) => fs.writeFileSync(path.join(next, 'app-build-manifest.json'), '{"pages":{}}')));
  assert.equal(wrongShape.ok, false);
  assert.ok(wrongShape.errors.some((e) => e.startsWith('app-build-manifest.json:')));
});

test('server/app 或 static 产物为空、webpack-runtime 为空 → 失败', (t) => {
  const appEmpty = verifyBuild(scaffold(t, (next) => fs.rmSync(path.join(next, 'server', 'app', 'page.js'))));
  assert.ok(failedLabels(appEmpty).includes('server/app'));
  const staticEmpty = verifyBuild(scaffold(t, (next) => fs.rmSync(path.join(next, 'static', 'chunk-abc.js'))));
  assert.ok(failedLabels(staticEmpty).includes('static'));
  const runtimeEmpty = verifyBuild(scaffold(t, (next) => fs.writeFileSync(path.join(next, 'server', 'webpack-runtime.js'), '')));
  assert.ok(failedLabels(runtimeEmpty).includes('server/webpack-runtime.js'));
});

test('.next 目录不存在 → 失败且不抛异常', (t) => {
  const root = scaffold(t, (next, base) => fs.rmSync(path.join(base, '.next'), { recursive: true, force: true }));
  const result = verifyBuild(root);
  assert.equal(result.ok, false);
  assert.deepEqual(result.errors, ['.next 目录不存在：' + path.join(result.root, '.next')]);
});

test('CLI 退出码：完整 build = 0，半成品 build = 1', (t) => {
  const good = spawnSync(process.execPath, [script, scaffold(t)], { encoding: 'utf8' });
  assert.equal(good.status, 0, good.stdout + good.stderr);
  assert.match(good.stdout, /结论: 通过/);
  const badRoot = scaffold(t, (next) => fs.rmSync(path.join(next, 'BUILD_ID')));
  const bad = spawnSync(process.execPath, [script, badRoot], { encoding: 'utf8' });
  assert.equal(bad.status, 1, bad.stdout + bad.stderr);
  assert.match(bad.stdout, /\[FAIL\] BUILD_ID/);
  assert.match(bad.stdout, /结论: 不完整 build/);
});

test('sync-demo.ps1 接线：build 成功后、重启 3803 前校验，失败 exit 1', () => {
  const ps1 = fs.readFileSync(syncDemo, 'utf8');
  assert.match(ps1, /verify-build\.cjs/, 'sync-demo.ps1 未调用 build 完整性校验器');
  assert.ok(fs.existsSync(path.join(repoRoot, 'scripts', 'ops', 'verify-build.cjs')), '校验器文件不存在');
  const buildAt = ps1.indexOf('npx next build');
  const verifyAt = ps1.indexOf('verify-build.cjs');
  const restartAt = ps1.indexOf('# ---- 重启 3803 ----');
  assert.ok(buildAt >= 0 && restartAt > buildAt, '未找到 build/重启锚点');
  assert.ok(verifyAt > buildAt, '完整性校验必须在 build 之后');
  assert.ok(verifyAt < restartAt, '完整性校验必须在重启 3803 之前（半成品不能先上线）');
  const block = ps1.slice(verifyAt, restartAt);
  assert.match(block, /if \(\$LASTEXITCODE -ne 0\)/, '校验失败未判断退出码');
  assert.match(block, /exit 1/, '校验失败必须 exit 1（fail-closed）');
});
