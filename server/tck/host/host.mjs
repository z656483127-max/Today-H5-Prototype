// TCK 宿主（浏览器 ESM，构建后为 /tck/host.mjs，自带 React 与运行时）。
// 职责：解包 .tckb → 校验（format==2 / abi v1 / integrity SHA-384 清单制）→ 注册 React 与运行时单例 →
//       Shadow DOM 挂载（data-theme / data-tck-pointer 挂在宿主元素上，样式经 :host([..]) 生效）→ 动作转发 → 失败降级路径。
// 注意：TCK 不是沙箱——Shadow DOM 只隔离样式；生成代码的安全由服务端安全闸门保证。
import React, { createElement, Component } from 'react';
import { createRoot } from 'react-dom/client';
import * as ReactJsxRuntime from 'react/jsx-runtime';
import * as runtime from '../runtime/index.mjs';
import { TCKB_FORMAT, TCK_ABI_VERSION } from '../runtime/manifest.mjs';
import { guardReact, guardJsxRuntime, watchShadow, createRenderGuard, unsafeCss } from '../runtime/elementGuard.mjs';

const deps = (globalThis.__TCK_HOST_DEPS__ ||= {});
// 卡片拿到的是过闸的元素工厂（禁 dangerouslySetInnerHTML/srcDoc/formAction 与禁用标签，fail-closed）；宿主自己用原版。
// 渲染树闸（S02/S03）：卡片组件的渲染产物整棵过闸重建；宿主运行时导出（Action/WidgetCtx…）为可信类型。
const renderGuard = createRenderGuard(ReactJsxRuntime, { trusted: [...Object.values(runtime), runtime.WidgetCtx.Provider] });
deps.react ||= guardReact(React, renderGuard); deps['react/jsx-runtime'] ||= guardJsxRuntime(ReactJsxRuntime); deps.tck ||= runtime;

export const HOST_VERSION = 1;

/** 运行环境是否支持（不支持时调用方直接走旧卡）。 */
export function supported() {
  try {
    return typeof HTMLElement.prototype.attachShadow === 'function'
      && 'adoptedStyleSheets' in Document.prototype
      && typeof CSSStyleSheet === 'function' && 'replaceSync' in CSSStyleSheet.prototype
      && typeof HTMLScriptElement.supports === 'function' && HTMLScriptElement.supports('importmap')
      && !!(globalThis.crypto && crypto.subtle);
  } catch { return false; }
}

const u16 = (b, o) => b[o] | (b[o + 1] << 8);
const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
async function inflateRaw(bytes) {
  const ds = new DecompressionStream('deflate-raw');
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(ds)).arrayBuffer());
}
/** ZIP → Map<name, Uint8Array>（stored / deflate）。 */
export async function unzip(buf) {
  const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let e = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 65557); i--) if (u32(b, i) === 0x06054b50) { e = i; break; }
  if (e < 0) throw new Error('tckb: not a zip');
  const n = u16(b, e + 10); let p = u32(b, e + 16); const out = new Map(); const td = new TextDecoder();
  for (let i = 0; i < n; i++) {
    if (u32(b, p) !== 0x02014b50) throw new Error('tckb: bad central header');
    const method = u16(b, p + 10), csize = u32(b, p + 20), nl = u16(b, p + 28), xl = u16(b, p + 30), cl = u16(b, p + 32), lho = u32(b, p + 42);
    const name = td.decode(b.subarray(p + 46, p + 46 + nl));
    const start = lho + 30 + u16(b, lho + 26) + u16(b, lho + 28);
    const raw = b.slice(start, start + csize);
    if (method === 0) out.set(name, raw); else if (method === 8) out.set(name, await inflateRaw(raw)); else throw new Error('tckb: method ' + method);
    p += 46 + nl + xl + cl;
  }
  return out;
}

async function sha384b64url(bytes) {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-384', bytes));
  let s = ''; for (let i = 0; i < d.length; i += 32768) s += String.fromCharCode.apply(null, d.subarray(i, i + 32768));
  return btoa(s).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

/** 校验包；失败抛带 code 的错误。expectHash：URL 里的寻址哈希（= widget.mjs 的 SHA-384）。 */
export async function verifyBundle(files, { expectHash } = {}) {
  const td = new TextDecoder();
  const json = (n) => { const f = files.get(n); if (!f) throw Object.assign(new Error('缺少 ' + n), { code: 'tck.missing_file' }); return JSON.parse(td.decode(f)); };
  const fmt = json('format.json');
  if (fmt.tckbFormat !== TCKB_FORMAT) throw Object.assign(new Error(fmt.tckbFormat < TCKB_FORMAT ? `format ${fmt.tckbFormat} predates the Shadow-DOM cutover and must be re-baked` : `format ${fmt.tckbFormat} is newer than this host supports`), { code: 'tck.format' });
  const manifest = json('manifest.json');
  if (manifest?.engines?.abi !== TCK_ABI_VERSION) throw Object.assign(new Error('abi 不支持：' + manifest?.engines?.abi), { code: 'tck.abi' });
  const integrity = json('integrity.json');
  if (!integrity['widget.mjs']) throw Object.assign(new Error('integrity 未覆盖 widget.mjs'), { code: 'tck.integrity' });
  // 第 7 项（cc 2026-12-06）：包里每个会生效的文件都必须在清单里——原先只强制 widget.mjs，
  // widget.css / widget.properties.css（后者注入到文档级 <head>）可被换成任意样式而不被发现。
  for (const name of files.keys()) {
    if (name === 'integrity.json' || name === 'format.json' || name === 'manifest.json') continue;
    if (!integrity[name]) throw Object.assign(new Error('integrity 未覆盖 ' + name), { code: 'tck.integrity' });
  }
  for (const [name, v] of Object.entries(integrity)) {
    const f = files.get(name);
    if (!f) throw Object.assign(new Error('integrity 列出但缺文件：' + name), { code: 'tck.integrity' });
    const h = await sha384b64url(f);
    if (h !== v.sha384) throw Object.assign(new Error('完整性校验失败：' + name), { code: 'tck.integrity' });
  }
  if (expectHash && integrity['widget.mjs'].sha384.slice(0, expectHash.length) !== expectHash) throw Object.assign(new Error('寻址哈希不符'), { code: 'tck.address' });
  return { manifest, hash: integrity['widget.mjs'].sha384 };
}

/* global __TCK_THEME_VARS__ */
const THEME_VARS = typeof __TCK_THEME_VARS__ === 'string' ? __TCK_THEME_VARS__ : '';
const BASELINE = `@layer tck-base{:host{${THEME_VARS}display:block;box-sizing:border-box;--tck-rem:16px;color:#000000d1;font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Helvetica Neue",Arial,sans-serif;line-height:1.5;-webkit-font-smoothing:antialiased}
:host([data-theme='dark']){color:#ffffffeb}
*,::before,::after{box-sizing:border-box;margin:0;padding:0;border:0 solid}
button{font:inherit;color:inherit;background:none}
svg{display:block}}`;
let baselineSheet = null;
const propsInstalled = new Set();
const moduleCache = new Map();

class Boundary extends Component {
  constructor(p) { super(p); this.state = { err: null }; }
  static getDerivedStateFromError(err) { return { err }; }
  componentDidCatch(err) { this.props.onError?.(err); }
  render() { return this.state.err ? this.props.fallback : this.props.children; }
}

function fallbackNode(manifest, err) {
  return createElement('div', { style: { padding: '16px', fontSize: '13px' }, 'data-tck-fallback': '1' },
    createElement('div', { style: { fontWeight: 600, marginBottom: '6px' } }, manifest?.name || '卡片'),
    createElement('div', { style: { opacity: 0.7 } }, manifest?.summary || (err ? '卡片暂时无法显示' : '')));
}

/**
 * 挂载一张卡。
 * opts: { bundle: ArrayBuffer|Uint8Array 或 url: string, expectHash, theme:'light'|'dark', onAction(desc, ctx), onError(err), slotOverrides }
 * 返回 { manifest, hash, unmount, setTheme }；失败抛错（调用方据此走旧 JSON 卡）。
 */
export async function mountTck(el, opts = {}) {
  let buf = opts.bundle;
  if (!buf && opts.url) {
    const r = await fetch(opts.url, { credentials: 'same-origin' });
    if (!r.ok) throw Object.assign(new Error('取包失败 ' + r.status), { code: 'tck.fetch', status: r.status });
    buf = await r.arrayBuffer();
  }
  const files = await unzip(buf);
  const { manifest, hash } = await verifyBundle(files, { expectHash: opts.expectHash });
  const td = new TextDecoder();
  // 样式外发闸（S01/S04）：url(外链) / @import / image-set 一律拒——打包端已查过，这里防存储被篡改
  for (const n of ['widget.css', 'widget.properties.css']) {
    if (files.has(n) && unsafeCss(td.decode(files.get(n)))) throw Object.assign(new Error('样式含外部资源：' + n), { code: 'tck.css' });
  }
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(files.has('widget.css') ? td.decode(files.get('widget.css')) : '');
  if (files.has('widget.properties.css') && !propsInstalled.has(hash)) {
    // @property 在 Shadow 根内不生效，需注册到文档级
    const s = document.createElement('style'); s.dataset.tckProps = hash.slice(0, 16);
    s.textContent = td.decode(files.get('widget.properties.css')); document.head.appendChild(s); propsInstalled.add(hash);
  }
  let mod = moduleCache.get(hash);
  if (!mod) {
    const url = URL.createObjectURL(new Blob([files.get('widget.mjs')], { type: 'text/javascript' }));
    try { mod = await import(/* @vite-ignore */ url); } finally { URL.revokeObjectURL(url); }
    moduleCache.set(hash, mod);
  }
  if (typeof mod.default !== 'function') throw Object.assign(new Error('widget.mjs 缺默认导出组件'), { code: 'tck.module' });

  baselineSheet ||= (() => { const s = new CSSStyleSheet(); s.replaceSync(BASELINE); return s; })();
  try { el.__tckUnmount?.(); } catch {}
  const root = el.shadowRoot ?? el.attachShadow({ mode: 'open' });
  root.replaceChildren();
  root.adoptedStyleSheets = [baselineSheet, sheet];
  // DOM 降级路径：伪造 React 元素绕开元素工厂时，on*/javascript:/禁用标签一出现即清（React 本身不写 on* 属性）
  try { el.__tckUnwatch?.(); } catch {}
  el.__tckUnwatch = watchShadow(root, (n) => opts.onError?.(Object.assign(new Error('tck: scrubbed ' + n + ' unsafe node(s)'), { code: 'tck.scrub' })));
  const coarse = globalThis.matchMedia?.('(pointer: coarse)').matches;
  el.setAttribute('data-tck-pointer', coarse ? 'coarse' : 'fine');
  el.setAttribute('data-tck-hash', hash.slice(0, 16));
  const mount = document.createElement('div'); mount.style.cssText = 'width:100%;height:100%'; root.appendChild(mount);
  const reactRoot = createRoot(mount);
  let theme = opts.theme === 'dark' ? 'dark' : 'light';
  const render = () => {
    el.setAttribute('data-theme', theme);
    const ctx = {
      theme, manifest, hash, slotOverrides: opts.slotOverrides || {},
      dispatchAction(desc) { try { opts.onAction?.(desc, { manifest, hash, element: el }); } catch (e) { opts.onError?.(e); } },
    };
    reactRoot.render(createElement(runtime.WidgetCtx.Provider, { value: ctx },
      createElement(Boundary, { onError: opts.onError, fallback: fallbackNode(manifest, true) }, createElement(renderGuard.guardType(mod.default)))));
  };
  render();
  el.__tckUnmount = () => { el.__tckUnmount = null; try { el.__tckUnwatch?.(); } catch {} el.__tckUnwatch = null; reactRoot.unmount(); };
  return { manifest, hash, unmount: () => el.__tckUnmount?.(), setTheme(t) { theme = t === 'dark' ? 'dark' : 'light'; render(); } };
}

/** 导入映射（宿主页 <head> 里注入，须早于任何卡片模块加载）。base：静态资源前缀。 */
export function importMap(base = '/tck') {
  return { imports: {
    react: `${base}/shim/react.mjs`, 'react/jsx-runtime': `${base}/shim/react-jsx-runtime.mjs`,
    '@tomorrow/tck': `${base}/shim/tck.mjs`, '@todayai-labs/tck': `${base}/shim/tck.mjs`,
  } };
}
