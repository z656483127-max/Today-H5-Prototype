// 基座补全 #6（2026-12-11）：date_calc / calc 确定性工具 + 触发判定 + 接线。
import test from 'node:test';
import assert from 'node:assert/strict';
import { dateCalc, calc, evaluate, calcStatement, todayInShanghai } from '../../lib/calc.js';
import { CALC_TOOLS, TOOLS, executeTool } from '../../lib/tools.js';
import { prepareReply } from './chat/reply.js';
import { buildCatalog } from './runtime/catalog.js';
import { toolDefinitions } from './chat/toolDefs.js';

// 2026-12-10 是周四；UTC 16:30 已是上海 12-11（周五）
const THU = Date.UTC(2026, 11, 10, 4, 0);
const LATE = Date.UTC(2026, 11, 10, 16, 30);

test('今天按上海时区取日历日', () => {
  assert.deepEqual(todayInShanghai(THU), { y: 2026, m: 12, d: 10 });
  assert.deepEqual(todayInShanghai(LATE), { y: 2026, m: 12, d: 11 });
});

test('date_calc：下周三 / 下下周五 / 三天后 / 跨月 / 还有几天 / 月末', () => {
  assert.equal(dateCalc({ weekday: 3, week_offset: 1 }, { nowMs: THU }).data.date, '2026-12-16');
  assert.equal(dateCalc({ weekday: 5, week_offset: 2 }, { nowMs: THU }).data.date, '2026-12-25');
  assert.equal(dateCalc({ add_days: 3 }, { nowMs: THU }).text, '2026-12-13（周日）');
  assert.equal(dateCalc({ add_days: 25 }, { nowMs: THU }).data.date, '2027-01-04');
  const left = dateCalc({ to: '2027-01-01' }, { nowMs: THU });
  assert.equal(left.data.diffDays, 22);
  assert.match(left.text, /相差 22 天/);
  assert.equal(dateCalc({ from: '2026-01-31', add_months: 1 }).data.date, '2026-02-28');
  assert.equal(dateCalc({ from: '2028-02-28', add_days: 1 }).data.date, '2028-02-29');
  assert.equal(dateCalc({ from: '2026-12-13', weekday: 1 }).data.date, '2026-12-07', '周日所在周的周一');
});

test('date_calc：坏输入如实报错', () => {
  assert.equal(dateCalc({ from: '2026-02-30' }).ok, false);
  assert.equal(dateCalc({ weekday: 8 }).ok, false);
  assert.equal(dateCalc({ to: '明天' }).ok, false);
});

test('calc：四则/括号/百分比/乘方/中文符号；不 eval、坏式子报错', () => {
  assert.equal(evaluate('(268+132)*0.85/3'), 113.333333333);
  assert.equal(evaluate('1200*15%'), 180);
  assert.equal(evaluate('10 % 3'), 1);
  assert.equal(evaluate('2^10'), 1024);
  assert.equal(evaluate('（3＋4）×2'.replace('＋', '+')), 14);
  assert.equal(evaluate('0.1+0.2'), 0.3);
  assert.equal(evaluate('-3*-2'), 6);
  assert.equal(evaluate('1/0'), null);
  assert.equal(evaluate('process.exit()'), null);
  assert.equal(evaluate('2+'), null);
  assert.equal(calc({ expression: '1,200 * 3' }).data.value, 3600);
  assert.equal(calc({ expression: 'abc' }).ok, false);
});

test('触发判定：像要算才给，闲聊不给', () => {
  for (const s of ['下周三是几号', '离元旦还有几天', '三天后星期几', '268+132 打85折三个人分摊每人多少', '1200*15%等于多少']) assert.equal(calcStatement(s), true, s);
  for (const s of ['今天好累', '帮我建个任务明天交报告', '周三开会的事你记得吗', '我们三个人去吃饭']) assert.equal(calcStatement(s), false, s);
});

test('执行器与目录接线：executeTool 能跑、登记为只读+幂等、两个面都能用', async () => {
  const r = await executeTool('date_calc', { add_days: 1 }, { nowMs: THU });
  assert.equal(r.data.date, '2026-12-11');
  assert.equal((await executeTool('calc', { expression: '6*7' }, {})).data.value, 42);
  const reg = buildCatalog(toolDefinitions());
  for (const name of ['date_calc', 'calc']) {
    const cap = reg.get(name);
    assert.ok(cap, name);
    assert.equal(cap.risk, 'read');
    assert.equal(cap.idempotent, true);
    assert.deepEqual([...cap.surfaces].sort(), ['agent', 'chat']);
  }
  assert.ok(!TOOLS.some((t) => t.function.name === 'calc'), '不进普通轮工具集');
});

test('prepareReply：calcTools 才追加工具与提示；不给时请求形状不变', () => {
  const history = [{ role: 'user', content: '下周三是几号' }];
  const off = prepareReply({ history, noTools: false });
  const on = prepareReply({ history, noTools: false, calcTools: true });
  const names = (x) => (x.tools || []).map((t) => t.function.name);
  assert.ok(!names(off).includes('date_calc'));
  assert.ok(names(on).includes('date_calc') && names(on).includes('calc'));
  assert.equal(names(on).length, names(off).length + CALC_TOOLS.length);
});
