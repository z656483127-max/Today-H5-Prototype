// task-salience-ui.test.mjs —— 任务页⑨ salience 分组/短标 + ⑪ plan-item 一句话标注（cc 文档 #9/#11，DSH 第二轮）。
// 口径：前端只读接口给的 task.salience（phase/label），不在前端算显著度（taskSalience 后端唯一口径 server/tomorrow/taskSalience.js）。
// 不启浏览器/不联网：taskSalienceGroup / taskPlanItemNote / renderTasks 从 public/tomorrow.html 原样提取到 vm 里做行为断言，
// 其余对源码做结构断言（同 extractBatchUi / mem-badge-viz-unified 范式）。
// 注：已登记进 p5 清单（package.json p5TestFiles + scripts/p5-manifest.json）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { tomorrowPageSource } from '../../scripts/lib/page-source.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const html = tomorrowPageSource();
// 本次拆分：页面剩下的内联样式搬到了 public/css/tomorrow.css（页面只留 <link>）
const pageCss = fs.readFileSync(path.join(root, 'public', 'css', 'tomorrow.css'), 'utf8');

/* 按大括号配对把某个顶层函数原样切出来（函数体必须只含平衡大括号，本文件只用于小而平的新函数） */
function fnSource(name) {
  const start = html.indexOf('function ' + name + '(');
  assert.ok(start > 0, 'tomorrow.html 未找到 ' + name + ' 定义');
  let depth = 0;
  let i = html.indexOf('{', start);
  for (; i < html.length; i++) {
    if (html[i] === '{') depth++;
    else if (html[i] === '}') { depth--; if (depth === 0) break; }
  }
  assert.ok(i < html.length, name + ' 大括号不配对');
  return html.slice(start, i + 1);
}

function loadTaskSalienceGroup() {
  const objStart = html.indexOf('var TASK_GROUP_OF = ');
  const objEnd = html.indexOf(';', objStart);
  assert.ok(objStart > 0 && objEnd > objStart, 'TASK_GROUP_OF 锚点缺失');
  const ctx = vm.createContext({});
  vm.runInContext(html.slice(objStart, objEnd) + ';' + fnSource('taskSalienceGroup') + ';', ctx);
  return ctx.taskSalienceGroup;
}

function loadTaskPlanItemNote() {
  const ctx = vm.createContext({});
  vm.runInContext('var TASKS = [{ id: "m1", title: "交房租" }, { id: "m2", title: "买牛奶" }];\n'
    + 'function esc(s){ return String(s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;"); }\n'
    + fnSource('taskPlanItemNote') + ';', ctx);
  return ctx.taskPlanItemNote;
}

/* ---------- ⑨ 分组：phase → 四组（今天/逾期还能补 → 接下来 → 问一句 → 已过期/较早 折叠组） ---------- */

test('⑨ 分组映射（R10.3）：due/overdue → overdue；today → today；upcoming/open/routine/snoozed → next；confirm；review/dormant → fold', () => {
  const g = loadTaskSalienceGroup();
  for (const p of ['due', 'overdue']) assert.equal(g({ salience: { phase: p } }), 'overdue', p);
  assert.equal(g({ salience: { phase: 'today' } }), 'today');
  for (const p of ['upcoming', 'open', 'routine', 'snoozed']) assert.equal(g({ salience: { phase: p } }), 'next', p);
  assert.equal(g({ salience: { phase: 'confirm' } }), 'confirm');
  for (const p of ['review', 'dormant']) assert.equal(g({ salience: { phase: p } }), 'fold', p);
});

test('⑨ 分组兜底：没有 salience / 没有 phase / 不认识 phase → 折叠组（不删）', () => {
  const g = loadTaskSalienceGroup();
  assert.equal(g({}), 'fold');
  assert.equal(g({ salience: null }), 'fold');
  assert.equal(g({ salience: {} }), 'fold');
  assert.equal(g({ salience: { phase: 'nonsense' } }), 'fold');
});

test('⑨ 分组渲染：五组标题 + 折叠组 data-fold 默认收起（max-height:0，不删）', () => {
  for (const t of ['已逾期 · 还能补', '今天', '接下来', '问一句', '已过期 / 较早']) {
    assert.ok(html.includes(t), '缺分组标题：' + t);
  }
  assert.match(html, /sec\.className = "task-group" \+ \(g\.fold \? " task-fold" : ""\)/);
  assert.match(html, /title\.setAttribute\("data-fold", ""\)/);
  assert.match(html + pageCss, /#taskList \.task-fold \.task-group-body\{max-height:0;overflow:hidden\}/, '折叠组默认收起');
  assert.match(html, /bucket\.forEach\(function\(task\)\{ body\.appendChild\(taskCardEl\(task, visible\)\); visible\+\+; \}\)/, '折叠组只收起不删卡');
});

test('⑨ 卡片短标：右上角时间旁读 salience.label（sal-label），不前端算', () => {
  assert.match(html, /task\.salience && task\.salience\.label \? '<span class="sal-label">' \+ esc\(task\.salience\.label\)/, '短标只读接口 label');
  assert.match(html + pageCss, /\.task-card \.sal-label\{/, '短标样式存在');
  assert.match(html, /salience: \(t\.salience && typeof t\.salience === "object"\) \? t\.salience : null,/, 'mapTaskItem 透传接口 salience');
  assert.ok(!html.includes('function taskSalience('), '前端不得实现自己的显著度计算');
});

test('⑨ 延后标签：snoozed = 还在窗口 → 晚点再说 · 1 小时后；过了窗口 → 延后过（只读 salience.phase）', () => {
  assert.match(html, /function taskDispOf\(t\)/);
  assert.match(html, /label: s\.phase === "snoozed" \? \("晚点再说 · " \+ deferLabel\(\)\) : "延后过"/);
  assert.match(html, /disp: taskDispOf\(t\)/);
});

/* ---------- ⑪ plan-item：一句话拆出来的兄弟任务，详情里标注「和「主任务名」是同一句话里说的」 ---------- */

test('⑪ plan-item 标注：labels[0]=plan-item、主任务 id 在 labels[1]，按主任务名渲染一句话', () => {
  const note = loadTaskPlanItemNote();
  assert.equal(note({ labels: ['plan-item', 'm1'] }),
    '<p class="ax-note" style="margin-top:6px">和「交房租」是同一句话里说的</p>');
});

test('⑪ plan-item 兜底：主任务不在列表 → 用主任务 id；非 plan-item / 缺主任务 id → 不标注', () => {
  const note = loadTaskPlanItemNote();
  assert.equal(note({ labels: ['plan-item', 'x9'] }),
    '<p class="ax-note" style="margin-top:6px">和「x9」是同一句话里说的</p>', '主任务读不到名字时不编，用 id');
  assert.equal(note({ labels: ['tomorrow-plan', 'm1'] }), '');
  assert.equal(note({ labels: ['plan-item'] }), '');
  assert.equal(note({}), '');
});

test('⑪ plan-item 接线：mapTaskItem 透传 labels；详情在来源行之后调用 taskPlanItemNote', () => {
  assert.match(html, /labels: Array\.isArray\(t\.labels\) \? t\.labels : \[\],/, 'mapTaskItem 透传接口 labels');
  assert.match(html, /taskPlanItemNote\(task\) \+/, '详情渲染调用标注');
  assert.match(html, /labels\.indexOf\("plan-item"\) === -1 \|\| !labels\[1\]/, '只在 labels 含 plan-item 且带主任务 id 时标注');
});

/* ---------- ⑨ 渲染执行：renderTasks 原样提取 + 最小 DOM 桩，断言分组顺序/成员/折叠组 ---------- */

function fakeEl(tag) {
  const el = { tag, className: '', type: '', children: [], attrs: {}, text: '' };
  el.setAttribute = function (k, v) { this.attrs[k] = v; };
  el.appendChild = function (c) { this.children.push(c); return c; };
  Object.defineProperty(el, 'innerHTML', {
    set(v) { this.children = []; this._html = v; },
    get() { return this._html || ''; },
  });
  Object.defineProperty(el, 'textContent', {
    set(v) { this.text = String(v); },
    get() { return this.text; },
  });
  return el;
}

function renderTaskList(tasks) {
  const objStart = html.indexOf('var TASK_GROUP_OF = ');
  const objEnd = html.indexOf(';', objStart);
  const groupsStart = html.indexOf('var TASK_GROUPS = ');
  const groupsEnd = html.indexOf('];', groupsStart) + 2;
  const ctx = vm.createContext({
    document: { createElement: (tag) => fakeEl(tag) },
    $: () => null,
    renderWorkbar: () => {},
    taskCardEl: (task) => { const el = fakeEl('article'); el.taskId = task.id; return el; },
  });
  vm.runInContext(
    html.slice(objStart, objEnd) + ';\n' +
    html.slice(groupsStart, groupsEnd) + ';\n' +
    fnSource('taskSalienceGroup') + '\n' +
    fnSource('renderTasks') + '\n' +
    'var S = { tasks: ' + JSON.stringify(tasks) + ' };\n' +
    'var taskList = (function(){ var el = { children: [], appendChild: function(c){ this.children.push(c); return c; } };'
    + ' Object.defineProperty(el, "innerHTML", { set: function(v){ this.children = []; this._html = v; }, get: function(){ return this._html || ""; } }); return el; })();\n'
    + 'renderTasks();\n'
    + 'this.__out = { sections: taskList.children.map(function(sec){ var head = sec.children[0] || {}; return { cls: sec.className, title: head.text, fold: !!(head.attrs && ("data-fold" in head.attrs)), cardIds: (sec.children[1] || { children: [] }).children.map(function(c){ return c.taskId; }) }; }), html: taskList._html || "" };',
    ctx);
  return ctx.__out;
}

test('⑨ 渲染执行（R10.3）：五组按序渲染、成员按 phase 归组、无 salience 进折叠组；组内按 dueAt 升序（无 dueAt 最后，稳定）', () => {
  const out = renderTaskList([
    { id: 'a', disp: { key: 'pending' }, dueAt: 300, salience: { phase: 'overdue' } },
    { id: 'b', disp: { key: 'pending' }, dueAt: 500, salience: { phase: 'upcoming' } },
    { id: 'c', disp: { key: 'pending' }, dueAt: 900, salience: { phase: 'confirm' } },
    { id: 'd', disp: { key: 'pending' }, dueAt: 100, salience: { phase: 'dormant' } },
    { id: 'e', disp: { key: 'done' }, salience: null },      // 已完成：无 salience → 折叠组，不删
    { id: 'f', disp: { key: 'pending' }, dueAt: 800, salience: { phase: 'today' } },
    { id: 'g', disp: { key: 'pending' }, dueAt: 400, salience: { phase: 'due' } },
    { id: 'h', disp: { key: 'pending' }, dueAt: 200, salience: { phase: 'overdue' } },
    { id: 'i', disp: { key: 'pending' }, salience: { phase: 'upcoming' } }, // 无 dueAt → 排最后
    { id: 'j', disp: { key: 'pending' }, dueAt: 600, salience: { phase: 'upcoming' } },
  ]);
  assert.equal(out.sections.length, 5, '五组都非空才渲染');
  const plain = JSON.parse(JSON.stringify(out.sections)); // vm 跨 realm：先 JSON 归一再用 strict 比较
  assert.deepEqual(plain.map((s) => s.cls), ['task-group', 'task-group', 'task-group', 'task-group', 'task-group task-fold']);
  assert.deepEqual(plain.map((s) => s.title), ['已逾期 · 还能补', '今天', '接下来', '问一句', '已过期 / 较早 · 2 条']);
  assert.deepEqual(plain[0].cardIds, ['h', 'a', 'g'], '已逾期：dueAt 200→300→400（原顺序 a 在 g 前不保留，按时间）');
  assert.deepEqual(plain[1].cardIds, ['f'], '今天只放 phase=today（尚未到点）');
  assert.deepEqual(plain[2].cardIds, ['b', 'j', 'i'], '接下来：dueAt 500→600；无 dueAt 的 i 排最后');
  assert.deepEqual(plain[3].cardIds, ['c']);
  assert.deepEqual(plain[4].cardIds, ['d', 'e'], '折叠组同样按 dueAt（d=100，e 无时间在后）');
  assert.equal(plain[4].fold, true, '折叠组标题是 data-fold 按钮，默认收起');
  assert.equal(plain[0].fold, false);
});

test('⑨ 渲染执行：muted 仍不进列表；全空 → 空态文案', () => {
  const out = renderTaskList([
    { id: 'm', disp: { key: 'muted' }, salience: { phase: 'today' } },
    { id: 'x', disp: { key: 'pending' }, salience: { phase: 'overdue' } },
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(out.sections.map((s) => s.cardIds))), [['x']], 'muted 不渲染');
  const empty = renderTaskList([]);
  assert.equal(empty.sections.length, 0);
  assert.match(empty.html, /现在没有待处理的任务/);
});
