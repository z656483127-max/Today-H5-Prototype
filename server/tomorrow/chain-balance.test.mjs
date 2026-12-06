// chain-balance.test.mjs —— 全链审计（cc 2026-12-06）两处"信息进来了却没调平"的回归：
//   ① 更新刀：候选只和待确认队列比原文、不和已确认记忆比 → 已知的事反复让用户确认；
//      槽位只判"有没有"不判"值" → 同值复述把旧记忆标成过时。
//   ② 呈现刀：任务存储有、对话出口看不到 → 新对话问"我明天要做什么"答"看不到任务清单"。
// 隔离数据目录（mkdtemp）、不联网、不启服务。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chain-balance-'));
Object.assign(process.env, {
  STORE_DATA_DIR: dir,
  LEGACY_STORE_DIR: path.join(dir, 'legacy'),
  TOMORROW_MEMORY_PATH: path.join(dir, 'memory.json'),
  TOMORROW_EXTRACT_PATH: path.join(dir, 'extract-pending.json'),
  TOMORROW_SUPPRESSION_PATH: path.join(dir, 'suppression.json'),
});
fs.mkdirSync(path.join(dir, 'legacy'), { recursive: true });
after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ } });

const { slotValues, reconcileSlots, isKnownFact } = await import('./memory/slots.js');
const { withoutKnownFacts } = await import('./memory/extractConfirmation.js');
const { createMemoryStore } = await import('./memory.js');
const { isOpenTask, sortOpenTasks } = await import('./taskOpen.js');
const { taskContextText } = await import('./chat/context.js');
const { classifyFacts } = await import('./application/tckCards.js');

const MEM = [{ text: '我叫小林，在杭州做产品经理，对花生过敏' }];

test('槽位取值：名字/城市/工作/饮食取出具体值，取不出为 null', () => {
  assert.deepEqual(slotValues('我叫小林，在杭州做产品经理'), { name: '小林', city: '杭州', job: '产品经理' });
  assert.deepEqual(slotValues('用户已搬到上海居住。'), { city: '上海' });
  assert.deepEqual(slotValues('用户是产品运营'), { job: '产品运营' });
  assert.deepEqual(slotValues('换工作了'), { job: null });
});

test('reconcile：同值复述不是更新（不把旧记忆标过时）；值变了才 outdate', () => {
  assert.equal(reconcileSlots('用户在杭州工作生活', MEM[0].text), null);
  assert.equal(reconcileSlots('用户是产品经理', MEM[0].text), null);
  assert.deepEqual(reconcileSlots('我搬到上海了', MEM[0].text), { op: 'outdate', slots: ['city'] });
  assert.deepEqual(reconcileSlots('用户是产品运营', MEM[0].text), { op: 'outdate', slots: ['job'] });
  assert.deepEqual(reconcileSlots('换工作了', MEM[0].text), { op: 'outdate', slots: ['job'] }, '取不出值按"可能变了"处理');
});

test('isKnownFact：已知复述判 NOOP；新值、新内容、过时槽都不吞', () => {
  for (const t of ['用户是产品经理', '用户在杭州工作生活', '用户对花生过敏', '用户叫小林', '我叫小林，在杭州做产品经理']) {
    assert.equal(isKnownFact(t, MEM), true, t);
  }
  for (const t of ['用户搬到上海了', '用户是产品运营', '用户叫小王', '用户是产品经理，负责支付业务', '用户喜欢跑步', '用户正在减肥']) {
    assert.equal(isKnownFact(t, MEM), false, t);
  }
  assert.equal(isKnownFact('用户在杭州工作', [{ ...MEM[0], outdatedSlots: ['city'] }]), false, '已标过时的槽不能当"已知"');
});

test('withoutKnownFacts：按真实记忆存储过滤候选；他人/禁忌候选不参与；无记忆时原样放行', () => {
  const actor = 'cb-actor';
  const facts = [
    { text: '用户是产品经理', subject: 'self' },
    { text: '用户喜欢跑步', subject: 'self' },
    { text: '用户对花生过敏', subject: 'other' },
  ];
  assert.equal(withoutKnownFacts(actor, facts).facts.length, 3, '记忆为空：不过滤');
  const saved = createMemoryStore().save(actor, { text: MEM[0].text, scope: 'global', source: '测试' });
  assert.equal(saved.ok, true, JSON.stringify(saved));
  const r = withoutKnownFacts(actor, facts);
  assert.deepEqual(r.facts.map((f) => f.text), ['用户喜欢跑步', '用户对花生过敏']);
  assert.deepEqual(r.known.map((f) => f.text), ['用户是产品经理']);
  assert.equal(withoutKnownFacts('cb-other', facts).facts.length, 3, '别人的记忆不影响本人候选');
});

test('未完成口径：对话出口与今天卡片同一判断', () => {
  const rows = [
    { name: '交房租', status: 'succeeded', taskType: 'plan', dueAt: 2e12 },
    { name: '吃药', status: 'succeeded', taskType: 'plan', dueAt: 1e12 },
    { name: '已完成的', status: 'succeeded', taskType: 'plan', disposition: 'done', completedAt: '2026-12-01T00:00:00Z' },
    { name: '后台文档', status: 'succeeded', taskType: 'document' },
    { name: '读书', status: 'queued', taskType: 'plan', disposition: 'deferred', createdAt: '2026-12-01T00:00:00Z' },
  ];
  assert.deepEqual(rows.filter(isOpenTask).map((t) => t.name), ['交房租', '吃药', '读书']);
  assert.deepEqual(sortOpenTasks(rows.filter(isOpenTask)).map((t) => t.name), ['吃药', '交房租', '读书']);
  const facts = rows.map((t, i) => ({ id: 'task:' + i, kind: 'task', text: t.name, occurredAt: new Date().toISOString(),
    meta: { status: t.status, taskType: t.taskType, ...(t.completedAt ? { completedAt: t.completedAt } : {}) } }));
  assert.deepEqual(classifyFacts(facts).map((f) => f.text.replace(/^任务：/, '')).sort(), ['交房租', '吃药', '读书'].sort(), '同一批未完成（顺序由卡片侧另排）');
});

test('对话任务视图：列未完成事项、带截止/延后标记、限 8 条；无事项不注入', () => {
  assert.equal(taskContextText([]), null);
  assert.equal(taskContextText([{ name: 'x', status: 'done' }]), null);
  const now = Date.parse('2026-12-06T02:00:00Z');
  const text = taskContextText([
    { name: '吃药', status: 'succeeded', taskType: 'plan', dueAt: Date.parse('2026-12-07T00:00:00Z') },
    { name: '读书', status: 'succeeded', taskType: 'plan', disposition: 'deferred' },
    { name: '已完成', status: 'succeeded', taskType: 'plan', disposition: 'done' },
  ], undefined, { now });
  assert.match(text, /- 吃药（截止 (?:[今明后昨]天 )?\d\d-\d\d \d\d:\d\d）/);
  assert.match(text, /- 读书（已延后）/);
  assert.doesNotMatch(text, /已完成/);
  assert.match(text, /清单里没有的别编/);
  const many = Array.from({ length: 20 }, (_, i) => ({ name: '事' + i, status: 'queued', taskType: 'plan' }));
  assert.equal(taskContextText(many, undefined, { now }).split('\n').filter((l) => l.startsWith('- ')).length, 8);
});
