import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { runtimeSources, parseProgram, localTarget, dependencies } from './importGraph.mjs';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const baselineLimit = 2;

function inspectSource(file, source, files) {
  const program = parseProgram(file, source);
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
  const files = runtimeSources(ROOT);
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
