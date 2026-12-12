// P0 任务系统前端接线测试（2026-12-12）：任务页「列表/看板」切换、项目筛选、优先级徽标、看板三列拖拽。
// 不启浏览器/不联网：从 tomorrowPageSource（HTML+CSS+6 个页面脚本）原样提取纯函数到 vm 做行为断言，
// 其余对源码做结构断言（沿用 task-salience-ui / due-precision-display 的测试范式）。
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { tomorrowPageSource } from '../../scripts/lib/page-source.mjs';

const page = tomorrowPageSource();
const html = tomorrowPageSource();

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

function loadPriorityHelpers() {
  const ctx = vm.createContext({});
  const start = page.indexOf('var TASK_PRIORITY = ');
  assert.ok(start > 0, 'TASK_PRIORITY 缺失');
  const end = page.indexOf('};', start) + 2;
  vm.runInContext(page.slice(start, end) + ';\n' + fnSource('taskPriorityOf') + ';\n' + fnSource('taskPriorityBadge') + ';', ctx);
  return ctx;
}

function loadProjectFilter() {
  const ctx = vm.createContext({
    esc: (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'),
    taskProjectFilterEl: { innerHTML: '' },
    TASK_PROJECTS: [],
    taskProjectFilter: '',
  });
  vm.runInContext(fnSource('renderTaskProjectFilter') + ';', ctx);
  return ctx;
}

test('任务页骨架：列表/看板切换、项目筛选容器、看板容器都在页面里（hidden 默认收起）', () => {
  assert.match(html, /<div class="task-view-toggle" role="tablist" aria-label="任务视图">/);
  assert.match(html, /data-task-view="list"[^>]*aria-selected="true"/);
  assert.match(html, /data-task-view="board"[^>]*aria-selected="false"/);
  assert.match(html, /<div class="task-project-filter" id="taskProjectFilter"/);
  assert.match(html, /<div id="taskBoardView" class="task-board-view" hidden><\/div>/);
  assert.match(page, /function setTaskView\(next\)/);
  assert.match(page, /localStorage\.setItem\(TASK_VIEW_KEY, taskView\)/);
  assert.match(page, /toggle\.addEventListener\("click"/);
  assert.match(page, /taskProjectFilterEl\.addEventListener\("click"/);
  assert.match(page, /data-project-id/);
});

test('优先级徽标：high/med/low → 高/中/低 + 对应样式；未知/空不渲染', () => {
  const ctx = loadPriorityHelpers();
  assert.equal(ctx.taskPriorityOf({ priority: 'high' }).label, '高');
  assert.equal(ctx.taskPriorityOf({ priority: 'med' }).label, '中');
  assert.equal(ctx.taskPriorityOf({ priority: 'low' }).label, '低');
  assert.equal(ctx.taskPriorityOf({}), null);
  assert.equal(ctx.taskPriorityOf({ priority: 'urgent' }), null);
  assert.match(ctx.taskPriorityBadge({ priority: 'high' }), /class="tag prio prio-high"/);
  assert.match(ctx.taskPriorityBadge({ priority: 'high' }), /title="优先级：高"/);
  assert.equal(ctx.taskPriorityBadge({}), '');
  assert.ok(!page.includes('function taskPriority('), '前端不得自算优先级排序（排序在服务端 board）');
});

test('优先级徽标接进列表任务卡 axes；看板卡也复用同一徽标', () => {
  const card = fnSource('taskCardEl');
  assert.match(card, /taskPriorityBadge\(task\)/, '列表卡渲染优先级徽标');
  assert.match(page, /<span class="axes">' \+ \(typeof taskPriorityBadge === "function" \? taskPriorityBadge\(task\)/);
  assert.match(fnSource('boardCardEl'), /taskPriorityBadge\(task\)/, '看板卡复用同一徽标');
  assert.match(page, /\.task-card \.tag\.prio\{/, '徽标样式存在');
  assert.match(page, /\.tag\.prio-high\{/, '高优先样式存在');
});

test('项目筛选：全部项目 + 项目色点/名称，当前项目 on/aria-pressed；点击切换后列表与看板都重绘', () => {
  const ctx = loadProjectFilter();
  ctx.TASK_PROJECTS = [{ id: 'prj-a', name: '工作', color: '#5B8DEF' }, { id: 'prj-b', name: '生活', color: '#12ABEF' }];
  ctx.taskProjectFilter = 'prj-b';
  ctx.renderTaskProjectFilter();
  const out = ctx.taskProjectFilterEl.innerHTML;
  assert.match(out, /data-project-id=""/, '全部项目 chip');
  assert.match(out, /data-project-id="prj-a"/);
  assert.match(out, /data-project-id="prj-b"[^>]*aria-pressed="true"/);
  assert.match(out, /data-project-id="prj-a"[^>]*aria-pressed="false"/);
  assert.match(out, /style="background:#12ABEF"/, '项目色点');
  assert.match(out, /工作/);
  assert.match(page, /taskProjectFilter = next;[\s\S]*?if\(taskView === "board"\)\{ renderTaskBoard\(\); \} else \{ renderTasks\(\); \}/);
  assert.match(page, /S\.tasks\.filter\(function\(task\)\{ return task\.projectId === taskProjectFilter; \}\)/);
});

test('看板三列 + 拖拽：三列 key/标题、draggable 卡、drop 目标、PATCH boardStatus、键盘 Alt+方向键', () => {
  assert.match(page, /BOARD_COLUMN_TITLE = \{ todo: "待办", in_progress: "进行中", done: "已完成" \}/);
  assert.match(page, /section\.setAttribute\("data-board-status", column\.key\)/);
  assert.match(page, /body\.setAttribute\("data-drop-status", column\.key\)/);
  assert.match(page, /el\.setAttribute\("draggable", "true"\)/);
  assert.match(page, /dataTransfer\.setData\("text\/plain", task\.id\)/);
  assert.match(page, /body\.addEventListener\("dragover"/);
  assert.match(page, /body\.addEventListener\("drop"/);
  assert.match(page, /TomorrowAPI\.patch\("\/api\/tomorrow\/tasks\/" \+ encodeURIComponent\(taskId\), \{ boardStatus: status \}\)/);
  assert.match(page, /e\.altKey[\s\S]*?ArrowLeft[\s\S]*?ArrowRight/);
  assert.match(page, /TomorrowAPI\.get\("\/api\/tomorrow\/tasks\/board" \+ query\)/);
  assert.match(page, /grid-template-columns:repeat\(3,minmax\(0,1fr\)\)/, '三列 CSS');
  assert.match(page, /\.board-col-body\.drop-target\{/, '拖拽落点高亮');
});

test('看板读不到时显式回落，不假装空看板；任务字段随 mapTaskItem 透传', () => {
  assert.match(page, /看板暂时读不到。确认后端已连接且 TOMORROW_TASK_BOARD 未关闭。/);
  assert.match(fnSource('renderTaskBoard'), /if\(!board \|\| board\.object !== "board"\)/);
  assert.match(page, /projectId: typeof t\.projectId === "string" \? t\.projectId : null/);
  assert.match(page, /priority: \(t\.priority === "high" \|\| t\.priority === "med" \|\| t\.priority === "low"\) \? t\.priority : null/);
  assert.match(page, /dependsOn: Array\.isArray\(t\.dependsOn\)/);
  assert.match(page, /boardStatus: \(t\.boardStatus === "in_progress" \|\| t\.boardStatus === "done"\)/);
});
