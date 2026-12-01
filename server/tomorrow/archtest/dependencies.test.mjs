import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

// Reuse the parser bundled with the project's pinned Next installation. Never load the scanned modules.
const { parse } = createRequire(import.meta.url)('next/dist/compiled/babel/parser');
const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const sourceRoots = ['app', 'components', 'lib', 'server'];
const extensions = ['.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx', '.mts', '.cts'];
const baselineLimit = 2;

function* runtimeFiles(dir) {
  for (const entry of readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const file = path.posix.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!['archtest', '__tests__', 'node_modules'].includes(entry.name)) yield* runtimeFiles(file);
    } else if (entry.isFile() && extensions.includes(path.posix.extname(file)) && !/\.(?:test|spec|d)\.[^.]+$/.test(file)) {
      yield file;
    }
  }
}

function literal(node) {
  if (node?.type === 'StringLiteral') return node.value;
  if (node?.type === 'TemplateLiteral' && !node.expressions.length) return node.quasis[0].value.cooked;
  return null;
}

function* dependencies(node) {
  if (!node || typeof node !== 'object') return;
  if (['ImportDeclaration', 'ExportNamedDeclaration', 'ExportAllDeclaration'].includes(node.type)) {
    if (node.source) yield node.source.value;
  } else if (node.type === 'CallExpression' && (node.callee.type === 'Import' ||
    (node.callee.type === 'Identifier' && node.callee.name === 'require'))) {
    const value = literal(node.arguments[0]);
    if (value !== null) yield value;
  } else if (node.type === 'ImportExpression' || node.type === 'TSExternalModuleReference') {
    const value = literal(node.source ?? node.expression);
    if (value !== null) yield value;
  }
  for (const child of Object.values(node)) {
    if (Array.isArray(child)) {
      for (const item of child) yield* dependencies(item);
    } else if (child?.type) {
      yield* dependencies(child);
    }
  }
}

// Resolve the project's relative imports, @/* alias and jsconfig baseUrl.
function localTarget(file, specifier, files) {
  let target;
  if (specifier.startsWith('.')) target = path.posix.join(path.posix.dirname(file), specifier);
  else target = path.posix.normalize(specifier.replace(/^@\//, ''));
  if (!sourceRoots.includes(target.split('/')[0])) return null;
  if (files.has(target)) return target;
  for (const ext of extensions) {
    if (files.has(target + ext)) return target + ext;
  }
  for (const ext of extensions) {
    if (files.has(target + '/index' + ext)) return target + '/index' + ext;
  }
  return target;
}

function inspectSource(file, source, files) {
  const plugins = [];
  if (/\.[cm]?tsx?$/.test(file)) plugins.push('typescript');
  if (/\.(js|jsx|tsx)$/.test(file)) plugins.push('jsx');
  const { program } = parse(source, { sourceFilename: file, sourceType: 'unambiguous', plugins });
  const client = program.directives.some((d) => d.value.value === 'use client');
  const violations = [];
  let edgeCount = 0;
  for (const specifier of dependencies(program)) {
    const to = localTarget(file, specifier, files);
    if (!to) continue;
    edgeCount++;
    const serverToView = /^(server|lib)\//.test(file) && /^(app|components)\//.test(to);
    const clientToServer = client && to.startsWith('server/');
    const portToDomain = file.startsWith('server/ports/') && /^server\/(domain|p5|pipeline|tomorrow)\//.test(to);
    if (serverToView || clientToServer || portToDomain) violations.push(file + ' -> ' + to);
  }
  return { violations, edgeCount };
}

test('架构依赖：主仓运行代码的违规边与逐文件基线完全一致', (t) => {
  const files = new Set(sourceRoots.flatMap((root) => [...runtimeFiles(root)]));
  let edgeCount = 0;
  const found = new Set();
  for (const file of files) {
    const result = inspectSource(file, readFileSync(path.join(ROOT, file), 'utf8'), files);
    edgeCount += result.edgeCount;
    for (const edge of result.violations) found.add(edge);
  }
  assert.ok(edgeCount > 0, '没有识别到本地依赖，请检查源码扫描器');
  const baseline = readFileSync(new URL('./legacy-baseline.txt', import.meta.url), 'utf8')
    .split(/\r?\n/).map((line) => line.trim()).filter((line) => line && !line.startsWith('#'));
  assert.equal(new Set(baseline).size, baseline.length, '基线存在重复条目');
  assert.ok(baseline.length <= baselineLimit, '基线上限发生变化，请审查新增依赖');
  assert.deepEqual([...found].sort(), baseline.sort(), '新增违规依赖须改回正确方向；已消除的边须从基线移除');
  t.diagnostic('扫描 ' + files.size + ' 个源文件，识别 ' + edgeCount + ' 次本地依赖，既有违规边 ' + found.size + ' 条');
});

test('架构反例：路由反向导入、客户端直连服务和 ports 依赖领域实现均被捕获', () => {
  const files = new Set(['app/api/chat/route.js', 'components/Card.jsx', 'server/tomorrow/plan.js']);
  const cases = [
    ['server/tomorrow/sample.js', 'export { POST } from "@/app/api/chat/route"', 'app/api/chat/route.js'],
    ['lib/sample.cjs', 'const view = require("../components/Card")', 'components/Card.jsx'],
    ['components/Sample.tsx', '"use client"; export const load = () => import("server/tomorrow/plan"); export const View = () => <p/>;', 'server/tomorrow/plan.js'],
    ['server/ports/sample.js', 'import { plan } from "../tomorrow/plan.js"', 'server/tomorrow/plan.js'],
  ];
  for (const [file, source, target] of cases) {
    assert.deepEqual(inspectSource(file, source, files).violations, [file + ' -> ' + target]);
  }
});

test('架构正例：服务端页面调用服务合法，注释、文案和第三方包不形成内部依赖', () => {
  const source = ['// import "@/components/NotUsed";', 'const help = "require(@/app/page)";', 'import React from "react";', 'export { plan } from "@/server/tomorrow/plan";'].join('\n');
  const files = new Set(['server/tomorrow/plan.js']);
  assert.deepEqual(inspectSource('app/page.jsx', source, files), { violations: [], edgeCount: 1 });
  assert.deepEqual(inspectSource('lib/help.js', '/* import "@/app/a" */ export default "require(@/components/X)";', files),
    { violations: [], edgeCount: 0 });
});
