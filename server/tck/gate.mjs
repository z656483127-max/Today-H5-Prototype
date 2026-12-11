// TCK 安全闸门（服务端，编译前）：TCK 宿主不隔离 JS（Shadow DOM 只隔离样式），而卡片代码由第三方模型生成，
// 所以在打包前做静态审查，不过即拒（调用方走旧 JSON 卡降级路径）。这是纵深防御的一层，不是沙箱。
// 输入：卡片 TSX 源码；内部用 esbuild 把 TSX 转为 JS，再用 acorn 解析 AST。
// 规则：
//   1) import 只许 react / react/jsx-runtime / @tomorrow/tck / lucide-react；禁动态 import()、禁 require
//   2) 禁引用全局能力：window/document/globalThis/fetch/eval/Function/存储/网络/定时器等
//   3) 禁危险属性访问：constructor/__proto__/prototype/innerHTML 等；禁 dangerouslySetInnerHTML
//   4) 禁渲染 script/iframe/object/embed/form/a 等标签；禁 javascript: 字符串
//   5) 动作名：字面量必须在三白名单；变量引用放行给运行时白名单与 A3 审批（双闸）
//   6) 必须 export default 组件 + export manifest = defineManifest({...纯字面量...})，静态抽取 manifest
//   7) 可选：根容器 className 逐字（生成卡强制，Today 兼容验证时关闭）
import { createRequire } from 'node:module';
import path from 'node:path';
import { FORBIDDEN_TAGS as TAG_LIST, FORBIDDEN_PROPS as PROP_LIST, RUNTIME_FORBIDDEN_PROPS, FORBIDDEN_PAYLOAD_KEYS, unsafeCss } from './runtime/elementGuard.mjs';

export const ALLOWED_IMPORTS = Object.freeze(['react', 'react/jsx-runtime', '@tomorrow/tck', 'lucide-react']);
export const ACTION_WHITELIST = Object.freeze(['chat.composer.fill', 'web.open', 'connector.navigate']);
export const ROOT_CLASS = 'flex size-full flex-col p-4 text-[13px] tck-coarse:text-[16px]';
export const MAX_SOURCE_BYTES = 64 * 1024;
const FORBIDDEN_GLOBALS = new Set(['window', 'document', 'globalThis', 'self', 'top', 'parent', 'frames', 'opener',
  'fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'navigator', 'location', 'history', 'eval', 'Function',
  'localStorage', 'sessionStorage', 'indexedDB', 'caches', 'cookieStore', 'crypto', 'importScripts', 'Worker',
  'SharedWorker', 'ServiceWorker', 'postMessage', 'open', 'alert', 'confirm', 'prompt', 'setTimeout', 'setInterval',
  'requestAnimationFrame', 'queueMicrotask', 'require', 'process', 'module', 'exports', 'Reflect', 'Proxy',
  'WebAssembly', 'Atomics', 'SharedArrayBuffer', 'Blob', 'URL', 'Image', 'Audio', 'Notification', 'BroadcastChannel',
  // N-01（DSH xv6 安全纵深 2026-12-07）：S01/S04 只堵了「渲染即外发」，原表漏了可直接建连的网络构造器——
  // 它们是页面同 realm 的全局，不需要 window/document/navigator 就能外发数据或建立双向 C2（WebRTC 走 TURN/STUN）。
  // 卡片不需要这些能力（信息流卡只做展示 + 白名单动作），一律拒。
  'WebSocketStream', 'WebTransport', 'RTCPeerConnection', 'webkitRTCPeerConnection', 'mozRTCPeerConnection',
  'RTCDataChannel', 'RTCSessionDescription', 'RTCIceCandidate', 'RTCIceTransport', 'RTCDtlsTransport',
  'MediaStream', 'MediaStreamTrack', 'FontFace']);
const FORBIDDEN_MEMBERS = new Set(['constructor', '__proto__', 'prototype', '__defineGetter__', '__defineSetter__',
  '__lookupGetter__', 'innerHTML', 'outerHTML', 'insertAdjacentHTML', 'ownerDocument', 'getRootNode', 'defaultView',
  'shadowRoot', 'contentWindow', 'srcdoc', 'cookie',
  // DOM/事件遍历可从卡内摸到宿主文档与 window（e.view、node.host/parentNode → document），卡片不需要这些能力
  'view', 'host', 'parentNode', 'parentElement', 'nativeEvent', 'target', 'currentTarget', 'srcElement', 'relatedTarget',
  'composedPath', 'location', 'document', 'children', 'childNodes', 'firstChild', 'lastChild', 'nextSibling',
  'previousSibling', 'nextElementSibling', 'previousElementSibling', 'offsetParent', 'closest', 'querySelector',
  'querySelectorAll', 'getElementById', 'getElementsByTagName', 'getElementsByClassName', 'assignedSlot',
  // 反射拿原型链（Object.values(Object.getOwnPropertyDescriptors(Object.getPrototypeOf(()=>{}))) 不写 constructor
  // 也能摸到 Function 构造器）——卡片不需要反射能力（cc 2026-12-06，DSH 审计 ① 的同类路径）
  '__lookupSetter__', 'getPrototypeOf', 'setPrototypeOf', 'getOwnPropertyDescriptor', 'getOwnPropertyDescriptors',
  'getOwnPropertyNames', 'defineProperty', 'defineProperties', 'caller', 'callee',
  // S03（cc 2026-12-06）：拿到节点后开新 Shadow 根可躲开卡片根上的 MutationObserver；卡片不需要
  'attachShadow', 'attachInternals', 'setHTMLUnsafe', 'parseHTMLUnsafe']);
// 禁用标签/属性与宿主运行时元素闸同一份表（runtime/elementGuard.mjs），两头不再各写各的
const FORBIDDEN_TAGS = new Set(TAG_LIST);
const FORBIDDEN_PROPS = new Set(PROP_LIST);
// HTML 注入相关名字：属性键（计算或不计算）、成员访问、字符串里出现都拒（DSH 审计 🔴：计算字面量键 + 展开绕过）
const HTML_SINKS = new Set([...RUNTIME_FORBIDDEN_PROPS, ...FORBIDDEN_PAYLOAD_KEYS]);
const HTML_SINK_STR = /dangerouslysetinnerhtml|__html|\$\$typeof|srcdoc|formaction/i;
// 运行时键闸禁表 = 危险成员 ∪ HTML 注入名（a[k] / {[k]: v} 的 k 运行时拼出也拦）
const KEY_GUARD_LIST = [...new Set([...FORBIDDEN_MEMBERS, ...HTML_SINKS])];

// 运行时键闸（cc 2026-12-06，DSH 审计 ①）：静态审查只认得字面量键，挡不住
//   const {constructor:c}=f（解构别名）、f[k]（k 由 'constr'+'uctor' / join / fromCharCode 运行时拼出）。
// 做法：所有"计算键"（a[expr]、{[expr]:v}、解构 {[expr]:v}、类计算成员）改写为 a[__tckKey(expr)]——
// 键在运行时先强转一次再比对禁表，命中即抛错（卡片渲染失败 = fail-closed，宿主走降级路径）。
// 只改键表达式不改访问本身：读/写/调用（this 绑定）语义不变；__tck 前缀标识符一律禁用，防遮蔽。
export const KEY_GUARD = '__tckKey';
export function keyGuardPrelude() {
  return 'const ' + KEY_GUARD + ' = (k) => { const s = typeof k === "symbol" || typeof k === "number" ? k : String(k); ' +
    'if (typeof s === "string" && ' + JSON.stringify(KEY_GUARD_LIST) + '.includes(s)) throw new TypeError("tck: blocked key " + s); return s; };\n';
}
function guardComputedKeys(js, ranges) {
  if (!ranges.length) return js;
  const ev = [];
  for (const [a, b] of ranges) { ev.push([a, 1, b - a]); ev.push([b, 0, b - a]); }
  // 同位置：先收（短的先收）后开（长的先开）
  ev.sort((x, y) => x[0] - y[0] || x[1] - y[1] || (x[1] ? y[2] - x[2] : x[2] - y[2]));
  let out = ''; let at = 0;
  for (const [pos, open] of ev) { out += js.slice(at, pos) + (open ? KEY_GUARD + '(' : ')'); at = pos; }
  return out + js.slice(at);
}

function loadDeps(nodePaths) {
  const base = (nodePaths && nodePaths[0]) || path.join(process.cwd(), 'node_modules');
  const req = createRequire(path.join(base, '_'));
  return { esbuild: req('esbuild'), acorn: req('acorn') };
}

function walk(node, visit, parent = null, key = null) {
  if (!node || typeof node.type !== 'string') return;
  visit(node, parent, key);
  for (const k of Object.keys(node)) {
    if (k === 'type' || k === 'start' || k === 'end' || k === 'loc' || k === 'range') continue;
    const v = node[k];
    if (Array.isArray(v)) for (const c of v) walk(c, visit, node, k);
    else if (v && typeof v.type === 'string') walk(v, visit, node, k);
  }
}

/** 是否为"引用"位置的标识符（排除属性名、声明名、对象键等）。 */
function isReference(node, parent, key) {
  if (!parent) return true;
  if ((parent.type === 'MemberExpression') && key === 'property' && !parent.computed) return false;
  if ((parent.type === 'Property' || parent.type === 'MethodDefinition' || parent.type === 'PropertyDefinition') && key === 'key' && !parent.computed) return false;
  if ((parent.type === 'VariableDeclarator' && key === 'id')) return false;
  if ((parent.type === 'FunctionDeclaration' || parent.type === 'FunctionExpression' || parent.type === 'ArrowFunctionExpression') && (key === 'id' || key === 'params')) return false;
  if (parent.type === 'ImportSpecifier' || parent.type === 'ImportDefaultSpecifier' || parent.type === 'ImportNamespaceSpecifier' || parent.type === 'ExportSpecifier') return false;
  if (parent.type === 'LabeledStatement' || parent.type === 'BreakStatement' || parent.type === 'ContinueStatement') return false;
  return true;
}

const strOf = (n) => (n && n.type === 'Literal' && typeof n.value === 'string') ? n.value
  : (n && n.type === 'TemplateLiteral' && n.expressions.length === 0) ? n.quasis.map((q) => q.value.cooked).join('') : null;

/** 把纯字面量 AST 求值；Identifier 解析到顶层 const 声明（允许 defineSlots(...) 包裹）。失败返回 undefined。 */
function literalValue(node, scope, depth = 0) {
  if (!node || depth > 20) return undefined;
  switch (node.type) {
    case 'Literal': return node.value;
    case 'TemplateLiteral': return node.expressions.length === 0 ? node.quasis.map((q) => q.value.cooked).join('') : undefined;
    case 'UnaryExpression': { const v = literalValue(node.argument, scope, depth + 1); return node.operator === '-' && typeof v === 'number' ? -v : undefined; }
    case 'ArrayExpression': { const out = []; for (const e of node.elements) { const v = literalValue(e, scope, depth + 1); if (v === undefined) return undefined; out.push(v); } return out; }
    case 'ObjectExpression': {
      const out = {};
      for (const p of node.properties) {
        if (p.type !== 'Property' || p.computed || p.kind !== 'init') return undefined;
        const k = p.key.type === 'Identifier' ? p.key.name : p.key.value;
        const v = p.shorthand ? literalValue(p.value, scope, depth + 1) : literalValue(p.value, scope, depth + 1);
        if (v === undefined) return undefined;
        out[k] = v;
      }
      return out;
    }
    case 'Identifier': return scope.has(node.name) ? literalValue(scope.get(node.name), scope, depth + 1) : undefined;
    case 'CallExpression':
      if (node.callee.type === 'Identifier' && node.callee.name === 'defineSlots' && node.arguments.length === 1) return literalValue(node.arguments[0], scope, depth + 1);
      return undefined;
    default: return undefined;
  }
}

/**
 * 审查卡片源码。
 * @returns {{ok:true, js:string, manifest:object, warnings:string[]} | {ok:false, errors:string[]}}
 */
export async function gateSource(source, { nodePaths, requireRootClass = true } = {}) {
  const errors = [];
  if (typeof source !== 'string' || !source.trim()) return { ok: false, errors: ['源码为空'] };
  if (Buffer.byteLength(source, 'utf8') > MAX_SOURCE_BYTES) return { ok: false, errors: ['源码超过 64KB'] };
  const { esbuild, acorn } = loadDeps(nodePaths);
  let js;
  try {
    js = (await esbuild.transform(source, { loader: 'tsx', jsx: 'automatic', format: 'esm', target: 'es2022', logLevel: 'silent', tsconfigRaw: { compilerOptions: { verbatimModuleSyntax: true } } })).code;
  } catch (e) {
    return { ok: false, errors: ['编译失败：' + String((e.errors && e.errors[0] && e.errors[0].text) || e.message)] };
  }
  let ast;
  try { ast = acorn.parse(js, { ecmaVersion: 'latest', sourceType: 'module' }); } catch (e) { return { ok: false, errors: ['解析失败：' + e.message] }; }

  const scope = new Map();
  let hasDefault = false; let manifestNode = null; let rootClassSeen = false; const tckImports = new Set(); const jsxNames = new Set();
  for (const st of ast.body) {
    if (st.type === 'ImportDeclaration') {
      if (!ALLOWED_IMPORTS.includes(st.source.value)) errors.push('禁止的 import：' + st.source.value);
      if (st.source.value === '@tomorrow/tck') for (const s of st.specifiers) tckImports.add(s.local.name);
      if (st.source.value === 'react/jsx-runtime') for (const s of st.specifiers) jsxNames.add(s.local.name);
    }
    const decl = st.type === 'ExportNamedDeclaration' ? st.declaration : st;
    if (decl && decl.type === 'VariableDeclaration') for (const d of decl.declarations) if (d.id.type === 'Identifier' && d.init) scope.set(d.id.name, d.init);
    if (st.type === 'ExportDefaultDeclaration') hasDefault = true;
    if (st.type === 'ExportNamedDeclaration') for (const s of st.specifiers || []) if (s.exported.name === 'default') hasDefault = true;
    if (st.type === 'ExportAllDeclaration') errors.push('禁止 export *');
  }
  const mInit = scope.get('manifest');
  if (mInit && mInit.type === 'CallExpression' && mInit.callee.type === 'Identifier' && mInit.callee.name === 'defineManifest' && tckImports.has('defineManifest')) manifestNode = mInit.arguments[0];
  const exportsManifest = ast.body.some((st) => st.type === 'ExportNamedDeclaration' && ((st.declaration && st.declaration.declarations && st.declaration.declarations.some((d) => d.id.name === 'manifest')) || (st.specifiers || []).some((s) => s.exported.name === 'manifest')));
  if (!hasDefault) errors.push('缺少 export default 组件');
  if (!manifestNode || !exportsManifest) errors.push('缺少 export const manifest = defineManifest({...})');

  const computedKeys = [];
  walk(ast, (node, parent, key) => {
    if (node.type === 'ImportExpression') errors.push('禁止动态 import()');
    if (node.type === 'Identifier' && node.name.startsWith('__tck')) errors.push('禁止使用保留标识符：' + node.name);
    if (node.type === 'MemberExpression' && node.computed && node.property.type !== 'Literal') computedKeys.push([node.property.start, node.property.end]);
    if ((node.type === 'Property' || node.type === 'MethodDefinition' || node.type === 'PropertyDefinition') && node.computed && node.key.type !== 'Literal') computedKeys.push([node.key.start, node.key.end]);
    if (node.type === 'Property' && parent && parent.type === 'ObjectPattern') {
      const k = node.computed ? strOf(node.key) : (node.key.type === 'Identifier' ? node.key.name : node.key.value);
      if (k != null && FORBIDDEN_MEMBERS.has(String(k))) errors.push('禁止解构属性：' + k);
    }
    if ((node.type === 'MethodDefinition' || node.type === 'PropertyDefinition') && !node.computed && node.key && FORBIDDEN_MEMBERS.has(node.key.name ?? node.key.value) && node.kind !== 'constructor') errors.push('禁止成员名：' + (node.key.name ?? node.key.value));
    if (node.type === 'Identifier' && FORBIDDEN_GLOBALS.has(node.name) && isReference(node, parent, key) && !scope.has(node.name)) errors.push('禁止使用全局：' + node.name);
    if (node.type === 'MemberExpression') {
      const name = !node.computed && node.property.type === 'Identifier' ? node.property.name : strOf(node.property);
      if (name && FORBIDDEN_MEMBERS.has(name)) errors.push('禁止访问属性：' + name);
      if (name && HTML_SINKS.has(name)) errors.push('禁止访问属性：' + name);
      if (node.computed && (node.property.type === 'BinaryExpression' || (node.property.type === 'TemplateLiteral' && node.property.expressions.length))) errors.push('禁止拼接式计算属性访问');
    }
    const s = strOf(node);
    if (s !== null) {
      if (/^\s*(javascript:|vbscript:|data:text\/html)/i.test(s)) errors.push('禁止危险 URL 字符串');
      if (/(^|[^a-z])(constructor|__proto__)([^a-z]|$)/i.test(s)) errors.push('禁止敏感字符串：' + s.slice(0, 40));
      if (HTML_SINK_STR.test(s)) errors.push('禁止敏感字符串：' + s.slice(0, 40));
      if (s === ROOT_CLASS) rootClassSeen = true;
    }
    // 计算字面量键 {["dangerouslySetInnerHTML"]: …} / {[`__html`]: …}：与非计算键同样按禁表拒
    if (node.type === 'Property' && node.computed) {
      const k = strOf(node.key);
      if (k != null && (FORBIDDEN_PROPS.has(k) || HTML_SINKS.has(k) || FORBIDDEN_MEMBERS.has(k))) errors.push('禁止属性：' + k);
    }
    if (node.type === 'Property' && !node.computed) {
      const k = node.key.type === 'Identifier' ? node.key.name : node.key.value;
      // {__proto__: {...}} 字面量是"设原型"不是普通键：jsx('img', {__proto__: {src}}) 的继承属性会被 React 读到（S02）
      if (k === '__proto__') errors.push('禁止属性：__proto__');
      // 样式外发（S01）：字面量里写外链 url() / @import
      { const v = strOf(node.value); if (v !== null && /url\s*\(|@import|image-set/i.test(v) && unsafeCss(v)) errors.push('禁止外部资源：' + v.slice(0, 40)); }
      if (FORBIDDEN_PROPS.has(k) || HTML_SINKS.has(k)) errors.push('禁止属性：' + k);
      if (k === 'action' && parent && parent.type === 'ObjectExpression') {
        const v = strOf(node.value);
        // 字面量动作名必须在白名单；动态取值（如 slots 里的 a.action）由运行时 Action 白名单 + 宿主 A3 审批再拦
        if (v !== null && !ACTION_WHITELIST.includes(v)) errors.push('动作不在白名单：' + v);
        if (v === null && !['MemberExpression', 'Identifier'].includes(node.value.type)) errors.push('动作名只能是字面量或变量引用');
      }
    }
    if (node.type === 'CallExpression' && node.arguments.length) {
      const c = node.callee;
      const isJsx = c.type === 'Identifier' && jsxNames.has(c.name);
      const isCE = c.type === 'MemberExpression' && !c.computed && c.property.name === 'createElement';
      if (isJsx || isCE) { const tag = strOf(node.arguments[0]); if (tag && FORBIDDEN_TAGS.has(tag.toLowerCase())) errors.push('禁止标签：<' + tag + '>'); }
    }
  });

  let manifest;
  if (manifestNode) {
    manifest = literalValue(manifestNode, scope);
    if (manifest === undefined) errors.push('manifest 必须是纯字面量（slots 可用 defineSlots 字面量）');
    else {
      if (manifest.type !== 'feed') errors.push('manifest.type 必须为 feed');
      if (!manifest.name || typeof manifest.name !== 'string') errors.push('manifest.name 必填');
      if (manifest.summary != null && typeof manifest.summary !== 'string') errors.push('manifest.summary 必须是字符串');
    }
  }
  if (requireRootClass && !rootClassSeen) errors.push('根容器 className 必须逐字为：' + ROOT_CLASS);
  const uniq = [...new Set(errors)];
  if (uniq.length) return { ok: false, errors: uniq };
  // 产出加了运行时键闸的 JS（打包器只打这份，不再从原始 TSX 重新编译——审查对象与产物是同一份代码）
  return { ok: true, js: keyGuardPrelude() + guardComputedKeys(js, computedKeys), manifest, warnings: [] };
}
