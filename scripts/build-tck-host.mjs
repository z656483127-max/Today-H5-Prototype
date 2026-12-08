// 构建 TCK 前端静态产物 → public/tck/：host.mjs（自带 React+运行时）+ 三个 shim（卡片的裸模块说明符经 import map 指到这里，
// 从 globalThis.__TCK_HOST_DEPS__ 取宿主单例，保证卡片与宿主同一个 React）。
// 用法：node scripts/build-tck-host.mjs   （依赖 esbuild/react/react-dom；可用 TCK_NODE_PATH 指向依赖目录）
import path from 'node:path';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const nodePaths = [process.env.TCK_NODE_PATH, path.join(root, 'node_modules')].filter(Boolean);
const req = createRequire(path.join(nodePaths[0], '_'));
const esbuild = req('esbuild');
const React = req('react');
const out = path.join(root, 'public', 'tck');
fs.mkdirSync(path.join(out, 'shim'), { recursive: true });

// Tailwind v4 默认设计令牌（颜色/字号/圆角等）由宿主统一提供——卡片 widget.css 只引用 var(--color-*)，不自带定义
// （与 Today 宿主统一 style.css 的分工一致）；间距改为基于 --tck-rem。
const themeCss = fs.readFileSync(req.resolve('tailwindcss/theme.css'), 'utf8');
const themeVars = [...themeCss.matchAll(/^\s*(--[a-z0-9-]+(?:\\.[0-9]+)?[a-z0-9-]*)\s*:\s*([^;]+);/gim)]
  .filter(([, k]) => !k.startsWith('--spacing') && !k.includes('*'))
  .map(([, k, v]) => `${k}:${v.trim()};`).join('') + '--spacing:calc(0.25 * var(--tck-rem, 16px));';
await esbuild.build({
  entryPoints: [path.join(root, 'server/tck/host/host.mjs')], bundle: true, format: 'esm', target: 'es2022',
  outfile: path.join(out, 'host.mjs'), nodePaths, minify: true, legalComments: 'none',
  define: { 'process.env.NODE_ENV': '"production"', __TCK_THEME_VARS__: JSON.stringify(themeVars) }, logLevel: 'warning',
});

const named = (keys) => keys.filter((k) => /^[A-Za-z_$][\w$]*$/.test(k) && k !== 'default');
const shim = (dep, keys) => `const m = globalThis.__TCK_HOST_DEPS__ && globalThis.__TCK_HOST_DEPS__[${JSON.stringify(dep)}];\nif (!m) throw new Error('[tck] host deps were not registered before a widget imported them.');\nexport default (m.default ?? m);\nexport const { ${named(keys).join(', ')} } = m;\n`;
fs.writeFileSync(path.join(out, 'shim/react.mjs'), shim('react', Object.keys(React)));
fs.writeFileSync(path.join(out, 'shim/react-jsx-runtime.mjs'), shim('react/jsx-runtime', ['jsx', 'jsxs', 'Fragment']));
fs.writeFileSync(path.join(out, 'shim/tck.mjs'), shim('tck', ['Action', 'defineManifest', 'defineSlots', 'useResolvedSlots', 'useTheme', 'useWidgetCtx', 'WidgetCtx', 'TCK_ABI_VERSION', 'TCK_MANIFEST_VERSION', 'ACTION_WHITELIST']));
console.log('tck host built →', path.relative(root, out), fs.statSync(path.join(out, 'host.mjs')).size, 'bytes');
