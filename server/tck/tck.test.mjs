// TCK 合同测试：安全闸门 / 打包器 / ZIP / manifest 规范化。需要依赖 esbuild、acorn、tailwindcss、@tailwindcss/node、lucide-react
// （package.json dependencies；也可用 TCK_NODE_PATH 指向依赖目录）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { gateSource, ROOT_CLASS } from './gate.mjs';
import { buildTckb, defaultNodePaths } from './bundler.mjs';
import { readZip, writeZip } from './zip.mjs';
import { normalizeManifest } from './runtime/manifest.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SAMPLE = fs.readFileSync(path.join(HERE, 'samples/followup.tck.tsx'), 'utf8');
const nodePaths = defaultNodePaths();
const wrap = (body, extraImports = '') => `import { Action, defineManifest } from '@tomorrow/tck';${extraImports}
export const manifest = defineManifest({ type: 'feed', layout: 'auto-height', id: 't.x', name: 'n', summary: 's' });
export default function C() { ${body} return <div className="${ROOT_CLASS}">x</div>; }`;

test('闸门：合规样例通过，并静态抽取 manifest（含 defineSlots 引用）', async () => {
  const r = await gateSource(SAMPLE, { nodePaths });
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.equal(r.manifest.id, 'sample.followup');
  assert.equal(r.manifest.slots.actions.defaultValue[0].action, 'chat.composer.fill');
});

test('闸门：越权代码逐类拒绝', async () => {
  const bad = {
    import: wrap('', "\nimport x from 'node:fs';"),
    dynImport: wrap("import('/x.js');"),
    window: wrap('window.alert(1);'),
    fetch: wrap("fetch('/api/x');"),
    eval: wrap("eval('1');"),
    ctor: wrap('const f = [].map.constructor;'),
    concat: wrap("const o = {}; const f = o['con' + 'structor'];"),
    html: `import { defineManifest } from '@tomorrow/tck';
export const manifest = defineManifest({ type: 'feed', id: 'a', name: 'n' });
export default function C() { return <div className="${ROOT_CLASS}" dangerouslySetInnerHTML={{ __html: '<b>x</b>' }} />; }`,
    iframe: `import { defineManifest } from '@tomorrow/tck';
export const manifest = defineManifest({ type: 'feed', id: 'a', name: 'n' });
export default function C() { return <div className="${ROOT_CLASS}"><iframe src="https://x" /></div>; }`,
    jsUrl: wrap("const u = 'javascript:alert(1)';"),
    eventView: wrap('const h = (e) => e.view.fetch("/x");'),
    hostWalk: wrap('const h = (e) => e.target.parentNode;'),
    badAction: `import { Action, defineManifest } from '@tomorrow/tck';
export const manifest = defineManifest({ type: 'feed', id: 'a', name: 'n' });
export default function C() { return <div className="${ROOT_CLASS}"><Action action="order.pay" payload={{}}>付</Action></div>; }`,
    noManifest: `export default function C() { return <div className="${ROOT_CLASS}" />; }`,
    noRoot: `import { defineManifest } from '@tomorrow/tck';
export const manifest = defineManifest({ type: 'feed', id: 'a', name: 'n' });
export default function C() { return <div className="flex p-4" />; }`,
  };
  for (const [k, src] of Object.entries(bad)) {
    const r = await gateSource(src, { nodePaths });
    assert.equal(r.ok, false, k + ' 应被拒绝');
  }
});

test('打包：产出 6 文件 .tckb，寻址哈希=SHA-384(widget.mjs)，integrity 全对，同源码同哈希', async () => {
  const r = await buildTckb(SAMPLE, { nodePaths });
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  const files = readZip(r.zip);
  assert.deepEqual([...files.keys()], ['format.json', 'manifest.json', 'widget.mjs', 'widget.css', 'widget.properties.css', 'integrity.json']);
  assert.deepEqual(JSON.parse(files.get('format.json')), { tckbFormat: 2 });
  const integrity = JSON.parse(files.get('integrity.json'));
  for (const [n, v] of Object.entries(integrity)) assert.equal(crypto.createHash('sha384').update(files.get(n)).digest('base64url'), v.sha384, n);
  assert.equal(r.hash, integrity['widget.mjs'].sha384);
  assert.equal(r.hash.length, 64);
  const m = JSON.parse(files.get('manifest.json'));
  assert.equal(m.manifestVersion, 3); assert.equal(m.engines.abi, 'v1'); assert.deepEqual(m.sizes, ['fill-auto']);
  const mjs = files.get('widget.mjs').toString();
  assert.match(mjs, /from "@tomorrow\/tck"/); assert.doesNotMatch(mjs, /from "lucide-react"/, 'lucide 必须打进包内');
  const css = files.get('widget.css').toString();
  assert.match(css, /:host\(\[data-tck-pointer='coarse'\]\)/, 'tck-coarse 变体按真包写法');
  assert.match(css, /:host\(\[data-theme='dark'\]\)/, 'dark 变体按真包写法');
  assert.doesNotMatch(css, /@property/, '@property 拆到 properties.css');
  assert.match(files.get('widget.properties.css').toString(), /@property --tw-/);
  const again = await buildTckb(SAMPLE, { nodePaths });
  assert.equal(again.hash, r.hash);
});

test('打包：闸门不过不出包；系统注入 id 覆盖', async () => {
  const bad = await buildTckb(wrap('window.x = 1;'), { nodePaths });
  assert.equal(bad.ok, false); assert.equal(bad.stage, 'gate');
  const ok = await buildTckb(SAMPLE, { nodePaths, id: 'card.abc' });
  assert.equal(ok.manifest.id, 'card.abc');
});

test('ZIP 与 manifest 规范化：往返一致；feed 非 auto-height 拒绝；无 slots 为 v2', () => {
  const z = writeZip([['a.txt', 'hi'], ['b.bin', Buffer.from([0, 1, 2])]]);
  const m = readZip(z); assert.equal(m.get('a.txt').toString(), 'hi'); assert.deepEqual([...m.get('b.bin')], [0, 1, 2]);
  assert.throws(() => normalizeManifest({ type: 'feed', layout: 'fixed', id: 'x', name: 'n' }));
  assert.equal(normalizeManifest({ type: 'feed', id: 'x', name: 'n' }).manifestVersion, 2);
});
