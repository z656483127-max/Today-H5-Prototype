// 前端性能预算门禁（静态、无需浏览器/账号；CI 可跑）。
// 目标：把“首屏 JS 只降不升”和 lazy 资产只降不升都变成机器门禁。
// 说明：预算按静态脚本字节（解码后）计；运行时 FCP/LCP/CLS 由 classic-baseline 实测，不在此门禁。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));
const HTML = path.join(ROOT, 'public', 'tomorrow.html');
const FALLBACK = process.env.CLASSIC_LAZY === '0';
const BUDGET = FALLBACK
  ? { initialJsKB: 900, mainKB: 300, chatKB: 300, deferKB: 210, earlyKB: 100, coreKB: 32, qaKB: 32, cssKB: 250, lazyJsKB: 230, maxLazyChunkKB: 220, lazyCssKB: 45, totalJsKB: 900 }
  : { initialJsKB: 800, mainKB: 280, chatKB: 280, deferKB: 150, earlyKB: 85, coreKB: 32, qaKB: 32, cssKB: 250, lazyJsKB: 230, maxLazyChunkKB: 220, lazyCssKB: 45, totalJsKB: 900 };
const KB = 1024;
const read = (p) => fs.readFileSync(p, 'utf8');
const size = (rel) => fs.statSync(path.join(ROOT, 'public', rel.replace(/^\//, ''))).size;
const html = read(HTML);
const errors = [];
const checks = [];
const check = (name, actual, limit, detail = '') => {
  const ok = actual <= limit;
  checks.push({ name, actualKB: +(actual / KB).toFixed(1), budgetKB: limit / KB, ok, detail });
  if (!ok) errors.push(name + ' ' + (actual / KB).toFixed(1) + 'KB > ' + (limit / KB).toFixed(1) + 'KB');
};

// 只匹配真正的 src 属性；data-src 是 lazy 占位，不计入首屏静态脚本。
const scriptSrcs = [...html.matchAll(/<script\b[^>]*\ssrc="([^"]+)"/g)].map((m) => m[1]);
const initialScripts = scriptSrcs.filter((src) => !/\/tck\/today-tck\.js$/.test(src));
const staticTck = scriptSrcs.filter((src) => /\/tck\/today-tck\.js$/.test(src));
if (staticTck.length) errors.push('TCK 不允许静态首屏加载: ' + staticTck.join(','));
if (scriptSrcs.filter((src) => src === '/qa/qa-card.js').length !== 1) errors.push('qa-card.js 必须恰有一处静态标签');
const initialBytes = initialScripts.reduce((sum, src) => sum + size(src), 0);
check('initialJs', initialBytes, BUDGET.initialJsKB * KB, '首屏静态脚本解码字节合计');

const lazyScripts = [...html.matchAll(/<script\b[^>]*\bdata-tm-lazy="([^"]+)"[^>]*>/g)].map((m) => {
  const src = /\bdata-src="([^"]+)"/.exec(m[0]);
  return src ? { group: m[1], src: src[1] } : null;
}).filter(Boolean);
const lazyBytes = lazyScripts.reduce((sum, item) => sum + size(item.src), 0);
check('lazyJs', lazyBytes, BUDGET.lazyJsKB * KB, 'lazy 脚本合计');
check('maxLazyChunk', lazyScripts.length ? Math.max(...lazyScripts.map((item) => size(item.src))) : 0, BUDGET.maxLazyChunkKB * KB, '最大 lazy chunk');
check('totalJs', initialBytes + lazyBytes, BUDGET.totalJsKB * KB, '首屏 + lazy 静态脚本合计（不含 TCK/quiz 按需）');
if (!FALLBACK && !lazyScripts.length) errors.push('lazy 模式缺少 data-tm-lazy 脚本');

for (const [group, budgetKey] of [['main', 'mainKB'], ['chat', 'chatKB'], ['defer', 'deferKB'], ['early', 'earlyKB']]) {
  const lazy = new RegExp('data-tm-lazy="' + group + '" data-src="([^"]+)"').exec(html);
  if (lazy) { check(group, size(lazy[1]), BUDGET[budgetKey] * KB, group + ' lazy chunk'); continue; }
  const m = new RegExp('data-tm-bundle="' + group + '" src="([^"]+)"').exec(html);
  if (!m) { errors.push('缺少 ' + group + ' bundle'); continue; }
  check(group, size(m[1]), BUDGET[budgetKey] * KB, group + ' bundle');
}
const core = /<script[^>]*data-tm-core[^>]*src="([^"]+)"/.exec(html);
if (!core) errors.push('缺少 tm-core'); else check('core', size(core[1]), BUDGET.coreKB * KB, 'tm-core');
const qa = scriptSrcs.find((src) => src === '/qa/qa-card.js');
if (qa) check('qa', size(qa), BUDGET.qaKB * KB, 'qa-card');
const cssLinks = [...html.matchAll(/<link\b[^>]*rel="stylesheet"[^>]*href="([^"]+)"/g)].map((m) => m[1]);
const cssBytes = cssLinks.reduce((sum, href) => sum + size(href), 0);
check('css', cssBytes, BUDGET.cssKB * KB, '首屏样式表合计');
const lazyCssPath = path.join(ROOT, 'public', 'tomorrow-lazy.css');
if (fs.existsSync(lazyCssPath)) check('lazyCss', fs.statSync(lazyCssPath).size, BUDGET.lazyCssKB * KB, 'tomorrow-lazy.css 非首屏样式');
if (html.includes('<script type="module"')) errors.push('首屏不允许静态 module 脚本（TCK 应懒加载）');
const entry = read(path.join(ROOT, 'frontend', 'classic', 'src', 'entry.js'));
const coreJs = read(path.join(ROOT, 'public', 'js', 'tomorrow-core.js'));
if (!entry.includes('__tmLoadTck') || !entry.includes("/tck/today-tck.js")) errors.push('tm-core 缺少 TCK 懒加载入口');
if (!coreJs.includes('__tmLoadTck()')) errors.push('goTab(today) 未触发 TCK 懒加载');
const out = {
  object: 'frontend-perf-budget',
  ok: errors.length === 0,
  generatedAt: new Date().toISOString(),
  fallbackMode: FALLBACK,
  budgetsKB: BUDGET,
  checks,
  errors,
};
if (process.argv.includes('--json')) process.stdout.write(JSON.stringify(out, null, 2) + '\n');
else {
  console.log('[frontend-perf-budget] 首屏静态脚本 ' + (initialBytes / KB).toFixed(1) + 'KB / 预算 ' + BUDGET.initialJsKB + 'KB；lazy ' + (lazyBytes / KB).toFixed(1) + 'KB / ' + BUDGET.lazyJsKB + 'KB；总计 ' + ((initialBytes + lazyBytes) / KB).toFixed(1) + 'KB / ' + BUDGET.totalJsKB + 'KB；CSS ' + (cssBytes / KB).toFixed(1) + 'KB / ' + BUDGET.cssKB + 'KB');
  for (const c of checks) console.log('  ' + (c.ok ? 'OK ' : 'FAIL') + ' ' + c.name + ': ' + c.actualKB + 'KB <= ' + c.budgetKB + 'KB' + (c.detail ? ' (' + c.detail + ')' : ''));
  if (errors.length) { console.error('预算未通过: ' + errors.join('; ')); process.exit(1); }
  console.log('✅ frontend perf budget passed');
}
if (errors.length) process.exit(1);
