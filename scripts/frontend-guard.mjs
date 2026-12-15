// Zero-install check. Run from any directory with Node.
import { readdirSync, readFileSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const read = file => readFileSync(new URL(file, root), 'utf8');
// 2026-12-15 B0：工作台冻结归档到 archive/workspace-20261215/；
// 保留同口径扫描，恢复工作台时改回 'app/tomorrow/workspace/'。
const workspace = 'archive/workspace-20261215/';
const allowed = new Set(['api.js', 'Chat.jsx', 'metrics.ts'].map(name => workspace + name));
let errors = 0;
let specs = 0;
let scanned = 0;
function report(file, source, index, rule) {
  const lines = source.slice(0, index).split('\n');
  const content = source.split('\n')[lines.length - 1].trim();
  console.error(file + ':' + lines.length, rule, content);
  errors++;
}

function scan(file) {
  const source = read(file);
  const product = file.startsWith(workspace);
  scanned++;
  if (file.endsWith('.spec.cjs')) specs++;
  function check(pattern, rule) {
    for (const match of source.matchAll(pattern)) report(file, source, match.index, rule);
  }
  check(/\b(?:confirm|prompt|alert)\s*(?:\?\.)?\s*\(/g, 'native-dialog');
  check(/\bstyle\s*=\s*\{/g, 'inline-style');
  check(/['"](?:@\/|(?:\.\.\/)+)components\/ui(?:[./'"])/g, 'mixed-components');
  if (product) check(/<\s*select\b/g, 'native-select');
  // Playwright APIRequestContext is a separate client, not the browser global.
  const calls = source.matchAll(/\bfetch\s*(?:\?\.)?\s*\(/g);
  let count = 0;
  for (const match of calls) {
    if (file.startsWith('e2e/') && /\bpage\.request\.$/.test(source.slice(0, match.index))) continue;
    if (!allowed.has(file) || ++count > 1) report(file, source, match.index, 'direct-fetch');
  }
}

function visit(dir) {
  for (const item of readdirSync(new URL(dir, root), { withFileTypes: true })) {
    const path = dir + item.name;
    if (item.isDirectory()) {
      if (item.name === 'node_modules') continue;
      // 归档工作台的 e2e 用例已冻结，不属于产品源码或活跃 e2e 扫描范围。
      if (path === workspace + 'e2e') continue;
      visit(path + '/');
    } else if (item.isFile() && /\.[cm]?[jt]sx?$/.test(path)) scan(path);
  }
}

for (const dir of [workspace, 'components/tomorrow/design/', 'e2e/']) visit(dir);
// No explicit matcher today. Default Playwright discovery includes **/*.spec.cjs.
// Refuse a changed discovery policy until the guard is reviewed alongside it.
const config = 'playwright.config.cjs';
const source = read(config);
const override = /\b(?:testMatch|testIgnore)\s*:/.exec(source);
if (override || !/testDir\s*:\s*['"]\.\/e2e['"]/.test(source) || !specs) {
  report(config, source, override?.index || 0, 'review-test-discovery');
}
console.log('frontend-guard ·', scanned, 'files ·', specs, 'specs ·', errors, 'violations');
if (errors) process.exitCode = 1;
