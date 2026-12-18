#!/usr/bin/env node
/*
 * 经典版轻量前端构建（Sprint 1，B2）。
 *
 * 产物：
 *   - public/build/classic/tm-core-<hash>.js  新 TM core（能力清单 / 请求 / 模块 / today-schedule 模块）
 *   - public/build/classic/classic-early-<hash>.js   早段同步脚本（card-v2-renderer / reactions）
 *   - public/build/classic/classic-main-<hash>.js    首屏同步脚本（core/relation-label-ui/tasks/memory/today/misc/opening-hook）
 *   - public/build/classic/classic-chat-<hash>.js    聊天分块（chat + acceptance/sidebar/live-widgets），main 之后同步；分块边界为后续懒加载保留
 *   - public/build/classic/classic-defer-<hash>.js   其余 defer 脚本（保持原相对顺序，仍是 defer 单文件）
 *   - public/tomorrow.html 内用 TM_BUNDLE 标记引用上述 hashed 产物；原始源文件保留不删，可回退。
 *
 * 旧脚本只做「同序拼接 + 压缩」（esbuild.transform，不包 IIFE、不改顶层名字），保留跨文件全局共享语义；
 * 原 script 分组与执行时机：early sync、main sync、chat sync、qa-card sync、defer；TCK 按需懒加载。
 * TCK 改为进入 Today 时由 tm-core 懒加载（/tck/today-tck.js），不再阻塞首屏。
 * 用法: node scripts/build-classic.mjs [--check]
 */
import { build, transform } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';

const root = fileURLToPath(new URL('../', import.meta.url));
const publicDir = path.join(root, 'public');
const htmlPath = path.join(publicDir, 'tomorrow.html');
const entryPath = path.join(root, 'frontend', 'classic', 'src', 'entry.js');
const outDir = path.join(publicDir, 'build', 'classic');
const checkOnly = process.argv.includes('--check');
const reportOnly = process.argv.includes('--report');

const GROUPS = {
    early: [
      'card-v2-renderer.js',
      'tomorrow-reactions.js',
    ],
    main: [
      'js/tomorrow-core.js',
      'relation-label-ui.js',
      'js/tomorrow-tasks.js',
    'js/tomorrow-memory.js',
    'js/tomorrow-today.js',
    'js/tomorrow-opening-hook.js',
  ],
  chat: [
    'js/tomorrow-chat.js',
  ],
  defer: [
    'tomorrow-inspiration.js',
  ],
};
const LAZY_GROUP_FILES = [
  'tomorrow-reflection.js',
  'tomorrow-memory-delete.js',
  'tomorrow-memory-anchors.js',
  'tomorrow-notifications.js',
  'tomorrow-export.js',
  'tomorrow-agent-tasks.js',
  'tomorrow-v4.js',
  'suite-citations.js',
  'review-card.js',
  'tomorrow-share.js',
  'tomorrow-acceptance-fold.js',
  'tomorrow-sidebar-order.js',
  'tomorrow-live-widgets.js',
  'js/tomorrow-misc.js',
];
// 紧急回退：CLASSIC_LAZY=0 恢复 lazy 前的分组（misc 回 main、chat 小组回 chat、其余回 defer）。
// 旧源文件始终保留；常规提交/部署走默认 lazy 模式，回退模式由人工 smoke 验证。
const FALLBACK_GROUPS = {
  early: GROUPS.early,
    main: [
      'js/tomorrow-core.js',
      'relation-label-ui.js',
      'js/tomorrow-tasks.js',
    'js/tomorrow-memory.js',
    'js/tomorrow-today.js',
    'js/tomorrow-misc.js',
    'js/tomorrow-opening-hook.js',
  ],
  chat: [
    'js/tomorrow-chat.js',
    'tomorrow-acceptance-fold.js',
    'tomorrow-sidebar-order.js',
    'tomorrow-live-widgets.js',
  ],
  defer: [
    'tomorrow-reflection.js',
    'tomorrow-memory-delete.js',
    'tomorrow-memory-anchors.js',
    'tomorrow-notifications.js',
    'tomorrow-export.js',
    'tomorrow-agent-tasks.js',
    'tomorrow-v4.js',
    'suite-citations.js',
    'review-card.js',
    'tomorrow-inspiration.js',
    'tomorrow-share.js',
  ],
};
const lazyEnabled = process.env.CLASSIC_LAZY !== '0';
const ACTIVE_GROUPS = lazyEnabled ? GROUPS : FALLBACK_GROUPS;
const LAZY_GROUPS = lazyEnabled ? { 'defer-lazy': LAZY_GROUP_FILES } : {};
const ALL_GROUPS = { ...ACTIVE_GROUPS, ...LAZY_GROUPS };

function fail(message) {
  console.error('[build-classic] ' + message);
  process.exit(1);
}

function normalizeSrc(src) {
  return String(src || '').replace(/^\.\//, '').replace(/^\/+/, '').split('?')[0];
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

  if (!fs.existsSync(entryPath)) fail('missing entry: ' + entryPath);
  if (!fs.existsSync(htmlPath)) fail('missing classic html: ' + htmlPath);

  if (reportOnly) {
    const report = { object: 'classic-bundle-report', generatedAt: new Date().toISOString(), groups: {}, css: null, totals: {} };
    for (const [group, files] of Object.entries(ALL_GROUPS)) {
      const rows = [];
      for (const rel of files) {
        const file = path.join(publicDir, rel);
        if (!fs.existsSync(file)) fail('missing report source for group ' + group + ': ' + rel);
        const source = fs.readFileSync(file, 'utf8');
        const transformed = await transform(source, { loader: 'js', charset: 'utf8', minify: true, target: 'es2020', legalComments: 'none' });
        rows.push({ file: rel, sourceBytes: Buffer.byteLength(source), minifiedBytes: Buffer.byteLength(transformed.code) });
      }
      rows.sort((a, b) => b.minifiedBytes - a.minifiedBytes);
      report.groups[group] = { files: rows, minifiedBytes: rows.reduce((sum, row) => sum + row.minifiedBytes, 0) };
    }
    const qaFile = path.join(publicDir, 'qa', 'qa-card.js');
    if (fs.existsSync(qaFile)) {
      const source = fs.readFileSync(qaFile, 'utf8');
      const transformed = await transform(source, { loader: 'js', charset: 'utf8', minify: true, target: 'es2020', legalComments: 'none' });
      report.groups.qa = { files: [{ file: 'qa/qa-card.js', sourceBytes: Buffer.byteLength(source), minifiedBytes: Buffer.byteLength(transformed.code) }], minifiedBytes: Buffer.byteLength(transformed.code) };
    }
    const cssFiles = ['tomorrow-core.css', 'tomorrow-lite.css', 'css/tomorrow.css', 'tomorrow-night.css'];
    report.css = cssFiles.map((rel) => ({ file: rel, bytes: fs.statSync(path.join(publicDir, rel)).size }));
    report.totals = {
      groupsMinifiedBytes: Object.values(report.groups).reduce((sum, group) => sum + group.minifiedBytes, 0),
      files: Object.values(report.groups).reduce((sum, group) => sum + group.files.length, 0),
      cssBytes: report.css.reduce((sum, row) => sum + row.bytes, 0),
    };
    console.log(JSON.stringify(report, null, 2));
    process.exit(0);
  }

// ---------- 1) TM core（esbuild bundle → IIFE） ----------
const coreResult = await build({
  entryPoints: { 'tm-core': entryPath },
  absWorkingDir: root,
  bundle: true,
  define: { __QUIZ_REV__: JSON.stringify(crypto.createHash('sha256')
    .update(fs.readFileSync(path.join(publicDir, 'tomorrow-memory-quiz.js'))).digest('hex').slice(0,12)),
    __LAZY_CSS_REV__: JSON.stringify(crypto.createHash('sha256')
      .update(fs.readFileSync(path.join(publicDir, 'tomorrow-lazy.css'))).digest('hex').slice(0,12)) },
  format: 'iife',
  platform: 'browser',
  target: ['es2020'],
  minify: true,
  legalComments: 'none',
  sourcemap: 'linked',
  outdir: outDir,
  entryNames: '[name]-[hash]',
  write: false,
  logLevel: 'warning',
});
const jsOutputs = coreResult.outputFiles.filter((f) => f.path.endsWith('.js'));
const mapOutputs = coreResult.outputFiles.filter((f) => f.path.endsWith('.map'));
if (!jsOutputs.length) fail('esbuild produced no core js output');
const coreJsOut = jsOutputs[0];
const coreJsName = path.basename(coreJsOut.path);
const coreMapName = mapOutputs.length ? path.basename(mapOutputs[0].path) : null;

// ---------- 2) legacy 分组：同序拼接 + 仅压缩，不包 IIFE ----------
const bundleNames = {};
const bundleFiles = [];
for (const [group, files] of Object.entries(ALL_GROUPS)) {
  let source = '';
  for (const rel of files) {
    const file = path.join(publicDir, rel);
    if (!fs.existsSync(file)) fail('missing legacy script for group ' + group + ': ' + rel);
    source += fs.readFileSync(file, 'utf8') + '\n;\n';
  }
  const transformed = await transform(source, {
    loader: 'js',
    charset: 'utf8',
    minify: true,
    target: 'es2020',
    legalComments: 'none',
  });
  const hash = crypto.createHash('sha256').update(transformed.code).digest('hex').slice(0, 8);
  const name = 'classic-' + group + '-' + hash + '.js';
  bundleNames[group] = name;
  bundleFiles.push({ group, name, code: transformed.code });
}

// ---------- 3) 更新 tomorrow.html ----------
let html = fs.readFileSync(htmlPath, 'utf8');
const hasMarkers = /<!--\s*TM_BUNDLE:main:BEGIN\s*-->/.test(html);
let next = html;

if (hasMarkers) {
  // 幂等重建：只更新已存在标记块里的 script src / defer 属性与 core 引用
    for (const [group, name] of Object.entries(bundleNames)) {
      const re = new RegExp('(<!--\\s*TM_BUNDLE:' + group + ':BEGIN\\s*-->\\r?\\n?)[\\s\\S]*?(\\r?\\n?<!--\\s*TM_BUNDLE:' + group + ':END\\s*-->)');
      if (!re.test(next)) fail('marker block missing for group: ' + group);
      const tag = Object.hasOwn(LAZY_GROUPS, group)
        ? '<script data-tm-lazy="' + group + '" data-src="/build/classic/' + name + '"></script>'
        : '<script ' + (group === 'defer' ? 'defer ' : '') + 'data-tm-bundle="' + group + '" src="/build/classic/' + name + '"></script>';
      next = next.replace(re, (m, open, close) => open + tag + close);
  }
  if (!lazyEnabled) {
    next = next.replace(/(<!--\s*TM_BUNDLE:defer-lazy:BEGIN\s*-->)[\s\S]*?(<!--\s*TM_BUNDLE:defer-lazy:END\s*-->)/, '$1\n$2');
  }
  if (!/data-tm-core/.test(next)) fail('data-tm-core tag missing; cannot rebuild');
  next = next.replace(/<script\b[^>]*\bdata-tm-core\b[^>]*><\/script>/, '<script data-tm-core src="/build/classic/' + coreJsName + '"></script>');
} else {
  // 首轮：按文件把原 script 标签替换为 TM_BUNDLE 标记块（第一处放 bundle，其余删除）
  // 先移除之前仅插过 core 的临时标签，避免首轮生成重复 core 引用。
  next = next.replace(/[ \t]*<script\b[^>]*\bdata-tm-core\b[^>]*><\/script>[ \t]*\r?\n?/g, '');
  const tagRe = /[ \t]*<script\b([^>]*)\bsrc="([^"]+)"([^>]*)><\/script>[ \t]*\r?\n?/g;
  const matches = [];
  let m;
  while ((m = tagRe.exec(next))) {
    matches.push({ index: m.index, length: m[0].length, text: m[0], attrs: m[1] + ' ' + m[3], src: normalizeSrc(m[2]) });
  }
  const insertions = [];
  for (const [group, files] of Object.entries(ALL_GROUPS)) {
    const want = new Set(files);
    const found = matches.filter((x) => want.has(x.src));
    if (found.length !== files.length) {
      fail('group ' + group + ' expected ' + files.length + ' script tags, found ' + found.length + ': ' + found.map((x) => x.src).join(','));
    }
      const first = found[0];
      const attrs = group === 'defer' ? 'defer ' : '';
      const tag = Object.hasOwn(LAZY_GROUPS, group)
        ? '<script data-tm-lazy="' + group + '" data-src="/build/classic/' + bundleNames[group] + '"></script>'
        : '<script ' + attrs + 'data-tm-bundle="' + group + '" src="/build/classic/' + bundleNames[group] + '"></script>';
      const block = '<!-- TM_BUNDLE:' + group + ':BEGIN -->\n'
        + tag + '\n'
        + '<!-- TM_BUNDLE:' + group + ':END -->\n';
    insertions.push({ start: first.index, end: first.index + first.length, replacement: block });
    for (const extra of found.slice(1)) insertions.push({ start: extra.index, end: extra.index + extra.length, replacement: '' });
  }
  insertions.sort((a, b) => b.start - a.start);
  for (const ins of insertions) next = next.slice(0, ins.start) + ins.replacement + next.slice(ins.end);
  // core 在 main bundle 之前（必须先装好 fetch shim / 启动 manifest 读取）
  const mainAnchor = /<!--\s*TM_BUNDLE:main:BEGIN\s*-->/;
  if (!mainAnchor.test(next)) fail('main bundle marker missing after rewrite');
  next = next.replace(mainAnchor, '<script data-tm-core src="/build/classic/' + coreJsName + '"></script>\n<!-- TM_BUNDLE:main:BEGIN -->');
}

// qa-card 保留独立同步标签，位于 chat 分块之后（qa-card-static.test 契约；不并入 bundle）。
const qaTag = '<script src="/qa/qa-card.js"></script>';
if (!next.includes(qaTag)) {
  const chatEnd = '<!-- TM_BUNDLE:chat:END -->';
  if (!next.includes(chatEnd)) fail('chat marker not found for qa-card placement');
  next = next.replace(chatEnd, chatEnd + '\n' + qaTag);
}

if (checkOnly) {
    for (const [group, name] of Object.entries(bundleNames)) {
      if (!fs.existsSync(path.join(outDir, name))) fail('missing bundle output: ' + name);
      if (Object.hasOwn(LAZY_GROUPS, group)) {
        if (!next.includes('data-tm-lazy="' + group + '"') || !next.includes('data-src="/build/classic/' + name + '"')) fail('tomorrow.html does not reference lazy ' + group + ' bundle ' + name);
      } else if (!next.includes('/build/classic/' + name)) fail('tomorrow.html does not reference ' + group + ' bundle ' + name);
  }
  if (!fs.existsSync(path.join(outDir, coreJsName)) || !next.includes('/build/classic/' + coreJsName)) fail('tomorrow.html does not reference built core ' + coreJsName);
  console.log('[build-classic] check ok: core ' + coreJsName + '; bundles ' + JSON.stringify(bundleNames));
  process.exit(0);
}

fs.mkdirSync(outDir, { recursive: true });
// 清理旧的 hashed 产物（tm-core-* / classic-(early|main|defer)-* / 早期 entry-*）
for (const f of fs.readdirSync(outDir)) {
  if (/^(tm-core|entry|classic-(early|main|chat|defer))-.*\.(js|map)$/.test(f)) fs.rmSync(path.join(outDir, f), { force: true });
}
fs.writeFileSync(path.join(outDir, coreJsName), Buffer.from(coreJsOut.contents));
if (mapOutputs.length) fs.writeFileSync(path.join(outDir, coreMapName), Buffer.from(mapOutputs[0].contents));
for (const b of bundleFiles) fs.writeFileSync(path.join(outDir, b.name), b.code);
fs.writeFileSync(htmlPath, next, 'utf8');

console.log('[build-classic] core public/build/classic/' + coreJsName + ' (' + (Buffer.byteLength(coreJsOut.contents) / 1024).toFixed(1) + ' KB)');
for (const b of bundleFiles) console.log('[build-classic] ' + b.group + ' public/build/classic/' + b.name + ' (' + (Buffer.byteLength(b.code) / 1024).toFixed(1) + ' KB)');
console.log('[build-classic] updated public/tomorrow.html');
