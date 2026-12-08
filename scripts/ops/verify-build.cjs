#!/usr/bin/env node
// verify-build.cjs —— next build 产物完整性校验（部署门禁）
//
// 背景（2026-12-06 agent-85）：多次 kill/build 中断会在 .next 留下"半成品"——
// chunks 缺失 / prerender-manifest.json 缺失 / BUILD_ID 为空；此时 3803 重启直接
// ENOENT 起不来。sync-demo.ps1 在 build 成功后、重启 3803 前调用本脚本：
// 不完整 = 退出码非 0 = 部署中止（fail-closed，半成品不上线）。
//
// 用法：node scripts/ops/verify-build.cjs [项目根目录]   默认当前工作目录
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

function walkFiles(dir, out = []) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, out);
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

const isDir = (target) => {
  try { return fs.statSync(target).isDirectory(); } catch { return false; }
};

// 关键 manifest 的存在性 + 最小语义：能 JSON.parse，且关键字段是构建产物该有的形状。
// 只查"有没有/是不是完整 JSON"，不校验构建内容本身（内容正确性归 next build 退出码管）。
const MANIFEST_RULES = [
  {
    rel: 'prerender-manifest.json',
    check: (v) => isObject(v) && typeof v.version === 'number' && isObject(v.routes),
    expect: 'JSON 对象且含 version(number)/routes(object)',
  },
  {
    rel: 'routes-manifest.json',
    check: (v) => isObject(v) && typeof v.version === 'number',
    expect: 'JSON 对象且含 version(number)',
  },
  {
    rel: 'build-manifest.json',
    check: (v) => isObject(v) && isObject(v.pages),
    expect: 'JSON 对象且含 pages(object)',
  },
  {
    rel: 'app-build-manifest.json',
    check: (v) => isObject(v) && isObject(v.pages) && Object.keys(v.pages).length > 0,
    expect: 'JSON 对象且 pages 非空（app 路由产物缺失的典型特征）',
  },
  {
    rel: 'react-loadable-manifest.json',
    check: (v) => isObject(v),
    expect: 'JSON 对象',
  },
  {
    rel: 'required-server-files.json',
    check: (v) => isObject(v) && typeof v.version === 'number' && isObject(v.config),
    expect: 'JSON 对象且含 version(number)/config(object)',
  },
  {
    rel: 'server/app-paths-manifest.json',
    check: (v) => isObject(v) && Object.keys(v).length > 0,
    expect: 'JSON 对象且非空（app 路由表）',
  },
];

function verifyBuild(projectRoot = process.cwd()) {
  const root = path.resolve(projectRoot);
  const nextDir = path.join(root, '.next');
  const checks = [];
  const ok = (label, message = '') => checks.push({ ok: true, label, message });
  const bad = (label, message = '') => checks.push({ ok: false, label, message });

  if (!isDir(nextDir)) {
    return { ok: false, root, nextDir, buildId: null, checks: [{ ok: false, label: '.next', message: '目录不存在' }], errors: ['.next 目录不存在：' + nextDir] };
  }
  ok('.next', nextDir);

  // 1) BUILD_ID：存在、非空、单行 build id
  let buildId = null;
  const buildIdPath = path.join(nextDir, 'BUILD_ID');
  try {
    const text = fs.readFileSync(buildIdPath, 'utf8');
    const trimmed = text.trim();
    if (!trimmed) bad('BUILD_ID', '文件为空（半成品 build）');
    else if (!/^[A-Za-z0-9_-]{4,64}$/.test(trimmed)) bad('BUILD_ID', '内容不是合法 build id：' + JSON.stringify(trimmed.slice(0, 80)));
    else { buildId = trimmed; ok('BUILD_ID', buildId); }
  } catch (error) {
    bad('BUILD_ID', '缺失或不可读（' + (error.code || error.message) + '）');
  }

  // 2) server/chunks：非空且含 .js 分块（3803 ENOENT 的直接来源）
  const chunksDir = path.join(nextDir, 'server', 'chunks');
  const chunkFiles = walkFiles(chunksDir);
  const chunkJs = chunkFiles.filter((f) => f.endsWith('.js'));
  if (!isDir(chunksDir)) bad('server/chunks', '目录不存在');
  else if (chunkFiles.length === 0) bad('server/chunks', '目录为空（半成品 build 的典型特征）');
  else if (chunkJs.length === 0) bad('server/chunks', '无 .js 分块（只有 ' + chunkFiles.length + ' 个非 js 文件）');
  else ok('server/chunks', chunkFiles.length + ' 个文件 / ' + chunkJs.length + ' 个 js');

  // 3) server/app：app 路由编译产物非空
  const appDir = path.join(nextDir, 'server', 'app');
  const appFiles = walkFiles(appDir);
  if (!isDir(appDir)) bad('server/app', '目录不存在');
  else if (appFiles.length === 0) bad('server/app', '目录为空');
  else ok('server/app', appFiles.length + ' 个文件');

  // 4) static：客户端资源产物非空
  const staticDir = path.join(nextDir, 'static');
  const staticFiles = walkFiles(staticDir);
  if (!isDir(staticDir)) bad('static', '目录不存在');
  else if (staticFiles.length === 0) bad('static', '目录为空');
  else ok('static', staticFiles.length + ' 个文件');

  // 5) 服务端运行时入口非空（缺了 3803 一样起不来）
  const runtimePath = path.join(nextDir, 'server', 'webpack-runtime.js');
  try {
    const size = fs.statSync(runtimePath).size;
    if (size === 0) bad('server/webpack-runtime.js', '文件为空');
    else ok('server/webpack-runtime.js', size + ' bytes');
  } catch (error) {
    bad('server/webpack-runtime.js', '缺失或不可读（' + (error.code || error.message) + '）');
  }

  // 6) 关键 manifest：存在 + 可 JSON.parse + 最小语义
  for (const rule of MANIFEST_RULES) {
    const file = path.join(nextDir, rule.rel);
    let text;
    try { text = fs.readFileSync(file, 'utf8'); } catch (error) { bad(rule.rel, '缺失或不可读（' + (error.code || error.message) + '）'); continue; }
    let parsed;
    try { parsed = JSON.parse(text); } catch { bad(rule.rel, '不是完整 JSON（写了一半的 manifest）'); continue; }
    if (!rule.check(parsed)) bad(rule.rel, '结构不符：' + rule.expect);
    else ok(rule.rel, rule.expect);
  }

  const errors = checks.filter((c) => !c.ok).map((c) => c.label + ': ' + c.message);
  return { ok: errors.length === 0, root, nextDir, buildId, checks, errors };
}

function main(argv) {
  const target = argv[2] ? path.resolve(argv[2]) : process.cwd();
  const result = verifyBuild(target);
  console.log('[verify-build] 目标: ' + result.nextDir);
  for (const check of result.checks) {
    console.log((check.ok ? '  [ok]   ' : '  [FAIL] ') + check.label + (check.message ? ' — ' + check.message : ''));
  }
  if (!result.ok) {
    console.log('[verify-build] 结论: 不完整 build（' + result.errors.length + ' 项失败）——中止部署；先清 .next 再全量重建');
    return 1;
  }
  console.log('[verify-build] 结论: 通过（BUILD_ID=' + result.buildId + '，manifest ' + MANIFEST_RULES.length + ' 项齐全）');
  return 0;
}

module.exports = { verifyBuild, MANIFEST_RULES, walkFiles };

if (require.main === module) process.exitCode = main(process.argv);
