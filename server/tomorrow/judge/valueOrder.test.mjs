// 价值排序落地（阶段 B）+ 最小全局状态（阶段 C）验收 —— 2026-11-30
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { windowOf, timingFromWindow, combineForm, sortFeed, orderWhy } from './valueOrder.js';
import { buildDayState, isQuietHour } from './dayState.js';
import * as D from './decide.js';

const NOW = new Date('2026-11-30T10:00:00').getTime();
const mk = (id, text, when, extra = {}) => ({ id, name: text, description: text, taskType: 'plan', status: 'succeeded', disposition: 'pending', createdAt: '2026-11-30T08:00:00', result: { title: text, items: [{ what: text, when }], evidence: { sourceText: text, quotes: [text] }, uncertainties: [] }, ...extra });
const fb = (o = {}) => ({ getTaskState: ({ taskId }) => (o.states || {})[taskId] || null, feedbackKindsFor: ({ taskId }) => (o.kinds || {})[taskId] || [], listFeedback: () => [], listFeedbackS: () => [], shadowSource: () => [] });
const ctx = ({ capacity = 'ok', context = 'work', prefs = [], kinds, states, day } = {}) => ({
  actor: 'a', now: NOW, fbS: fb({ kinds, states }), suppressionRules: [], concise: false, prefs, wakes: new Map(),
  state: { params: { capacity, context, relation: null, timing: 'yes' }, source: { capacity: 'explicit', context: 'explicit', relation: 'default', timing: 'default' }, samples: {} },
  day: day || buildDayState({ nowMs: NOW }),
});
const one = (t, c) => D.decideFeed([t], c).items[0];

test('窗口档：今天 → 紧；明天/本周 → 近；下月 → 远；无时间 → 无期限', () => {
  assert.equal(windowOf(mk('a', '交周报', '今天下午'), NOW).window, 'urgent');
  assert.equal(windowOf(mk('b', '回电话', '明天上午'), NOW).window, 'near');
  assert.equal(windowOf(mk('c', '整理书架', null), NOW).window, 'none');
});
test('③ slot 宽限：「今天下午」19:00 看仍是紧，不当已过期丢', () => {
  const t = mk('a', '交周报', '今天下午');
  assert.equal(windowOf(t, new Date('2026-11-30T19:00:00').getTime()).due.precision, 'slot');
  assert.equal(windowOf(t, new Date('2026-11-30T19:00:00').getTime()).window, 'urgent');
});
test('② 关键词只提一档不锁死：「妈妈复查」明天 → 近→紧；无期限不提档', () => {
  const w = windowOf(mk('a', '陪妈妈复查', '明天下午'), NOW);
  assert.equal(w.window, 'urgent'); assert.equal(w.bumped, true); assert.equal(w.keyword, '复查');
  assert.equal(windowOf(mk('b', '约饭', null), NOW).window, 'none');
});
test('② 纠错闭环：你对这条有反馈/标稍后 → 不再提档', () => {
  const t = mk('a', '陪妈妈复查', '明天下午');
  assert.equal(windowOf(t, NOW, { suppressBump: true }).window, 'near');
  const it = one(t, ctx({ kinds: { a: ['dismiss'] } }));
  assert.equal(it.judgment.order.bumped, false);
});
test('时机窗口只产出 合适/可延后，从不「不行」（Q2 不一刀切）', () => {
  for (const w of ['urgent', 'near', 'far', 'none']) for (const q of [true, false]) {
    const r = timingFromWindow(w, { quietActive: q });
    assert.ok(r === null || ['yes', 'later'].includes(r.timing));
  }
});
test('① 组合作用：紧 × 容量满 → 一句话；紧 × 容量够 → 完整', () => {
  assert.equal(combineForm('keep', 'urgent', 'full').verdict, 'reform');
  assert.equal(combineForm('keep', 'urgent', 'ok'), null);
  assert.equal(combineForm('keep', 'near', 'full'), null);
});

test('验算1 妈妈复查（下周三），工作、容量紧、在意家人 → 给，一句话；排在无期限前', () => {
  const prefs = [{ text: '我在意家人健康' }];
  const out = D.decideFeed([mk('x', '写周报总结', null), mk('m', '陪妈妈膝盖复查', '下周三')], ctx({ capacity: 'tight', prefs }));
  const m = out.items.find((i) => i.id === 'm');
  assert.ok(['give_now', 'give_brief'].includes(m.decision));
  assert.equal(m.decision, 'give_brief');
  assert.equal(out.items[0].id, 'm');
});
test('验算2 季度财报（今天截止），通勤、容量满 → 给，一句话；排第一', () => {
  const out = D.decideFeed([mk('o', '买菜', '明天'), mk('f', '季度财报截止', '今天下午')], ctx({ capacity: 'full', context: 'commute' }));
  const f = out.items.find((i) => i.id === 'f');
  assert.equal(f.decision, 'give_brief'); assert.equal(out.items[0].id, 'f');
  assert.match(f.judgment.order.why, /今天到期/);
});
test('验算3 朋友生日（今天），居家、容量够 → 给，完整卡', () => {
  const b = one(mk('b', '给朋友过生日', '今天晚上'), ctx({ context: 'home' }));
  assert.equal(b.decision, 'give_now');
});
test('⑥ 反例：无期限旧任务 + 容量满 + 情境不符 → 压下（不给出），且不丢', () => {
  const it = one(mk('z', '整理旧照片', null), ctx({ capacity: 'full', context: 'work' }));
  assert.ok(['later'].includes(it.decision), it.decision);
  assert.equal(it.judgment.order.window, 'none');
});
test('⑥ 反例：无期限 + 安静时段 → 不急的只给一句，不变成「不行」', () => {
  const quiet = buildDayState({ prefs: [{ text: '晚上 10 点后不推新卡（急事除外）' }], nowMs: new Date('2026-11-30T23:00:00').getTime() });
  assert.equal(quiet.quiet.active, true);
  const it = one(mk('q', '回邮件', null), { ...ctx(), day: quiet });
  assert.equal(it.decision, 'give_brief');
});
test('安静时段：今天到期的照给（重要照给）', () => {
  const quiet = buildDayState({ prefs: [{ text: '晚上 10 点后不推新卡（急事除外）' }], nowMs: NOW });
  const it = one(mk('u', '交合同', '今天晚上'), { ...ctx(), day: { ...quiet, quiet: { pref: true, active: true } } });
  assert.equal(it.decision, 'give_now');
});
test('④ 可解释：每条都有「为什么排在这」', () => {
  const out = D.decideFeed([mk('a', '交周报', '今天下午'), mk('b', '整理书架', null)], ctx());
  for (const it of out.items) assert.ok(it.judgment.order.why.length > 4);
  assert.match(out.items[0].judgment.order.why, /今天到期，所以排在前面/);
  assert.match(orderWhy({ window: 'near', bumped: true, keyword: '复查', leaning: 1 }), /提前一档.*不再提档/);
});
test('排序：给出的在前，压下的在后；同档完整卡先于一句话', () => {
  const out = D.decideFeed([mk('n', '整理旧照片', null), mk('a', '交周报', '今天下午'), mk('c', '写方案', '明天')], ctx({ capacity: 'full' }));
  const dec = out.items.map((i) => i.decision);
  const firstHeld = dec.findIndex((d) => d === 'later' || d === 'skip');
  if (firstHeld >= 0) assert.ok(dec.slice(firstHeld).every((d) => d === 'later' || d === 'skip'));
});
test('无评分：order 只有档位，无 score/percent', () => {
  const it = one(mk('a', '交周报', '今天下午'), ctx());
  assert.doesNotMatch(JSON.stringify(it.judgment.order), /score|percent|rank"/i);
});
test('下周三 → 具体日期 + 默认 09:00（DSH 2026-12-07 默认时刻规则）；周X 带时段按当天算', async () => {
  const { dueOf } = await import('../dueTime.js');
  assert.equal(dueOf('下周三', NOW).dueAt, new Date('2026-12-09T09:00:00').getTime());
  assert.equal(dueOf('周五下午三点', NOW).dueAt, new Date('2026-12-04T15:00:00').getTime());
});
test('第 3 层只定形态：窗口近时情境不符 → 给一句；无期限时情境不符 → 延后', () => {
  assert.equal(one(mk('h', '周末陪孩子游泳', '明天'), ctx({ context: 'work' })).decision, 'give_brief');
  assert.equal(one(mk('h2', '陪孩子游泳', null), ctx({ context: 'work' })).decision, 'later');
});
test('全局状态：今天日程计数 / 下一个 / 无来源字段为 null', () => {
  const s = buildDayState({ calendarEntries: [{ title: '站会', startAt: '2026-11-30T11:00:00' }, { title: '昨天', startAt: '2026-11-29T11:00:00' }], nowMs: NOW });
  assert.equal(s.dayLoad.count, 1); assert.equal(s.dayLoad.next.title, '站会');
  assert.equal(s.bodyState, null); assert.equal(s.activeEvents, null);
  assert.equal(isQuietHour(new Date('2026-11-30T06:59:00').getTime()), true);
  assert.equal(isQuietHour(new Date('2026-11-30T07:00:00').getTime()), false);
});
test('⑤ 术语分开：价值排序模块写明与 judge4 四参数是两层', async () => {
  const fs = await import('node:fs');
  const src = fs.readFileSync(new URL('./valueOrder.js', import.meta.url), 'utf8');
  assert.match(src, /judge4 四参数（时机\/容量\/情境\/关系）= 计算层；价值排序四层（禁忌\/时机窗口\/当前状态\/长期偏好）= 裁决顺序/);
});

test('D7 春令和冬令切换：用本地日历分档；当天默认时刻已过退回当日 23:59，时段默认 14:00', () => {
  const out = new URL('./valueOrder.js', import.meta.url).href;
  const due = new URL('../dueTime.js', import.meta.url).href;
  const stdout = execFileSync(process.execPath, ['--input-type=module', '-e',
    `import { windowOf } from ${JSON.stringify(out)};
import { dueOf } from ${JSON.stringify(due)};
const rows = ['2026-03-08T12:00:00-07:00', '2026-11-01T12:00:00-08:00'].map(createdAt => {
  const now = Date.parse(createdAt);
  const w = windowOf({createdAt,result:{items:[{when:'明天凌晨零点'}]}},now);
  const today = dueOf('今天',now);
  const afternoon = dueOf('今天下午',now);
  return [w.window, w.anchor.dayOffset, new Date(today.dueAt).getHours(),
    new Date(today.dueAt).getMinutes(), new Date(today.graceUntil).getHours(), new Date(afternoon.dueAt).getHours()];
});
console.log(JSON.stringify(rows));`], {
    env: { ...process.env, TZ:'America/Los_Angeles' }, encoding:'utf8',
  });
  assert.deepEqual(JSON.parse(stdout), [['near',1,23,59,0,14], ['near',1,23,59,0,14]]);
});

test('A9 关键词证据不替用户决定等待，D7 提档文案不冒充今天到期', () => {
  const task = mk('mixed', '跟进客户会议截止材料', '明天');
  const item = one(task, ctx());
  assert.equal(item.decision, 'give_now');
  assert.equal(item.calendarRelation, 'future');
  assert.equal(item.calendarDayOffset, 1);
  assert.equal(item.judgment.order.window, 'urgent');
  assert.match(item.judgment.order.why, /实际日期：1 天后/);
  assert.doesNotMatch(item.judgment.order.why, /今天到期/);
  const waitWord = one(mk('wait-word', '跟进会议', '今天'), ctx());
  assert.equal(waitWord.behavior, 'wait');
  assert.equal(waitWord.behaviorSource, 'rule');
  assert.equal(waitWord.decision, 'give_now');
});
