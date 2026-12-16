// server/tck/today-tck.test.mjs —— 任务卡⑪⑫：今天页 TCK 接入（行数门 + today-tck.js 静态/行为测试）。
// 行为测试口径按任务卡第八节第 10 条：纯逻辑（routeAction / 降级判断）注入假 env
// （dispatchEvent / toast / tmCardAction 桩），不依赖浏览器。
// 行数门：基线 13422（master f4052eb）+ 本轮 15 行豁免 = 13437，只许减不许增。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { parse } from 'acorn';
import { tomorrowPageSource, tomorrowHtmlSource } from '../../scripts/lib/page-source.mjs';

const jsPath = new URL('../../public/tck/today-tck.js', import.meta.url);
const html = tomorrowPageSource();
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

test('行数门：tomorrow.html ≤ 11200（E1 瘦身后新门限：4 个独立脚本块 + 主样式表搬出，13633 → 11149；只许减不许增）', () => {
  const lines = tomorrowHtmlSource().replace(/\r\n/g, '\n').split('\n');
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  assert.ok(lines.length <= 11200, 'tomorrow.html 行数 ' + lines.length + ' 超过门限 11200，不允许再往大文件堆代码');
});

test('⑫ task.completed：对话流收到事件（后端盖戳 {taskId,name,via}）→ refreshMain(["page-tasks","page-today"])（静态）', () => {
  const idx = html.indexOf('ev === "task.completed"');
  assert.ok(idx >= 0, 'tomorrow.html 对话流必须有 task.completed 分支');
  const seg = html.slice(idx, idx + 300);
  assert.match(seg, /refreshMain\(\["page-tasks","page-today"\]\)/, '分支内必须刷新任务页 + 今天页');
});

test('钩子：import map 3 映射（第八节第 1 条）/ tckToday 容器在 #todayBatches 之前 / TCK 按需懒加载 / __tmCardAction 桥', () => {
  assert.equal(countOccurrences(html, IMPORTMAP), 1, 'import map 必须且只能有一处，内容与第八节第 1 条一致（3 映射）');
  assert.ok(!html.includes('@todayai-labs/tck'), '生产页面 importmap 不得带 @todayai-labs/tck（第八节第 1 条）');
  assert.equal(countOccurrences(html, '<div id="tckToday" hidden></div>'), 1);
  assert.equal(countOccurrences(html, '<script type="module" src="/tck/today-tck.js"></script>'), 0, 'TCK 改为进入 Today 时由 tm-core 懒加载');
  const entry = fs.readFileSync(new URL('../../frontend/classic/src/entry.js', import.meta.url), 'utf8');
  assert.match(entry, /window\.__tmLoadTck = loadTck;/, 'tm-core 必须暴露 TCK 懒加载入口');
  assert.match(entry, /s\.src = '\/tck\/today-tck\.js';/, 'tm-core 懒加载路径必须是 /tck/today-tck.js');
  const core = fs.readFileSync(new URL('../../public/js/tomorrow-core.js', import.meta.url), 'utf8');
  assert.match(core, /window\.__tmLoadTck\(\)/, 'goTab(today) 时必须触发 TCK 懒加载');
  assert.equal(countOccurrences(html, 'window.__tmCardAction = performCardAction;'), 1, 'A3 动作桥必须且只能有一行（第八节第 3 条）');
  assert.equal(html.indexOf('<script type="module"'), -1, '首屏不再保留静态 module 脚本');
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

/* ==================== 十三节（对照 Today 补齐，cc 后端已上线） ==================== */

/* 行为测试口径同第八节第 10 条：注入假 env。比 renderEnv 多反馈/生成/刷新/曝光桩。
   env.fetchTaskPhases（⑩「还要吗」卡文案判断）注入假实现即可：null = 读不到 phase，回退原文案。 */
function renderEnv2({ supported, fetchTodayCards, mountTck, requestGenerate, manualGenerate, postFeedback, refreshTck, toast, observeSeen, warn, fetchTaskPhases } = {}) {
  const slots = [];
  const container = {
    hidden: true, children: [], appendChild(s) { this.children.push(s); },
    replaceChildren() { this.children = []; },
  };
  const env = {
    supported: supported || (() => true),
    fetchTodayCards: fetchTodayCards || (async () => null),
    fetchTaskPhases: fetchTaskPhases || null,
    mountTck: mountTck || (async () => ({ setTheme() {} })),
    requestGenerate: requestGenerate || null,
    manualGenerate: manualGenerate || null,
    postFeedback: postFeedback || null,
    refreshTck: refreshTck || null,
    toast: toast || null,
    observeSeen: observeSeen || null,
    createElement: () => {
      const el = {
        className: '', dataset: {}, children: [], removed: false, hidden: false,
        textContent: '', onclick: null,
        appendChild(c) { this.children.push(c); return c; },
        remove() { this.removed = true; },
      };
      slots.push(el);
      return el;
    },
    warn: warn || (() => {}),
  };
  return { container, slots, env };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 15));

test('十三节第 2 条：composer.fill 派发前异步发 opened 反馈（失败静默、不阻塞填框）；无 hash 不发', async () => {
  const m = loadModule();
  const feedback = [];
  const { env, dispatched, toasts } = routeEnv();
  env.requestFeedback = (hash, action) => { feedback.push({ hash, action }); return Promise.resolve({ status: 200, data: {} }); };
  m.routeAction({ action: 'chat.composer.fill', payload: { text: '追问' } }, env, { hash: 'h-opened' });
  assert.equal(dispatched.length, 1, '填框立即派发（不等待反馈返回）');
  await tick();
  assert.deepEqual(feedback, [{ hash: 'h-opened', action: 'opened' }], 'opened 隐式正反馈');
  assert.equal(toasts.length, 0);
  // 失败静默：feedback 拒绝不抛、不阻塞填框
  const r2 = routeEnv();
  const env2 = r2.env;
  env2.requestFeedback = () => Promise.reject(new Error('offline'));
  m.routeAction({ action: 'chat.composer.fill', payload: {} }, env2, { hash: 'h-x' });
  assert.equal(r2.dispatched.length, 1, '反馈失败仍照常填框');
  await tick();
  // 无 ctx.hash（老调用口径）→ 不发 feedback
  const none = [];
  const env3 = routeEnv().env;
  env3.requestFeedback = (hash, action) => { none.push(action); return Promise.resolve({ status: 200 }); };
  m.routeAction({ action: 'chat.composer.fill', payload: {} }, env3);
  await tick();
  assert.deepEqual(none, [], '无 hash 不发 opened');
});

test('十三节第 1 条：卡下反馈按钮四枚；不想看/已处理 → feedback → 成功后重拉清单', async () => {
  const m = loadModule();
  const posts = [];
  let refreshed = 0;
  const fetchSeq = [
    { object: 'tckCards', dayKey: 'd', slot: 'morning', currentSlot: 'morning', items: [{ hash: 'h11' }] },
    { object: 'tckCards', dayKey: 'd', slot: 'morning', currentSlot: 'morning', items: [] },
  ];
  const { container, env } = renderEnv2({
    fetchTodayCards: async () => fetchSeq.shift(),
    postFeedback: (body) => { posts.push(body); return Promise.resolve({ status: 200, data: { object: 'tckFeedback' } }); },
    manualGenerate: async () => ({ status: 0, data: null }),
  });
  env.refreshTck = () => { refreshed++; return m.refreshTck(container, env); };
  await m.renderTckArea(container, env);
  const wrap = container.children.find((c) => c.className === 'tck-card');
  const footer = wrap && wrap.children.find((c) => c.className === 'tck-card-actions');
  assert.ok(footer, '卡下有反馈按钮行');
  assert.deepEqual(footer.children.map((b) => b.textContent), ['不想看', '已处理', '有用', '每天给我看这个']);
  footer.children[0].onclick(); // 不想看
  await tick();
  assert.deepEqual(JSON.parse(JSON.stringify(posts[0])), { hash: 'h11', action: 'dismiss' }, 'dismiss 反馈体');
  assert.equal(refreshed, 1, '成功后重拉清单（卡位移除 + 计入已隐藏）');
  footer.children[1].onclick(); // 已处理
  await tick();
  assert.deepEqual(JSON.parse(JSON.stringify(posts[1])), { hash: 'h11', action: 'done' });
});

/* ==================== ⑩ 「还要吗」卡按钮文案（cc 文档 #10，只改文案不改动作） ==================== */

test('⑩ 「还要吗」卡：meta.factIds 里任务 phase=confirm → 不想看/已处理 文案换成 不要了/办了，动作仍是 dismiss/done', async () => {
  const m = loadModule();
  const posts = [];
  const fetchSeq = [
    { object: 'tckCards', dayKey: 'd', slot: 'morning', currentSlot: 'morning', items: [{ hash: 'h21', meta: { factIds: ['task:t1', 'conv:c1'] } }] },
    { object: 'tckCards', dayKey: 'd', slot: 'morning', currentSlot: 'morning', items: [] },
  ];
  const { container, env } = renderEnv2({
    fetchTodayCards: async () => fetchSeq.shift(),
    fetchTaskPhases: async () => ({ 'task:t1': 'confirm', 'task:t2': 'overdue' }),
    postFeedback: (body) => { posts.push(body); return Promise.resolve({ status: 200, data: { object: 'tckFeedback' } }); },
  });
  env.refreshTck = () => m.refreshTck(container, env);
  await m.renderTckArea(container, env);
  const wrap = container.children.find((c) => c.className === 'tck-card');
  const footer = wrap && wrap.children.find((c) => c.className === 'tck-card-actions');
  assert.ok(footer, '卡下有反馈按钮行');
  assert.deepEqual(footer.children.map((b) => b.textContent), ['不要了', '办了', '有用', '每天给我看这个'], 'confirm 相文案');
  footer.children[0].onclick(); // 不要了
  await tick();
  assert.deepEqual(JSON.parse(JSON.stringify(posts[0])), { hash: 'h21', action: 'dismiss' }, '文案换、动作不变（dismiss）');
  footer.children[1].onclick(); // 办了
  await tick();
  assert.deepEqual(JSON.parse(JSON.stringify(posts[1])), { hash: 'h21', action: 'done' }, '文案换、动作不变（done）');
});

test('⑩ 非「还要吗」卡：phase 不是 confirm / phase 读不到 → 文案保持 不想看/已处理', async () => {
  const m = loadModule();
  {
    const { container, env } = renderEnv2({
      fetchTodayCards: async () => ({ object: 'tckCards', dayKey: 'd', slot: 'morning', currentSlot: 'morning', items: [{ hash: 'h22', meta: { factIds: ['task:t2'] } }] }),
      fetchTaskPhases: async () => ({ 'task:t2': 'overdue' }),
      postFeedback: async () => ({ status: 200, data: {} }),
    });
    await m.renderTckArea(container, env);
    const wrap = container.children.find((c) => c.className === 'tck-card');
    const footer = wrap && wrap.children.find((c) => c.className === 'tck-card-actions');
    assert.deepEqual(footer.children.map((b) => b.textContent), ['不想看', '已处理', '有用', '每天给我看这个'], 'phase 非 confirm 不改文案');
  }
  {
    const { container, env } = renderEnv2({
      fetchTodayCards: async () => ({ object: 'tckCards', dayKey: 'd', slot: 'morning', currentSlot: 'morning', items: [{ hash: 'h23', meta: { factIds: ['task:t1'] } }] }),
      fetchTaskPhases: async () => null, // 接口读不到 phase → 回退原文案
      postFeedback: async () => ({ status: 200, data: {} }),
    });
    await m.renderTckArea(container, env);
    const wrap = container.children.find((c) => c.className === 'tck-card');
    const footer = wrap && wrap.children.find((c) => c.className === 'tck-card-actions');
    assert.deepEqual(footer.children.map((b) => b.textContent), ['不想看', '已处理', '有用', '每天给我看这个'], '读不到 phase 不改文案');
  }
});

test('十三节第 3 条：已隐藏 N 张折叠行，展开见标题，恢复 → restore → 重拉清单', async () => {
  const m = loadModule();
  const posts = [];
  const fetchSeq = [
    { object: 'tckCards', dayKey: 'd', slot: 'morning', currentSlot: 'morning', items: [{ hash: 'h12' }],
      hidden: [{ hash: 'h-hidden', title: '被隐藏的卡', action: 'dismiss', at: 'x' }] },
    { object: 'tckCards', dayKey: 'd', slot: 'morning', currentSlot: 'morning', items: [{ hash: 'h12' }], hidden: [] },
  ];
  const { container, env } = renderEnv2({
    fetchTodayCards: async () => fetchSeq.shift(),
    postFeedback: (body) => { posts.push(body); return Promise.resolve({ status: 200, data: {} }); },
  });
  env.refreshTck = () => m.refreshTck(container, env);
  await m.renderTckArea(container, env);
  const wrap = container.children.find((c) => c.className === 'tck-hidden');
  assert.ok(wrap, 'hidden 非空时渲染折叠行');
  const toggle = wrap.children[0];
  const list = wrap.children[1];
  assert.equal(toggle.textContent, '已隐藏 1 张');
  assert.equal(list.hidden, true, '默认收起');
  toggle.onclick();
  assert.equal(list.hidden, false, '点击展开');
  const item = list.children[0];
  assert.equal(item.children[0].textContent, '被隐藏的卡');
  item.children[1].onclick(); // 恢复
  await tick();
  assert.deepEqual(JSON.parse(JSON.stringify(posts[0])), { hash: 'h-hidden', action: 'restore' }, '恢复 = feedback restore');
});

test('十三节第 5 条：items 空或 slot≠currentSlot → 自动生成（dayKey+currentSlot 传入），成功后重拉清单', async () => {
  const m = loadModule();
  const generates = [];
  const fetchSeq = [
    { object: 'tckCards', dayKey: 'd', slot: 'morning', currentSlot: 'evening', items: [] },
    { object: 'tckCards', dayKey: 'd', slot: 'evening', currentSlot: 'evening', items: [{ hash: 'h-eve' }] },
  ];
  const { container, env } = renderEnv2({
    fetchTodayCards: async () => fetchSeq.shift(),
    requestGenerate: async (dayKey, currentSlot) => { generates.push({ dayKey, currentSlot }); return { status: 200, data: { object: 'tckCards', items: [{ hash: 'h-eve' }] } }; },
  });
  await m.renderTckArea(container, env);
  assert.deepEqual(generates, [{ dayKey: 'd', currentSlot: 'evening' }], 'slot≠currentSlot → 自动生成，按 dayKey+currentSlot 计次');
  assert.equal(container.hidden, false);
  assert.ok(container.children.some((c) => c.className === 'tck-slot'), '生成后重拉清单渲染晚批');
});

test('十三节第 5 条：自动生成请求体 {auto:true}、带会话头、localStorage 按 <dayKey>.<slot> 每天每批一次', async () => {
  const storage = new Map();
  const calls = [];
  const m = loadModule({
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
    },
    fetch: async (url, opts) => {
      calls.push({ url: String(url), opts });
      if (String(url) === '/api/tomorrow/session') return { ok: true, status: 200, json: async () => ({ token: 'demo-token' }) };
      return { ok: true, status: 200, json: async () => ({ object: 'tckCards', items: [] }) };
    },
  });
  const r1 = await m.requestGenerate('d1', 'morning');
  assert.equal(r1.status, 200);
  const gen = calls.find((c) => c.url === '/api/tomorrow/tck/generate');
  assert.equal(gen.opts.method, 'POST');
  assert.deepEqual(JSON.parse(gen.opts.body), { auto: true }, '自动触发必须带 {auto:true}');
  assert.equal(gen.opts.headers['x-p5-session'], 'demo-token', '请求带会话头');
  const before = calls.length;
  const r2 = await m.requestGenerate('d1', 'morning');
  assert.equal(r2.status, 0, '同天同批第二次跳过');
  assert.equal(calls.length, before, '跳过时不再发请求');
});

test('十三节第 6 条：paused=true 显示暂停行且不自动生成；恢复 = 手动 generate；自动生成 423 也显示暂停行', async () => {
  const m = loadModule();
  let autogen = 0;
  const manualCalls = [];
  {
    const { container, env } = renderEnv2({
      fetchTodayCards: async () => ({ object: 'tckCards', dayKey: 'd', slot: 'morning', currentSlot: 'morning', items: [], paused: true }),
      requestGenerate: async () => { autogen++; return { status: 200, data: null }; },
      manualGenerate: async () => { manualCalls.push('manual'); return { status: 200, data: { object: 'tckCards', items: [{ hash: 'h' }] } }; },
    });
    await m.renderTckArea(container, env);
    assert.equal(autogen, 0, 'paused 时不发自动生成');
    assert.equal(container.hidden, false);
    const paused = container.children.find((c) => c.className === 'tck-paused');
    assert.ok(paused, '显示暂停行');
    assert.ok(paused.children[0].textContent.includes('已暂停'));
    assert.equal(paused.children[1].textContent, '恢复');
    paused.children[1].onclick();
    await tick();
    assert.deepEqual(manualCalls, ['manual'], '点恢复 = 手动 generate（空体，同时解除暂停）');
  }
  {
    const { container, env } = renderEnv2({
      fetchTodayCards: async () => ({ object: 'tckCards', dayKey: 'd', slot: 'morning', currentSlot: 'evening', items: [], paused: false }),
      requestGenerate: async () => ({ status: 423, data: { object: 'error', code: 'tck.paused' } }),
    });
    await m.renderTckArea(container, env);
    assert.ok(container.children.some((c) => c.className === 'tck-paused'), '自动生成 423 → 暂停行');
  }
});

test('十三节第 4 条：头部「更新于 HH:MM」+ 刷新按钮；429 → 提示次数用完且不重拉', async () => {
  const m = loadModule();
  const toasts = [];
  let refreshed = 0;
  const { container, env } = renderEnv2({
    fetchTodayCards: async () => ({ object: 'tckCards', dayKey: 'd', slot: 'morning', currentSlot: 'morning', items: [{ hash: 'h13' }], updatedAt: new Date(2026, 11, 6, 9, 5).toISOString() }),
    manualGenerate: async () => ({ status: 429, data: { object: 'error', code: 'tck.daily_limit' } }),
    toast: (t) => toasts.push(String(t)),
  });
  env.refreshTck = () => { refreshed++; return m.refreshTck(container, env); };
  await m.renderTckArea(container, env);
  const head = container.children.find((c) => c.className === 'tck-head');
  assert.ok(head, '有头部行');
  assert.equal(head.children[0].textContent, '更新于 09:05', 'updatedAt → 本地 HH:MM');
  assert.equal(head.children[1].textContent, '刷新');
  head.children[1].onclick();
  await tick();
  assert.deepEqual(toasts, ['今天次数用完了'], '429 → 次数用完提示');
  assert.equal(refreshed, 0, '429 不重新拉清单');
});

test('十三节第 7 条：常驻 chips 可 × 取消；卡下「每天给我看这个」409 提示上限；曝光观察注册本批 hash', async () => {
  const m = loadModule();
  const posts = [];
  const seen = [];
  {
    const { container, env } = renderEnv2({
      fetchTodayCards: async () => ({ object: 'tckCards', dayKey: 'd', slot: 'morning', currentSlot: 'morning', items: [{ hash: 'h14' }], pins: [{ id: 'pin-1', title: '季度复盘' }], updatedAt: null }),
      postFeedback: (body) => { posts.push(body); return Promise.resolve({ status: 200, data: {} }); },
      observeSeen: (c, hashes) => seen.push({ c, hashes }),
    });
    await m.renderTckArea(container, env);
    const head = container.children.find((c) => c.className === 'tck-head');
    const chip = head.children.find((c) => c.className === 'tck-pin-chip');
    assert.equal(chip.children[0].textContent, '常驻 · 季度复盘');
    chip.children[1].onclick(); // × → unpin
    await tick();
    assert.deepEqual(JSON.parse(JSON.stringify(posts[0])), { action: 'unpin', pinId: 'pin-1' }, '取消常驻 = feedback unpin');
    assert.equal(seen.length, 1);
    assert.deepEqual(JSON.parse(JSON.stringify(seen[0].hashes)), ['h14'], '曝光观察注册本批卡 hash（去重后一次最多一条请求）');
  }
  {
    const toasts = [];
    const { container, env } = renderEnv2({
      fetchTodayCards: async () => ({ object: 'tckCards', dayKey: 'd', slot: 'morning', currentSlot: 'morning', items: [{ hash: 'h15' }] }),
      postFeedback: () => Promise.resolve({ status: 409, data: { code: 'tck.pin_limit' } }),
      toast: (t) => toasts.push(String(t)),
    });
    await m.renderTckArea(container, env);
    const wrap = container.children.find((c) => c.className === 'tck-card');
    const footer = wrap.children.find((c) => c.className === 'tck-card-actions');
    footer.children[3].onclick(); // 每天给我看这个
    await tick();
    assert.deepEqual(toasts, ['常驻主题最多 3 个'], 'pin 超限 409 → 提示');
  }
});

test('十三节 13.3：不新增全局事件（仅复用 card-v2:composer-fill）；新接口反馈/曝光/自动生成带 sessionHeaders；无 eval/new Function', () => {
  const events = source.match(/CustomEvent\('([^']+)'/g) || [];
  assert.deepEqual([...new Set(events)], ["CustomEvent('card-v2:composer-fill'"], '全局事件只能复用 card-v2:composer-fill');
  assert.ok(source.includes('/api/tomorrow/tck/feedback'), '接入 feedback 接口');
  assert.ok(source.includes('/api/tomorrow/tck/seen'), '接入 seen 接口');
  assert.ok(source.includes('{ auto: true }'), '自动生成请求体 {auto:true}');
  assert.ok(source.includes('tck.autogen.'), '自动生成本地键按 dayKey.slot 计次');
  assert.ok(!source.includes('eval(') && !source.includes('new Function'), 'CSP 安全（页面开 CSP 无 unsafe-eval）');
});

// cc 2026-12-06 真机回归：卡片反馈后整区重渲染必须作用在整区容器上（此前传卡片 wrapper，整区被渲染进卡里层层叠加）；
// 并发渲染按代次丢弃旧一轮；卡全隐藏且没生成出新卡时仍保留"已隐藏 N 张 / 恢复"。
test('反馈重渲染：作用在整区容器、按代次防叠加、全隐藏仍可恢复', () => {
  assert.match(source, /renderCardFooter\(wrap, item, env, container, taskPhases\)/);
  for (const fn of ['dismissCard', 'doneCard', 'usefulCard', 'pinCard']) assert.match(source, new RegExp(fn + '\\(target, env, item\\)'));
  assert.match(source, /const renderGen = new WeakMap\(\)/);
  assert.match(source, /if \(hiddenCount\) \{ renderHeader\(container, data, env\); renderHiddenRow\(container, data, env\); \}/);
});

/* ==================== ⑫ 已办卡（cc 任务 12：后端 settled.resolved 已上线，前端显示） ==================== */

test('⑫ 已办卡：resolved 非空 → 卡区底部「已办：<卡名> ✓」一行；多张并列；title 缺失回退 hash', async () => {
  const m = loadModule();
  {
    const { container, env } = renderEnv2({
      fetchTodayCards: async () => ({ object: 'tckCards', dayKey: 'd', slot: 'morning', currentSlot: 'morning', items: [{ hash: 'h31' }], resolved: [{ hash: 'r1', title: '交房租' }] }),
    });
    await m.renderTckArea(container, env);
    const rows = container.children.filter((c) => c.className === 'tck-resolved');
    assert.equal(rows.length, 1, 'resolved 非空 → 卡区底部一行');
    assert.equal(rows[0].textContent, '已办：交房租 ✓');
  }
  {
    const { container, env } = renderEnv2({
      fetchTodayCards: async () => ({ object: 'tckCards', dayKey: 'd', slot: 'morning', currentSlot: 'morning', items: [{ hash: 'h32' }], resolved: [{ hash: 'r2', title: '交报告' }, { hash: 'r3', title: null }] }),
    });
    await m.renderTckArea(container, env);
    const rows = container.children.filter((c) => c.className === 'tck-resolved');
    assert.equal(rows.length, 1, '多张已办 → 仍是一行并列');
    assert.equal(rows[0].textContent, '已办：交报告、r3 ✓');
  }
});

test('⑫ 已办卡：resolved 空 → 不渲染已办行，原有渲染不变', async () => {
  const m = loadModule();
  const { container, env } = renderEnv2({
    fetchTodayCards: async () => ({ object: 'tckCards', dayKey: 'd', slot: 'morning', currentSlot: 'morning', items: [{ hash: 'h33' }] }),
  });
  await m.renderTckArea(container, env);
  assert.ok(!container.children.some((c) => c.className === 'tck-resolved'), 'resolved 空 → 无已办行');
});

test('⑫ 卡全办完（items 空、resolved 非空）：不整块隐藏，底部显示已办行', async () => {
  const m = loadModule();
  const { container, env } = renderEnv2({
    fetchTodayCards: async () => ({ object: 'tckCards', dayKey: 'd', slot: 'morning', currentSlot: 'morning', items: [], resolved: [{ hash: 'r4', title: '交报告' }] }),
  });
  await m.renderTckArea(container, env);
  assert.equal(container.hidden, false, '只剩已办行时不收起整区');
  const rows = container.children.filter((c) => c.className === 'tck-resolved');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].textContent, '已办：交报告 ✓');
});
