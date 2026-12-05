import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

// Reuse the parser bundled with the project's pinned Next installation. Never load the scanned modules.
const { parse } = createRequire(import.meta.url)('next/dist/compiled/babel/parser');
const sourceRoots = ['app', 'components', 'lib', 'server'];
const extensions = ['.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx', '.mts', '.cts'];

function* runtimeFiles(root, dir) {
  for (const entry of readdirSync(path.join(root, dir), { withFileTypes: true })) {
    const file = path.posix.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!['archtest', '__tests__', 'node_modules'].includes(entry.name)) yield* runtimeFiles(root, file);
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

export function* dependencies(node) {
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
export function localTarget(file, specifier, files) {
  let target;
  if (specifier.startsWith('.')) target = path.posix.join(path.posix.dirname(file), specifier);
  else target = path.posix.normalize(specifier.replace(/^@\//, ''));
  if (target.startsWith('public/')) return target;
  if (!sourceRoots.includes(target.split('/')[0])&&!target.startsWith('scripts/voice-bridge/')&&!['server.js','server-3803.js'].includes(target)) return null;
  if (files.has(target)) return target;
  for (const ext of extensions) {
    if (files.has(target + ext)) return target + ext;
  }
  for (const ext of extensions) {
    if (files.has(target + '/index' + ext)) return target + '/index' + ext;
  }
  return target;
}


export function parseProgram(file, source) {
  const plugins = [];
  if (/\.[cm]?tsx?$/.test(file)) plugins.push('typescript');
  if (/\.(js|jsx|tsx)$/.test(file)) plugins.push('jsx');
  return parse(source, { sourceFilename: file, sourceType: 'unambiguous', plugins }).program;
}

export function runtimeSources(root) {
  return new Set([...sourceRoots.flatMap(dir => [...runtimeFiles(root, dir)]),...['server.js','server-3803.js'].filter(f=>existsSync(path.join(root,f))),...(existsSync(path.join(root,'scripts/voice-bridge'))?[...runtimeFiles(root,'scripts/voice-bridge')]:[])]);
}

export function importEdges(root) {
  const files = runtimeSources(root);
  const edges = new Map();
  for (const file of files) {
    const program = parseProgram(file, readFileSync(path.join(root, file), 'utf8'));
    const imports = new Set();
    for (const reference of dependencies(program)) {
      const target = localTarget(file, reference, files);
      if (target) imports.add(target);
    }
    edges.set(file, imports);
  }
  return edges;
}
