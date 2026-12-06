// salience.test.mjs —— 「像人一样分轻重，不删除」回归（cc 2026-12-06）。
// 用户原话：过期任务不能一刀切 14 天下卡，要分情况；要像人一样区分事件的权重，而不是彻底删除。
// 覆盖：① 任务显著度单元（四类事 × 阶段、重要度、延后、划掉）② 今天卡分类刀 ③ 对话任务视图 ④ 规则紧急度
//       ⑤ 记忆常驻按轻重排 ⑥ 记忆里的日子临近才提 ⑦ 卡片「已处理」同步任务。业务时区固定 Asia/Shanghai，与进程时区无关。
import '../../scripts/test-isolated-store.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { taskSalience, rankBySalience, timeClassOf, importanceOf, dateAnchorAhead, SALIENCE } from './taskSalience.js';
import { classifyFacts, quietTaskIds, CONFIRM_PER_RUN } from './application/tckCards.js';
import { taskContextText } from './chat/context.js';
import { ruleLabels } from '../tck/sources/contract.mjs';
import { residentOf, residentPriority } from './memory/tier.js';
import { assembleSystemDynamic } from './memory/inject.js';
import { createTckBundleStore } from '../tck/store/index.mjs';
import { syncCardTask } from './application/cardTaskSync.js';

const NOW = Date.parse('2026-12-06T10:00:00+08:00'); // 周日上午 10 点
const at = (s) => Date.parse(s + '+08:00');
const T = (name, due, extra = {}) => ({ name, status: 'queued', taskType: 'plan', dueAt: due ? at(due) : null, createdAt: '2026-11-20T00:00:00Z', ...extra });
const S = (task, opts = {}) => taskSalience(task, { now: NOW, ...opts });

test('① 分情况：到点类 / 截止类 / 含糊类 / 重复类；动作在前是去办的事，到点名词在前是那件事本身', () => {
  const cls = {
    point: ['面试', '明天上午10点开会', '跟老王吃饭', '去医院复查', '周会请假（体检）', '开会前把PPT发给老板', '吃药', '明早8点叫我起床', '带爸妈去杭州'],
    deadline: ['交房租', '还信用卡', '订周六杭州西湖边酒店（带爸妈）', '准备明天的面试', '预约体检', '取消会员自动续费', 'Q4汇报PPT（周四交）', '华东数据到货后核对并填进Q4汇报PPT'],
    vague: ['周末买菜', '这周交周报', '有空整理一下照片'],
    routine: ['每天早上8点提醒我吃药', '每周一交周报'],
  };
  for (const [want, names] of Object.entries(cls)) for (const n of names) assert.equal(timeClassOf({ name: n }), want, n);
  assert.equal(importanceOf({ name: '交房租' }), 'high');
  assert.equal(importanceOf({ name: '买牛奶' }), 'low');
  assert.equal(importanceOf({ name: '带爸妈去杭州' }), 'normal');
});

test('① 到点类：当天提、过点 2 小时后转「已过去」，次日最多回顾一句，再往后收起（不删，只是不上卡）', () => {
  assert.equal(S(T('面试', '2026-12-06T15:00:00')).phase, 'today');
  const past = S(T('面试', '2026-12-06T07:00:00'));
  assert.equal(past.phase, 'review'); assert.equal(past.label, '今天 07:00 的，已过去'); assert.equal(past.urgency, 'later');
  const y = S(T('面试', '2026-12-05T15:00:00'));
  assert.equal(y.phase, 'review'); assert.equal(y.card, true); assert.match(y.hint, /别催/);
  const old = S(T('面试', '2026-12-03T15:00:00'));
  assert.deepEqual([old.phase, old.card, old.label], ['dormant', false, '已过去']);
  assert.equal(S(T('带爸妈去杭州', '2026-12-05T23:59:00')).label, '昨天的，已过去', '只到「哪天」的不报钟点');
});

test('① 截止类：逾期反而更该提（按重要度提几天），再久改问「办了吗」，超 14 天收起；紧急度不再一律 now', () => {
  const d1 = S(T('交房租', '2026-12-05T18:00:00'));
  assert.deepEqual([d1.phase, d1.label, d1.urgency, d1.card], ['overdue', '已过期 1 天', 'now', true]);
  assert.ok(d1.weight > S(T('交房租', '2026-12-09T18:00:00')).weight, '逾期的排在还早的前面（Taskwarrior 式）');
  assert.equal(S(T('交房租', '2026-11-29T18:00:00')).phase, 'overdue', '重要的事逾期 7 天内仍提');
  const c = S(T('交房租', '2026-11-25T18:00:00'));
  assert.deepEqual([c.phase, c.urgency], ['confirm', 'later']); assert.match(c.hint, /办了吗/);
  const z = S(T('交房租', '2026-11-01T18:00:00'));
  assert.deepEqual([z.phase, z.card, z.label], ['dormant', false, '已过期 35 天，可能已办完']);
  assert.equal(S(T('买牛奶', '2026-12-04T18:00:00')).phase, 'confirm', '零碎小事过期 1 天后就改问');
  assert.equal(SALIENCE.CONFIRM_UNTIL_DAYS, 14);
});

test('① 含糊类 / 没说时间 / 重复类：时间段过去问一次；没动静按天数问再收起；重复的不累计「过期 N 天」', () => {
  assert.deepEqual([S(T('周末买菜', '2026-12-05T23:59:00')).phase, S(T('周末买菜', '2026-12-05T23:59:00')).label], ['confirm', '说的时间段已过去']);
  assert.equal(S(T('这周交周报', '2026-11-29T23:59:00')).phase, 'dormant');
  assert.equal(S(T('有空整理一下照片', null, { createdAt: '2026-12-04T00:00:00Z' })).phase, 'open');
  assert.equal(S(T('有空整理一下照片', null, { createdAt: '2026-11-25T00:00:00Z' })).label, '建了 11 天没动静');
  assert.equal(S(T('有空整理一下照片', null, { createdAt: '2026-11-01T00:00:00Z' })).phase, 'dormant');
  assert.equal(S(T('有空整理一下照片', null, { createdAt: '2026-11-01T00:00:00Z', updatedAt: '2026-12-05T00:00:00Z' })).phase, 'open', '最近动过就不算没动静');
  const r = S(T('每天早上8点提醒我吃药', '2026-11-30T08:00:00'));
  assert.deepEqual([r.phase, r.card, r.label], ['routine', true, '重复事项']);
});

test('① 用户信号：任务页延后 = 1 小时内不提；卡上「不想看」= 冷却、阶段升级就回来、划掉 3 次改问、问的时候再划掉才收起', () => {
  const snoozed = S(T('交房租', '2026-12-01T18:00:00', { disposition: 'deferred', updatedAt: new Date(NOW - 20 * 60e3).toISOString() }));
  assert.deepEqual([snoozed.phase, snoozed.card, snoozed.label], ['snoozed', false, '已延后']);
  const back = S(T('交房租', '2026-12-05T18:00:00', { disposition: 'deferred', updatedAt: new Date(NOW - 3 * 3600e3).toISOString() }));
  assert.deepEqual([back.phase, back.card, back.label], ['overdue', true, '已过期 1 天，已延后']);
  const rent = T('交房租', '2026-12-04T18:00:00');
  assert.equal(S(rent, { dismissals: 1, lastDismissedAt: NOW - 3600e3 }).card, false, '刚划掉：冷却');
  assert.equal(S(rent, { dismissals: 1, lastDismissedAt: NOW - 3 * 86400e3 }).card, true, '冷却过了照常提');
  assert.equal(S(T('交房租', '2026-12-06T18:00:00'), { dismissals: 1, lastDismissedAt: NOW - 86400e3 }).card, true, '昨天划掉（那时还没到期），今天到期 = 有新进展，回来');
  const three = S(rent, { dismissals: 3, lastDismissedAt: NOW - 3 * 86400e3 });
  assert.deepEqual([three.phase, three.label], ['confirm', '划掉过 3 次']);
  assert.equal(S(T('交房租', '2026-11-25T18:00:00'), { dismissals: 1, lastDismissedAt: NOW - 3600e3 }).phase, 'dormant', '问「还要吗」时又划掉 = 不要了，收起');
  assert.equal(S({ ...rent, disposition: 'done' }).open, false);
});

const taskFact = (id, name, due, meta = {}) => ({ id: 'task:' + id, source: 'task', kind: 'task', text: name, occurredAt: '2026-11-20T00:00:00Z', ref: { taskId: id },
  meta: { status: 'queued', taskType: 'plan', ...(due ? { dueAt: new Date(at(due)).toISOString() } : {}), ...meta } });

test('② 今天卡分类刀：过去的面试不上卡、逾期房租标「已过期 N 天」排前、「还要吗」一次最多 2 件、划掉的冷却', () => {
  const facts = [
    taskFact('old', '面试', '2026-11-20T15:00:00'),
    taskFact('rent', '交房租', '2026-12-04T18:00:00'),
    taskFact('c1', '交电费', '2026-11-25T18:00:00'), taskFact('c2', '还信用卡', '2026-11-26T18:00:00'), taskFact('c3', '报销打车票', '2026-11-27T18:00:00'),
    taskFact('soon', '准备周报', '2026-12-08T18:00:00'),
    taskFact('hidden', '交水费', '2026-12-05T18:00:00'),
  ];
  const taskSignals = new Map([['task:hidden', { dismissals: 1, lastAt: new Date(NOW - 3600e3).toISOString() }]]);
  const out = classifyFacts(facts, { now: NOW, taskSignals });
  const ids = out.map((f) => f.id);
  assert.ok(!ids.includes('task:old'), '三周前的面试不再当素材');
  assert.ok(!ids.includes('task:hidden'), '刚被划掉的在冷却');
  const rent = out.find((f) => f.id === 'task:rent');
  assert.match(rent.text, /^任务：交房租（截止 12-04 18:00；已过期 2 天；逾期了、还能补/);
  assert.equal(rent.labels.urgency, 'now');
  const confirms = out.filter((f) => f.salience?.phase === 'confirm');
  assert.equal(confirms.length, CONFIRM_PER_RUN);
  assert.ok(confirms.every((f) => f.labels.intent === 'decide'), '「还要吗」是请用户拿主意');
  assert.equal(out.find((f) => f.id === 'task:soon').labels.urgency, 'week');
  assert.deepEqual([...quietTaskIds(facts, { now: NOW, taskSignals })].sort(), ['hidden', 'old'], '旧判断层 feed 同口径');
});

test('② 记忆里的日子：记了很久的「妈妈生日 12 月 10 日」临近 7 天内重新进素材并标「还有 N 天」；没日子的老记忆照旧不进', () => {
  const mem = (id, text) => ({ id: 'mem:' + id, source: 'memory', kind: 'memory', text, occurredAt: '2026-09-01T00:00:00Z' });
  const out = classifyFacts([mem('bd', '妈妈生日是12月10日'), mem('x', '喜欢喝美式'), mem('far', '爸爸生日是3月2日')], { now: NOW });
  assert.deepEqual(out.map((f) => f.text), ['妈妈生日是12月10日（还有 4 天）']);
  assert.deepEqual(dateAnchorAhead('我们结婚纪念日是 2019年12月8日', { now: NOW }), { days: 2, yearly: true });
  assert.equal(dateAnchorAhead('2025年12月8日去过北京', { now: NOW }), null, '带年份的一次性日子不按年重复');
  assert.equal(dateAnchorAhead('农历腊月初八生日', { now: NOW }), null, '算不准的不说');
});

test('③ 对话任务视图：按轻重排（今天/逾期在前），过去的标「已过去」，很久没动的只报件数不逐条列', () => {
  const text = taskContextText([
    T('面试', '2026-11-20T15:00:00'),
    T('交房租', '2026-12-04T18:00:00'),
    T('开会', '2026-12-06T15:00:00'),
    T('跟老王吃饭', '2026-12-05T19:00:00'),
    T('准备周报', '2026-12-09T18:00:00'),
  ], undefined, { now: NOW });
  const lines = text.split('\n').filter((l) => l.startsWith('- '));
  assert.match(lines[0], /^- 开会（截止 今天 12-06 15:00）/);
  assert.match(lines[1], /^- 交房租（截止 12-04 18:00，已过期 2 天）/);
  assert.ok(lines.some((l) => /^- 跟老王吃饭（.*昨天 19:00 的，已过去，最多问一句结果，别当待办）/.test(l)));
  assert.ok(!lines.some((l) => l.includes('面试')), '三周前的面试不逐条列');
  // 真机交叉验证补的：只写「已过期 9 天一直没动静」，模型照样排第一个催——分寸写进行内
  const quiet = taskContextText([T('交电费', '2026-11-27T18:00:00'), T('开会', '2026-12-06T15:00:00')], undefined, { now: NOW }).split('\n');
  assert.match(quiet[1], /^- 开会/);
  assert.match(quiet[2], /^- 交电费（截止 11-27 18:00，已过期 9 天一直没动静，多半已办完，问一句办了没，别催）/);
  assert.match(text, /另有 1 件很久没动的/);
  assert.match(text, /都还在任务页里/);
  assert.match(taskContextText([T('面试', '2026-11-20T15:00:00')], undefined, { now: NOW }), /另有 1 件很久没动的/, '只剩很久没动的也告诉模型「有，但多半不用办」');
});

test('④ 规则紧急度：刚过期一天内仍 now；过期更久不再一律 now（规则说不准就留空）', () => {
  const lab = (h) => ruleLabels({ kind: 'task', meta: { dueAt: new Date(NOW + h * 3600e3).toISOString() } }, { now: NOW });
  assert.equal(lab(-3).urgency, 'now');
  assert.equal(lab(-21 * 24).urgency, 'unknown');
  assert.equal(lab(30).urgency, 'week');
});

test('⑤ 记忆常驻按轻重：先记了 13 条零碎偏好，后说「对花生过敏」——过敏仍进【关于你】，零碎的挤进索引（不删）', () => {
  const f = (i, text, extra = {}) => ({ factId: 'f' + i, text, type: 'fact', scope: 'global', theme: '主题' + i, createdAt: '2026-11-0' + Math.min(9, 1 + Math.floor(i / 2)) + 'T00:00:00Z', expiresAt: null, decay: null, ...extra });
  const facts = [...Array.from({ length: 13 }, (_, i) => f(i, '喜欢第 ' + i + ' 种小吃')), f(13, '我对花生过敏', { createdAt: '2026-11-10T00:00:00Z' }), f(14, '我叫小林', { createdAt: '2026-11-10T00:00:00Z' })];
  assert.equal(residentPriority(facts[13]), 3); assert.equal(residentPriority(facts[14]), 2); assert.equal(residentPriority(facts[0]), 1);
  const residents = residentOf(facts);
  assert.deepEqual(residents.slice(0, 2).map((x) => x.text), ['我对花生过敏', '我叫小林']);
  const out = assembleSystemDynamic({ residents, allFacts: facts, retrieved: [], nowText: 't' });
  const about = out.text.slice(out.text.indexOf('【关于你】'), out.text.indexOf('【记忆索引】') > 0 ? out.text.indexOf('【记忆索引】') : undefined);
  assert.match(about, /花生过敏/); assert.match(about, /小林/);
  for (let i = 0; i < 13; i++) assert.ok(out.text.includes('喜欢第 ' + i + ' 种小吃'), '挤出常驻的仍在索引里，不丢');
});

test('⑦ 卡片「已处理」= 那件任务标完成（延后中的先恢复再完成）；找回「已处理」的卡 = 任务恢复；不想看不动任务', async () => {
  const calls = [];
  const change = async (actor, taskId, action) => {
    calls.push([taskId, action]);
    if (taskId === 'deferred' && action === 'complete' && !calls.some((c) => c[0] === 'deferred' && c[1] === 'restore')) return { status: 409, body: {} };
    return { status: 200, body: { task: { disposition: action === 'complete' ? 'done' : 'pending' } } };
  };
  assert.deepEqual(await syncCardTask('u', { action: 'done', taskIds: ['t1', 'deferred'] }, change),
    [{ taskId: 't1', ok: true, disposition: 'done' }, { taskId: 'deferred', ok: true, disposition: 'done' }]);
  assert.deepEqual(calls, [['t1', 'complete'], ['deferred', 'complete'], ['deferred', 'restore'], ['deferred', 'complete']]);
  calls.length = 0;
  assert.deepEqual(await syncCardTask('u', { action: 'restore', before: 'done', taskIds: ['t1'] }, change), [{ taskId: 't1', ok: true, disposition: 'pending' }]);
  assert.deepEqual(await syncCardTask('u', { action: 'restore', before: 'dismiss', taskIds: ['t1'] }, change), []);
  assert.deepEqual(await syncCardTask('u', { action: 'dismiss', taskIds: ['t1'] }, change), []);
  assert.deepEqual(await syncCardTask('u', { action: 'done', taskIds: [] }, change), []);
  // 存储侧：反馈结果带回卡片关联的任务与此前的反馈
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'salience-tck-'));
  const store = createTckBundleStore({ dir, dailyLimit: 5, now: () => NOW });
  const hash = 'a'.repeat(64);
  assert.equal(store.save({ hash, zip: Buffer.from('zip'), ownerId: 'u', cardId: 'card.x', title: '交房租', batchId: 'b1', meta: { taskId: 'task-9', factIds: ['task:task-9'] } }).ok, true);
  const done = store.feedback({ hash, ownerId: 'u', action: 'done' });
  assert.deepEqual([done.ok, done.taskIds, done.before], [true, ['task-9'], null]);
  assert.equal(store.feedback({ hash, ownerId: 'u', action: 'restore' }).before, 'done');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('⑧ 任务页口径：任务投影带 salience（phase 分组 / label 短标），已完成与后台作业为 null', async () => {
  const { projectTask } = await import('./taskProjection.js');
  const p = projectTask({ id: 't1', name: '交房租', status: 'queued', taskType: 'plan', dueAt: Date.now() - 2 * 86400e3, createdAt: new Date(Date.now() - 9 * 86400e3).toISOString() });
  assert.equal(p.salience.phase, 'overdue');
  assert.equal(p.salience.label, '已过期 2 天');
  assert.equal(p.salience.cls, 'deadline');
  assert.equal(projectTask({ id: 't2', name: '面试', status: 'queued', taskType: 'plan', dueAt: Date.now() - 20 * 86400e3 }).salience.phase, 'dormant', '不删：仍在列表里，只是归到「已过期/较早」组');
  assert.equal(projectTask({ id: 't3', name: 'x', status: 'queued', taskType: 'plan', disposition: 'done', completedAt: '2026-12-01T00:00:00Z' }).salience, null);
  assert.equal(projectTask({ id: 't4', name: '调研', status: 'succeeded', taskType: 'background' }).salience, null);
});

test('⑥ 接下来的事按天先后、轻重只在同一天里分先后（后天的体检不排在明天的会前面）', () => {
  const now = Date.parse('2026-12-06T10:00:00+08:00');
  const meet = { id: 'a', name: '跟老王开会', status: 'succeeded', taskType: 'plan', dueAt: Date.parse('2026-12-07T15:00:00+08:00'), createdAt: now };
  const exam = { id: 'b', name: '体检', status: 'succeeded', taskType: 'plan', dueAt: Date.parse('2026-12-08T10:00:00+08:00'), createdAt: now };
  const rent = { id: 'c', name: '交房租', status: 'succeeded', taskType: 'plan', dueAt: Date.parse('2026-12-07T20:00:00+08:00'), createdAt: now };
  const order = rankBySalience([exam, meet, rent].map((t) => ({ t, s: taskSalience(t, { now }) }))).map((r) => r.t.name);
  assert.deepEqual(order, ['交房租', '跟老王开会', '体检'], '同为明天：房租（重）先于开会；后天的体检最后');
});
