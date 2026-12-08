// TCK 打包器（服务端）：卡片 TSX → .tckb。
// 流程：安全闸门（gate.mjs，静态抽取 manifest）→ esbuild 打包（external: react / react/jsx-runtime / @tomorrow/tck；
// lucide-react 打进包内）→ Tailwind v4 按需生成样式（变体写法与 Today 真包一致：dark / tck-coarse 落在 :host([data-*])）
// → @property 拆到 widget.properties.css（Shadow 根内不生效，宿主注册到文档级）→ integrity（SHA-384 base64url，清单制）
// → ZIP（format/manifest/widget.mjs/widget.css/widget.properties.css/integrity，build.json 构建期剥离不入包）。
// 寻址哈希 = SHA-384(widget.mjs)，同内容同地址（固定输入 → 固定字节）。
import { createRequire } from 'node:module';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gateSource } from './gate.mjs';
import { unsafeCss } from './runtime/elementGuard.mjs';
import { normalizeManifest, TCKB_FORMAT } from './runtime/manifest.mjs';
import { writeZip } from './zip.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const BUNDLER_VERSION = 'tomorrow-tck-bundler/1';

export function defaultNodePaths(env = process.env) {
  return [env.TCK_NODE_PATH, path.join(process.cwd(), 'node_modules')].filter(Boolean);
}
function deps(nodePaths) {
  const req = createRequire(path.join(nodePaths[0], '_'));
  return { req, esbuild: req('esbuild'), twNode: req('@tailwindcss/node') };
}

export const sha384 = (buf) => crypto.createHash('sha384').update(buf).digest('base64url');

const TW_INPUT = `@import "tailwindcss/theme.css" theme(reference);
@import "tailwindcss/utilities.css";
@custom-variant dark (:host([data-theme='dark']) &);
@custom-variant tck-coarse (:host([data-tck-pointer='coarse']) &);
@custom-variant tck-pointer (:host([data-tck-pointer='fine']) &);
`;

/** 从源码里粗取候选类名（Tailwind 会丢弃无效候选）。 */
export function candidatesOf(source) {
  const set = new Set();
  for (const m of source.matchAll(/(["'`])((?:(?!\1)[^\\]|\\.)*?)\1/g)) for (const t of m[2].split(/\s+/)) if (t && t.length < 120) set.add(t);
  return [...set];
}

async function buildCss(source, nodePaths) {
  const { twNode, req } = deps(nodePaths);
  const base = path.dirname(req.resolve('tailwindcss/package.json'));
  const compiler = await twNode.compile(TW_INPUT, { base, onDependency() {} });
  let css = compiler.build(candidatesOf(source));
  const props = [];
  css = css.replace(/@property\s+--[\w-]+\s*\{[^}]*\}\s*/g, (m) => { props.push(m.trim()); return ''; });
  css = css.replace(/@layer\s+properties\s*\{[\s\S]*?\n\}\n?/g, ''); // 旧浏览器 @property 回退层：宿主已在文档级注册
  css = css.replace(/:root,\s*:host/g, ':host');
  return { css: css.trim() + '\n', properties: props.join('\n') + (props.length ? '\n' : '') };
}

/**
 * @param {string} source 卡片 TSX
 * @param {{ id?:string, nodePaths?:string[], requireRootClass?:boolean }} opts
 * @returns {Promise<{ok:true, hash, manifest, zip:Buffer, files:Object, build:Object} | {ok:false, stage, errors}>}
 */
export async function buildTckb(source, { id, nodePaths = defaultNodePaths(), requireRootClass = true } = {}) {
  const g = await gateSource(source, { nodePaths, requireRootClass });
  if (!g.ok) return { ok: false, stage: 'gate', errors: g.errors };
  const { esbuild } = deps(nodePaths);
  let widgetMjs;
  try {
    const r = await esbuild.build({
      // 打包闸门产物（已审查 + 运行时键闸），不是原始 TSX：审查对象与上线代码同一份（cc 2026-12-06）
      stdin: { contents: g.js, loader: 'js', resolveDir: HERE, sourcefile: 'widget.tck.js' },
      bundle: true, format: 'esm', target: 'es2022', write: false, minify: false, legalComments: 'none',
      jsx: 'automatic', external: ['react', 'react/jsx-runtime', '@tomorrow/tck'], nodePaths, logLevel: 'silent',
      define: { 'process.env.NODE_ENV': '"production"' },
    });
    widgetMjs = Buffer.from(r.outputFiles[0].contents);
  } catch (e) {
    return { ok: false, stage: 'bundle', errors: [String((e.errors && e.errors[0] && e.errors[0].text) || e.message)] };
  }
  let styles;
  try { styles = await buildCss(source, nodePaths); } catch (e) { return { ok: false, stage: 'css', errors: [e.message] }; }
  let manifest;
  try { manifest = normalizeManifest({ ...g.manifest, ...(id ? { id } : {}) }); } catch (e) { return { ok: false, stage: 'manifest', errors: [e.message] }; }
  if (!manifest.id) return { ok: false, stage: 'manifest', errors: ['manifest.id 必填（可由系统注入）'] };
  // 样式外发闸（S01/S04，cc 2026-12-06）：Tailwind 任意值 bg-[url(https://…)] 会生成真实 url() 规则——渲染即外发
  if (unsafeCss(styles.css) || unsafeCss(styles.properties)) return { ok: false, stage: 'css', errors: ['样式里不许引用外部资源（url()/@import/image-set）'] };

  const widgetCss = Buffer.from(styles.css, 'utf8');
  const propsCss = Buffer.from(styles.properties, 'utf8');
  const formatJson = Buffer.from(JSON.stringify({ tckbFormat: TCKB_FORMAT }, null, 2));
  const manifestJson = Buffer.from(JSON.stringify(manifest, null, 2));
  // 第 7 项：清单覆盖包内全部文件（integrity.json 自身除外），宿主逐个校验
  const integrity = { 'widget.mjs': { sha384: sha384(widgetMjs) }, 'widget.css': { sha384: sha384(widgetCss) }, 'widget.properties.css': { sha384: sha384(propsCss) },
    'format.json': { sha384: sha384(formatJson) }, 'manifest.json': { sha384: sha384(manifestJson) } };
  const files = {
    'format.json': formatJson,
    'manifest.json': manifestJson,
    'widget.mjs': widgetMjs, 'widget.css': widgetCss, 'widget.properties.css': propsCss,
    'integrity.json': Buffer.from(JSON.stringify(integrity, null, 2)),
  };
  const zip = writeZip(Object.entries(files));
  return { ok: true, hash: integrity['widget.mjs'].sha384, manifest, zip, files,
    build: { bundler: BUNDLER_VERSION, bytes: zip.length, sourceBytes: Buffer.byteLength(source) } };
}
