// gate-bypass.test.mjs —— TCK 闸门绕过回归（DSH 2026-12-06 代码审计 ①，cc 修）。
// 原漏洞：闸门只禁"成员访问 .constructor"，解构别名 const {constructor:c}=(()=>{}) 实测通过 → Function 构造器
// → 页面 origin 任意 JS。同类路径一并封：运行时拼出的计算键、反射拿原型链、保留标识符遮蔽。
// 验证分两层：① 静态拒绝；② 静态放过的（运行时才知道键）在真实执行时被键闸拦下，且正常卡片照常渲染。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gateSource, ROOT_CLASS } from './gate.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const nodePaths = [path.join(ROOT, 'node_modules')];

const card = (body, top = '') => `import { defineManifest } from '@tomorrow/tck';
${top}
export const manifest = defineManifest({ type: 'feed', name: 't', version: '0.1.0' });
export default function Card(props) {
  ${body}
  return <div className="${ROOT_CLASS}">ok</div>;
}`;

// 把闸门产物跑起来：外部依赖换成最小桩（data: URL 模块），调用默认导出组件
async function run(js, props = {}) {
  const stub = (code) => JSON.stringify('data:text/javascript,' + encodeURIComponent(code));
  const src = js
    .replace(/from\s+["']react\/jsx-runtime["']/g, 'from ' + stub('export const jsx=(t,p)=>({t,p});export const jsxs=jsx;export const Fragment="f";'))
    .replace(/from\s+["']@tomorrow\/tck["']/g, 'from ' + stub('export const defineManifest=x=>x;export const defineSlots=x=>x;'));
  const mod = await import('data:text/javascript,' + encodeURIComponent(src));
  return mod.default(props);
}

test('① 静态拒绝：解构别名 / 计算字面量解构 / 反射 API / 保留标识符', async () => {
  const cases = {
    '解构别名（DSH 实测 PoC）': card('const {constructor: c} = (() => {}); c("return 1")();'),
    '解构 __proto__': card('const {__proto__: p} = {};'),
    '计算字面量解构': card('const {["constructor"]: c} = (() => {});'),
    'getPrototypeOf': card('const p = Object.getPrototypeOf(() => {});'),
    'getOwnPropertyDescriptors': card('const d = Object.values(Object.getOwnPropertyDescriptors(props));'),
    '保留标识符遮蔽键闸': card('const __tckKey = (k) => k;'),
    '参数名遮蔽键闸': card('const f = (__tckKey) => __tckKey;'),
  };
  for (const [name, src] of Object.entries(cases)) {
    const r = await gateSource(src, { nodePaths });
    assert.equal(r.ok, false, name + ' 应被静态拒绝');
  }
});

test('② 运行时键闸：拼出来的键（静态看不出）执行时抛错，拿不到 Function', async () => {
  const cases = {
    '字符串拼接变量': 'const a = "constr"; const k = a + props.tail; const F = (() => {})[k];',
    'join 拼接': 'const k = ["con", "structor"].join(""); const F = (() => {})[k];',
    'fromCharCode': 'const k = String.fromCharCode(95,95,112,114,111,116,111,95,95); const p = ({})[k];',
    'toString 对象键': 'const k = { toString: () => "constr" + props.tail }; const F = (() => {})[k];',
    '计算解构': 'const k = "constr" + props.tail; const { [k]: F } = (() => {});',
    '计算键赋值': 'const k = "__pro" + props.to; const o = {}; o[k] = null;',
  };
  for (const [name, body] of Object.entries(cases)) {
    const r = await gateSource(card(body), { nodePaths });
    assert.equal(r.ok, true, name + '：静态层看不出（键来自运行时数据），交给运行时键闸 ' + JSON.stringify(r.errors));
    await assert.rejects(async () => run(r.js, { tail: 'uctor', to: 'to__' }), /tck: blocked key/, name + ' 必须在运行时被拦');
  }
});

test('③ 不误伤：正常的计算访问（数组下标、按字段取值、计算对象键、方法调用 this）照常工作', async () => {
  const body = `const arr = ['a', 'b', 'c']; const i = 1; const k = 'name'; const row = { name: '小林' };
  const obj = { [k + 'X']: 1 }; const m = 'toUpperCase';
  if (arr[i] !== 'b' || row[k] !== '小林' || obj.nameX !== 1 || 'x'[m]() !== 'X') throw new Error('semantics');
  arr[i] = 'B'; if (arr[1] !== 'B') throw new Error('write');`;
  const r = await gateSource(card(body), { nodePaths });
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  const out = await run(r.js);
  assert.equal(out.t, 'div');
});
