// insightL1.test.mjs —— 预判 L1 事实回溯纯函数测试（无副作用，不需数据隔离）。
// 覆盖：同主题聚合（跨时间表达归一）、异主题不聚合、memory+task 混合、单次不出现、
//       来源字段齐全、≥2 阈值、非法输入空数组、条目无置信度/建议字段。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildFactRetrospective } from './insightL1.js';

const T = (id, text, createdAt) => ({
  id,
  taskType: 'plan',
  name: text,
  description: text,
  createdAt,
  result: { title: 't', items: [{ what: text }], evidence: { sourceText: text } },
});
const M = (id, text, createdAt) => ({ factId: id, text, createdAt });

test('同主题聚合：不同时间表达归一为同一主题（明天开会 / 下周开会）', () => {
  const items = buildFactRetrospective({
    tasks: [T('t1', '明天上午开会讨论项目方案', '2026-11-20T08:00:00.000Z'), T('t2', '下周开会讨论项目方案', '2026-11-21T08:00:00.000Z')],
    memories: [],
  });
  assert.equal(items.length, 1);
  assert.equal(items[0].count, 2);
  assert.deepEqual(items[0].sources.map((s) => s.id), ['t1', 't2']);
  assert.equal(items[0].sources[0].type, 'task');
  assert.equal(items[0].sources[1].type, 'task');
});

test('异主题不聚合：两个不同主题各出现 1 次 → 无条目', () => {
  const items = buildFactRetrospective({
    tasks: [T('t1', '明天开会讨论项目方案', '2026-11-20T08:00:00.000Z'), T('t2', '整理季度报表', '2026-11-21T08:00:00.000Z')],
    memories: [],
  });
  assert.deepEqual(items, []);
});

test('memory+task 混合：同主题任务与记忆聚合，来源类型齐全且按时间排序', () => {
  const items = buildFactRetrospective({
    tasks: [T('t1', '准备供应商报价', '2026-11-20T08:00:00.000Z')],
    memories: [M('f1', '明天下午准备供应商报价', '2026-11-19T08:00:00.000Z')],
  });
  assert.equal(items.length, 1);
  assert.equal(items[0].count, 2);
  assert.deepEqual(items[0].sources.map((s) => s.type), ['memory', 'task']);
  assert.deepEqual(items[0].sources.map((s) => s.id), ['f1', 't1']);
});

test('单次出现不生成条目（事实回溯只报「提过 N 次」）', () => {
  const items = buildFactRetrospective({
    tasks: [T('t1', '明天上午整理项目方案', '2026-11-20T08:00:00.000Z')],
    memories: [M('f1', '无关的另一件事', '2026-11-19T08:00:00.000Z')],
  });
  assert.deepEqual(items, []);
});

test('来源齐全：{type,id,text,at} 四字段、at 为 ISO、count==sources.length', () => {
  const items = buildFactRetrospective({
    tasks: [T('t1', '联系王总确认合作', '2026-11-20T08:00:00.000Z'), T('t2', '今天联系王总确认合作', '2026-11-21T09:30:00.000Z'), T('t3', '下周联系王总确认合作', '2026-11-22T10:00:00.000Z')],
    memories: [],
  });
  assert.equal(items.length, 1);
  assert.equal(items[0].count, 3);
  for (const s of items[0].sources) {
    assert.deepEqual(Object.keys(s).sort(), ['at', 'id', 'text', 'type']);
    assert.equal(typeof s.at, 'string');
    assert.ok(!Number.isNaN(Date.parse(s.at)), 'at 可解析 ISO');
    assert.ok(s.text.length > 0);
  }
});

test('条目形状：只有 {topic,count,sources}，无置信度/建议/意图字段', () => {
  const items = buildFactRetrospective({
    tasks: [T('t1', '准备供应商报价', '2026-11-20T08:00:00.000Z'), T('t2', '明天下午准备供应商报价', '2026-11-21T08:00:00.000Z')],
    memories: [],
  });
  assert.deepEqual(Object.keys(items[0]).sort(), ['count', 'sources', 'topic']);
  assert.equal(typeof items[0].topic, 'string');
  assert.ok(items[0].topic.length > 0);
});

test('阈值精确：2 次出现、3 次出现均在；count 降序排序', () => {
  const items = buildFactRetrospective({
    tasks: [
      T('t1', '准备供应商报价', '2026-11-20T08:00:00.000Z'),
      T('t2', '明天准备供应商报价', '2026-11-21T08:00:00.000Z'),
      T('t3', '开会讨论项目方案', '2026-11-20T08:00:00.000Z'),
      T('t4', '明天开会讨论项目方案', '2026-11-21T08:00:00.000Z'),
      T('t5', '下周开会讨论项目方案', '2026-11-22T08:00:00.000Z'),
    ],
    memories: [],
  });
  assert.equal(items.length, 2);
  assert.deepEqual(items.map((i) => i.count), [3, 2]);
});

test('非法/空输入安全：空数组、null 条目、无文本记忆、无 result 任务', () => {
  assert.deepEqual(buildFactRetrospective({}), []);
  assert.deepEqual(buildFactRetrospective({ tasks: [null, undefined, {}], memories: [null, { factId: 'x', text: '' }] }), []);
});

test('缺失时间戳兜底 now 且不抛错；输入不被改写', () => {
  const now = '2026-11-27T12:00:00.000Z';
  const tasks = [T('t1', '准备供应商报价', undefined), T('t2', '明天准备供应商报价', undefined)];
  const frozen = JSON.stringify(tasks);
  const items = buildFactRetrospective({ tasks, memories: [], now: () => Date.parse(now) });
  assert.equal(items.length, 1);
  assert.equal(items[0].sources[0].at, now);
  assert.equal(JSON.stringify(tasks), frozen, '输入不被 mutate');
});
