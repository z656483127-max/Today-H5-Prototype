// notifications-ui.test.mjs —— task-121（GPT P2-4）：通知铃铛读取/补收失败可见提示、退避/重试、旧读口兜底与错误脱敏。
// 隔离 unit：vm 里加载真实 public/tomorrow-notifications.js（不启浏览器/服务/联网），最小 DOM + 可控 TomorrowAPI.getResult。
// 覆盖：
//   1) 首次加载：inbox 503 + 旧 /notifications 失败 → 可见错误+重试（不显示「暂时没有到点提醒」假空）、
//      铃铛可见失败标记、连续失败退避 60s→120s、错误文本/DOM 属性脱敏（不含原始错误/路径/owner/JSON/堆栈）；
//   2) 已加载旧列表后同步失败：保留旧列表 + 可见「同步失败/可能不是最新」+ 重试；重试成功后清错误并刷新列表；
//   3) inbox 失败但旧接口成功：显示旧通道数据但标记「同步不完整/备用通道/可能不是最新」+ 重试，不冒充最新；主读口恢复后清除；
//   4) 旧接口返回空列表 / 200 畸形响应不伪装「没有提醒」；正常 200 空列表仍显示正常空态；
//   5) 已加载空列表后同步失败：不显示「暂时没有到点提醒」；恢复后正常显示。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { setImmediate as tick } from 'node:timers/promises';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SOURCE_PATH = path.join(ROOT, 'public', 'tomorrow-notifications.js');
const SOURCE = fs.readFileSync(SOURCE_PATH, 'utf8');
const INBOX_PATH = '/api/tomorrow/views/inbox?limit=50';
const LEGACY_PATH = '/api/tomorrow/notifications?limit=50';
const flush = () => tick();

// 含内部细节的错误响应：前端任何可见文本/属性都不得回显这些内容。
const LEAK_MARKERS = [
  'corrupt', 'work_notifications', 'work-notifications', '/srv/secret', 'owner', 'alice', 'stack',
  'JSON', 'internal_error', 'demo.storage_error', '第 1 条记录', 'raw-body', 'Error:',
];
const INBOX_503 = {
  ok: false, status: 503,
  data: { object: 'error', code: 'demo.storage_error', message: '通知存储文件损坏（第 1 条记录：fireAt 缺失） /srv/secret/work-notifications.json owner=alice\n    at stack', error: 'Error: corrupt raw-body' },
};
const LEGACY_500 = {
  ok: false, status: 500,
  data: { object: 'error', code: 'internal_error', message: '内部错误 /srv/secret/owner=alice raw-body {"version":1,"items":[]} Error: stack' },
};

const ITEM_A = { id: 'ntf-a', kind: 'reminder', title: '晨会提醒', text: '提前 15 分钟提醒：晨会', fireAt: '2026-12-18T01:00:00.000Z', seenAt: null };
const ITEM_B = { id: 'ntf-b', kind: 'task_due', title: '交房租', text: '到点提醒：交房租', fireAt: '2026-12-18T02:00:00.000Z', seenAt: null };
const ITEM_C = { id: 'ntf-c', kind: 'routine', title: '吃药', text: '定时任务到点：吃药', fireAt: '2026-12-18T03:00:00.000Z', seenAt: '2026-12-18T03:05:00.000Z' };

const inboxOk = (items) => ({
  ok: true, status: 200,
  data: { object: 'inbox-view', schemaVersion: 1, items, total: items.length, unread: items.filter((x) => !x.seenAt).length, serverNow: '2026-12-18T04:00:00.000Z' },
});
const legacyOk = (items) => ({
  ok: true, status: 200,
  data: { object: 'list', items, total: items.length, unread: items.filter((x) => !x.seenAt).length, serverNow: '2026-12-18T04:00:00.000Z' },
});

function makeNode(tag) {
  const listeners = Object.create(null);
  const attrs = Object.create(null);
  const node = {
    tagName: String(tag || 'div').toUpperCase(),
    className: '', _text: '', _innerHTML: '', children: [], parentNode: null,
    hidden: false, type: '', title: '', style: {}, dataset: {},
    get textContent() { return this._text; },
    set textContent(v) { this._text = v == null ? '' : String(v); },
    get innerHTML() { return this._innerHTML; },
    set innerHTML(v) { this._innerHTML = String(v); },
    get firstChild() { return this.children[0] || null; },
    appendChild(child) { child.parentNode = this; this.children.push(child); return child; },
    removeChild(child) {
      const i = this.children.indexOf(child);
      if (i >= 0) { this.children.splice(i, 1); child.parentNode = null; }
      return child;
    },
    setAttribute(k, v) { attrs[k] = String(v); if (k === 'class') this.className = String(v); },
    getAttribute(k) { return Object.hasOwn(attrs, k) ? attrs[k] : null; },
    hasAttribute(k) { return Object.hasOwn(attrs, k); },
    removeAttribute(k) { delete attrs[k]; },
    addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
    dispatchEvent(type, ev) { for (const fn of (listeners[type] || []).slice()) fn(ev || { target: this }); },
    click() { this.dispatchEvent('click', { target: this }); },
    focus() {}, scrollIntoView() {},
    querySelector() { return null; },
    querySelectorAll() { return []; },
  };
  node.classList = {
    contains(cls) { return String(node.className || '').split(/\s+/).includes(cls); },
    add(cls) { if (!this.contains(cls)) node.className = (String(node.className || '') + ' ' + cls).trim(); },
    remove(cls) { node.className = String(node.className || '').split(/\s+/).filter((x) => x && x !== cls).join(' '); },
    toggle(cls, force) {
      const on = force === undefined ? !this.contains(cls) : !!force;
      if (on) this.add(cls); else this.remove(cls);
      return on;
    },
  };
  return node;
}

function walk(node, visit) {
  if (!node) return;
  visit(node);
  for (const child of node.children || []) walk(child, visit);
}
function nodeText(node) {
  let out = node && node.textContent ? node.textContent : '';
  for (const child of (node && node.children) || []) out += '\n' + nodeText(child);
  return out;
}
function hasClass(node, cls) { return String((node && node.className) || '').split(/\s+/).includes(cls); }
function findClass(root, cls) {
  let found = null;
  walk(root, (n) => { if (!found && hasClass(n, cls)) found = n; });
  return found;
}

// 最小 DOM + 可控 API 的铃铛测试环境：getResult 走传入 handler；poll 的定时器完全由测试手动推进。
function createHarness(handler) {
  const calls = [];
  const timers = new Map();
  let timerSeq = 0;
  const storage = new Map();
  const windowListeners = Object.create(null);
  const documentListeners = Object.create(null);
  const body = makeNode('body');
  const document = {
    readyState: 'complete',
    hidden: false,
    body,
    activeElement: null,
    createElement: (tag) => makeNode(tag),
    getElementById: () => null,
    querySelector: () => null,
    addEventListener(type, fn) { (documentListeners[type] = documentListeners[type] || []).push(fn); },
    removeEventListener() {},
  };
  const api = {
    base() { return ''; },
    getResult(apiPath) {
      calls.push(apiPath);
      let out;
      try { out = handler(apiPath, calls.length); }
      catch (error) { return Promise.reject(error); }
      return Promise.resolve(out);
    },
  };
  const sandbox = {
    document,
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => { storage.set(k, String(v)); },
      removeItem: (k) => { storage.delete(k); },
    },
    console,
    setTimeout(fn, ms) { const id = ++timerSeq; timers.set(id, { fn, ms }); return id; },
    clearTimeout(id) { timers.delete(id); },
    fetch() { return Promise.reject(new Error('unit test: network disabled')); },
    addEventListener(type, fn) { (windowListeners[type] = windowListeners[type] || []).push(fn); },
    removeEventListener() {},
    TomorrowAPI: api,
    __tmSessionToken: () => Promise.resolve(null),
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(SOURCE, sandbox, { filename: SOURCE_PATH });

  const harness = {
    window: sandbox,
    document,
    body,
    calls,
    timers,
    storage,
    entry: () => findClass(body, 'ntf-entry'),
    drawer: () => findClass(body, 'ntf-scrim'),
    banner: () => findClass(body, 'ntf-banner'),
    syncMark: () => findClass(harness.entry(), 'ntf-sync-mark'),
    drawerText: () => nodeText(harness.drawer()),
    allText: () => nodeText(body),
    attrDump: () => {
      const parts = [];
      walk(body, (n) => {
        for (const k of ['class', 'aria-label', 'title', 'data-sync', 'role']) {
          const v = n.getAttribute && n.getAttribute(k);
          if (v) parts.push(v);
        }
        if (n.title) parts.push(String(n.title));
      });
      return parts.join(' | ');
    },
    retry: () => findClass(harness.drawer(), 'ntf-retry'),
    notice: () => findClass(harness.drawer(), 'ntf-state'),
    delays: () => [...timers.values()].map((t) => t.ms),
    runNextTimer() {
      const first = timers.entries().next();
      assert.equal(first.done, false, '应有已排期的定时器');
      const [id, timer] = first.value;
      timers.delete(id);
      timer.fn();
      return timer.ms;
    },
  };
  return harness;
}

function assertNoLeak(h, label) {
  const surface = [h.allText(), h.attrDump()].join('\n');
  for (const marker of LEAK_MARKERS) {
    assert.equal(surface.includes(marker), false, (label || '') + ' 不得泄漏内部错误内容: ' + marker);
  }
}
function assertHealthy(h, label) {
  const entry = h.entry();
  assert.equal(entry.getAttribute('data-sync'), 'ok', (label || '') + ' 铃铛应为正常态');
  assert.equal(entry.classList.contains('ntf-entry-error'), false, (label || '') + ' 不应残留失败样式');
  assert.equal(h.syncMark().hidden, true, (label || '') + ' 失败标记应隐藏');
  assert.doesNotMatch(h.drawerText(), /同步失败|同步不完整|备用通道|可能不是最新/, (label || '') + ' 不应残留失败/降级文案');
  assert.equal(h.retry(), null, (label || '') + ' 恢复后不应有重试按钮');
}

test('首次加载 inbox 503 + 旧接口失败：可见错误+重试（非假空）、铃铛标记、退避 60s→120s、错误脱敏', async () => {
  const h = createHarness((apiPath) => (apiPath === INBOX_PATH ? INBOX_503 : LEGACY_500));
  await flush();

  assert.deepEqual(h.calls, [INBOX_PATH, LEGACY_PATH], '先读 inbox，失败后回落旧读口');
  assert.equal(h.entry().getAttribute('data-sync'), 'error', '铃铛应标记同步失败');
  assert.equal(h.entry().classList.contains('ntf-entry-error'), true);
  assert.match(h.entry().getAttribute('aria-label'), /同步失败.*重试/);
  assert.match(h.entry().title, /同步失败.*重试/);
  const mark = h.syncMark();
  assert.equal(mark.hidden, false, '铃铛可见失败标记应显示');
  assert.equal(mark.textContent, '!');

  // 连续失败退避：首次 60s；按排期的下一次失败后 120s（不新增请求路径）
  assert.deepEqual(h.delays(), [60000], '首次失败应退避 60s');
  assert.equal(h.runNextTimer(), 60000);
  await flush();
  assert.deepEqual(h.calls.slice(-2), [INBOX_PATH, LEGACY_PATH]);
  assert.deepEqual(h.delays(), [120000], '连续失败应翻倍退避到 120s');

  // 打开抽屉：可见失败 + 重试，不显示「暂时没有到点提醒」假空；不泄漏内部错误
  h.window.__tmOpenNotifications();
  await flush();
  const text = h.drawerText();
  assert.match(text, /提醒暂时读不到/, '应有明确失败提示');
  assert.match(text, /重试/, '应提供重试');
  assert.doesNotMatch(text, /暂时没有到点提醒/, '失败时不得伪装成空列表');
  assert.equal(h.notice().getAttribute('role'), 'alert');
  assert.equal(h.notice().getAttribute('data-sync'), 'error');
  assert.equal(h.drawer().getAttribute('data-sync'), 'error');
  assertNoLeak(h, '首次失败');

  // 点击重试 → 再走 inbox + 旧读口（仍失败则保持错误态）
  const before = h.calls.length;
  const retry = h.retry();
  assert.ok(retry, '应有重试按钮');
  retry.click();
  await flush();
  assert.equal(h.calls.length, before + 2, '重试应重新请求 inbox，并在失败时尝试旧读口');
  assert.deepEqual(h.calls.slice(-2), [INBOX_PATH, LEGACY_PATH]);
  assert.match(h.drawerText(), /提醒暂时读不到/);
  assertNoLeak(h, '重试仍失败');
});

test('已加载旧列表后同步失败：保留旧列表 + 可见错误/重试且不称最新；重试成功清除错误并刷新', async () => {
  let phase = 'ok';
  const h = createHarness((apiPath) => {
    if (phase === 'ok') return apiPath === INBOX_PATH ? inboxOk([ITEM_A]) : legacyOk([ITEM_A]);
    if (phase === 'fail') return apiPath === INBOX_PATH ? INBOX_503 : LEGACY_500;
    return apiPath === INBOX_PATH ? inboxOk([ITEM_A, ITEM_B, ITEM_C]) : legacyOk([ITEM_A]);
  });
  await flush();
  h.window.__tmOpenNotifications();
  await flush();
  assert.match(h.drawerText(), /晨会提醒/);
  assert.doesNotMatch(h.drawerText(), /同步失败|暂时没有到点提醒/);
  assertHealthy(h, '初始正常');

  // 同步失败：旧列表不丢，但明确提示是上次的提醒、可能不是最新，并给重试
  phase = 'fail';
  h.window.__tmPollNotifications();
  await flush();
  let text = h.drawerText();
  assert.match(text, /晨会提醒/, '失败不得丢旧列表');
  assert.match(text, /同步失败/, '应有可见失败提示');
  assert.match(text, /上次的提醒/, '应标明是旧数据');
  assert.match(text, /可能不是最新/, '不得把旧数据当最新');
  assert.match(text, /重试/);
  assert.doesNotMatch(text, /暂时没有到点提醒/, '旧列表在时也不得伪装空');
  assert.equal(h.entry().getAttribute('data-sync'), 'error');
  assert.equal(h.syncMark().hidden, false);
  assertNoLeak(h, '已加载后失败');

  // 点击重试 → 主读口恢复成功：显示新列表、清除失败/标记/提示
  phase = 'recover';
  h.retry().click();
  await flush();
  text = h.drawerText();
  assert.match(text, /晨会提醒/);
  assert.match(text, /交房租/, '恢复后应展示新通知');
  assert.match(text, /吃药/);
  assert.doesNotMatch(text, /同步失败|上次的提醒|可能不是最新/);
  assertHealthy(h, '重试恢复后');
  assert.equal(h.entry().getAttribute('aria-label'), '到点提醒，2 条未读');
});

test('inbox 失败但旧读口成功：显示旧通道数据但标记同步不完整/可能不是最新+重试，不冒充最新；主读口恢复后清除', async () => {
  let primaryOk = false;
  const h = createHarness((apiPath) => {
    if (apiPath === INBOX_PATH) return primaryOk ? inboxOk([ITEM_A, ITEM_B]) : INBOX_503;
    return legacyOk([ITEM_C]);
  });
  await flush();
  assert.deepEqual(h.calls, [INBOX_PATH, LEGACY_PATH]);
  assert.equal(h.entry().getAttribute('data-sync'), 'stale', '旧读口兜底应标为降级/可能不是最新');
  assert.equal(h.entry().classList.contains('ntf-entry-stale'), true);
  assert.equal(h.syncMark().hidden, false);
  assert.match(h.entry().getAttribute('aria-label'), /可能不是最新.*重试/);

  h.window.__tmOpenNotifications();
  await flush();
  let text = h.drawerText();
  assert.match(text, /吃药/, '旧读口数据可先展示，不丢旧列表');
  assert.match(text, /同步不完整/);
  assert.match(text, /备用通道/);
  assert.match(text, /可能不是最新/);
  assert.match(text, /重试/);
  assert.doesNotMatch(text, /暂时没有到点提醒/);
  assert.equal(h.drawer().getAttribute('data-sync'), 'stale');
  assertNoLeak(h, '旧读口兜底');

  // 主读口恢复：重试后显示 inbox 的较新列表，清除降级提示/标记
  primaryOk = true;
  h.retry().click();
  await flush();
  text = h.drawerText();
  assert.match(text, /晨会提醒/);
  assert.match(text, /交房租/);
  assert.doesNotMatch(text, /吃药/, '主读口恢复后不应继续显示旧通道旧列表');
  assert.doesNotMatch(text, /同步不完整|备用通道|可能不是最新/);
  assertHealthy(h, '主读口恢复后');
});

test('inbox 200 但补收失败（degraded:true）：展示已保存提醒但提示「本次补收没有完成/可能不是最新」+重试，不冒充最新；恢复后清除', async () => {
  const inboxDegraded = (items) => {
    const result = inboxOk(items);
    result.data.degraded = true; // 服务端补收失败但读取成功时的安全降级标记（仅布尔，无内部错误）
    return result;
  };
  let healthy = false;
  const h = createHarness((apiPath) => {
    if (apiPath === INBOX_PATH) return healthy ? inboxOk([ITEM_A, ITEM_B]) : inboxDegraded([ITEM_A, ITEM_C]);
    return legacyOk([]);
  });
  await flush();
  assert.deepEqual(h.calls, [INBOX_PATH], '主读口 200 时不走旧读口');
  assert.equal(h.entry().getAttribute('data-sync'), 'stale', '补收失败应标为降级/可能不是最新');
  assert.equal(h.syncMark().hidden, false);
  assert.match(h.entry().getAttribute('aria-label'), /可能不是最新.*重试/);

  h.window.__tmOpenNotifications();
  await flush();
  let text = h.drawerText();
  assert.match(text, /晨会提醒/, '已保存的提醒仍展示，不丢列表');
  assert.match(text, /吃药/);
  assert.match(text, /同步不完整/);
  assert.match(text, /本次补收没有完成/);
  assert.match(text, /已保存的提醒/);
  assert.match(text, /可能不是最新/);
  assert.match(text, /重试/);
  assert.doesNotMatch(text, /暂时没有到点提醒/);
  assert.equal(h.drawer().getAttribute('data-sync'), 'stale');
  assertNoLeak(h, 'inbox 补收降级');

  // 补收恢复正常：重试后显示最新列表，清除降级提示/标记
  healthy = true;
  h.retry().click();
  await flush();
  text = h.drawerText();
  assert.match(text, /交房租/);
  assert.doesNotMatch(text, /吃药/);
  assert.doesNotMatch(text, /同步不完整|本次补收没有完成|已保存的提醒|可能不是最新/);
  assertHealthy(h, '补收恢复后');

  // 补收失败 + 列表为空：也不得显示「暂时没有到点提醒」假空
  healthy = false;
  const emptyH = createHarness((apiPath) => (apiPath === INBOX_PATH ? inboxDegraded([]) : legacyOk([])));
  await flush();
  emptyH.window.__tmOpenNotifications();
  await flush();
  assert.match(emptyH.drawerText(), /本次补收没有完成/);
  assert.match(emptyH.drawerText(), /暂时无法确认有没有到点提醒/);
  assert.match(emptyH.drawerText(), /重试/);
  assert.doesNotMatch(emptyH.drawerText(), /暂时没有到点提醒/);
  assert.equal(emptyH.entry().getAttribute('data-sync'), 'stale');
});

test('旧接口返回空列表或 200 畸形响应：不伪装「没有提醒」；正常 200 空列表仍显示正常空态', async () => {
  // inbox 失败 + 旧读口 200 空：空只是旧通道的空，不能当「真的没有提醒」
  {
    const h = createHarness((apiPath) => (apiPath === INBOX_PATH ? INBOX_503 : legacyOk([])));
    await flush();
    h.window.__tmOpenNotifications();
    await flush();
    assert.match(h.drawerText(), /同步不完整/);
    assert.match(h.drawerText(), /重试/);
    assert.doesNotMatch(h.drawerText(), /暂时没有到点提醒/, '旧通道空列表不得伪装成真没有提醒');
    assert.equal(h.entry().getAttribute('data-sync'), 'stale');
    assertNoLeak(h, '旧读口空列表');
  }
  // 200 但响应不是合法列表（错误信封/缺 items）→ 视为失败，不能 applyData 成空
  {
    const malformedInbox = { ok: true, status: 200, data: { object: 'error', code: 'demo.storage_error', message: 'corrupt /srv/secret/work-notifications.json owner=alice' } };
    const malformedLegacy = { ok: true, status: 200, data: { foo: 'bar', message: 'raw-body stack' } };
    const h = createHarness((apiPath) => (apiPath === INBOX_PATH ? malformedInbox : malformedLegacy));
    await flush();
    h.window.__tmOpenNotifications();
    await flush();
    assert.equal(h.entry().getAttribute('data-sync'), 'error');
    assert.match(h.drawerText(), /提醒暂时读不到|同步失败/);
    assert.match(h.drawerText(), /重试/);
    assert.doesNotMatch(h.drawerText(), /暂时没有到点提醒/, '畸形 200 不得被当成空列表');
    assertNoLeak(h, '畸形 200');
  }
  // 正常主读口 200 空：仍展示正常空态，不报错
  {
    const h = createHarness((apiPath) => (apiPath === INBOX_PATH ? inboxOk([]) : legacyOk([])));
    // 首次请求尚未返回时打开抽屉：读取中，不把「尚未加载」伪装成「没有提醒」
    h.window.__tmOpenNotifications();
    assert.match(h.drawerText(), /正在读取提醒/);
    assert.doesNotMatch(h.drawerText(), /暂时没有到点提醒/);
    await flush();
    assert.equal(h.entry().getAttribute('data-sync'), 'ok');
    assert.equal(h.syncMark().hidden, true);
    assert.match(h.drawerText(), /暂时没有到点提醒/);
    assert.doesNotMatch(h.drawerText(), /同步失败|同步不完整|重试/);
    assert.equal(h.retry(), null);
  }
});

test('已加载空列表后同步失败：不显示「暂时没有到点提醒」假空；恢复后正常显示新提醒', async () => {
  let phase = 'empty';
  const h = createHarness((apiPath) => {
    if (phase === 'empty') return apiPath === INBOX_PATH ? inboxOk([]) : legacyOk([]);
    if (phase === 'fail') return apiPath === INBOX_PATH ? INBOX_503 : LEGACY_500;
    return apiPath === INBOX_PATH ? inboxOk([ITEM_A]) : legacyOk([ITEM_A]);
  });
  await flush();
  h.window.__tmOpenNotifications();
  await flush();
  assert.match(h.drawerText(), /暂时没有到点提醒/, '健康空列表仍显示正常空态');
  assertHealthy(h, '健康空');

  phase = 'fail';
  h.window.__tmPollNotifications();
  await flush();
  const failText = h.drawerText();
  assert.match(failText, /同步失败/);
  assert.match(failText, /暂时无法确认有没有新提醒/);
  assert.match(failText, /重试/);
  assert.doesNotMatch(failText, /暂时没有到点提醒/, '同步失败时不得显示假空');
  assert.equal(h.entry().getAttribute('data-sync'), 'error');
  assert.equal(h.syncMark().hidden, false);
  assertNoLeak(h, '空列表后失败');

  phase = 'recover';
  h.retry().click();
  await flush();
  assert.match(h.drawerText(), /晨会提醒/);
  assert.doesNotMatch(h.drawerText(), /同步失败|暂时无法确认/);
  assertHealthy(h, '空列表后恢复');
});

test('源码静态约束：保留 inbox 优先/旧读口兜底与既有跳转；失败文案只来自固定安全文案', () => {
  assert.ok(SOURCE.includes("fetchJson('/api/tomorrow/views/inbox?limit=50')"), '必须优先读取 views/inbox');
  assert.ok(SOURCE.includes("fetchJson('/api/tomorrow/notifications?limit=50')"), '旧读口必须保留兜底');
  assert.match(SOURCE, /item\.kind === 'task_due'/);
  assert.match(SOURCE, /data-tab="tasks"/);
  assert.doesNotMatch(SOURCE, /(?:res|data|legacy|outcome)\.(?:data\.)?message/, '前端不得把服务端错误 message 渲染给用户');
  assert.doesNotMatch(SOURCE, /res\.data\.error|legacy\.data\.error/, '前端不得回显错误体');
  assert.match(SOURCE, /提醒暂时读不到/);
  assert.match(SOURCE, /提醒同步失败/);
  assert.match(SOURCE, /提醒同步不完整/);
});
