// server/tck/today-tck.test.mjs —— 任务卡⑪⑫：今天页 TCK 接入（行数门 + today-tck.js 静态/行为测试）。
// 行为测试口径按任务卡第八节第 10 条：纯逻辑（routeAction / 降级判断）注入假 env
// （dispatchEvent / toast / tmCardAction 桩），不依赖浏览器。
// 行数门：基线 13422（master f4052eb）+ 本轮 15 行豁免 = 13437，只许减不许增。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { parse } from 'acorn';

const htmlPath = new URL('../../public/tomorrow.html', import.meta.url);
const jsPath = new URL('../../public/tck/today-tck.js', import.meta.url);
const html = fs.readFileSync(htmlPath, 'utf8');
const source = fs.readFileSync(jsPath, 'utf8');

const IMPORTMAP = '<script type="importmap">{"imports":{"react":"/tck/shim/react.mjs","react/jsx-runtime":"/tck/shim/react-jsx-runtime.mjs","@tomorrow/tck":"/tck/shim/tck.mjs"}}</script>';

function countOccurrences(haystack, needle) {
  return haystack.split(needle).length - 1;
}

/* 去掉唯一宿主 import 行，其余是可在 vm 中独立执行的顶层纯函数（node 无法直接 import 浏览器模块）。 */
function moduleBody() {
  const cut = source.indexOf("import { mountTck");
  const nl = source.indexOf('\n', cut);
  return source.slice(nl + 1);
}

function loadModule(extraGlobals = {}) {
  const ctx = vm.createContext(extraGlobals);
  vm.runInContext(moduleBody(), ctx);
  return ctx;
}

class FakeCustomEvent {
  constructor(type, opts) {
    this.type = type;
    this.detail = (opts && opts.detail) || {};
    this.cancelable = !!(opts && opts.cancelable);
    this.defaultPrevented = false;
  }
  preventDefault() { this.defaultPrevented = true; }
}

function routeEnv({ tmCardAction } = {}) {
  const dispatched = [];
  const toasts = [];
  return {
    dispatched,
    toasts,
    env: {
      dispatchEvent: (ev) => dispatched.push(ev),
      CustomEvent: FakeCustomEvent,
      toast: (t) => toasts.push(String(t)),
      tmCardAction: tmCardAction || null,
    },
  };
}

function renderEnv({ supported, fetchTodayCards, mountTck, warn } = {}) {
  const slots = [];
  return {
    slots,
    container: { hidden: true, children: [], appendChild(s) { this.children.push(s); } },
    env: {
      supported: supported || (() => true),
      fetchTodayCards: fetchTodayCards || (async () => null),
      mountTck: mountTck || (async () => ({ setTheme() {} })),
      createElement: () => {
        const slot = {
          className: '', dataset: {}, children: [], removed: false,
          appendChild(c) { this.children.push(c); return c; },
          remove() { this.removed = true; },
        };
        slots.push(slot);
        return slot;
      },
      warn: warn || (() => {}),
    },
  };
}

test('行数门：tomorrow.html 只许减不许增（基线 13422 + 本轮 15 行豁免 = 13437）', () => {
  const lines = html.replace(/\r\n/g, '\n').split('\n');
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  assert.ok(lines.length <= 13437, 'tomorrow.html 行数 ' + lines.length + ' 超过门限 13437，不允许再往大文件堆代码');
});

test('钩子：import map 3 映射（第八节第 1 条）/ tckToday 容器在 #todayBatches 之前 / 模块脚本 / __tmCardAction 桥', () => {
  assert.equal(countOccurrences(html, IMPORTMAP), 1, 'import map 必须且只能有一处，内容与第八节第 1 条一致（3 映射）');
  assert.ok(!html.includes('@todayai-labs/tck'), '生产页面 importmap 不得带 @todayai-labs/tck（第八节第 1 条）');
  assert.equal(countOccurrences(html, '<div id="tckToday" hidden></div>'), 1);
  assert.equal(countOccurrences(html, '<script type="module" src="/tck/today-tck.js"></script>'), 1);
  assert.equal(countOccurrences(html, 'window.__tmCardAction = performCardAction;'), 1, 'A3 动作桥必须且只能有一行（第八节第 3 条）');
  assert.ok(html.indexOf(IMPORTMAP) < html.indexOf('<script type="module"'), 'import map 必须早于任何 module 脚本');
  assert.ok(html.indexOf('<div id="tckToday" hidden></div>') < html.indexOf('id="todayBatches"'), 'tckToday 容器必须在 #todayBatches 之前（第八节第 7 条）');
  assert.ok(html.indexOf('<div id="tckToday" hidden></div>') > html.indexOf('id="page-today"'), 'tckToday 容器必须在今天页内');
});

test('today-tck.js：ESM 语法合法，入口只依赖 /tck/host.mjs，无直接执行路径', () => {
  parse(source, { ecmaVersion: 'latest', sourceType: 'module' });
  assert.match(source, /^import\s*\{\s*mountTck\s*,\s*supported\s*\}\s*from\s*'\/tck\/host\.mjs';/m);
  assert.ok(!source.includes('window.open'), 'today-tck.js 不得直接开窗（fail-closed，第八节第 3 条）');
  assert.ok(!source.includes('location.href'), 'today-tck.js 不得直接跳转');
  assert.ok(!source.includes('performCardAction'), 'today-tck.js 不得调用页面内部函数（走 __tmCardAction 桥）');
});

test('按钮转发：chat.composer.fill → card-v2:composer-fill 全局事件，payload 原样透传', () => {
  const m = loadModule();
  const { env, dispatched, toasts } = routeEnv();
  m.routeAction({ id: 'a1', action: 'chat.composer.fill', payload: { text: '问问报销抬头' } }, env);
  assert.equal(dispatched.length, 1);
  assert.equal(dispatched[0].type, 'card-v2:composer-fill');
  assert.deepEqual(dispatched[0].detail.payload, { text: '问问报销抬头' });
  assert.equal(toasts.length, 0);
});

test('按钮转发：web.open 带 taskId → 走 A3 动作桥（{taskId,id} + open + deferPopup），不 toast', () => {
  const m = loadModule();
  const calls = [];
  const { env, toasts } = routeEnv({
    tmCardAction: (c, action, onPending, opts) => calls.push({ c, action, onPending, opts }),
  });
  m.routeAction({ id: 'w1', action: 'web.open', payload: { url: 'https://example.com/doc', taskId: 42 } }, env);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].c.taskId, '42');
  assert.equal(calls[0].c.id, '42');
  assert.equal(Object.keys(calls[0].c).length, 2);
  assert.equal(calls[0].action, 'open');
  assert.equal(calls[0].opts.deferPopup, true);
  assert.equal(typeof calls[0].onPending, 'function');
  assert.equal(toasts.length, 0);
});

test('降级分支：web.open 无 taskId → toast 拒绝，动作桥不被调用', () => {
  const m = loadModule();
  let called = 0;
  const { env, toasts } = routeEnv({ tmCardAction: () => { called++; } });
  m.routeAction({ id: 'w2', action: 'web.open', payload: { url: 'https://example.com/x' } }, env);
  assert.equal(called, 0);
  assert.equal(toasts.length, 1);
  assert.match(toasts[0], /缺少任务编号/);
});

test('降级分支：web.open 有 taskId 但动作桥不存在 → toast 拒绝，不派发事件', () => {
  const m = loadModule();
  const { env, toasts, dispatched } = routeEnv({ tmCardAction: null });
  m.routeAction({ id: 'w3', action: 'web.open', payload: { url: 'https://example.com/x', taskId: 't' } }, env);
  assert.equal(toasts.length, 1);
  assert.match(toasts[0], /缺少任务编号/);
  assert.equal(dispatched.length, 0);
});

test('未知动作：拒绝并提示，不派发任何事件', () => {
  const m = loadModule();
  let called = 0;
  const { env, toasts, dispatched } = routeEnv({ tmCardAction: () => { called++; } });
  m.routeAction({ id: 'x1', action: 'connector.navigate', payload: {} }, env);
  assert.equal(called, 0);
  assert.equal(dispatched.length, 0);
  assert.equal(toasts.length, 1);
  assert.match(toasts[0], /暂不支持/);
});

test('降级判断：supported() 为假 → 不请求接口，tckToday 保持隐藏（第八节第 10 条）', async () => {
  const m = loadModule();
  let fetched = 0;
  const { container, env } = renderEnv({
    supported: () => false,
    fetchTodayCards: async () => { fetched++; return { object: 'tckCards', items: [{ hash: 'h' }] }; },
    mountTck: async () => { throw new Error('不应调用 mountTck'); },
  });
  await m.renderTckArea(container, env);
  assert.equal(fetched, 0, 'supported 为假不得请求接口');
  assert.equal(container.hidden, true);
});

test('降级分支：接口 404 / 非 tckCards / 空清单 → tckToday 保持隐藏，原有流程不受影响', async () => {
  const m = loadModule();
  for (const data of [null, { object: 'error', code: 'tck.disabled' }, { object: 'tckCards', items: [] }]) {
    const { container, env } = renderEnv({ fetchTodayCards: async () => data });
    await m.renderTckArea(container, env);
    assert.equal(container.hidden, true);
    assert.equal(container.children.length, 0);
  }
});

test('降级分支：mountTck 抛错 → 记录错误并移除该卡位（不渲染，第八节第 6 条）', async () => {
  const m = loadModule();
  const warnings = [];
  const items = [{ hash: 'h2', cardId: 'c2', title: null, createdAt: null }];
  const { container, slots, env } = renderEnv({
    fetchTodayCards: async () => ({ object: 'tckCards', dayKey: 'd', items }),
    mountTck: async () => { throw Object.assign(new Error('取包失败 404'), { code: 'tck.fetch' }); },
    warn: (tag, msg) => warnings.push(String(msg)),
  });
  await m.renderTckArea(container, env);
  assert.equal(container.hidden, false);
  assert.equal(slots.length, 1);
  assert.equal(slots[0].removed, true, '抛错的卡位必须移除');
  assert.match(String(slots[0].dataset.tckError), /取包失败/);
  assert.ok(warnings.some((w) => w.includes('取包失败')), '错误必须记录');
});

test('主题：初值从 documentElement.dataset.effective 读，applyTheme 调所有卡 setTheme（第八节第 5 条）', async () => {
  const m = loadModule({ document: { documentElement: { dataset: { effective: 'dark' } } } });
  assert.equal(m.currentTheme(), 'dark');
  const themeCalls = [];
  let capturedOpts = null;
  const items = [{ hash: 'h3', cardId: 'c3', title: 't', createdAt: null }];
  const { container, env } = renderEnv({
    fetchTodayCards: async () => ({ object: 'tckCards', dayKey: 'd', items }),
    mountTck: async (slot, opts) => { capturedOpts = opts; return { setTheme: (t) => themeCalls.push(t) }; },
  });
  await m.renderTckArea(container, env);
  assert.equal(capturedOpts.theme, 'dark', '初始主题从 data-effective 读取');
  assert.equal(capturedOpts.url, '/api/tomorrow/tck/bundle/h3');
  assert.equal(capturedOpts.expectHash, 'h3');
  m.applyTheme('light');
  assert.deepEqual(themeCalls, ['light']);
});
