// TCK 元素闸（运行时，浏览器宿主 + 服务端闸门共用一份禁表；纯函数、无依赖）。
// 背景（DSH 审计 🔴，cc 2026-12-06）：静态闸门只认非计算的字面量属性名，`{["dangerouslySetInnerHTML"]: …}`、
// `{...obj}`（obj 由 JSON.parse / Object.fromEntries 运行时拼出）都能把 HTML 塞进 React；页面 CSP 又必须带
// 'unsafe-inline'（页面自身内联脚本），<img onerror> 照样执行——"闸门两头落空"。
// 三道闸（任一道单独都不够，叠起来才闭合）：
//   ① 静态：计算字面量键、成员名、敏感字符串一并按禁表拒（gate.mjs）；
//   ② 元素工厂：卡片拿到的 react / react/jsx-runtime 是包过的——jsx/jsxs/createElement/cloneElement 收到禁用属性
//      或禁用标签直接抛错（渲染失败 = fail-closed，宿主走旧卡兜底），不管 props 是字面量、展开还是运行时拼的；
//   ③ DOM 兜底：卡片 Shadow 根挂 MutationObserver，凡出现 on* 事件属性 / javascript: 链接 / 禁用标签立即清掉
//      ——防伪造 React 元素对象（绕开工厂）这条最后的路；React 自己从不写 on* 属性（事件走委托），正常卡零影响。
export const FORBIDDEN_TAGS = Object.freeze(['script', 'iframe', 'object', 'embed', 'form', 'a', 'link', 'meta', 'base', 'style',
  'frame', 'frameset', 'portal']);
// ref 只在静态层禁（卡片源码不许写）：lucide 图标内部经 forwardRef 合法地传 ref，运行时不拦。
export const FORBIDDEN_PROPS = Object.freeze(['dangerouslySetInnerHTML', 'ref', 'srcDoc', 'formAction']);
export const RUNTIME_FORBIDDEN_PROPS = Object.freeze(['dangerouslySetInnerHTML', 'srcDoc', 'srcdoc', 'formAction']);
// HTML 注入载荷键与 React 元素标记：卡片不需要，出现即拒（静态 + 运行时键闸）
export const FORBIDDEN_PAYLOAD_KEYS = Object.freeze(['__html', '$$typeof']);

const TAGS = new Set(FORBIDDEN_TAGS);
const PROPS = new Set(RUNTIME_FORBIDDEN_PROPS);

function blocked(what) {
  return Object.assign(new TypeError('tck: blocked ' + what), { code: 'tck.element' });
}

export function checkElement(type, props) {
  if (typeof type === 'string' && TAGS.has(type.toLowerCase())) throw blocked('tag <' + type + '>');
  if (props && typeof props === 'object') {
    for (const k of Reflect.ownKeys(props)) {
      if (typeof k !== 'string') continue;
      if (PROPS.has(k) || FORBIDDEN_PAYLOAD_KEYS.includes(k)) throw blocked('prop ' + k);
      // 字符串型事件属性（onerror="…"）：React 本身会忽略，这里再拦一次，宁严勿漏
      if (typeof type === 'string' && /^on/i.test(k) && typeof props[k] === 'string') throw blocked('prop ' + k);
    }
  }
}

const wrap = (fn, typeAt, propsAt) => (typeof fn !== 'function' ? fn : function guarded(...args) {
  const type = typeAt === 'element' ? (args[0] && args[0].type) : args[typeAt];
  checkElement(type, args[propsAt]);
  return fn.apply(this, args);
});

/** 卡片看到的 react：createElement / cloneElement 过闸，其余原样。 */
export function guardReact(React) {
  const out = { ...React };
  out.createElement = wrap(React.createElement, 0, 1);
  out.cloneElement = wrap(React.cloneElement, 'element', 1);
  out.default = out;
  return Object.freeze(out);
}

/** 卡片看到的 react/jsx-runtime：jsx / jsxs / jsxDEV 过闸。 */
export function guardJsxRuntime(rt) {
  const out = { ...rt };
  for (const k of ['jsx', 'jsxs', 'jsxDEV']) if (typeof rt[k] === 'function') out[k] = wrap(rt[k], 0, 1);
  out.default = out;
  return Object.freeze(out);
}

const BAD_URL = /^\s*(?:javascript|vbscript|data\s*:\s*text\/html)/i;
const URL_ATTRS = ['href', 'src', 'xlink:href', 'action', 'formaction', 'srcdoc', 'data'];

/** 清理一个节点子树：去 on* 属性 / 危险 URL / 禁用标签。返回清掉的条数（测试与上报用）。 */
export function scrubNode(node) {
  let n = 0;
  const visit = (el) => {
    if (!el || el.nodeType !== 1) return;
    const tag = String(el.localName || el.tagName || '').toLowerCase();
    if (TAGS.has(tag)) { el.remove(); n++; return; }
    for (const a of Array.from(el.attributes || [])) {
      const name = a.name.toLowerCase();
      if (name.startsWith('on') || (URL_ATTRS.includes(name) && BAD_URL.test(a.value))) { el.removeAttribute(a.name); n++; }
    }
    for (const c of Array.from(el.children || [])) visit(c);
  };
  visit(node);
  return n;
}

/** 在卡片 Shadow 根上挂 DOM 兜底；onHit(count) 用于上报。返回 disconnect。 */
export function watchShadow(root, onHit) {
  if (typeof MutationObserver !== 'function') return () => {};
  const mo = new MutationObserver((records) => {
    let n = 0;
    for (const r of records) {
      if (r.type === 'attributes') n += scrubNode(r.target);
      else for (const node of r.addedNodes) n += scrubNode(node);
    }
    if (n && onHit) { try { onHit(n); } catch {} }
  });
  mo.observe(root, { subtree: true, childList: true, attributes: true });
  return () => mo.disconnect();
}
