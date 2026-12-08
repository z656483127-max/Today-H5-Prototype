// A3 三种简报：模板分支（有任务/无任务/bodyState 有值/全空）+ 红线（无评分词/不编造/每份 ≤200 字）。
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { composeBriefs: compose, briefDayFormatter, BRIEF_MAX, MORNING_TITLE_MAX, taskTitleOf } = await import('./briefs.js');
const composeBriefs = (input) => compose({ nowText: '2026-11-30T12:00:00Z', calendar: briefDayFormatter('UTC'), ...input });

// 红线词（G3 审判化 + 焦虑指标，与 riskGuards.guardText 同口径）：
const FORBIDDEN = /(评分|打分|分数|得分|评级|等级|排名|排行|段位|星级|百分比|完成率|连续)/;

function tasksWith(list) {
  return list.map((t, i) => ({
    id: 'task-' + (i + 1),
    name: t.name ?? '',
    description: t.description ?? '',
    status: 'succeeded',
    disposition: t.disposition ?? null,
    result: t.result ?? null,
    createdAt: '2026-11-30T08:00:00.000Z',
    completedAt: t.disposition === 'done' ? '2026-11-30T09:00:00.000Z' : null,
  }));
}

test('A3 morning：有任务 → 件数 + 标题 + 「慢慢来」，≤200 字', () => {
  const r = composeBriefs({
    tasks: tasksWith([{ result: { title: '整理周报' } }, { result: { title: '预约牙医' } }]),
  });
  assert.ok(r.morning.includes('今天 2 件事'), r.morning);
  assert.ok(r.morning.includes('整理周报'), r.morning);
  assert.ok(r.morning.includes('预约牙医'), r.morning);
  assert.ok(r.morning.includes('慢慢来'), r.morning);
  assert.ok(r.morning.length <= BRIEF_MAX, '早报 ≤200 字');
});

test('A3 morning：超过 3 件只列前 3 个标题，件数如实', () => {
  const r = composeBriefs({
    tasks: tasksWith([
      { result: { title: '甲' } },
      { result: { title: '乙' } },
      { result: { title: '丙' } },
      { result: { title: '丁' } },
    ]),
  });
  assert.ok(r.morning.includes('今天 4 件事'), r.morning);
  const listed = (r.morning.split('：')[1] || '').split('。')[0] || '';
  assert.equal(listed.split('、').length, MORNING_TITLE_MAX, '标题列表最多 3 条');
  assert.ok(!listed.includes('丁'), '第 4 个标题不进列表');
});

test('A3 evening：done/pending/deferred 如实计数', () => {
  const r = composeBriefs({
    tasks: tasksWith([
      { disposition: 'done', result: { title: 'a' } },
      { disposition: 'done', result: { title: 'b' } },
      { disposition: 'pending', result: { title: 'c' } },
      { disposition: 'deferred', result: { title: 'd' } },
    ]),
  });
  assert.ok(r.evening.includes('今天完成 2 件'), r.evening);
  assert.ok(r.evening.includes('还有 2 件未处理'), r.evening);
  assert.ok(r.evening.length <= BRIEF_MAX, '晚报 ≤200 字');
});

test('A3 evening：M=0 → 「都处理完了」，无「未处理」字样', () => {
  const r = composeBriefs({ tasks: tasksWith([{ disposition: 'done', result: { title: 'a' } }]) });
  assert.ok(r.evening.includes('今天完成 1 件'), r.evening);
  assert.ok(r.evening.includes('都处理完了'), r.evening);
  assert.ok(!r.evening.includes('未处理'), r.evening);
});

test('A3 health：bodyState 有值 → 「记了身体状态 + 记得休息」；空 → 空串不编', () => {
  const r1 = composeBriefs({ dayState: { bodyState: { value: '累', at: 't' } } });
  assert.equal(r1.health, '今天记了身体状态：累，记得休息。');
  const r2 = composeBriefs({ dayState: { bodyState: '没睡好' } });
  assert.equal(r2.health, '今天记了身体状态：没睡好，记得休息。');
  const r3 = composeBriefs({ dayState: { values: { bodyState: { value: '头疼', at: 't' } } } });
  assert.ok(r3.health.includes('头疼'), 'readDayState 的 values 形状兼容');
  assert.equal(composeBriefs({ dayState: {} }).health, '');
  assert.equal(composeBriefs({ dayState: { bodyState: { value: '', at: 't' } } }).health, '');
  assert.ok(r1.health.length <= BRIEF_MAX, '健康简报 ≤200 字');
});

test('A3 全空：无数据 → 三份都空字符串（不编内容）', () => {
  assert.deepEqual(composeBriefs({}), { morning: '', evening: '', health: '' });
  assert.deepEqual(composeBriefs({ tasks: [], facts: [], dayState: {}, events: [] }), { morning: '', evening: '', health: '' });
});

test('A3 红线：三份文案无评分/焦虑指标词', () => {
  const r = composeBriefs({
    tasks: tasksWith([
      { disposition: 'done', result: { title: '整理周报' } },
      { disposition: 'pending', result: { title: '预约牙医' } },
    ]),
    dayState: { bodyState: { value: '累', at: 't' } },
  });
  const all = JSON.stringify([r.morning, r.evening, r.health]);
  assert.ok(!FORBIDDEN.test(all), '三份简报不得含评分词/焦虑指标：' + all);
});

test('A3 长标题：每份仍 ≤200 字（截断不编内容）', () => {
  const long = '很长的任务标题'.repeat(40);
  const r = composeBriefs({ tasks: tasksWith([{ result: { title: long } }]) });
  assert.ok(r.morning.length <= BRIEF_MAX, '超长输入仍 ≤200 字');
  assert.ok(r.evening.length <= BRIEF_MAX);
});

test('A3 纯函数健壮：非数组/缺字段不抛错，回退空态', () => {
  const r = composeBriefs({ tasks: null, facts: null, dayState: null, events: null });
  assert.deepEqual(r, { morning: '', evening: '', health: '' });
  assert.equal(taskTitleOf(null), '');
  assert.equal(taskTitleOf({}), '');
  const fallback = taskTitleOf({ name: '名字', description: '原文', result: null });
  assert.equal(fallback, '名字');
});
