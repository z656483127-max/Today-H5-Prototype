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

test('接线：range 用 from/to 编码拉取、新建 POST、删除 DELETE、点击空格切到当天；读不到显式报错不假装空', () => {
  assert.match(page, /TomorrowAPI\.get\("\/api\/tomorrow\/events\/range\?from=" \+ encodeURIComponent\(range\.from\) \+ "&to=" \+ encodeURIComponent\(range\.to\)\)/);
  assert.match(page, /if\(!d \|\| d\.object !== "schedule"\)/);
  assert.match(page, /schedState\.error = "日历暂时读不到，稍后再试；你记下的日程不会丢。"/, '读不到时给明确错误文案，不假装空');
  assert.match(page, /if\(errEl\)\{ errEl\.hidden = !schedState\.error; errEl\.textContent = schedState\.error \|\| ""; \}/, '错误条显式展示');
  assert.match(page, /TomorrowAPI\.post\("\/api\/tomorrow\/events", body\)/);
  assert.match(page, /TomorrowAPI\.del\("\/api\/tomorrow\/events\/" \+ encodeURIComponent\(id\)\)/);
  assert.match(page, /r\.object !== "event"/);
  assert.match(page, /data-sched-open="' \+ esc\(day\.key\) \+ '"/);
  assert.match(page, /data-sched-del="' \+ esc\(ev\.eventId \|\| ""\) \+ '"/);
  assert.match(page, /function openSchedDay\(key\)/);
  assert.match(page, /schedState\.anchor = schedKeyUtc\(key\)/);
  assert.match(page, /这一天没有日程/);
  assert.match(fnSource('renderSched'), /if\(schedState\.error\)\{ body\.innerHTML = ""; return; \}/, '读不到时清空，不渲染假数据');
  assert.match(page, /body\.addEventListener\("click"/);
});
