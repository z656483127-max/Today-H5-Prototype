// P0 日历前端接线测试（2026-12-12）：今天页「日历」卡——日/周/月切换、区间拉取、新建/删除、提醒到点触发。
// 不启浏览器/不联网：从 tomorrowPageSource（HTML+CSS+6 个页面脚本）原样提取纯函数到 vm 做行为断言，
// 其余对源码做结构断言（沿用 task-board-ui / task-salience-ui 的测试范式）。
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { tomorrowPageSource } from '../../scripts/lib/page-source.mjs';

const page = tomorrowPageSource();

function fnSource(name) {
  const start = page.indexOf('function ' + name + '(');
  assert.ok(start >= 0, '页面源码未找到 ' + name);
  let depth = 0;
  let i = page.indexOf('{', start);
  for (; i < page.length; i += 1) {
    if (page[i] === '{') depth += 1;
    else if (page[i] === '}') { depth -= 1; if (depth === 0) break; }
  }
  assert.ok(i < page.length, name + ' 大括号不配对');
  return page.slice(start, i + 1);
}

function loadSchedHelpers() {
  const start = page.indexOf('var SCHED_WEEK_LABEL = ');
  assert.ok(start > 0, 'SCHED_WEEK_LABEL 缺失');
  const end = page.indexOf('function schedEventRow(', start);
  assert.ok(end > start, '渲染段缺失');
  const ctx = vm.createContext({});
  vm.runInContext(page.slice(start, end) + '\n;', ctx);
  return ctx;
}

test('日历卡骨架：日/周/月 tablist（默认日）、区间标题、视图容器、新建表单与按钮都在 today 页', () => {
  assert.match(page, /<div class="sched-tabs" role="tablist" aria-label="日历视图">/);
  assert.match(page, /data-sched-view="day"[^>]*aria-selected="true"/);
  assert.match(page, /data-sched-view="week"[^>]*aria-selected="false"/);
  assert.match(page, /data-sched-view="month"[^>]*aria-selected="false"/);
  assert.match(page, /<p class="sched-range" id="schedRange">/);
  assert.match(page, /<div id="schedBody"><\/div>/);
  assert.match(page, /<div class="sched-form" id="schedForm" hidden>/);
  assert.match(page, /id="schedAdd"/);
  assert.match(page, /function setSchedView\(next\)/);
  assert.match(page, /setTimeout\(initSched, 0\)/);
  assert.match(page, /\.sched-week\{display:grid;grid-template-columns:repeat\(7,minmax\(0,1fr\)\)/, '周视图 7 列');
  assert.match(page, /\.sched-month\{display:grid;grid-template-columns:repeat\(7,minmax\(0,1fr\)\)/, '月视图 7 列');
});

test('schedRange：日=当天、周=周一..周日、月=1 号..月末（含前导空格子），标签用中文日期', () => {
  const ctx = loadSchedHelpers();
  const anchor = Date.parse('2026-12-16T12:00:00+08:00');
  const day = ctx.schedRange('day', anchor);
  assert.equal(day.from, '2026-12-16');
  assert.equal(day.to, '2026-12-16');
  assert.equal(day.label, '12月16日 周三');

  const week = ctx.schedRange('week', anchor);
  assert.equal(week.from, '2026-12-14', '周一起');
  assert.equal(week.to, '2026-12-20', '周日止');
  assert.equal(week.days.length, 7);
  assert.deepEqual(Array.from(week.days, (d) => d.label), ['周一', '周二', '周三', '周四', '周五', '周六', '周日']);
  assert.deepEqual(Array.from(week.days, (d) => d.dom), [14, 15, 16, 17, 18, 19, 20]);

  const month = ctx.schedRange('month', anchor);
  assert.equal(month.from, '2026-12-01');
  assert.equal(month.to, '2026-12-31');
  assert.equal(month.label, '2026年12月');
  assert.equal(month.days[0].key, '', '12-01 是周二，前面留 1 个空格子');
  assert.equal(month.days[1].key, '2026-12-01');
  assert.equal(Array.from(month.days).filter((d) => d.key).length, 31);

  assert.equal(ctx.schedShift('day', anchor, 1) - anchor, 864e5);
  assert.equal(ctx.schedShift('week', anchor, -1), anchor - 7 * 864e5);
  assert.equal(ctx.schedUtcKey(ctx.schedShift('month', anchor, 1)), '2027-01-01');
});

test('分组与标签：schedGroupByDay 按 dayKey 聚合；全天/缺时间/提醒文案可读且不编造', () => {
  const ctx = loadSchedHelpers();
  const group = ctx.schedGroupByDay([
    { id: 'a', dayKey: '2026-12-16', title: 'A' },
    { id: 'b', dayKey: '2026-12-16', title: 'B' },
    { id: 'c', dayKey: '2026-12-17', title: 'C' },
    { id: 'x' },
  ]);
  assert.deepEqual(Object.keys(group).sort(), ['2026-12-16', '2026-12-17']);
  assert.deepEqual(Array.from(group['2026-12-16'], (ev) => ev.id), ['a', 'b']);
  assert.equal(Object.keys(ctx.schedGroupByDay(null)).length, 0);
  assert.equal(Object.keys(ctx.schedGroupByDay([])).length, 0);

  assert.equal(ctx.schedTimeLabel({ allDay: true, start: '2026-12-16T00:00:00.000Z' }), '全天');
  assert.equal(ctx.schedTimeLabel({ start: '' }), '--:--');
  assert.equal(ctx.schedTimeLabel(null), '--:--');
  assert.match(ctx.schedTimeLabel({ start: '2026-12-16T01:00:00.000Z', end: '2026-12-16T02:00:00.000Z' }), /^\d{2}:\d{2}–\d{2}:\d{2}$/);

  assert.equal(ctx.schedReminderLabel(0), '准点提醒');
  assert.equal(ctx.schedReminderLabel(10), '提前 10 分钟');
  assert.equal(ctx.schedReminderLabel(60), '提前 1 小时');
  assert.equal(ctx.schedReminderLabel(90), '提前 90 分钟');
  assert.equal(ctx.schedReminderLabel(-5), '');
});

test('提醒到点触发：窗口内命中、超时不补发、同一条只触发一次、多条提醒各自触发', () => {
  const ctx = loadSchedHelpers();
  const start = Date.parse('2026-12-16T09:00:00+08:00');
  const reminders = [
    { eventId: 'cal-a', title: '晨会', occurrenceStart: new Date(start).toISOString(), minutesBefore: 10, fireAt: new Date(start - 10 * 60e3).toISOString() },
    { eventId: 'cal-a', title: '晨会', occurrenceStart: new Date(start).toISOString(), minutesBefore: 30, fireAt: new Date(start - 30 * 60e3).toISOString() },
  ];
  const tenBefore = start - 10 * 60e3;
  assert.equal(ctx.schedDueReminders(reminders, tenBefore - 1, {}, 90e3).length, 0, '还没到点');
  const hit = ctx.schedDueReminders(reminders, tenBefore + 1000, {}, 90e3);
  assert.equal(hit.length, 1);
  assert.equal(hit[0].minutesBefore, 10);
  assert.equal(hit[0].title, '晨会');
  assert.match(hit[0].label, /提前 10 分钟/);
  assert.equal(ctx.schedDueReminders(reminders, tenBefore + 120e3, {}, 90e3).length, 0, '超时不补发');

  const fired = {};
  assert.equal(ctx.schedDueReminders(reminders, tenBefore + 1000, fired, 90e3).length, 1);
  assert.equal(ctx.schedDueReminders(reminders, tenBefore + 2000, fired, 90e3).length, 0, '同一条只触发一次');
  assert.equal(ctx.schedDueReminders(reminders, start - 30 * 60e3 + 1000, {}, 90e3)[0].minutesBefore, 30, '第二条提醒独立触发');
  assert.equal(ctx.schedDueReminders(null, tenBefore, {}, 90e3).length, 0);
});

test('接线：range 用 from/to 编码拉取、新建 POST、删除 DELETE?expectedVersion、点击空格切到当天；读不到显式报错不假装空', () => {
  assert.match(page, /TomorrowAPI\.get\("\/api\/tomorrow\/events\/range\?from=" \+ encodeURIComponent\(range\.from\) \+ "&to=" \+ encodeURIComponent\(range\.to\)\)/);
  assert.match(page, /if\(!d \|\| d\.object !== "schedule"\)/);
  assert.match(page, /schedState\.error = "日历暂时读不到，稍后再试；你记下的日程不会丢。"/, '读不到时给明确错误文案，不假装空');
  assert.match(page, /if\(errEl\)\{ errEl\.hidden = !schedState\.error; errEl\.textContent = schedState\.error \|\| ""; \}/, '错误条显式展示');
  assert.match(page, /TomorrowAPI\.post\("\/api\/tomorrow\/events", body\)/);
  assert.match(fnSource('deleteSchedEvent'), /apiSend\("DELETE", "\/api\/tomorrow\/events\/" \+ encodeURIComponent\(id\) \+ "\?expectedVersion=" \+ encodeURIComponent\(String\(v\)\)\)/, '删除必须带 expectedVersion query');
  assert.match(page, /r\.object !== "event"/);
  assert.match(page, /data-sched-open="' \+ esc\(day\.key\) \+ '"/);
  assert.match(page, /data-sched-del="' \+ esc\(ev\.eventId \|\| ""\) \+ '"/);
  assert.match(page, /function openSchedDay\(key\)/);
  assert.match(page, /schedState\.anchor = schedKeyUtc\(key\)/);
  assert.match(page, /这一天没有日程/);
  assert.match(fnSource('renderSched'), /if\(schedState\.error\)\{ body\.innerHTML = ""; return; \}/, '读不到时清空，不渲染假数据');
  assert.match(page, /body\.addEventListener\("click"/);
});

// ============ Phase 1.5B：today 日程删除 / chat 回执卡写操作带 expectedVersion ============

function loadSchedRow() {
  const ctx = loadSchedHelpers();
  ctx.esc = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  vm.runInContext(fnSource('schedEventRow') + '\n;', ctx);
  return ctx;
}

function loadDeleteSched(apiSendImpl) {
  const ctx = loadSchedHelpers();
  ctx.calls = [];
  ctx.toasts = [];
  ctx.fetches = 0;
  ctx.invalidates = 0;
  ctx.apiSend = function (method, path, body) {
    ctx.calls.push({ method, path, body });
    return apiSendImpl(method, path, body, ctx.calls);
  };
  ctx.TomorrowAPI = { invalidate: function () { ctx.invalidates += 1; } };
  ctx.showToast = function (t) { ctx.toasts.push(t); };
  ctx.fetchSchedRange = function () { ctx.fetches += 1; };
  vm.runInContext(fnSource('deleteSchedEvent') + '\n;', ctx);
  return ctx;
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 5));

test('Phase1.5B today 接线：schedEventRow 写 data-sched-ver；有/无/非法 version 均不猜版本', () => {
  const rowSrc = fnSource('schedEventRow');
  assert.match(rowSrc, /var schedVer = schedPositiveVersion\(ev && ev\.version\)/, 'range 数据的 version 传入删除按钮');
  assert.match(rowSrc, /data-sched-ver="' \+ esc\(schedVer === null \? "" : String\(schedVer\)\) \+ '"/);
  assert.match(page, /if\(del\)\{ deleteSchedEvent\(del, node\.getAttribute\("data-sched-ver"\)\); return; \}/, '点击删除时把 data-sched-ver 传给 deleteSchedEvent');
  assert.match(fnSource('deleteSchedEvent'), /function deleteSchedEvent\(id, version\)/);

  const ctx = loadSchedRow();
  const withVer = ctx.schedEventRow({ eventId: 'cal-a', title: 'A', start: '2026-12-16T01:00:00.000Z', version: 3 });
  assert.match(withVer, /data-sched-ver="3"/);
  assert.match(withVer, /data-sched-del="cal-a"/);
  const noVer = ctx.schedEventRow({ eventId: 'cal-b', title: 'B', start: '2026-12-16T01:00:00.000Z' });
  assert.match(noVer, /data-sched-ver=""/, '无 version 时留空（不猜 1）');
  assert.doesNotMatch(noVer, /data-sched-ver="1"/);
  const badVer = ctx.schedEventRow({ eventId: 'cal-c', title: 'C', start: '2026-12-16T01:00:00.000Z', version: 0 });
  assert.match(badVer, /data-sched-ver=""/, '非法 version 同样不猜版本');
});

test('Phase1.5B today 删除行为：带 version 直接 DELETE?expectedVersion；409 明确提示不谎称成功、不重试写', async () => {
  // 成功：只发一次 DELETE，带 query expectedVersion；成功文案保持「已删除」并刷新 range。
  let ctx = loadDeleteSched(async (method, path) => {
    assert.equal(method, 'DELETE');
    assert.equal(path, '/api/tomorrow/events/cal-1?expectedVersion=2');
    return { ok: true, status: 200, data: { object: 'event-delete', removed: true, id: 'cal-1', version: 3 } };
  });
  ctx.deleteSchedEvent('cal-1', '2');
  await flush();
  assert.deepEqual(ctx.toasts, ['已删除']);
  assert.equal(ctx.calls.length, 1, '有 version 时不应先 GET');
  assert.equal(ctx.fetches, 1);

  // 409：提示「日程已被别处修改，请刷新后再试」，绝不出现「已删除」，不循环重试写。
  ctx = loadDeleteSched(async () => ({ ok: false, status: 409, data: { object: 'error', code: 'version_conflict', message: '日程已被别处修改，请刷新后再试', currentVersion: 4 } }));
  ctx.deleteSchedEvent('cal-1', '3');
  await flush();
  assert.deepEqual(ctx.toasts, ['日程已被别处修改，请刷新后再试']);
  assert.equal(ctx.toasts.includes('已删除'), false, '409 不得谎称已删除');
  assert.equal(ctx.calls.length, 1, '409 不重试写（只发了一次 DELETE）');
  assert.equal(ctx.calls[0].method, 'DELETE');
  assert.equal(ctx.calls[0].path, '/api/tomorrow/events/cal-1?expectedVersion=3');
  assert.equal(ctx.fetches, 1, '409 后刷新 range 拿新版本');

  // 其它失败：沿用既有失败提示，不刷新、不谎称成功。
  ctx = loadDeleteSched(async () => ({ ok: false, status: 503, data: { object: 'error', code: 'demo.storage_error' } }));
  ctx.deleteSchedEvent('cal-1', '3');
  await flush();
  assert.deepEqual(ctx.toasts, ['删除失败，稍后重试']);
  assert.equal(ctx.fetches, 0);
});

test('Phase1.5B today 旧缓存兼容：range 行无 version 时先 GET 当前事件取 version，再只写一次 DELETE；GET 失败不发 DELETE', async () => {
  // 旧缓存行（data-sched-ver=""）→ 先 GET，用返回的当前 version=5 发 DELETE。
  let ctx = loadDeleteSched(async (method, path) => {
    if (method === 'GET') {
      assert.equal(path, '/api/tomorrow/events/cal-2');
      return { ok: true, status: 200, data: { object: 'event', event: { id: 'cal-2', title: '旧缓存', version: 5 } } };
    }
    assert.equal(method, 'DELETE');
    assert.equal(path, '/api/tomorrow/events/cal-2?expectedVersion=5');
    return { ok: true, status: 200, data: { object: 'event-delete', removed: true, id: 'cal-2', version: 6 } };
  });
  ctx.deleteSchedEvent('cal-2', '');
  await flush();
  assert.deepEqual(ctx.calls.map((c) => c.method), ['GET', 'DELETE'], '旧卡无版本：先 GET 再 DELETE');
  assert.deepEqual(ctx.toasts, ['已删除']);
  assert.equal(ctx.fetches, 1);

  // GET 不到当前版本（旧事件已被删/读取失败）→ 不猜版本、不发 DELETE，如实失败。
  ctx = loadDeleteSched(async (method, path) => {
    assert.equal(method, 'GET');
    assert.equal(path, '/api/tomorrow/events/cal-3');
    return { ok: false, status: 404, data: { object: 'error', code: 'demo.not_found' } };
  });
  ctx.deleteSchedEvent('cal-3', null);
  await flush();
  assert.deepEqual(ctx.calls.map((c) => c.method), ['GET'], 'GET 失败不得猜测版本/不得发 DELETE');
  assert.deepEqual(ctx.toasts, ['删除失败，稍后重试']);
  assert.equal(ctx.fetches, 0);
});

test('Phase1.5B chat 回执卡接线：设提醒先 GET 当前 reminders/version 合并再 PATCH；DELETE 带 expectedVersion；409 清版本；成功文案不变', () => {
  const addSrc = fnSource('addEventReceipt');
  assert.match(addSrc, /var evVer = rcPositiveVersion\(ev\.version\)/, 'ev.version 传入回执卡');
  assert.match(addSrc, /card\.setAttribute\("data-rc-event-version", String\(evVer\)\)/);
  assert.match(page, /function rcCardEventVersion\(card\)/);
  assert.match(page, /function rcResolveEventVersion\(card, id\)/);
  assert.match(page, /function rcFetchCurrentEvent\(id\)/);
  assert.match(page, /function rcReminderMins\(ev\)/);
  assert.match(page, /function rcAddReminderFromCard\(card, evId, min, picker\)/);
  assert.match(page, /function rcDeleteEventFromCard\(card, delId, btn\)/);
  const resolveSrc = fnSource('rcResolveEventVersion');
  assert.match(resolveSrc, /var known = rcCardEventVersion\(card\)/);
  assert.match(fnSource('rcFetchCurrentEvent'), /apiSend\("GET", "\/api\/tomorrow\/events\/" \+ encodeURIComponent\(id\)\)/, '先 GET 当前事件（reminders + version）');

  // B1：设提醒每次都 GET 当前事件 → 当前 reminders 与 min 合并去重排序 → PATCH 合并后的 reminders + 当前 version。
  const addRemSrc = fnSource('rcAddReminderFromCard');
  assert.match(addRemSrc, /return rcFetchCurrentEvent\(evId\)/, '设提醒必须 GET 当前事件（不拿旧卡片快照覆盖当前提醒）');
  assert.match(addRemSrc, /var current = rcReminderMins\(ev\)/);
  assert.match(addRemSrc, /var existingSame = current\.indexOf\(min\) >= 0/);
  assert.match(addRemSrc, /current\.concat\(\[min\]\)\.sort\(function\(a, b\)\{ return a - b; \}\)/, '当前 reminders 与 min 合并去重排序');
  assert.match(addRemSrc, /if\(merged\.length > RC_REMINDER_MAX_COUNT\)\{/, '超过 5 条上限不写');
  assert.match(addRemSrc, /if\(existingSame\)\{/, '已有同一 min 走 no-op 成功');
  assert.match(addRemSrc, /apiSend\("PATCH", "\/api\/tomorrow\/events\/" \+ encodeURIComponent\(evId\), \{ reminders: merged, expectedVersion: curVer \}\)/, 'PATCH 传合并后的 reminders 与当前 version');
  assert.match(addRemSrc, /rcCardClearEventVersion\(card\)/, '设提醒 409 清 data-rc-event-version');
  assert.ok(!page.includes('reminders: [{ minutesBefore: min }], expectedVersion'), '不再用单条 reminders 覆盖当前提醒');

  // 删除仍用 current version：DELETE query 带 expectedVersion；409 也清 data-rc-event-version。
  const delSrc = fnSource('rcDeleteEventFromCard');
  assert.match(delSrc, /rcResolveEventVersion\(card, delId\)/);
  assert.match(delSrc, /apiSend\("DELETE", "\/api\/tomorrow\/events\/" \+ encodeURIComponent\(delId\) \+ "\?expectedVersion=" \+ encodeURIComponent\(String\(evVer\)\)\)/);
  assert.match(delSrc, /rcCardClearEventVersion\(card\)/, '删除 409 清 data-rc-event-version');

  // 409：明确提示「日程已被别处修改，请刷新后再试」，不谎称成功。
  assert.match(page, /var RC_EVENT_CONFLICT_TEXT = "日程已被别处修改，请刷新后再试"/);
  assert.match(page, /rcNote\(card, RC_EVENT_CONFLICT_TEXT\)/);
  const conflicts = page.match(/rcNote\(card, RC_EVENT_CONFLICT_TEXT\)/g) || [];
  assert.equal(conflicts.length, 2, '提醒与删除两条写路径的 409 都明确提示刷新');
  assert.match(fnSource('rcCardClearEventVersion'), /card\.removeAttribute\("data-rc-event-version"\)/, '清版本真正移除属性');
  assert.ok((page.match(/rcCardClearEventVersion\(card\)/g) || []).length >= 3, '两处 409 + 定义本身，至少 3 次出现');
  // 成功后用服务器返回的新 version 更新卡片（连续操作不拿旧版本）。
  assert.match(page, /rcCardSetEventVersion\(card, res\.data\.event\)/);
  // 旧的省略版本写法已不在事件写路径；其余 TomorrowAPI.patch/del 调用不受影响（如反馈/会话/任务）。
  assert.ok(!page.includes('TomorrowAPI.patch("/api/tomorrow/events/" + encodeURIComponent(evId), { reminders: [{ minutesBefore: min }] })'), '旧的无版本提醒 PATCH 已移除');
  assert.ok(!page.includes('TomorrowAPI.del("/api/tomorrow/events/" + encodeURIComponent(delId))'), '旧的无版本删除已移除');
  // 成功文案保持不变。
  assert.ok(page.includes('rcNote(card, "已设提醒：提前 " + min + " 分钟")'));
  assert.ok(page.includes('rcNote(card, "已删除这条日程。")'));
});

test('Phase1.5B chat 旧卡 version 解析行为：有 data-rc-event-version 直接用；无则先 GET 取当前 version 并记住；GET 失败返回 null 不猜', async () => {
  const makeCtx = (apiSendImpl) => {
    const ctx = vm.createContext({
      TomorrowAPI: { invalidate() { ctx.invalidated += 1; } },
      invalidated: 0,
      calls: [],
      apiSend(method, path, body) { ctx.calls.push({ method, path, body }); return apiSendImpl(method, path, body); },
    });
    for (const name of ['rcPositiveVersion', 'rcCardEventVersion', 'rcCardSetEventVersion', 'rcCardClearEventVersion', 'rcFetchCurrentEvent', 'rcResolveEventVersion']) {
      vm.runInContext(fnSource(name) + '\n;', ctx);
    }
    return ctx;
  };
  const makeCard = (attrs) => ({
    attrs: { ...attrs },
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; },
    setAttribute(k, v) { this.attrs[k] = String(v); },
  });

  // 卡片已有 version（新回执/更新后的卡）：直接用，不发 GET。
  let ctx = makeCtx(async () => { throw new Error('有 version 时不应 GET'); });
  let card = makeCard({ 'data-rc-event-version': '4' });
  assert.equal(await ctx.rcResolveEventVersion(card, 'cal-x'), 4);
  assert.equal(ctx.calls.length, 0);
  assert.equal(ctx.invalidated, 0);
  assert.equal(card.attrs['data-rc-event-version'], '4');

  // 旧缓存卡没有 version：先清 GET 缓存并 GET 当前事件，取到当前 version 再返回并写回卡片。
  ctx = makeCtx(async (method, path) => {
    assert.equal(method, 'GET');
    assert.equal(path, '/api/tomorrow/events/cal-x');
    return { ok: true, status: 200, data: { object: 'event', event: { id: 'cal-x', title: '旧卡', version: 7 } } };
  });
  card = makeCard({});
  assert.equal(await ctx.rcResolveEventVersion(card, 'cal-x'), 7);
  assert.deepEqual(ctx.calls.map((c) => c.method), ['GET'], '旧卡无 version：只 GET 取当前版本，不写');
  assert.equal(ctx.invalidated, 1, 'GET 前清缓存以取当前版本');
  assert.equal(card.attrs['data-rc-event-version'], '7', 'GET 到的当前 version 写回卡片');

  // GET 失败：返回 null（调用方不得写），不猜版本、不改卡片上的原值。
  ctx = makeCtx(async () => ({ ok: false, status: 404, data: { object: 'error', code: 'demo.not_found' } }));
  card = makeCard({ 'data-rc-event-version': 'bad' });
  assert.equal(await ctx.rcResolveEventVersion(card, 'cal-y'), null);
  assert.deepEqual(ctx.calls.map((c) => c.method), ['GET']);
  assert.equal(card.attrs['data-rc-event-version'], 'bad', 'GET 失败不猜版本');
});

// ============ Phase 1.5B 复审 B1：chat 设提醒合并当前 reminders / 上限 / no-op / 409 清版本 ============

function loadChatWriteHelpers(apiSendImpl) {
  const ctx = vm.createContext({
    TomorrowAPI: { invalidate() { ctx.invalidates += 1; } },
    invalidates: 0,
    refreshCount: 0,
    calls: [],
    notes: [],
    RC_EVENT_CONFLICT_TEXT: '日程已被别处修改，请刷新后再试',
    RC_REMINDER_MAX_COUNT: 5,
    RC_REMINDER_MAX_MINUTES: 7 * 24 * 60,
    apiSend(method, path, body) { ctx.calls.push({ method, path, body }); return apiSendImpl(method, path, body, ctx); },
    rcNote(card, text) { ctx.notes.push(text); },
    rcRefreshSched() { ctx.refreshCount += 1; },
    rcSetText(el, text) { el.textContent = text; },
  });
  for (const name of ['rcPositiveVersion', 'rcCardEventVersion', 'rcCardSetEventVersion', 'rcCardClearEventVersion', 'rcFetchCurrentEvent', 'rcResolveEventVersion', 'rcReminderMins', 'rcFinishReminderAdded', 'rcAddReminderFromCard', 'rcDeleteEventFromCard']) {
    vm.runInContext(fnSource(name) + '\n;', ctx);
  }
  return ctx;
}

const plainJson = (value) => JSON.parse(JSON.stringify(value));

function makeChatCard(attrs = {}) {
  const remindBtn = { hidden: false };
  const actionButtons = [{ disabled: false }, { disabled: false }];
  return {
    attrs: { ...attrs },
    remindBtn,
    actionButtons,
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; },
    setAttribute(k, v) { this.attrs[k] = String(v); },
    removeAttribute(k) { delete this.attrs[k]; },
    querySelector(sel) { return sel === '[data-rc-act="remind"]' ? remindBtn : null; },
    querySelectorAll(sel) { return sel === '.rc-actions button' ? actionButtons : []; },
  };
}

function makeChatPicker(disabled = false) {
  const buttons = [{ disabled }, { disabled }];
  return { hidden: false, buttons, querySelectorAll() { return buttons; } };
}

function makeChatDelBtn() {
  return {
    disabled: true,
    textContent: '删除',
    attrs: { 'data-rc-armed': '1' },
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; },
    setAttribute(k, v) { this.attrs[k] = String(v); },
    removeAttribute(k) { delete this.attrs[k]; },
  };
}

test('Phase1.5B chat 设提醒（旧卡无版本）：GET 当前已有 [10]，点 15 → PATCH [10,15] + 当前 version（不覆盖）', async () => {
  const ctx = loadChatWriteHelpers(async (method, path) => {
    if (method === 'GET') {
      assert.equal(path, '/api/tomorrow/events/cal-old');
      return { ok: true, status: 200, data: { object: 'event', event: { id: 'cal-old', title: '旧卡日程', version: 2, reminders: [10] } } };
    }
    assert.equal(method, 'PATCH');
    assert.equal(path, '/api/tomorrow/events/cal-old');
    return { ok: true, status: 200, data: { object: 'event', event: { id: 'cal-old', title: '旧卡日程', version: 3, reminders: [10, 15] } } };
  });
  const card = makeChatCard({});
  const picker = makeChatPicker(true);
  const out = await ctx.rcAddReminderFromCard(card, 'cal-old', 15, picker);
  assert.deepEqual(ctx.calls.map((c) => c.method), ['GET', 'PATCH'], '旧卡：先 GET 当前事件，再只写一次 PATCH');
  assert.deepEqual(plainJson(ctx.calls[1].body), { reminders: [10, 15], expectedVersion: 2 }, 'PATCH = 当前已有 [10] 与 15 合并排序 + 当前 version=2，不是只剩 [15]');
  assert.equal(out.version, 3);
  assert.equal(card.attrs['data-rc-event-version'], '3', '成功后用返回 event.version 更新卡片');
  assert.equal(picker.hidden, true);
  assert.equal(card.remindBtn.hidden, true);
  assert.deepEqual(ctx.notes.slice(-1), ['已设提醒：提前 15 分钟'], '成功文案不变');
  assert.equal(ctx.refreshCount, 1);
  assert.equal(ctx.invalidates, 2, 'GET 前清一次 GET 缓存 + 写成功后清一次');
});

test('Phase1.5B chat 设提醒（带 version 的新卡也以 GET 当前 reminders 为准）：GET 当前 [10,30]+v5，点 15 → PATCH [10,15,30]+v5', async () => {
  const ctx = loadChatWriteHelpers(async (method, path, body) => {
    if (method === 'GET') return { ok: true, status: 200, data: { object: 'event', event: { id: 'cal-new', version: 5, reminders: [10, 30] } } };
    assert.equal(method, 'PATCH');
    assert.equal(path, '/api/tomorrow/events/cal-new');
    assert.deepEqual(plainJson(body), { reminders: [10, 15, 30], expectedVersion: 5 });
    return { ok: true, status: 200, data: { object: 'event', event: { id: 'cal-new', version: 6, reminders: [10, 15, 30] } } };
  });
  const card = makeChatCard({ 'data-rc-event-version': '2' }); // 卡片上的旧快照：不应当权威
  const picker = makeChatPicker(true);
  await ctx.rcAddReminderFromCard(card, 'cal-new', 15, picker);
  assert.deepEqual(ctx.calls.map((c) => c.method), ['GET', 'PATCH'], '即便卡片带 version 也先 GET 当前 reminders/version');
  assert.deepEqual(plainJson(ctx.calls[1].body), { reminders: [10, 15, 30], expectedVersion: 5 }, '用 GET 的当前 version/reminders，不用卡片旧快照');
  assert.equal(card.attrs['data-rc-event-version'], '6');
  assert.equal(picker.hidden, true);
});

test('Phase1.5B chat 设提醒上限：当前已有 5 条再加第 6 条 → 不写 PATCH、明确提示，按钮恢复', async () => {
  const ctx = loadChatWriteHelpers(async (method) => {
    assert.equal(method, 'GET');
    return { ok: true, status: 200, data: { object: 'event', event: { id: 'cal-full', version: 4, reminders: [0, 5, 10, 15, 30] } } };
  });
  const card = makeChatCard({ 'data-rc-event-version': '4' });
  const picker = makeChatPicker(true);
  const out = await ctx.rcAddReminderFromCard(card, 'cal-full', 60, picker);
  assert.equal(out, null);
  assert.deepEqual(ctx.calls.map((c) => c.method), ['GET'], '超上限不得发 PATCH（零写入）');
  const last = ctx.notes[ctx.notes.length - 1];
  assert.match(last, /最多设 5 条提醒/);
  assert.match(last, /已有 5 条/);
  assert.equal(ctx.notes.some((n) => n.indexOf('已设提醒') === 0), false, '超上限不得显示成功文案');
  assert.equal(picker.hidden, false);
  assert.equal(picker.buttons.every((b) => b.disabled === false), true, '失败后恢复可点');
  assert.equal(card.remindBtn.hidden, false);
  assert.equal(ctx.refreshCount, 0);
});

test('Phase1.5B chat 设提醒 no-op：当前已有同 min → 不写 PATCH，成功提示，隐藏 picker/按钮', async () => {
  const ctx = loadChatWriteHelpers(async (method) => {
    assert.equal(method, 'GET');
    return { ok: true, status: 200, data: { object: 'event', event: { id: 'cal-same', version: 3, reminders: [5, 15] } } };
  });
  const card = makeChatCard({});
  const picker = makeChatPicker(true);
  const out = await ctx.rcAddReminderFromCard(card, 'cal-same', 15, picker);
  assert.equal(out.version, 3);
  assert.deepEqual(ctx.calls.map((c) => c.method), ['GET'], '已有同 min：no-op，不发 PATCH（零写）');
  assert.equal(picker.hidden, true);
  assert.equal(card.remindBtn.hidden, true);
  assert.deepEqual(ctx.notes.slice(-1), ['已设提醒：提前 15 分钟']);
  assert.equal(card.attrs['data-rc-event-version'], '3', 'GET 到的当前 version 写回卡片');
  assert.equal(ctx.refreshCount, 0, 'no-op 不触发刷新');
});

test('Phase1.5B chat 设提醒非法输入/异常 reminders：不写 PATCH 并明确提示', async () => {
  // 当前 reminders 非数组 → 异常，不写。
  let ctx = loadChatWriteHelpers(async (method) => {
    assert.equal(method, 'GET');
    return { ok: true, status: 200, data: { object: 'event', event: { id: 'cal-bad', version: 2, reminders: 'oops' } } };
  });
  let picker = makeChatPicker(true);
  let card = makeChatCard({});
  let out = await ctx.rcAddReminderFromCard(card, 'cal-bad', 15, picker);
  assert.equal(out, null);
  assert.deepEqual(ctx.calls.map((c) => c.method), ['GET'], '数据异常不写 PATCH');
  assert.match(ctx.notes[ctx.notes.length - 1], /提醒数据异常/);
  assert.match(ctx.notes[ctx.notes.length - 1], /没设上/);
  assert.equal(picker.buttons.every((b) => b.disabled === false), true);

  // 当前 reminders 含越界值 → 异常，不写。
  ctx = loadChatWriteHelpers(async () => ({ ok: true, status: 200, data: { object: 'event', event: { id: 'cal-bad2', version: 2, reminders: [10, -5] } } }));
  picker = makeChatPicker(true);
  card = makeChatCard({});
  out = await ctx.rcAddReminderFromCard(card, 'cal-bad2', 15, picker);
  assert.equal(out, null);
  assert.deepEqual(ctx.calls.map((c) => c.method), ['GET'], '非法 reminders 不写 PATCH');

  // 入参 min 非法：连 GET 都不发，直接明确失败。
  ctx = loadChatWriteHelpers(async () => { throw new Error('非法 min 不应发请求'); });
  picker = makeChatPicker(true);
  card = makeChatCard({});
  out = await ctx.rcAddReminderFromCard(card, 'cal-x', 10081, picker);
  assert.equal(out, null);
  assert.equal(ctx.calls.length, 0);
  assert.match(ctx.notes[ctx.notes.length - 1], /提醒分钟数不合法/);
  assert.equal(picker.buttons.every((b) => b.disabled === false), true);
});

test('Phase1.5B chat 设提醒 409：清 data-rc-event-version、提示刷新、不谎称成功、不循环重试', async () => {
  const ctx = loadChatWriteHelpers(async (method, path, body) => {
    if (method === 'GET') return { ok: true, status: 200, data: { object: 'event', event: { id: 'cal-409', version: 2, reminders: [10] } } };
    assert.equal(method, 'PATCH');
    assert.equal(path, '/api/tomorrow/events/cal-409');
    assert.deepEqual(plainJson(body), { reminders: [10, 15], expectedVersion: 2 });
    return { ok: false, status: 409, data: { object: 'error', code: 'version_conflict', message: '日程已被别处修改，请刷新后再试', currentVersion: 4 } };
  });
  const card = makeChatCard({ 'data-rc-event-version': '2' });
  const picker = makeChatPicker(true);
  const out = await ctx.rcAddReminderFromCard(card, 'cal-409', 15, picker);
  assert.equal(out, null);
  assert.deepEqual(ctx.calls.map((c) => c.method), ['GET', 'PATCH'], '409 只写一次，不循环重试');
  assert.equal(Object.prototype.hasOwnProperty.call(card.attrs, 'data-rc-event-version'), false, '409 清掉 data-rc-event-version（下次重新 GET）');
  assert.equal(ctx.notes[ctx.notes.length - 1], '日程已被别处修改，请刷新后再试');
  assert.equal(ctx.notes.some((n) => n.indexOf('已设提醒') === 0), false, '409 不谎称成功');
  assert.equal(picker.buttons.every((b) => b.disabled === false), true);
  assert.equal(picker.hidden, false);
  assert.equal(card.remindBtn.hidden, false);
  assert.equal(ctx.refreshCount, 1, '409 后刷新日程');
});

test('Phase1.5B chat 删除行为（有版本新卡）：DELETE?expectedVersion 当前卡片版本，成功文案/按钮禁用不回归', async () => {
  const ctx = loadChatWriteHelpers(async (method, path) => {
    assert.equal(method, 'DELETE');
    assert.equal(path, '/api/tomorrow/events/cal-del?expectedVersion=4');
    return { ok: true, status: 200, data: { object: 'event-delete', removed: true, id: 'cal-del', version: 5 } };
  });
  const card = makeChatCard({ 'data-rc-event-version': '4' });
  const btn = makeChatDelBtn();
  const out = await ctx.rcDeleteEventFromCard(card, 'cal-del', btn);
  assert.equal(out, true);
  assert.deepEqual(ctx.calls.map((c) => c.method), ['DELETE'], '有版本新卡：直接 DELETE，无需 GET');
  assert.deepEqual(ctx.notes.slice(-1), ['已删除这条日程。']);
  assert.equal(card.actionButtons.every((b) => b.disabled === true), true);
  assert.equal(ctx.refreshCount, 1);
});

test('Phase1.5B chat 删除旧卡+409：先 GET 取 version；409 清版本、提示刷新不谎称成功、不重试；下次重新 GET', async () => {
  let getCount = 0;
  let deleteCount = 0;
  const ctx = loadChatWriteHelpers(async (method, path) => {
    if (method === 'GET') {
      getCount += 1;
      assert.equal(path, '/api/tomorrow/events/cal-old-del');
      return { ok: true, status: 200, data: { object: 'event', event: { id: 'cal-old-del', version: getCount === 1 ? 2 : 3, reminders: [10] } } };
    }
    assert.equal(method, 'DELETE');
    deleteCount += 1;
    if (deleteCount === 1) {
      assert.equal(path, '/api/tomorrow/events/cal-old-del?expectedVersion=2');
      return { ok: false, status: 409, data: { object: 'error', code: 'version_conflict', message: '日程已被别处修改，请刷新后再试', currentVersion: 3 } };
    }
    assert.equal(path, '/api/tomorrow/events/cal-old-del?expectedVersion=3');
    return { ok: true, status: 200, data: { object: 'event-delete', removed: true, id: 'cal-old-del', version: 4 } };
  });
  const card = makeChatCard({});
  const btn = makeChatDelBtn();
  const firstOut = await ctx.rcDeleteEventFromCard(card, 'cal-old-del', btn);
  assert.equal(firstOut, false);
  assert.deepEqual(ctx.calls.map((c) => c.method), ['GET', 'DELETE'], '旧卡：先 GET 当前 version 再 DELETE；409 不重试');
  assert.equal(Object.prototype.hasOwnProperty.call(card.attrs, 'data-rc-event-version'), false, '409 清掉 data-rc-event-version，便于下次重新 GET');
  assert.equal(ctx.notes[ctx.notes.length - 1], '日程已被别处修改，请刷新后再试');
  assert.equal(ctx.notes.includes('已删除这条日程。'), false, '409 不谎称已删除');
  assert.equal(btn.disabled, false, '失败后按钮恢复');
  assert.equal(btn.textContent, '删除');
  assert.equal(ctx.refreshCount, 1);

  // 第二次用户点击：因 409 已清版本 → 重新 GET 当前 version=3，再 DELETE ?expectedVersion=3 成功（不是自动循环重试）。
  ctx.calls.length = 0;
  const secondOut = await ctx.rcDeleteEventFromCard(card, 'cal-old-del', btn);
  assert.equal(secondOut, true);
  assert.deepEqual(ctx.calls.map((c) => c.method), ['GET', 'DELETE'], '409 后下次重新 GET 当前 version，再单次 DELETE');
  assert.equal(ctx.calls[1].path, '/api/tomorrow/events/cal-old-del?expectedVersion=3');
  assert.equal(ctx.notes[ctx.notes.length - 1], '已删除这条日程。');
  assert.equal(card.attrs['data-rc-event-version'], '3');
  assert.equal(card.actionButtons.every((b) => b.disabled === true), true);
});
