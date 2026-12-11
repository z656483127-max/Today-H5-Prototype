// PF-01/PF-02/PF-06（呈现→反馈审计 2026-12-08）前端回归：
//   PF-02：today-tck.js feedbackThen 对 5xx/网络错误 toast + 同体幂等重试一次；非 5xx 不重试；成功刷新主链。
//   PF-01/PF-06：tomorrow.html 可见时轻量轮询 + window focus / visibilitychange 立即重拉主链与记忆红点；
//                红点读失败保留旧值；TCK 写入后经 __tmRefreshMain 同步主链今天页。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { tomorrowPageSource, tomorrowHtmlSource } from '../../scripts/lib/page-source.mjs';

const root = new URL('../../', import.meta.url);
const html = tomorrowPageSource();
const source = fs.readFileSync(new URL('public/tck/today-tck.js', root), 'utf8');

function moduleBody() {
  const cut = source.indexOf('import { mountTck');
  const nl = source.indexOf('\n', cut);
  return source.slice(nl + 1);
}
function loadModule(extraGlobals = {}) {
  const ctx = vm.createContext(extraGlobals);
  vm.runInContext(moduleBody(), ctx);
  return ctx;
}
const tick = () => new Promise((resolve) => setTimeout(resolve, 20));

test('PF-02 静态：feedbackThen 只对 5xx/网络错误做一次幂等重试；文案明确「没送出去、没改」', () => {
  const fn = source.slice(source.indexOf('function feedbackThen'), source.indexOf('function dismissCard'));
  assert.match(fn, /attempt < 2/, '最多重试一次');
  assert.match(fn, /status === 0 \|\| status >= 500/, '只重试网络错误(0)/5xx');
  assert.match(fn, /FEEDBACK_RETRY_TEXT/, '重试前 toast 告知');
  assert.match(source, /网络不稳，反馈没送到，正在自动重试/, '重试 toast 文案');
  assert.match(source, /反馈没送出去：网络不稳（这条没有改）/, '最终失败必须明说没改');
});

test('PF-02：502 后重试一次成功 → 同体两次请求、重拉清单、提示正在重试', async () => {
  const m = loadModule();
  const posts = [];
  const toasts = [];
  let refreshed = 0;
  const env = {
    postFeedback: (body) => { posts.push(JSON.parse(JSON.stringify(body))); return Promise.resolve(posts.length === 1 ? { status: 502, data: null } : { status: 200, data: { object: 'tckFeedback' } }); },
    refreshTck: () => { refreshed++; },
    toast: (t) => toasts.push(String(t)),
    warn: () => {},
  };
  m.feedbackThen({}, env, { hash: 'h1', action: 'dismiss' });
  await tick();
  assert.equal(posts.length, 2, '5xx 自动重试一次');
  assert.deepEqual(posts[0], posts[1], '幂等重试：请求体完全相同');
  assert.equal(refreshed, 1, '重试成功后照常重拉清单');
  assert.ok(toasts.some((t) => /正在自动重试/.test(t)), '重试前告知用户');
  assert.ok(!toasts.some((t) => /没送出去/.test(t)), '重试成功不给失败提示');
});

test('PF-02：网络错误（Promise reject / status 0）同样重试一次；连续失败 → 两次即止 + 明确失败 toast', async () => {
  const m = loadModule();
  const toasts = [];
  let calls = 0;
  const env = {
    postFeedback: () => { calls++; return Promise.reject(new Error('offline')); },
    refreshTck: () => {},
    toast: (t) => toasts.push(String(t)),
    warn: () => {},
  };
  m.feedbackThen({}, env, { hash: 'h2', action: 'done' });
  await tick();
  assert.equal(calls, 2, '网络错误重试一次后停止（不无限重试）');
  assert.ok(toasts.some((t) => /没送出去/.test(t)), '两次都失败必须明确告知没改');
  assert.equal(toasts.filter((t) => /正在自动重试/.test(t)).length, 1);

  const toasts2 = [];
  let calls2 = 0;
  m.feedbackThen({}, { postFeedback: () => { calls2++; return Promise.resolve({ status: 0, data: null }); }, toast: (t) => toasts2.push(String(t)), warn: () => {} }, { hash: 'h3', action: 'dismiss' });
  await tick();
  assert.equal(calls2, 2, 'status 0（网络失败）也重试一次');
  assert.ok(toasts2.some((t) => /没送出去/.test(t)));
});

test('PF-02：409 不重试按上限提示；其它 4xx 不重试并如实给 HTTP 状态；成功 200 → window.__tmRefreshMain 同步主链今天页', async () => {
  const m = loadModule({ window: { __tmRefreshMain: (pages) => { m.__main = pages; } } });
  const toasts = [];
  let calls = 0;
  let refreshed = 0;
  const env = {
    postFeedback: (body) => { calls++; return Promise.resolve({ status: 409, data: { code: 'tck.pin_limit' } }); },
    refreshTck: () => { refreshed++; },
    toast: (t) => toasts.push(String(t)),
    warn: () => {},
  };
  m.feedbackThen({}, env, { hash: 'h4', action: 'pin' }, { limitText: '常驻主题最多 3 个' });
  await tick();
  assert.equal(calls, 1, '409 重试无意义（次数上限）');
  assert.deepEqual(toasts, ['常驻主题最多 3 个']);
  assert.equal(refreshed, 0);

  const toasts2 = [];
  let calls2 = 0;
  m.feedbackThen({}, { postFeedback: () => { calls2++; return Promise.resolve({ status: 400, data: { code: 'bad' } }); }, toast: (t) => toasts2.push(String(t)), warn: () => {} }, { hash: 'h5', action: 'dismiss' });
  await tick();
  assert.equal(calls2, 1, '4xx 不重试');
  assert.match(toasts2[0], /HTTP 400/, '如实给状态，不笼统说网络');
  assert.ok(!/没送出去：网络不稳/.test(toasts2[0]));

  const done = [];
  let calls3 = 0;
  m.feedbackThen({}, { postFeedback: () => { calls3++; return Promise.resolve({ status: 200, data: { object: 'tckFeedback' } }); }, refreshTck: () => done.push('refresh'), toast: () => {}, warn: () => {} }, { hash: 'h6', action: 'useful' });
  await tick();
  assert.equal(calls3, 1);
  assert.deepEqual(done, ['refresh']);
  assert.deepEqual(JSON.parse(JSON.stringify(m.__main)), ['page-today'], 'TCK 写入成功后同步刷新主链今天页（PF-01 今天卡写入后重拉）');
});

test('PF-01/PF-06 静态：可见时轻量轮询（30s）+ focus/visibilitychange 立即重拉；只拉当前页；红点同通道', () => {
  assert.match(html, /PF-01\/PF-06（呈现→反馈审计 2026-12-08）:?/, '实现注释可追溯审计项');
  assert.match(html, /var mainPollPage = function\(\)\{ var t = document\.documentElement\.getAttribute\("data-tab"\); return t === "today" \? "page-today" : \(t === "tasks" \? "page-tasks" : \(t === "memory" \? "page-memory" : null\)\); \};/);
  assert.match(html, /function mainPollTick\(\)\{ if\(document\.visibilityState === "hidden" \|\| !apiOn\(\)\)\{ return; \} var p = mainPollPage\(\); if\(p\)\{ fetchMainChain\(\[p\]\); \} refreshMemTabBadge\(\); \}/);
  assert.match(html, /setInterval\(mainPollTick, 30000\)/, '可见时 30s 轻量轮询');
  assert.match(html, /document\.addEventListener\("visibilitychange", function\(\)\{ if\(document\.visibilityState !== "hidden"\)\{ mainPollTick\(\); \} \}\);/, '回前台立即补拉');
  assert.match(html, /window\.addEventListener\("focus", mainPollTick\)/, '窗口聚焦立即重拉');
  assert.match(html, /window\.__tmRefreshMain = function\(pages\)\{ refreshMain\(pages\); \}/, 'TCK 写入后同步主链的桥');
  // PF-06：读失败不误清零（保留旧值）
  assert.match(html, /var items = res && res\.ok && res\.data && Array\.isArray\(res\.data\.items\) \? res\.data\.items : null; if\(!items\)\{ return; \}/);
});

test('PF-01：今天卡 TCK 区可见时轻量比对 + focus/visibility 立即刷新；清单没变不重绘；隐藏态不发请求', async () => {
  const listeners = {};
  const intervals = [];
  const doc = { visibilityState: 'visible', addEventListener: (t, f) => { listeners['doc:' + t] = f; } };
  const win = { addEventListener: (t, f) => { listeners['win:' + t] = f; } };
  const m = loadModule({ window: win, document: doc, setInterval: (fn, ms) => { intervals.push({ fn, ms }); return 1; } });
  const calls = { fetch: 0, clears: 0 };
  let data = { object: 'tckCards', items: [{ hash: 'h1' }], hidden: [], resolved: [] };
  const container = { hidden: true, replaceChildren: () => { calls.clears++; } };
  const env = { supported: () => false, fetchTodayCards: async () => { calls.fetch++; return data; }, warn: () => {} };
  m.watchTckRefresh(container, env);
  assert.equal(typeof listeners['win:focus'], 'function', '窗口聚焦触发比对');
  assert.equal(typeof listeners['doc:visibilitychange'], 'function', '回前台触发比对');
  assert.equal(intervals[0].ms, 45000, '可见时 45s 轻量轮询');
  listeners['win:focus'](); await tick();
  assert.equal(calls.fetch, 1, '聚焦时轻量读一次清单（只比对，不重建）');
  assert.equal(calls.clears, 1, '首次读到清单 → 整区重渲染');
  listeners['win:focus'](); await tick();
  assert.equal(calls.fetch, 2);
  assert.equal(calls.clears, 1, '清单没变不重绘（不打扰）');
  data = { object: 'tckCards', items: [{ hash: 'h2' }], hidden: [], resolved: [] };
  listeners['win:focus'](); await tick();
  assert.equal(calls.clears, 2, '外端换了批 → 自动重渲染');
  const fetches = calls.fetch;
  doc.visibilityState = 'hidden';
  listeners['win:focus'](); await tick();
  assert.equal(calls.fetch, fetches, '隐藏态不发请求');
});

test('PF-01/PF-06 行数门：tomorrow.html 仍 ≤11200（E1 瘦身后新门限；只许减不许增）', () => {
  const lines = tomorrowHtmlSource().replace(/\r\n/g, '\n').split('\n');
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  assert.ok(lines.length <= 11200, 'tomorrow.html 行数 ' + lines.length + ' 超过门限 11200');
});
