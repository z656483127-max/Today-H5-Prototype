import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const { parse } = createRequire(import.meta.url)('next/dist/compiled/babel/parser');
const ROOT = fileURLToPath(new URL('../', import.meta.url));
const extensions = ['.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx', '.mts', '.cts'];

// all source files we care about for resolution (server/tomorrow + cross-tree targets)
const sourceRoots = ['app', 'components', 'lib', 'server'];

function* runtimeFiles(dir) {
  for (const entry of readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const file = path.posix.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!['node_modules', 'archtest', '__tests__'].includes(entry.name)) yield* runtimeFiles(file);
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
    if (Array.isArray(child)) { for (const item of child) yield* dependencies(item); }
    else if (child?.type) yield* dependencies(child);
  }
}

function localTarget(file, specifier, files) {
  let target;
  if (specifier.startsWith('.')) target = path.posix.join(path.posix.dirname(file), specifier);
  else target = path.posix.normalize(specifier.replace(/^@\//, ''));
  if (!sourceRoots.includes(target.split('/')[0])) return null;
  if (files.has(target)) return target;
  for (const ext of extensions) { if (files.has(target + ext)) return target + ext; }
  for (const ext of extensions) { if (files.has(target + '/index' + ext)) return target + '/index' + ext; }
  return target;
}

const files = new Set(sourceRoots.flatMap((root) => [...runtimeFiles(root)]));

// scan only server/tomorrow non-test modules
const scanRoots = new Set([...files].filter((f) => f.startsWith('server/tomorrow/')));

const edges = [];
for (const file of [...scanRoots].sort()) {
  const source = readFileSync(path.join(ROOT, file), 'utf8');
  let program;
  try {
    const plugins = [];
    if (/\.[cm]?tsx?$/.test(file)) plugins.push('typescript');
    if (/\.(js|jsx|tsx)$/.test(file)) plugins.push('jsx');
    program = parse(source, { sourceFilename: file, sourceType: 'unambiguous', plugins }).program;
  } catch (e) {
    continue;
  }
  for (const specifier of dependencies(program)) {
    const to = localTarget(file, specifier, files);
    if (to && !to.includes('node_modules')) {
      edges.push(`${file}\t->\t${to}`);
    }
  }
}

// dedupe + sort
const uniq = [...new Set(edges)].sort();
for (const e of uniq) console.log(e);
console.error(`\n[total edges] ${uniq.length}`);
