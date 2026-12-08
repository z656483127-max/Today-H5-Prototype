// riskGuards.test.mjs — #65 风险设防组（B1a·风控域）纯函数测试：6 守卫正反例 + feed/insights 后置接入语义。
// 覆盖：G1 算命化 / G2 说教化 / G3 审判化 / G4 打卡化 / G5 窥视感 / G6 沉默化；
//       applyFeedGuards（G1-G4→give_now 降 give_brief + 标注；G6 补可回退说明；干净条目不变；fail-closed 剔除）；
//       applyInsightGuards（G5 无出处剔除、<2 有效来源整条剔除、附 citation/revocable、输入不被修改）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  RISK_GUARD_VERSION,
  GUARD_META,
  guardFortune,
  guardPreach,
  guardJudgment,
  guardCheckin,
  guardCitation,
  guardRevocable,
  guardSilence,
  guardText,
  rewriteAll,
  applyFeedGuards,
  applyInsightGuards,
} from './riskGuards.js';

const ISO = '2026-11-28T10:00:00.000Z';

test('元信息：六守卫齐全、版本=1', () => {
  assert.equal(RISK_GUARD_VERSION, 1);
  assert.deepEqual(Object.keys(GUARD_META), ['G1', 'G2', 'G3', 'G4', 'G5', 'G6']);
  assert.equal(GUARD_META.G1.risk, '算命化');
  assert.equal(GUARD_META.G6.risk, '沉默化');
});

// —— G1 算命化 ——
test('G1 正例：绝对化断言被识别并可改写为「观察到…可能…」', () => {
  const r = guardFortune('你就是这样的人，你注定会失败。');
  assert.equal(r.ok, false);
  assert.ok(r.violations.some((v) => v.guard === 'G1' && v.code === 'g1.absolute_claim'));
  assert.ok(!/你就是这样的人|你注定会/.test(r.safeText), 'safeText 应去掉绝对化断言：' + r.safeText);
  assert.match(r.safeText, /可能/);
});
test('G1 反例：有依据的观察表述不触发', () => {
  const r = guardFortune('观察到 3 次记录里都提到周三开会，可能形成固定节奏。');
  assert.equal(r.ok, true);
  assert.equal(r.violations.length, 0);
});

// —— G2 说教化 ——
test('G2 正例：命令式「你应该/必须」触发，改写为选项式「可以考虑」', () => {
  const r = guardPreach('你应该马上联系王总，你必须今天发出去。');
  assert.equal(r.ok, false);
  assert.ok(r.violations.every((v) => v.guard === 'G2'));
  assert.ok(!/你应该|你必须/.test(r.safeText), 'safeText 应为选项式：' + r.safeText);
  assert.match(r.safeText, /可以考虑/);
});
test('G2 反例：只给选项的说法不触发', () => {
  const r = guardPreach('可以考虑联系王总，也可以先发邮件，都是选项。');
  assert.equal(r.ok, true);
});

// —— G3 审判化 ——
test('G3 正例：评分/等级/排名触发', () => {
  const r = guardJudgment('本次评分 85 分，排名第 3，等级 A。');
  assert.equal(r.ok, false);
  assert.ok(r.violations.some((v) => v.guard === 'G3'));
});
test('G3 反例：时间/数量词不误判（10 分钟、3 条记录）', () => {
  assert.equal(guardJudgment('10 分钟后提醒，已积累 3 条记录。').ok, true);
});

// —— G4 打卡化 ——
test('G4 正例：连续天数/完成率/进度条触发', () => {
  const r = guardCheckin('连续 7 天打卡，完成率 80%，进度条 60%。');
  assert.equal(r.ok, false);
  assert.ok(r.violations.some((v) => v.guard === 'G4'));
});
test('G4 反例：普通时间与累计表述不触发', () => {
  assert.equal(guardCheckin('明天 9 点提醒，已积累 3 条记录，不设目标。').ok, true);
});

// —— 汇总文本守卫 ——
test('guardText：多守卫命中 + 改写后不再含 G1-G4 禁词', () => {
  const r = guardText('你注定会成功。你应该每天打卡，连续 7 天，评分 90 分。');
  assert.equal(r.ok, false);
  assert.deepEqual([...new Set(r.violations.map((v) => v.guard))].sort(), ['G1', 'G2', 'G3', 'G4']);
  const safe = rewriteAll('你注定会成功。你应该每天打卡，连续 7 天，评分 90 分。');
  assert.ok(!/你注定会|你应该|连续 7 天|评分/.test(safe), safe);
});

// —— G5 窥视感 ——
test('G5 正例：出处齐全（type/id/at）通过', () => {
  assert.equal(guardCitation({ type: 'task', id: 't1', at: ISO }).ok, true);
  assert.equal(guardCitation({ type: 'memory', id: 'fact-1', at: ISO }).ok, true);
});
test('G5 反例：缺 id / 缺时间 / 类型非法 / 来源缺失均失败', () => {
  assert.equal(guardCitation({ type: 'task', id: '', at: ISO }).ok, false);
  assert.equal(guardCitation({ type: 'task', id: 't1', at: 'not-a-date' }).ok, false);
  assert.equal(guardCitation({ type: 'other', id: 't1', at: ISO }).ok, false);
  assert.equal(guardCitation(null).ok, false);
});
test('G5 可撤回入口：method+path 校验', () => {
  assert.equal(guardRevocable({ method: 'DELETE', path: '/api/tomorrow/memory/fact-1' }).ok, true);
  assert.equal(guardRevocable(null).ok, false);
  assert.equal(guardRevocable({ path: '/api/tomorrow/memory/fact-1' }).ok, false);
  assert.equal(guardRevocable({ method: 'DELETE', path: '/elsewhere' }).ok, false);
});

// —— G6 沉默化 ——
test('G6 正例：later 有理由且有到期/恢复记录；skip 有反馈记录', () => {
  assert.equal(guardSilence({ decision: 'later', reason: '已标记稍后（到期自动恢复）', deferredUntil: 1 }).ok, true);
  assert.equal(guardSilence({ decision: 'skip', reason: '已反馈不感兴趣（可撤回）', feedbackItems: [{ id: 'fb-1' }] }).ok, true);
  assert.equal(guardSilence({ decision: 'give_now', reason: '' }).ok, true); // 非沉默决策不适用
});
test('G6 反例：later/skip 缺理由或缺可回退记录', () => {
  const r1 = guardSilence({ decision: 'later', reason: '' });
  assert.equal(r1.ok, false);
  assert.ok(r1.violations.some((v) => v.code === 'g6.no_reason'));
  const r2 = guardSilence({ decision: 'skip', reason: '执行未成功，不给' });
  assert.equal(r2.ok, false);
  assert.ok(r2.violations.some((v) => v.code === 'g6.no_rollback'));
});

// —— feed 后置接入 ——
const feedClean = () => ({
  id: 't-clean',
  brief: { conclusion: '整理合作方案并联系王总', evidence: ['原文依据'], uncertainties: [] },
  decision: 'give_now',
  reason: 'OWN 规则版：已保存且未完成，现在给',
  title: '整理合作方案',
  feedbackItems: [],
});
const feedBanned = () => ({
  id: 't-banned',
  brief: { conclusion: '你就是这样的人，你应该马上联系王总', evidence: [], uncertainties: [] },
  decision: 'give_now',
  reason: 'OWN 规则版：已保存且未完成，现在给',
  title: '你应该马上联系王总',
  feedbackItems: [],
});

test('applyFeedGuards：干净条目原样返回（不加 safety、不改 decision）', () => {
  const input = [feedClean()];
  const { items, summary } = applyFeedGuards(input);
  assert.equal(items.length, 1);
  assert.deepEqual(items[0], feedClean());
  assert.equal(items[0].safety, undefined);
  assert.equal(summary.filtered, 0);
  assert.equal(summary.checked, 1);
});
test('applyFeedGuards：G1-G4 触发 → give_now 降 give_brief + 「已按安全口径过滤」标注', () => {
  const { items, summary } = applyFeedGuards([feedBanned()]);
  assert.equal(items.length, 1);
  assert.equal(items[0].decision, 'give_brief');
  assert.match(items[0].reason, /已按安全口径过滤/);
  assert.equal(items[0].safety.filtered, true);
  assert.ok(items[0].safety.guards.includes('G2'));
  assert.equal(summary.filtered, 1);
  assert.deepEqual(summary.filteredIds, ['t-banned']);
});
test('applyFeedGuards：G6 触发只补可回退说明，不改变决策', () => {
  const { items } = applyFeedGuards([{ id: 't-skip', decision: 'skip', reason: '', title: 'x', brief: { conclusion: 'x' }, feedbackItems: [] }]);
  assert.equal(items[0].decision, 'skip');
  assert.match(items[0].reason, /可回退/);
  assert.equal(items[0].safety.filtered, false);
  assert.deepEqual(items[0].safety.guards, ['G6']);
});
test('applyFeedGuards：fail-closed 剔除无效条目；空输入安全', () => {
  const { items, summary } = applyFeedGuards([null, undefined, feedBanned()]);
  assert.equal(items.length, 1);
  assert.equal(summary.dropped, 2);
  assert.deepEqual(applyFeedGuards([]).items, []);
  assert.deepEqual(applyFeedGuards(null).items, []);
});
test('applyFeedGuards：引文/证据里出现命令式原话也按输出过滤（fail-closed）', () => {
  const item = feedClean();
  item.brief.evidence = ['你应该马上联系王总确认合作方案'];
  item.source = '原文依据：你应该马上联系王总确认合作方案';
  const { items } = applyFeedGuards([item]);
  assert.equal(items[0].decision, 'give_brief');
  assert.equal(items[0].safety.filtered, true);
  assert.ok(items[0].safety.guards.includes('G2'));
});
test('applyFeedGuards / applyInsightGuards：显式关闭开关（enabled=false 时原样放行，便于回滚）', () => {
  const feed = applyFeedGuards([feedBanned()], { enabled: false });
  assert.equal(feed.items[0].decision, 'give_now');
  assert.equal(feed.items[0].safety, undefined);
  assert.equal(feed.summary.enabled, false);
  const ins = applyInsightGuards([insightItem()], { enabled: false });
  assert.equal(ins.items[0].sources[0].citation, undefined);
  assert.equal(ins.summary.enabled, false);
  assert.equal(ins.summary.dropped, 0);
});
test('applyFeedGuards：不修改入参对象', () => {
  const input = [feedBanned()];
  const before = JSON.stringify(input);
  applyFeedGuards(input);
  assert.equal(JSON.stringify(input), before);
});

// —— insights G5 后置接入 ——
const insightItem = () => ({
  topic: '合作方案',
  count: 2,
  sources: [
    { type: 'task', id: 't1', text: '整理合作方案', at: ISO },
    { type: 'memory', id: 'fact-1', text: '王总偏好微信沟通', at: ISO },
  ],
});
test('applyInsightGuards：出处齐全 → 保留并附 citation/revocable（含主题反馈撤回入口）', () => {
  const input = [insightItem()];
  const before = JSON.stringify(input);
  const { items, summary } = applyInsightGuards(input);
  assert.equal(items.length, 1);
  assert.equal(items[0].count, 2);
  assert.deepEqual(items[0].sources[0].citation, { type: 'task', id: 't1', at: ISO });
  assert.equal(items[0].sources[0].revocable.method, 'GET');
  assert.equal(items[0].sources[1].revocable.method, 'DELETE');
  assert.equal(items[0].revocable.kind, 'theme_feedback');
  assert.equal(items[0].revocable.method, 'POST');
  assert.equal(items[0].revocable.undo.method, 'DELETE');
  assert.equal(summary.kept, 1);
  assert.equal(summary.sourcesRemoved, 0);
  assert.equal(JSON.stringify(input), before, '不得修改入参');
});
test('applyInsightGuards：无出处来源剔除，剩余<2 → 整条不输出', () => {
  const bad = { topic: 'x', count: 2, sources: [{ type: 'task', id: 't1', at: ISO }, { type: 'task', id: 't2', at: 'bad' }] };
  const { items, summary } = applyInsightGuards([bad]);
  assert.equal(items.length, 0);
  assert.equal(summary.dropped, 1);
  assert.equal(summary.sourcesRemoved, 1);
  assert.ok(summary.guards.G5 >= 2);
});
test('applyInsightGuards：3 来源 1 个无效 → 保留 2 个并标 filtered', () => {
  const item = insightItem();
  item.sources.push({ type: 'memory', id: '', at: ISO });
  const { items } = applyInsightGuards([item]);
  assert.equal(items.length, 1);
  assert.equal(items[0].count, 2);
  assert.equal(items[0].safety.filtered, true);
  assert.deepEqual(items[0].safety.guards, ['G5']);
});
test('applyInsightGuards：fail-closed（非数组/sources 非法）+ 空输入', () => {
  const { items, summary } = applyInsightGuards([null, {}, { topic: 'x', sources: 'bad' }]);
  assert.equal(items.length, 0);
  assert.equal(summary.dropped, 3);
  assert.deepEqual(applyInsightGuards([]).items, []);
  assert.deepEqual(applyInsightGuards(undefined).items, []);
});
