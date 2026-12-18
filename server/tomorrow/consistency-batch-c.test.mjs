// consistency-batch-c.test.mjs —— task-127（全局一致性 C：P1/P2 小项）回归。
// 覆盖：
//   1) views/today partial：events/routines/tasks 读失败不再吞成 []，成功响应 additive 带 partial.missing；
//      真路由（events 能力关闭 / 例程文件损坏）返回 200 + partial.missing 且其它来源照常展示，恢复后无 partial。
//   2) 经典版 today-schedule 模块：partial 缺失显示可重试提示、不显示假空「今天没有安排」；坏形状/请求失败走可重试错误态。
//   3) 资源库 x9 删除：前端真实加载 public/js/tomorrow-chat.js 的库函数 + 真实 core TomorrowAPI + 真实 x9 route/store；
//      新增记下 x9Id → 删除走 DELETE /api/tomorrow/x9 → 刷新不复活；删除失败保留本地并提示；旧本机条目/远端只读条目可删；
//      读失败有诚实提示 + 重试。
//   4) 用量「本月避开时段」：timingProfile.avoid 字符串数组不再显示 undefined:00-undefined:00（兼容旧对象）。
//   5) 记忆确认后刷新 pageId 为 page-memory（原先误写 memory 导致 DOM 不重绘）。
// 隔离：mkdtemp 临时 SQLite + JSON 域路径；不写主仓 data、不启服务、不联网、不调模型。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import vm from 'node:vm';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'consistency-c-'));
const storeDir = path.join(dir, 'store');
fs.mkdirSync(storeDir, { recursive: true });
fs.mkdirSync(path.join(dir, 'legacy'), { recursive: true });
const X9_PATH = path.join(dir, 'x9.json');
const ROUTINES_PATH = path.join(dir, 'routines.json');

Object.assign(process.env, {
  STORE_BACKEND: 'sqlite',
  STORE_DATA_DIR: storeDir,
  LEGACY_STORE_DIR: path.join(dir, 'legacy'),
  P5_STORE_PATH: path.join(dir, 'p5.sqlite'),
  TOMORROW_STATE_PATH: path.join(dir, 'tomorrow-state.json'),
  TOMORROW_MEMORY_PATH: path.join(dir, 'memory.json'),
  TOMORROW_SCENE_PATH: path.join(dir, 'scene-state.json'),
  TOMORROW_PROFILE_PATH: path.join(dir, 'profile.json'),
  TOMORROW_ROUTINES_PATH: ROUTINES_PATH,
  TOMORROW_MEMORY_FILES_PATH: path.join(dir, 'memory-files.json'),
  TOMORROW_VOICE_NOTES_PATH: path.join(dir, 'voice-notes.json'),
  TOMORROW_WORK_NOTIFICATIONS_PATH: path.join(dir, 'work-notifications.json'),
  TOMORROW_MESSAGES_PATH: path.join(dir, 'messages.json'),
  TOMORROW_CONVERSATIONS_PATH: path.join(dir, 'conversations.json'),
  TOMORROW_SUPPRESSION_PATH: path.join(dir, 'suppression.json'),
  TOMORROW_WORK_ARTIFACTS_PATH: path.join(dir, 'work-artifacts.json'),
  TOMORROW_QUOTA_PATH: path.join(dir, 'quota.json'),
  TOMORROW_X9_PATH: X9_PATH,
  TOMORROW_AUTHN_DB: path.join(dir, 'authn.sqlite'),
  TOMORROW_AUTHN_ALLOW_HTTP_LOOPBACK: '1',
  TOMORROW_CALENDAR_EVENTS: '1',
  P5_SESSION_SECRET: 'consistency-c-test-secret',
  TOMORROW_DEMO_SESSION: '1',
  SCHEDULER_ENABLED: '0',
  REAL_MODEL_ENABLED: '0',
});
for (const key of ['TOMORROW_DEMO_ACTOR', 'TOMORROW_HABITS', 'TOMORROW_AUTHN_ENABLED', 'TOMORROW_ASR_ENABLED', 'TOMORROW_TTS_ENABLED',
  'DASHSCOPE_API_KEY', 'VOLC_TTS_APP_ID', 'VOLC_TTS_ACCESS_TOKEN', 'PUSH_VAPID_PRIVATE']) delete process.env[key];

if (typeof module.registerHooks === 'function') {
  module.registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === 'next/server') return { url: pathToFileURL(path.join(ROOT, 'node_modules', 'next', 'server.js')).href, shortCircuit: true };
      if (specifier.startsWith('@/')) {
        const base = path.join(ROOT, specifier.slice(2));
        for (const cand of [base + '.js', path.join(base, 'index.js')]) if (fs.existsSync(cand)) return { url: pathToFileURL(cand).href, shortCircuit: true };
        return { url: pathToFileURL(base).href, shortCircuit: true };
      }
      return nextResolve(specifier, context);
    },
  });
}

const auth = await import(pathToFileURL(path.join(ROOT, 'server', 'p5', 'auth.js')).href);
const businessDay = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'businessDay.js')).href);
const views = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'application', 'uiViews.js')).href);
const eventService = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'application', 'scheduleEvents.js')).href);
const routineService = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'routines', 'service.js')).href);
const x9StoreMod = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'x9Store.js')).href);
const todayRoute = await import(pathToFileURL(path.join(ROOT, 'app', 'api', 'tomorrow', 'views', 'today', 'route.js')).href);
const x9Route = await import(pathToFileURL(path.join(ROOT, 'app', 'api', 'tomorrow', 'x9', 'route.js')).href);

const TOKEN = auth.issueSession('demo-operator');
const mk = (method, url, { token = TOKEN, body } = {}) => new Request('http://127.0.0.1:3912' + url, {
  method,
  headers: { ...(token ? { 'x-p5-session': token } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
  body: body === undefined ? undefined : JSON.stringify(body),
});
const call = async (res) => ({ status: res.status, headers: Object.fromEntries(res.headers), body: await res.json().catch(() => null) });
const callRoute = async (handler, url, opts) => call(await handler.GET(mk('GET', url, opts)));
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const waitFor = async (predicate, label, timeoutMs = 4000) => {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('等待超时：' + label);
};

test.after(() => {
  try { globalThis.__todaySqlite?.close?.(); } catch { /* ignore */ }
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
});

// ── 1. views/today partial：builder + 路由 ────────────────────────────────────────
test('buildTodayView partial additive：全部成功无 partial 键；missing 去重/排序/过滤未知键并进入 dataVersion', () => {
  const brief = { counts: { cards: 0, firstCard: null, pendingTasks: 0 }, liveText: '', morning: '', evening: '' };
  const args = { businessDate: '2026-12-16', brief, events: [], routines: [], tasks: [], nowMs: 0 };
  const full = views.buildTodayView(args);
  assert.equal('partial' in full, false, '全部读成功时不带 partial，成功形状保持兼容');
  assert.deepEqual(Object.keys(full).sort(),
    ['brief', 'businessDate', 'counts', 'dataVersion', 'firstCard', 'generatedAt', 'object', 'schemaVersion', 'timeZone', 'timeline']);

  const partial = views.buildTodayView({ ...args, partial: { missing: ['routines', 'bogus', 'events', 'events'] } });
  assert.deepEqual(partial.partial, { missing: ['events', 'routines'] }, '只保留已知来源键、去重并按 events→routines→tasks 固定顺序');
  assert.deepEqual(partial.timeline, [], '缺失时 timeline 不含假数据');
  assert.deepEqual(partial.counts, { events: 0, routines: 0, tasks: 0, overdue: 0 });
  assert.notEqual(partial.dataVersion, full.dataVersion, '缺失标记不同 dataVersion 必须不同，避免客户端缓存把部分态当完整态');

  const tasksMissing = views.buildTodayView({ ...args, partial: { missing: ['tasks'] } });
  assert.deepEqual(tasksMissing.partial, { missing: ['tasks'] });
  const noMissing = views.buildTodayView({ ...args, partial: { missing: [] } });
  assert.equal('partial' in noMissing, false);
  const unknownOnly = views.buildTodayView({ ...args, partial: { missing: ['bogus'] } });
  assert.equal('partial' in unknownOnly, false);
});

test('路由 views/today：events/routines 读失败 → 200 + partial.missing（其它来源照常展示），恢复后无 partial', async () => {
  const day = businessDay.businessDayKey(Date.now(), 'Asia/Shanghai');
  const bounds = views.dayBoundsOf(day);
  const at = (h) => new Date(bounds.startMs + h * 3600e3).toISOString();
  const ev = eventService.createEventFor('demo-operator', { title: 'C批日程', start: at(12), allDay: false, location: '会议室C' });
  assert.equal(ev.status, 201, JSON.stringify(ev.body));
  const rt = routineService.createRoutine('demo-operator', { title: 'C批例程', schedule: { type: 'daily', at: '09:00' } });
  assert.equal(rt.status, 200, JSON.stringify(rt.body));
  const routinesRaw = fs.readFileSync(ROUTINES_PATH, 'utf8');
  const titles = (body) => (body.timeline || []).map((row) => row.title);

  try {
    const full = await callRoute(todayRoute, '/api/tomorrow/views/today', { token: TOKEN });
    assert.equal(full.status, 200, JSON.stringify(full.body));
    assert.equal('partial' in full.body, false, '全部读成功时无 partial');
    assert.ok(titles(full.body).includes('C批日程'), '完整读含日程');
    assert.ok(titles(full.body).includes('C批例程'), '完整读含例程');

    // 1) 日程来源读失败（关闭事件能力 → rangeFor 返回非 200）；例程仍展示，不显示成「今天没有安排」的假空。
    process.env.TOMORROW_CALENDAR_EVENTS = '0';
    const noEvents = await callRoute(todayRoute, '/api/tomorrow/views/today', { token: TOKEN });
    assert.equal(noEvents.status, 200, JSON.stringify(noEvents.body));
    assert.deepEqual(noEvents.body.partial, { missing: ['events'] });
    assert.ok(titles(noEvents.body).includes('C批例程'), '日程失败时例程照常展示');
    assert.ok(!titles(noEvents.body).includes('C批日程'));
    assert.equal(noEvents.body.counts.events, 0);

    // 2) 例程来源读失败（routines.json 损坏 → listRoutines 非 200）；日程仍展示。
    process.env.TOMORROW_CALENDAR_EVENTS = '1';
    fs.writeFileSync(ROUTINES_PATH, '{not-json');
    const noRoutines = await callRoute(todayRoute, '/api/tomorrow/views/today', { token: TOKEN });
    assert.equal(noRoutines.status, 200, JSON.stringify(noRoutines.body));
    assert.deepEqual(noRoutines.body.partial, { missing: ['routines'] });
    assert.ok(titles(noRoutines.body).includes('C批日程'), '例程失败时日程照常展示');
    assert.ok(!titles(noRoutines.body).includes('C批例程'));
    assert.equal(noRoutines.body.counts.routines, 0);

    // 3) 两个来源同时失败：两项都标记，仍 200 而非静默空。
    process.env.TOMORROW_CALENDAR_EVENTS = '0';
    const bothMissing = await callRoute(todayRoute, '/api/tomorrow/views/today', { token: TOKEN });
    assert.equal(bothMissing.status, 200, JSON.stringify(bothMissing.body));
    assert.deepEqual(bothMissing.body.partial, { missing: ['events', 'routines'] });
    assert.ok(!titles(bothMissing.body).includes('C批日程') && !titles(bothMissing.body).includes('C批例程'));

    // 4) 恢复：无 partial，两个来源重新可见。
    process.env.TOMORROW_CALENDAR_EVENTS = '1';
    fs.writeFileSync(ROUTINES_PATH, routinesRaw);
    const restored = await callRoute(todayRoute, '/api/tomorrow/views/today', { token: TOKEN });
    assert.equal(restored.status, 200, JSON.stringify(restored.body));
    assert.equal('partial' in restored.body, false, '恢复后不再带 partial');
    assert.ok(titles(restored.body).includes('C批日程'));
    assert.ok(titles(restored.body).includes('C批例程'));
    assert.notEqual(restored.body.dataVersion, noEvents.body.dataVersion, '部分态与完整态 dataVersion 不同');
  } finally {
    process.env.TOMORROW_CALENDAR_EVENTS = '1';
    fs.writeFileSync(ROUTINES_PATH, routinesRaw);
  }
});

// ── 前端源码提取小工具（vm 内真实执行源码函数，不启浏览器） ─────────────────────────
function fnSource(src, name) {
  const re = new RegExp('function\\s+' + name + '\\s*\\(');
  const m = re.exec(src);
  assert.ok(m, '找不到函数 ' + name);
  const start = m.index;
  let i = src.indexOf('{', m.index + m[0].length);
  assert.ok(i > 0, name + ' 缺函数体');
  let depth = 0;
  let mode = 'code';
  for (; i < src.length; i += 1) {
    const ch = src[i];
    const nx = src[i + 1];
    if (mode === 'code') {
      if (ch === "'" || ch === '"' || ch === '`') { mode = ch; continue; }
      if (ch === '/' && nx === '/') { mode = 'line'; i += 1; continue; }
      if (ch === '/' && nx === '*') { mode = 'block'; i += 1; continue; }
      if (ch === '{') depth += 1;
      else if (ch === '}') { depth -= 1; if (depth === 0) return src.slice(start, i + 1); }
    } else if (mode === 'line') {
      if (ch === '\n') mode = 'code';
    } else if (mode === 'block') {
      if (ch === '*' && nx === '/') { mode = 'code'; i += 1; }
    } else {
      if (ch === '\\') { i += 1; continue; }
      if (ch === mode) mode = 'code';
    }
  }
  assert.fail(name + ' 函数体括号未闭合');
}

const readSource = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

// ── 2. 经典版 today-schedule 模块（partial 提示 / 不假空 / 可重试） ───────────────────
const todayScheduleSource = readSource('frontend/classic/src/modules/today-schedule/index.js').replace(/^export\s+/gm, '');

function makeTodayHarness(responder) {
  const el = {
    innerHTML: '',
    _listeners: {},
    addEventListener(type, fn) { (this._listeners[type] || (this._listeners[type] = [])).push(fn); },
  };
  const document = { getElementById: (id) => (id === 'todaySchedBody' ? el : null) };
  const calls = [];
  const errors = [];
  let registered = null;
  const TM = {
    api: { get: async (route) => { calls.push(route); return responder(calls.length, route); } },
    telemetry: { recordError: (error, info) => { errors.push({ error, info }); } },
    registerModule: (id, def) => { registered = { id, def }; },
  };
  const ctx = vm.createContext({ document, TM, console });
  vm.runInContext(todayScheduleSource, ctx);
  ctx.registerTodaySchedule(TM);
  assert.ok(registered && registered.id === 'today-schedule');
  return { el, calls, errors, module: registered.def };
}

test('today-schedule 模块：真为空才说「今天没有安排」；partial 缺失给可重试提示且不假空；失败/坏形状走可重试错误态', async () => {
  // 1) partial 且 timeline 为空：绝不显示「今天没有安排」，显示缺了什么 + 重试；点重试成功恢复完整列表。
  const partialEmpty = { timeline: [], counts: { events: 0, routines: 0, tasks: 0, overdue: 0 }, partial: { missing: ['events', 'routines'] } };
  const fullView = { timeline: [{ kind: 'event', label: '日程', time: '12:00', title: '午餐会', location: 'A' }], counts: { events: 1, routines: 0, tasks: 0, overdue: 0 } };
  const responses = [partialEmpty, fullView];
  let h = makeTodayHarness(() => responses.shift());
  await h.module.mount();
  assert.match(h.el.innerHTML, /部分安排暂时没取到（日程、例程）/, '缺日程/例程时如实提示缺了什么');
  assert.doesNotMatch(h.el.innerHTML, /今天没有安排/, 'partial 缺失时不得显示假空');
  assert.match(h.el.innerHTML, /id="tmTodaySchedRetry"/, 'partial 缺失必须可重试');
  assert.deepEqual(h.calls, ['views/today']);
  h.el._listeners.click[0]({ target: { closest: (sel) => (sel === '#tmTodaySchedRetry' ? {} : null) } });
  await waitFor(() => /午餐会/.test(h.el.innerHTML), '点重试后重新拉取并渲染完整数据');
  assert.equal(h.calls.length, 2, '重试确实再次请求 views/today');
  assert.doesNotMatch(h.el.innerHTML, /部分安排暂时没取到/);
  assert.doesNotMatch(h.el.innerHTML, /id="tmTodaySchedRetry"/);

  // 2) 真为空（无 partial）：照旧显示「今天没有安排」，无重试按钮。
  h = makeTodayHarness(() => ({ timeline: [], counts: { events: 0, routines: 0, tasks: 0, overdue: 0 } }));
  await h.module.mount();
  assert.match(h.el.innerHTML, /今天没有安排/);
  assert.doesNotMatch(h.el.innerHTML, /tmTodaySchedRetry/);

  // 3) 部分缺失但还有已读到的行：行照常显示 + 缺失提示 + 重试，不显示假空。
  h = makeTodayHarness(() => ({ timeline: [{ kind: 'event', label: '日程', time: '12:00', title: '午餐会', location: '' }], counts: { events: 1, overdue: 0 }, partial: { missing: ['routines'] } }));
  await h.module.mount();
  assert.match(h.el.innerHTML, /午餐会/);
  assert.match(h.el.innerHTML, /部分安排暂时没取到（例程）/);
  assert.doesNotMatch(h.el.innerHTML, /今天没有安排/);
  assert.match(h.el.innerHTML, /id="tmTodaySchedRetry"/);

  // 4) 请求失败：可重试错误态，不显示假空，记录 telemetry。
  h = makeTodayHarness(() => { throw new Error('network down'); });
  await h.module.mount();
  assert.match(h.el.innerHTML, /今天的安排暂时没取到/);
  assert.match(h.el.innerHTML, /id="tmTodaySchedRetry"/);
  assert.doesNotMatch(h.el.innerHTML, /今天没有安排/);
  assert.equal(h.errors.length, 1);
  assert.equal(h.errors[0].info.url, 'views/today');

  // 5) 200 但形状不对（timeline 不是数组）：按失败态处理，不把坏响应当「今天没有安排」。
  h = makeTodayHarness(() => ({ unexpected: true }));
  await h.module.mount();
  assert.match(h.el.innerHTML, /今天的安排暂时没取到/);
  assert.doesNotMatch(h.el.innerHTML, /今天没有安排/);
  assert.equal(h.errors.length, 1);
});

// ── 3. 用量「本月避开时段」：字符串数组 / 旧对象兼容 ───────────────────────────────
function loadUsageRenderer(timingResponse) {
  const core = readSource('public/js/tomorrow-core.js');
  const elems = {
    '#usageSummary': { innerHTML: '' },
    '#usageQuota': { innerHTML: '', textContent: '', appendChild() {} },
    '#usageTiming': { innerHTML: '' },
  };
  const byPath = {
    '/api/tomorrow/usage': { object: 'usage', totalCost: 1.5, events: 3, byKind: {} },
    '/api/tomorrow/quota': { object: 'quota', state: 'ok' },
    '/api/tomorrow/timing/feedback': timingResponse,
  };
  const TomorrowAPI = { get: (p) => Promise.resolve(Object.prototype.hasOwnProperty.call(byPath, p) ? byPath[p] : null) };
  const ctx = vm.createContext({
    console, Promise,
    TomorrowAPI,
    window: { TomorrowAPI },
    document: { createElement: () => ({ className: '', textContent: '', appendChild() {} }) },
    $: (sel) => elems[sel] || null,
    esc: (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])),
  });
  vm.runInContext([fnSource(core, 'fmtCost'), fnSource(core, 'timingAvoidText'), fnSource(core, 'renderUsage')].join('\n'), ctx);
  return { ctx, elems };
}

test('renderUsage「要避开的时段」：后端 avoid 字符串数组正常显示；不再出现 undefined:00-undefined:00（兼容旧对象形状）', async () => {
  const { ctx, elems } = loadUsageRenderer({
    n: 4,
    buckets: [{ name: '下午', well: 0, poor: 2 }, { name: '晚上', well: 1, poor: 2 }],
    avoid: ['下午', '晚上'],
  });
  assert.equal(ctx.timingAvoidText(['下午', '晚上']), '下午、晚上');
  assert.equal(ctx.timingAvoidText([{ name: '上午' }, { from: 9, to: 11 }]), '上午、9:00-11:00');
  assert.equal(ctx.timingAvoidText([null, '  ', 7]), '');
  assert.equal(ctx.timingAvoidText(null), '');

  ctx.renderUsage();
  await tick();
  const html = elems['#usageTiming'].innerHTML;
  assert.match(html, /已收到 4 条反馈/);
  assert.match(html, /要避开的时段：下午、晚上/, '字符串数组 avoid 应按名字显示');
  assert.doesNotMatch(html, /undefined/, '不得再出现 undefined:00-undefined:00');
  assert.doesNotMatch(html, /NaN/);

  // 旧对象形状（{name} 或 {from,to}）兼容；名字经 HTML 转义。
  const legacy = loadUsageRenderer({ n: 2, buckets: [], avoid: [{ name: '上午' }, { from: 9, to: 11 }, { name: '<b>x</b>' }] });
  legacy.ctx.renderUsage();
  await tick();
  const legacyHtml = legacy.elems['#usageTiming'].innerHTML;
  assert.match(legacyHtml, /要避开的时段：上午、9:00-11:00、&lt;b&gt;x&lt;\/b&gt;/);
  assert.ok(!legacyHtml.includes('要避开的时段：上午、9:00-11:00、<b>'), 'avoid 文本必须转义，不注入 HTML');

  // 没有 avoid 时不显示该段。
  const none = loadUsageRenderer({ n: 1, buckets: [{ name: '下午', well: 1, poor: 0 }], avoid: [] });
  none.ctx.renderUsage();
  await tick();
  assert.match(none.elems['#usageTiming'].innerHTML, /已收到 1 条反馈/);
  assert.doesNotMatch(none.elems['#usageTiming'].innerHTML, /要避开的时段/);
});

// ── 4. 记忆确认后刷新 page-memory ────────────────────────────────────────────────
test('记忆确认「进记忆」成功后调用 __tmRefreshMain(["page-memory"])（不再误传 memory 导致列表不重绘）', async () => {
  const memSrc = readSource('public/js/tomorrow-memory.js');
  const marker = '/* One item at a time, only when requested. No background write or bulk approval. */';
  const start = memSrc.indexOf(marker);
  assert.ok(start > 0, 'reviewMemory IIFE 锚点缺失');
  const iife = memSrc.slice(start);

  const makeNode = () => ({
    id: '', textContent: '', innerHTML: '', hidden: false, disabled: false, onclick: null,
    attrs: {}, modalOpen: false,
    setAttribute(k, v) { this.attrs[k] = String(v); },
    showModal() { this.modalOpen = true; },
    close() { this.modalOpen = false; },
  });
  const ids = ['reviewMemory', 'memoryReview', 'reviewText', 'reviewStatus', 'reviewSave', 'reviewNext', 'reviewClose'];
  const els = Object.fromEntries(ids.map((id) => [id, Object.assign(makeNode(), { id })]));
  const events = [];
  const refreshed = [];
  const document = {
    getElementById: (id) => (Object.prototype.hasOwnProperty.call(els, id) ? els[id] : null),
    dispatchEvent: (ev) => { events.push(ev && ev.type); return true; },
  };
  const window = { __tmRefreshMain: (pages) => { refreshed.push(pages); } };
  class Event { constructor(type) { this.type = type; } }

  const calls = [];
  let extractGets = 0;
  const apiSend = async (method, route, body) => {
    calls.push({ method, route, body });
    if (method === 'GET' && route === '/api/tomorrow/extract?limit=100') {
      extractGets += 1;
      if (extractGets === 1) {
        return { ok: true, data: { items: [
          { id: 'cand-1', at: '2026-12-18T01:00:00.000Z', type: 'fact', requiresConfirmation: true, nonStatement: false, text: '我喜欢乌龙茶' },
          { id: 'cand-taboo', at: '2026-12-18T01:00:00.000Z', type: 'taboo', requiresConfirmation: true, nonStatement: false, text: '别提香菜' },
        ] } };
      }
      return { ok: true, data: { items: [] } }; // 确认后待核对列表已不含该条
    }
    if (method === 'PATCH' && route === '/api/tomorrow/extract') {
      assert.equal(body.batch[0].id, 'cand-1');
      assert.equal(body.batch[0].at, '2026-12-18T01:00:00.000Z');
      assert.equal(body.batch[0].decision, 'ack');
      return { ok: true, data: { results: [{ ok: true, status: 'done' }] } };
    }
    if (method === 'GET' && route === '/api/tomorrow/memory?scope=global') {
      return { ok: true, data: { items: [{ factId: 'f-1', text: '我喜欢乌龙茶' }] } }; // 事实已落库
    }
    throw new Error('unexpected apiSend ' + method + ' ' + route);
  };

  const ctx = vm.createContext({ document, window, apiSend, Event, console, Promise, setTimeout, clearTimeout });
  vm.runInContext(iife, ctx);

  await els.reviewMemory.onclick();
  assert.equal(els.memoryReview.modalOpen, true);
  assert.equal(els.reviewStatus.textContent, '1 / 1', '只列需要确认的非禁忌条目');
  assert.equal(els.reviewText.textContent, '我喜欢乌龙茶');

  await els.reviewSave.onclick();
  assert.equal(els.reviewStatus.textContent, '已保存到记忆。');
  assert.ok(events.includes('tomorrow:data-changed'), '确认成功后广播数据变化');
  assert.deepEqual(JSON.parse(JSON.stringify(refreshed)), [['page-memory']], '刷新参数必须是 page-memory（fetchMainChain 的 page id）；旧值 ["memory"] 不会重绘');
  assert.ok(calls.some((c) => c.method === 'PATCH' && c.route === '/api/tomorrow/extract'), '确实发起确认 PATCH');
  assert.ok(!refreshed.flat().includes('memory'), '不得再传裸 memory');
});

// ── 5. 资源库 x9：前端库函数 + 真实 core TomorrowAPI + 真实 x9 route/store ─────────────
function createClassicCoreApi(handler) {
  const noop = () => {};
  function mkEl() {
    return {
      tagName: 'DIV', children: [], style: { setProperty: noop, removeProperty: noop }, dataset: {}, hidden: false, disabled: false,
      value: '', innerHTML: '', textContent: '', scrollTop: 0, scrollHeight: 0,
      classList: { add: noop, remove: noop, toggle: () => false, contains: () => false },
      setAttribute: noop, getAttribute: () => null, removeAttribute: noop, addEventListener: noop, removeEventListener: noop,
      appendChild(c) { return c; }, insertBefore(c) { return c; }, remove: noop, focus: noop, click: noop,
      querySelector: () => mkEl(), querySelectorAll: () => [], closest: () => null,
      getBoundingClientRect: () => ({ width: 0, height: 0, left: 0, top: 0 }), before: noop, after: noop, replaceWith: noop, contains: () => false,
    };
  }
  const doc = {
    documentElement: mkEl(), body: mkEl(), head: mkEl(), activeElement: null, hidden: false, visibilityState: 'visible',
    querySelector: () => mkEl(), querySelectorAll: () => [], getElementById: () => mkEl(),
    createElement: () => mkEl(), createTextNode: (t) => ({ textContent: t }), createComment: () => mkEl(), createDocumentFragment: () => mkEl(),
    addEventListener: noop, removeEventListener: noop,
  };
  const lsData = {};
  const storage = { getItem: (k) => (Object.prototype.hasOwnProperty.call(lsData, k) ? lsData[k] : null), setItem: (k, v) => { lsData[k] = String(v); }, removeItem: (k) => { delete lsData[k]; } };
  const jsonResponse = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
  const wrappedFetch = async (url, opts = {}) => {
    const u = String(url);
    if (u.endsWith('/api/tomorrow/session')) return jsonResponse({ token: TOKEN });
    return handler(u, opts || {});
  };
  const win = {
    TOMORROW_API_BASE: '', matchMedia: () => ({ matches: false, addEventListener: noop, addListener: noop }), addEventListener: noop, removeEventListener: noop,
    scrollTo: noop, localStorage: storage, document: doc, navigator: {}, location: { href: 'https://fixture.test/' }, setTimeout, clearTimeout, setInterval, clearInterval,
  };
  const sandbox = { console, document: doc, localStorage: storage, window: win, URL, TextEncoder, TextDecoder, setTimeout, clearTimeout, setInterval, clearInterval, fetch: wrappedFetch, AbortController, Promise, Blob, crypto: globalThis.crypto };
  win.window = win; Object.assign(win, { console, URL, TextEncoder, TextDecoder, AbortController, fetch: wrappedFetch, Promise });
  vm.runInNewContext(readSource('public/js/tomorrow-core.js'), sandbox);
  return win.TomorrowAPI;
}

async function x9RouteFetch(url, opts = {}) {
  const method = String(opts.method || 'GET').toUpperCase();
  if (!String(url).startsWith('/api/tomorrow/x9')) {
    return new Response(JSON.stringify({ object: 'error', code: 'fixture.not_found' }), { status: 404, headers: { 'content-type': 'application/json' } });
  }
  const req = new Request('http://local' + url, { method, headers: opts.headers || {}, body: opts.body });
  if (method === 'GET') return x9Route.GET(req);
  if (method === 'POST') return x9Route.POST(req);
  if (method === 'DELETE') return x9Route.DELETE(req);
  return new Response(JSON.stringify({ object: 'error', code: 'fixture.method' }), { status: 405, headers: { 'content-type': 'application/json' } });
}

function makeLibraryHarness(api) {
  const toasts = [];
  const saved = [];
  let listBox = null;
  function makeNode(tag) {
    const node = {
      tagName: String(tag || 'div').toUpperCase(), id: '', children: [], parentNode: null, className: '', _html: '', textContent: '', disabled: false,
      style: {}, _listeners: {}, _parts: null,
      setAttribute() {}, getAttribute() { return null; },
      addEventListener(type, fn) { (this._listeners[type] || (this._listeners[type] = [])).push(fn); },
      appendChild(child) { this.children.push(child); child.parentNode = this; return child; },
      remove() {},
      click() { if (this.disabled) return; (this._listeners.click || []).slice().forEach((fn) => fn.call(this, { target: this })); },
    };
    Object.defineProperty(node, 'innerHTML', { get() { return this._html; }, set(v) { this._html = String(v); if (this === listBox) this.children = []; } });
    return node;
  }
  listBox = makeNode('div');
  const document = { createElement: (tag) => makeNode(tag), getElementById: (id) => (id === 'libraryList' ? listBox : null), querySelector: () => null };
  function $(sel, root) {
    if (!root) return sel === '#libraryList' ? listBox : null;
    if (!root._parts) root._parts = {};
    if (!root._parts[sel]) root._parts[sel] = makeNode(sel === 'button' ? 'button' : 'span');
    return root._parts[sel];
  }
  const S = { library: [], vizPages: [] };
  const chatSrc = readSource('public/js/tomorrow-chat.js');
  const fnNames = ['x9Time', 'x9Text', 'x9Post', 'x9Fetch', 'addToLibrary', 'x9LocalRemoteIds', 'x9DeleteLibraryIds', 'x9RemoveLocalLibrary',
    'x9LibraryDeleteFailed', 'x9DeleteLocalItem', 'x9DeleteRemoteItem', 'x9LibraryCard', 'renderLibrary'];
  const prelude = [
    'var X9 = { activities: [], ideas: [], library: [] };',
    'var x9Fetching = null;',
    'var x9LibraryError = false;',
    'var x9PendingLibrary = {};',
  ].join('\n');
  const ctx = vm.createContext({
    console, Promise, setTimeout, clearTimeout, encodeURIComponent, document, $, S,
    TomorrowAPI: api,
    save: () => { saved.push(JSON.stringify(S.library)); },
    showToast: (msg) => { toasts.push(String(msg)); },
    logActivity: () => {},
    apiOn: () => true,
    relTime: (t) => 't:' + t,
    renderActivity: () => {},
    renderIdeas: () => {},
  });
  vm.runInContext(prelude + '\n' + fnNames.map((n) => fnSource(chatSrc, n)).join('\n'), ctx);
  return {
    ctx, S, listBox, toasts, saved,
    libraryCards: () => listBox.children.filter((c) => String(c.className).indexOf('lib-card') >= 0),
    serverLibrary: () => {
      const r = x9StoreMod.defaultX9Store().getX9('demo-operator');
      return r.ok ? r.library : null;
    },
  };
}

test('资源库 x9：新增记下服务端 id → UI 删除走真实 DELETE /api/tomorrow/x9 → 刷新不复活；删除失败保留本地并提示，重试才删', async () => {
  try { fs.rmSync(X9_PATH, { force: true }); } catch { /* ignore */ }
  const api = createClassicCoreApi(x9RouteFetch);
  const h = makeLibraryHarness(api);

  h.ctx.addToLibrary('msg', '收藏一');
  h.ctx.addToLibrary('card', '收藏二');
  await waitFor(() => h.S.library.length === 2 && h.S.library.every((it) => it.x9Id), 'POST 回包后记下 x9Id');
  assert.ok(h.S.library.every((it) => /^x9-/.test(it.x9Id)), '本机收藏记下服务端真实 x9 id');
  assert.deepEqual((h.serverLibrary() || []).map((x) => x.text).sort(), ['收藏一', '收藏二'].sort(), '真实 x9 store 已落库两条');

  h.ctx.renderLibrary();
  let cards = h.libraryCards();
  assert.equal(cards.length, 2, '本机两条 + 远端同两条合并为 2 张，不重复渲染');
  assert.ok(cards.every((c) => c._parts && c._parts.button), '本机收藏卡片都有删除按钮');

  // 1) 通过 UI 删除「收藏一」→ 真实 DELETE 成功后本地与后端都消失。
  const card1 = cards.find((c) => c._parts['.lib-tx'].textContent === '收藏一');
  assert.ok(card1);
  card1._parts.button.click();
  await waitFor(() => h.S.library.length === 1 && h.S.library[0].text === '收藏二' && h.toasts.includes('已从资源库删除'), '真实 DELETE 成功并移除本机');
  assert.deepEqual((h.serverLibrary() || []).map((x) => x.text), ['收藏二'], '后端记录已真实删除（不是只删本机 S.library）');

  // 2) 模拟刷新重新拉取后端：已删的「收藏一」不得复活。
  await h.ctx.x9Fetch();
  h.ctx.renderLibrary();
  cards = h.libraryCards();
  assert.deepEqual(cards.map((c) => c._parts['.lib-tx'].textContent), ['收藏二'], '刷新后只有未删的「收藏二」，已删的不复活');

  // 3) 后端删除失败（存储损坏 → DELETE 503）：保留本地 + 错误提示 + 按钮可重试，不假装删成功。
  const goodRaw = fs.readFileSync(X9_PATH, 'utf8');
  fs.writeFileSync(X9_PATH, '{broken');
  try {
    cards[0]._parts.button.click();
    await waitFor(() => h.toasts.some((t) => /没删成/.test(t)), '删除失败提示');
    assert.equal(h.S.library.length, 1, '删除失败不得移除本地收藏');
    assert.equal(h.S.library[0].text, '收藏二');
    assert.equal(cards[0]._parts.button.disabled, false, '失败后按钮恢复可点，便于重试');
    assert.ok(!h.toasts.includes('已从资源库删除') || h.toasts.filter((t) => t === '已从资源库删除').length === 1, '失败不得再提示已删除');
  } finally {
    fs.writeFileSync(X9_PATH, goodRaw);
  }

  // 4) 恢复后重试：真正删掉后端，本地清空，显示正常空态。
  cards[0]._parts.button.click();
  await waitFor(() => h.S.library.length === 0 && h.libraryCards().length === 0, '重试删除成功');
  assert.equal((h.serverLibrary() || []).length, 0, '重试后后端记录为空');
  await waitFor(() => h.listBox.children.some((c) => String(c.innerHTML).includes('还没有收藏')), '删空后显示正常空态');
});

test('资源库 x9：远端只读收藏可删；无 x9Id 旧条目只删本机不猜远端、远端记录仍存在并单独显示；读失败保留旧数据可重试', async () => {
  try { fs.rmSync(X9_PATH, { force: true }); } catch { /* ignore */ }
  const api = createClassicCoreApi(x9RouteFetch);
  const h = makeLibraryHarness(api);
  const postRemote = async (text) => {
    const r = await call(await x9Route.POST(mk('POST', '/api/tomorrow/x9', { body: { kind: 'library', text } })));
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.ok, true);
    return r.body.item;
  };

  // 1) 仅有远端记录（不经本机 addToLibrary）：以前是只读卡、无法从 UI 删除；现在带删除按钮并真删后端。
  await postRemote('远端收藏');
  await h.ctx.x9Fetch();
  h.ctx.renderLibrary();
  let cards = h.libraryCards();
  assert.equal(cards.length, 1);
  assert.equal(cards[0]._parts['.lib-tx'].textContent, '远端收藏');
  assert.ok(cards[0]._parts.button, '远端收藏条目也应有删除按钮');
  cards[0]._parts.button.click();
  await waitFor(() => h.ctx.X9.library.length === 0 && h.libraryCards().length === 0 && h.toasts.includes('已从资源库删除'), '远端条目删除成功');
  assert.equal((h.serverLibrary() || []).length, 0, '远端记录已真实删除');
  assert.equal(h.S.library.length, 0);

  // 2) 旧本机条目（补丁前没有 x9Id）：不按同文案 + 时间窗猜远端；删除只删本机副本、不调 DELETE，
  //    远端记录仍存在并作为独立卡片显示（claimed 只认显式 x9Id，不做模糊占位）。
  const remote2 = await postRemote('旧本机收藏');
  h.S.library = [{ id: 'lib-legacy-1', kind: 'msg', text: '旧本机收藏', at: Date.parse(remote2.createdAt) + 55 }];
  await h.ctx.x9Fetch();
  h.ctx.renderLibrary();
  cards = h.libraryCards();
  assert.equal(cards.length, 2, '无 x9Id 旧条目不做模糊合并：本机副本与远端记录分别显示');
  assert.ok(cards.every((c) => c._parts['.lib-tx'].textContent === '旧本机收藏'));
  assert.deepEqual((h.serverLibrary() || []).map((x) => x.id), [remote2.id]);
  const successToastCount = h.toasts.filter((t) => t === '已从资源库删除').length;
  cards[0]._parts.button.click();
  await waitFor(() => h.S.library.length === 0 && h.toasts.some((t) => /已从本机删除/.test(t)), '旧条目只删本机副本并明确提示');
  const localOnlyToast = h.toasts.find((t) => /已从本机删除/.test(t));
  assert.match(localOnlyToast, /云端若有同名收藏会单独列出，可再点删除/, '旧条目删除提示要说清云端未删、可单独再删');
  assert.equal(h.toasts.filter((t) => t === '已从资源库删除').length, successToastCount, '未删远端不得提示「已从资源库删除」');
  assert.equal(h.ctx.X9.library.length, 1, '删除旧本机条目不得动远端缓存记录');
  assert.deepEqual((h.serverLibrary() || []).map((x) => x.id), [remote2.id], '删除旧本机条目不得调 DELETE 删远端记录');
  assert.equal(h.libraryCards().length, 1, '旧本机条目删掉后，云端记录仍作为独立卡片留在列表');
  assert.equal(h.libraryCards()[0]._parts['.lib-tx'].textContent, '旧本机收藏');
  // 远端这张独立卡片仍可再点删除（走真实 DELETE）。
  h.libraryCards()[0]._parts.button.click();
  await waitFor(() => h.ctx.X9.library.length === 0 && h.libraryCards().length === 0, '云端记录可单独删除');
  assert.equal((h.serverLibrary() || []).length, 0, '用户再点删除后远端记录才真正删除');

  // 2b) 本机记着 x9Id 但服务端已不存在（DELETE 404）：视为已删并清掉本地，不能卡死在「删不掉」。
  h.S.library = [{ id: 'lib-ghost', kind: 'msg', text: '服务端已没有', at: Date.now(), x9Id: 'x9-does-not-exist' }];
  h.ctx.renderLibrary();
  cards = h.libraryCards();
  assert.equal(cards.length, 1);
  cards[0]._parts.button.click();
  await waitFor(() => h.S.library.length === 0 && !h.libraryCards().length, '404 视为已删并清本地');
  assert.ok(h.toasts.includes('已从资源库删除'));

  // 3) x9 读失败：保留本地可见 + 诚实提示（不再静默当空），提示可重试；恢复后重试清除提示。
  h.S.library = [{ id: 'lib-local-1', kind: 'msg', text: '本机未同步', at: Date.now() }];
  const goodRaw = fs.readFileSync(X9_PATH, 'utf8');
  fs.writeFileSync(X9_PATH, '{broken');
  try {
    const ok = await h.ctx.x9Fetch();
    assert.equal(ok, false, 'x9 读失败返回 false');
    h.ctx.renderLibrary();
    const note = h.listBox.children.find((c) => String(c.className).includes('lib-sync-note'));
    assert.ok(note, 'x9 读失败必须有诚实提示');
    assert.match(note.textContent, /资源库同步没读全/);
    assert.equal(h.libraryCards().length, 1, '读失败仍保留本机收藏可见');
    assert.equal(h.libraryCards()[0]._parts['.lib-tx'].textContent, '本机未同步');
    const retry = note.children.find((c) => c.id === 'libSyncRetry');
    assert.ok(retry, '读失败提示应有重试按钮');
    fs.writeFileSync(X9_PATH, goodRaw);
    retry.click();
    await waitFor(() => !h.listBox.children.some((c) => String(c.className).includes('lib-sync-note')), '重试读取成功后清除错误提示');
    assert.equal(h.libraryCards().length, 1, '读恢复后本机收藏仍在');
  } finally {
    fs.writeFileSync(X9_PATH, goodRaw);
  }
});

// GPT 三轮复审 P1-A 真实回归：同文案 A（已绑定 x9Id）与 B（未绑定）相隔约 5 秒，删 B 不得误删 A 的远端记录。
test('资源库 x9 GPT 场景：A 刚收藏拿到 x9Id、B 同文案未绑定且相隔 5 秒；删 B 不得 DELETE A，A 仍显示且之后可删', async () => {
  try { fs.rmSync(X9_PATH, { force: true }); } catch { /* ignore */ }
  const deleteCalls = [];
  const api = createClassicCoreApi(async (url, opts = {}) => {
    const method = String(opts.method || 'GET').toUpperCase();
    if (method === 'DELETE') deleteCalls.push(String(url));
    return x9RouteFetch(url, opts);
  });
  const h = makeLibraryHarness(api);

  // A：通过真实收藏入口新增，POST 回包后拿到自己的 x9Id → 远端只有 A 这一条记录。
  h.ctx.addToLibrary('msg', '同一句收藏');
  await waitFor(() => h.S.library.length === 1 && h.S.library[0].x9Id, 'A 收藏拿到 x9Id');
  const a = h.S.library[0];
  const serverAfterA = h.serverLibrary();
  assert.equal(serverAfterA.length, 1);
  const remoteAId = serverAfterA[0].id;
  assert.equal(a.x9Id, remoteAId, 'A 显式绑定远端记录');

  // B：同文案、没有 x9Id 的旧本机条目，时间比 A 晚约 5 秒（旧实现按同文案 + 60s 最近一条会误配到 A 并 DELETE 它）。
  h.S.library.push({ id: 'lib-legacy-b', kind: 'msg', text: '同一句收藏', at: a.at + 5000 });
  h.ctx.renderLibrary();
  let cards = h.libraryCards();
  assert.equal(cards.length, 2, 'A、B 两条本机收藏都显示；已绑定的远端 A 不重复渲染成第 3 张');
  assert.equal(deleteCalls.length, 0, '渲染/收藏不得发 DELETE');

  // 删 B（第 2 张，未绑定）：只能删本机副本并提示，绝不能有 DELETE 请求。
  cards[1]._parts.button.click();
  await waitFor(() => h.S.library.length === 1 && h.S.library[0].id === a.id && h.toasts.some((t) => /已从本机删除/.test(t)), 'B 只删本机并提示');
  assert.equal(deleteCalls.length, 0, '删未绑定的 B 不得调用 DELETE（旧实现会删掉 A 的远端记录）');
  assert.match(h.toasts.find((t) => /已从本机删除/.test(t)), /云端若有同名收藏会单独列出，可再点删除/);
  assert.deepEqual((h.serverLibrary() || []).map((x) => x.id), [remoteAId], 'A 的远端记录未被误删');
  assert.deepEqual(JSON.parse(JSON.stringify(h.ctx.X9.library.map((x) => x.id))), [remoteAId], 'A 的远端缓存仍在');

  // A 仍显示且可正常删除；此时才第一次发 DELETE，且 id 是 A 自己显式绑定的 remoteAId。
  cards = h.libraryCards();
  assert.equal(cards.length, 1, '删 B 后 A 仍显示（B 已删；远端 A 被 A 认领不重复）');
  assert.equal(cards[0]._parts['.lib-tx'].textContent, '同一句收藏');
  cards[0]._parts.button.click();
  await waitFor(() => h.S.library.length === 0 && h.ctx.X9.library.length === 0, 'A 之后可正常删除');
  assert.equal(deleteCalls.length, 1, '删 A 才调用一次 DELETE');
  assert.ok(deleteCalls[0].includes('kind=library') && deleteCalls[0].includes(encodeURIComponent(remoteAId)), 'DELETE 的 id 必须是 A 自己显式绑定的 remoteAId');
  assert.equal((h.serverLibrary() || []).length, 0, 'A 的远端记录此时才被删除');
  assert.ok(h.toasts.includes('已从资源库删除'));
});

// 同一 remote 不能被多条本地条目认领：重复绑定条目只删本机，不误删远端；首条绑定条目仍可正常删。
test('资源库 x9：同一 remote 只归首条显式绑定条目认领；重复绑定条目不隐藏远端、不调 DELETE 误删', async () => {
  try { fs.rmSync(X9_PATH, { force: true }); } catch { /* ignore */ }
  const deleteCalls = [];
  const api = createClassicCoreApi(async (url, opts = {}) => {
    const method = String(opts.method || 'GET').toUpperCase();
    if (method === 'DELETE') deleteCalls.push(String(url));
    return x9RouteFetch(url, opts);
  });
  const h = makeLibraryHarness(api);
  h.ctx.addToLibrary('msg', '共享绑定');
  await waitFor(() => h.S.library.length === 1 && h.S.library[0].x9Id, 'A 显式绑定');
  const a = h.S.library[0];
  // 异常数据：第二条本机条目带着与 A 相同的 x9Id；它不应再认领/删除同一条远端记录。
  h.S.library.push({ id: 'lib-dup', kind: 'msg', text: '共享绑定', at: a.at + 100, x9Id: a.x9Id });
  await h.ctx.x9Fetch();
  h.ctx.renderLibrary();
  let cards = h.libraryCards();
  assert.equal(cards.length, 2, '两条本机条目都显示；同一条远端只被首条认领，不重复渲染也不隐藏成一条');

  cards[1]._parts.button.click();
  await waitFor(() => h.S.library.length === 1 && h.S.library[0].id === a.id && h.toasts.some((t) => /已从本机删除/.test(t)), '重复绑定条目只删本机');
  assert.equal(deleteCalls.length, 0, '同一 remote 不匹配多条本地：重复绑定条目不调 DELETE');
  assert.deepEqual((h.serverLibrary() || []).map((x) => x.id), [a.x9Id], '远端记录未误删');
  assert.equal(h.ctx.X9.library.length, 1);

  cards = h.libraryCards();
  assert.equal(cards.length, 1, '首条绑定条目仍显示');
  cards[0]._parts.button.click();
  await waitFor(() => h.S.library.length === 0 && h.ctx.X9.library.length === 0, '首条绑定条目可正常删除');
  assert.equal(deleteCalls.length, 1, '只有首条绑定条目删除时才发一次 DELETE');
  assert.ok(deleteCalls[0].includes(encodeURIComponent(a.x9Id)));
  assert.equal((h.serverLibrary() || []).length, 0);
});
