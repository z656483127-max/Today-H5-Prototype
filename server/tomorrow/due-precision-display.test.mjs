// due-precision-display.test.mjs —— DSH 2026-12-07 任务页时间精度显示（T1 dueTime.js precision 接线）：
// ① 生产链：dueOf →（task_create 时间归一）duePlan → store.duePrecision → GET /api/tomorrow/tasks(+详情) 透传；
// ② 渲染链：public/tomorrow.html 的 dueDisplayOf / taskCardEl 原样提取到 vm 行为断言 + 页面静态接线断言。
// 口径（用户规则）：precision=day →「全天」/ slot →「下午」/ minute → 具体时刻（20:00）/ week →「本周/下周」/
//   无 dueAt →「时间待确认」；09:00、14:00 等默认到点只是内部到点判定，不是用户承诺的时间，不显示。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tomorrowPageSource } from '../../scripts/lib/page-source.mjs';

// 与部署/业务时区一致：duePlan 的「同本地日历日」判定只在业务时区（北京）下可复现；
// p5 测试进程不继承宿主机 TZ，这里显式固定，避免在 UTC/PST 机器上出现时区相关的假红。
process.env.TZ = 'Asia/Shanghai';

const root = fileURLToPath(new URL('../../', import.meta.url));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'due-precision-'));
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.STORE_BACKEND = 'sqlite';
process.env.P5_STORE_PATH = path.join(dir, 'p5.sqlite');
process.env.P5_SESSION_SECRET = 'due-precision-local-session';
process.env.TOMORROW_STATE_PATH = path.join(dir, 'tomorrow-state.json');
delete process.env.TOMORROW_DEMO_ACTOR;
delete process.env.TOMORROW_AUTHN_ENABLED;
fs.mkdirSync(path.join(dir, 'store'), { recursive: true });

const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'next/server') return next('next/server.js', context);
    if (specifier.startsWith('@/')) {
      const base = path.join(root, specifier.slice(2));
      const filename = [base + '.js', path.join(base, 'index.js')].find((file) => fs.existsSync(file));
      if (filename) return { url: pathToFileURL(filename).href, shortCircuit: true };
    }
    return next(specifier, context);
  },
});

test.after(() => {
  hooks.deregister();
  try { globalThis.__todaySqlite?.close?.(); } catch { /* ignore */ }
  delete globalThis.__todaySqlite;
  fs.rmSync(dir, { recursive: true, force: true });
});

const { store } = await import('../store/index.js');
const { dueOf, duePlan } = await import('./dueTime.js');
const { projectTask } = await import('./taskProjection.js');
const { executePlan, earliestDueOf, earliestDueAtOf } = await import('./planService.js');
const { issueSession } = await import('../p5/auth.js');
const listRoute = await import('../../app/api/tomorrow/tasks/route.js');
const detailRoute = await import('../../app/api/tomorrow/tasks/[taskId]/route.js');
const html = tomorrowPageSource();

const B = new Date('2026-11-29T20:00:00').getTime(); // 周日 20:00（与 dueTime.test.mjs 同基准）
const AT = (s) => new Date(s).getTime();

/* ---------- ① 生产链：when 整句 → dueOf 的 precision ---------- */

test('① dueOf 整句：「下周三交房租」→ day（内部 09:00）；「晚上8点交房租」→ minute 20:00；「明天下午交房租」→ slot 14:00', () => {
  const day = dueOf('下周三交房租', B);
  assert.equal(day.precision, 'day');
  assert.equal(day.dueAt, AT('2026-12-02T09:00:00'), 'day 精度内部到点是当天 09:00');
  const minute = dueOf('晚上8点交房租', B);
  assert.equal(minute.precision, 'minute');
  assert.equal(minute.dueAt, AT('2026-11-29T20:00:00'));
  const slot = dueOf('明天下午交房租', B);
  assert.equal(slot.precision, 'slot');
  assert.equal(slot.dueAt, AT('2026-11-30T14:00:00'));
});

test('① duePlan：中文 when 直接采信（模型把周期词原样给 dueAt 也不丢精度）', () => {
  assert.deepEqual(duePlan('下周三', '下周三交房租', B), { dueAt: AT('2026-12-02T09:00:00'), precision: 'day' });
  assert.deepEqual(duePlan('明天下午', '明天下午整理报价', B), { dueAt: AT('2026-11-30T14:00:00'), precision: 'slot' });
});

test('① duePlan：模型给 ISO + 原话「下周三交房租」→ 保留 ISO dueAt、precision=day（同本地日历日才采信）', () => {
  const iso = '2026-12-02T09:00:00+08:00';
  const r = duePlan(iso, '下周三交房租', B);
  assert.equal(r.dueAt, Date.parse(iso));
  assert.equal(r.precision, 'day');
});

test('① duePlan：模型 ISO 与原话不是同一天 → precision=null（不猜，前端按旧口径显示具体时刻）', () => {
  const r = duePlan('2026-12-03T09:00:00', '下周三交房租', B);
  assert.equal(r.dueAt, AT('2026-12-03T09:00:00'));
  assert.equal(r.precision, null);
});

test('① duePlan：模型没给时间 → 用用户原话的 dueOf（单一来源）；原话也没时间 → null（不编造）', () => {
  assert.deepEqual(duePlan(null, '下周三交房租', B), { dueAt: AT('2026-12-02T09:00:00'), precision: 'day' });
  assert.deepEqual(duePlan('', '交房租', B), { dueAt: null, precision: null });
});

test('① duePlan：minute 精度 ±90 分钟容差（「晚上8点」ISO 20:30 采信 minute；22:30 对不上 → null）', () => {
  const ok = duePlan('2026-11-29T20:30:00', '晚上8点交房租', B);
  assert.equal(ok.dueAt, AT('2026-11-29T20:30:00'));
  assert.equal(ok.precision, 'minute');
  assert.equal(duePlan('2026-11-29T22:30:00', '晚上8点交房租', B).precision, null);
});

/* ---------- ① 落库与接口透传（task.dueAt + task.duePrecision） ---------- */

test('① store：duePrecision 随 dueAt 落库，get/list/projectTask 都读得到', () => {
  store.tasks.create({ id: 'dp-get', name: '下周三交房租', status: 'succeeded', taskType: 'plan', dueAt: AT('2026-12-09T09:00:00'), duePrecision: 'day' });
  const got = store.tasks.get('dp-get');
  assert.equal(got.dueAt, AT('2026-12-09T09:00:00'));
  assert.equal(got.duePrecision, 'day');
  assert.equal(projectTask(got).duePrecision, 'day');
  const listed = store.tasks.list({ limit: 50 }).find((t) => t.id === 'dp-get');
  assert.equal(listed.duePrecision, 'day');
});

test('① store：非法精度不落库；update 可改/清空精度（不推进内容版本）', () => {
  store.tasks.create({ id: 'dp-upd', name: '晚上8点交房租', status: 'succeeded', taskType: 'plan' });
  store.tasks.update('dp-upd', { dueAt: AT('2026-12-09T20:00:00'), duePrecision: 'bogus' });
  assert.equal(store.tasks.get('dp-upd').duePrecision ?? null, null, '非法精度不落库');
  const v1 = store.tasks.get('dp-upd').version;
  store.tasks.update('dp-upd', { duePrecision: 'minute' });
  assert.equal(store.tasks.get('dp-upd').duePrecision, 'minute');
  assert.equal(store.tasks.get('dp-upd').version, v1, '精度属时间元数据，不推进内容版本');
  store.tasks.update('dp-upd', { duePrecision: null });
  assert.equal(store.tasks.get('dp-upd').duePrecision ?? null, null);
});

test('① store：用户手选具体时间（rescheduleDueAt）→ duePrecision=minute；同值同精度不重复改', () => {
  store.tasks.create({ id: 'dp-resched', name: '交房租', status: 'succeeded', taskType: 'plan', dueAt: AT('2026-12-09T09:00:00'), duePrecision: 'day' });
  const version = store.tasks.get('dp-resched').version;
  const r = store.tasks.rescheduleDueAt({ id: 'dp-resched', dueAt: AT('2026-12-10T20:00:00'), expectedVersion: version });
  assert.equal(r.ok, true);
  assert.equal(store.tasks.get('dp-resched').duePrecision, 'minute', '改期=用户明确到点，精度升为 minute');
  const same = store.tasks.rescheduleDueAt({ id: 'dp-resched', dueAt: AT('2026-12-10T20:00:00'), expectedVersion: store.tasks.get('dp-resched').version });
  assert.equal(same.changed, false);
});

test('① planService：earliestDueOf 产出 precision；executePlan 把 duePrecision 写进任务行', async () => {
  const draft = { items: [{ when: '明天下午' }, { when: '明天上午' }] };
  assert.deepEqual(earliestDueOf(draft), { dueAt: dueOf('明天上午').dueAt, precision: 'slot' });
  assert.equal(earliestDueAtOf(draft), dueOf('明天上午').dueAt, '旧函数仍返回最早的 dueAt 毫秒');
  assert.equal(earliestDueAtOf({ items: [{ when: '明天下午' }, { when: '明天上午' }] }), dueOf('明天上午').dueAt);
  const r = await executePlan({ text: '明天上午整理项目方案', operationId: 'due-precision-plan-1', taskStore: store, actor: 'alice' });
  assert.equal(r.ok, true);
  const task = store.tasks.get(r.task.id);
  assert.equal(task.dueAt, dueOf('明天上午').dueAt);
  assert.equal(task.duePrecision, 'slot');
});

test('① GET /api/tomorrow/tasks 与详情接口透传 duePrecision（前端拿得到 dueAt+precision）', async () => {
  store.tasks.create({ id: 'dp-api', name: '下周三交房租', status: 'succeeded', taskType: 'plan', dueAt: AT('2026-12-09T09:00:00'), duePrecision: 'day' });
  const headers = { 'x-p5-session': issueSession('demo-operator') };
  const listRes = await listRoute.GET(new Request('http://localhost/api/tomorrow/tasks?limit=50', { headers }));
  assert.equal(listRes.status, 200);
  const item = (await listRes.json()).items.find((t) => t.id === 'dp-api');
  assert.equal(item.dueAt, AT('2026-12-09T09:00:00'));
  assert.equal(item.duePrecision, 'day');
  const detailRes = await detailRoute.GET(
    new Request('http://localhost/api/tomorrow/tasks/dp-api', { headers }),
    { params: Promise.resolve({ taskId: 'dp-api' }) },
  );
  assert.equal(detailRes.status, 200);
  const detail = (await detailRes.json()).task;
  assert.equal(detail.duePrecision, 'day');
});

/* ---------- ② 渲染链：dueDisplayOf / taskCardEl（从 public/tomorrow.html 原样提取） ---------- */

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

function dueHelperSource() {
  const vStart = html.indexOf('var DUE_SLOT_WORD = ');
  assert.ok(vStart > 0, 'tomorrow.html 未找到 DUE_SLOT_WORD 定义');
  const vEnd = html.indexOf(';', vStart) + 1;
  return html.slice(vStart, vEnd) + '\n' + fnSource('taskDueRel') + '\n' + fnSource('dueDayRelOf') + '\n' + fnSource('dueDisplayOf');
}

function loadPageHelpers() {
  const ctx = vm.createContext({});
  vm.runInContext(dueHelperSource() + ';', ctx);
  return ctx;
}

function loadTaskCardEl() {
  const ctx = vm.createContext({
    taskQuickActions: () => [],
    esc: (s) => String(s),
    document: { createElement: () => ({ style: { setProperty() {} }, setAttribute() {}, addEventListener() {}, innerHTML: '', querySelector: () => null }) },
  });
  vm.runInContext(dueHelperSource() + '\n' + fnSource('taskCardEl') + ';', ctx);
  return ctx.taskCardEl;
}

function dueOfTaskView(t, now) { return loadPageHelpers().dueDisplayOf(t, now); }

test('② dueDisplayOf：precision=day →「全天」，不显示 09:00（内部到点不是承诺时间）', () => {
  const r = dueOfTaskView({ dueAt: AT('2026-12-10T09:00:00'), duePrecision: 'day', remote: true }, AT('2026-12-07T12:00:00'));
  assert.equal(r.text, '12月10日 · 全天');
  assert.doesNotMatch(r.text, /09:00/);
  assert.equal(r.rel, '还有 3 天');
  assert.equal(r.hasTime, true);
});

test('② dueDisplayOf：precision=slot → 时段词（下午），不显示 14:00', () => {
  const r = dueOfTaskView({ dueAt: AT('2026-12-10T14:00:00'), duePrecision: 'slot', remote: true }, AT('2026-12-07T12:00:00'));
  assert.equal(r.text, '12月10日 · 下午');
  assert.doesNotMatch(r.text, /14:00/);
});

test('② dueDisplayOf：precision=minute → 具体时刻 20:00；precision=week → 本周/下周（周范围）', () => {
  const minute = dueOfTaskView({ dueAt: AT('2026-12-10T20:00:00'), duePrecision: 'minute', remote: true }, AT('2026-12-07T12:00:00'));
  assert.equal(minute.text, '12月10日 20:00');
  const thisWeek = dueOfTaskView({ dueAt: AT('2026-12-13T23:59:00'), duePrecision: 'week', remote: true }, AT('2026-12-07T12:00:00'));
  assert.equal(thisWeek.text, '本周（截止 12月13日）');
  const nextWeek = dueOfTaskView({ dueAt: AT('2026-12-20T23:59:00'), duePrecision: 'week', remote: true }, AT('2026-12-07T12:00:00'));
  assert.equal(nextWeek.text, '下周（截止 12月20日）');
});

test('② dueDisplayOf：无 dueAt →「时间待确认」；无 precision 的旧任务保持具体时刻（不猜成全天）', () => {
  const none = JSON.parse(JSON.stringify(dueOfTaskView({ dueAt: null, duePrecision: null, remote: true }, AT('2026-12-07T12:00:00'))));
  assert.deepEqual(none, { text: '时间待确认', rel: '', hasTime: false });
  const legacy = dueOfTaskView({ dueAt: AT('2026-12-10T09:00:00'), remote: true }, AT('2026-12-07T12:00:00'));
  assert.equal(legacy.text, '12月10日 09:00', '旧任务没有 precision 就不猜，仍显示真实 dueAt');
});

test('② taskCardEl：day 任务卡显示「到期 … · 全天」，不出现 09:00', () => {
  const card = loadTaskCardEl();
  const dueAt = new Date(Date.now() + 3 * 86400000); dueAt.setHours(9, 0, 0, 0);
  const el = card({ id: 't1', remote: true, title: '交房租', subtitle: '', exec: { cls: 'tag-run', key: 'queued', label: '排队中' }, disp: { cls: 'tag-now', label: '待处置' }, dueAt: dueAt.getTime(), duePrecision: 'day', salience: null, delivery: null, hint: '', labels: [] }, 0);
  assert.match(el.innerHTML, /到期 \d+月\d+日 · 全天/);
  assert.doesNotMatch(el.innerHTML, /09:00/);
});

test('② cardDetailElements（任务核对·时间）：task 详情里也按精度显示全天，不显示内部到点', () => {
  const ctx = vm.createContext({
    esc: (s) => String(s),
    fmtWhen: (iso) => { const d = new Date(Date.parse(iso)); return (d.getMonth() + 1) + '月' + d.getDate() + '日 ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); },
    cardActionButtons: () => '',
  });
  vm.runInContext(dueHelperSource() + '\n' + fnSource('cardDetailElements') + ';', ctx);
  const task = {
    id: 't2', remote: true, dueAt: AT('2026-12-16T09:00:00'), duePrecision: 'day',
    cardContract: { elements: { conclusion: '交房租', basis: [], sources: { text: '原文', taskId: 't2' }, timing: { dueAt: AT('2026-12-16T09:00:00') } } },
  };
  const out = ctx.cardDetailElements(task);
  assert.match(out, /时间：<\/b>12月16日 · 全天/, '任务核对·时间按 day 精度显示全天');
  assert.doesNotMatch(out, /09:00/);
});

test('② 页面静态接线：mapTaskItem 透传 duePrecision，任务卡/详情按 dueDisplayOf 渲染，不再用 fmtWhen 直接拼到期', () => {
  assert.match(html, /dueAt: Number\.isFinite\(t\.dueAt\) \? t\.dueAt : null, duePrecision: typeof t\.duePrecision === "string" \? t\.duePrecision : null,/);
  assert.ok(html.includes('var dueView = dueDisplayOf(task);'), '任务卡按精度渲染');
  assert.ok(html.includes('var dv = dueDisplayOf(task);'), '任务详情按精度渲染');
  assert.doesNotMatch(html, /fmtWhen\(new Date\(Number\(task\.dueAt\)\)\.toISOString\(\)\)/, '详情到期不再直接 fmtWhen 编到分');
  assert.doesNotMatch(html, /fmtWhen\(new Date\(task\.dueAt\)\.toISOString\(\)\)/, '任务卡到期不再直接 fmtWhen 编到分');
});
