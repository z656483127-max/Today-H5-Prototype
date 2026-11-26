import fs from 'node:fs';
import path from 'node:path';
const root = process.cwd();
function walk(d, out = []) {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === '.next' || e.name === '.git' || e.name === 'data') continue;
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(jsx|js|mjs)$/.test(p)) out.push(p);
  }
  return out;
}
const files = walk(root);
const fakeUsers = [], fakePageImports = [], demoUsers = [], legacyRoutes = [];
for (const f of files) {
  const s = fs.readFileSync(f, 'utf8');
  const rel = path.relative(root, f).replace(/\\/g, '/');
  if (/from '@\/lib\/fake'/.test(s)) {
    fakeUsers.push(rel);
    if (rel.startsWith('app/') || rel.startsWith('components/')) fakePageImports.push(rel);
  }
  if (/from '@\/lib\/demo'/.test(s)) demoUsers.push(rel);
  if (rel.startsWith('app/api/') && s.includes('LEGACY-PROTOTYPE')) legacyRoutes.push(rel);
}
const report = {
  demoOnlyFakePages: fakeUsers,
  demoOnlyStateMachine: demoUsers,
  legacyPrototypeRoutes: legacyRoutes,
  note: 'fake/demo 仅允许出现在演示页；真实数据页面不得引用',
};
console.log(JSON.stringify(report, null, 2));
// 基线（2026-11-26 清理后）：fake 5 页 / demo 5 处 / legacy 路由 2 条
const BASELINE = { fake: 1, fakePages: 0, demo: 4, legacy: 2 };  // fake 仅允许 lib/demo.js 内部引用
const grew = fakeUsers.length > BASELINE.fake || fakePageImports.length > BASELINE.fakePages || demoUsers.length > BASELINE.demo || legacyRoutes.length > BASELINE.legacy;
const verdict = grew ? 'WARN boundaries (usage grew beyond baseline)' : 'PASS boundaries (within baseline)';
console.error('baseline: ' + JSON.stringify(BASELINE) + ' | actual: fake=' + fakeUsers.length + ' fakePages=' + fakePageImports.length + ' demo=' + demoUsers.length + ' legacy=' + legacyRoutes.length);
console.log(verdict);
if (grew) { process.exitCode = 1; }  // 超基线必须让 verify 失败，不能只 WARN
