// W1-C：rules.js 证据链 refs 与 quotes 对齐（去重后逐项对应，不再比 quotes 多）。
// 隔离约定（与 server/tomorrow/*.test.mjs 一致）：静态 import 前固定存储环境再动态 import。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rules-refs-'));
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.P5_STORE_PATH = path.join(dir, 'p5.sqlite');
fs.mkdirSync(path.join(dir, 'store'), { recursive: true });

const { generateChecklist } = await import('./rules.js');

test('W1-C：一句逗号切多项共享 sourceQuote → refs 与 quotes 数量一致', () => {
  const g = generateChecklist('明天上午整理项目方案，下午联系供应商确认报价');
  assert.equal(g.ok, true);
  const ev = g.draft.evidence;
  // 2 个 item 共享同一句 sourceQuote：quotes 去重为 1，refs 同步去重为 1（旧行为 refs=['item:0','item:1']）
  assert.equal(g.draft.items.length, 2);
  assert.equal(ev.quotes.length, 1);
  assert.equal(ev.refs.length, ev.quotes.length, 'refs 与 quotes 数量一致');
  assert.deepEqual(ev.refs, ['item:0']);
  assert.ok(ev.sourceText.includes(ev.quotes[0]), 'quote 出自 sourceText（不编造）');
});

test('W1-C：多句不同 sourceQuote → refs 与 quotes 数量、顺序对齐', () => {
  const g = generateChecklist('明天上午整理方案。下午联系供应商确认报价');
  assert.equal(g.ok, true);
  const ev = g.draft.evidence;
  assert.equal(g.draft.items.length, 2);
  assert.equal(ev.quotes.length, 2);
  assert.equal(ev.refs.length, ev.quotes.length);
  assert.deepEqual(ev.refs, ['item:0', 'item:1'], '顺序与 quotes 对应');
});

test('W1-C：混合（第一句逗号切多项 + 第二句）→ ref 指向引入该 quote 的 item', () => {
  const g = generateChecklist('明天上午整理方案，下午联系供应商确认报价。晚上复盘本周进度');
  assert.equal(g.ok, true);
  const ev = g.draft.evidence;
  assert.equal(g.draft.items.length, 3); // item0/1 共享第一句，item2 为第二句
  assert.equal(ev.quotes.length, 2);
  assert.equal(ev.refs.length, ev.quotes.length);
  // 关键语义：第二句 quote 的 ref 指向 item2（旧行为会错位/越界）
  assert.deepEqual(ev.refs, ['item:0', 'item:2']);
  // 每个 ref 都是合法条目索引（不越界）
  for (const r of ev.refs) {
    const idx = Number(r.replace('item:', ''));
    assert.ok(Number.isInteger(idx) && idx >= 0 && idx < g.draft.items.length, 'ref 索引在 items 范围内');
  }
});

test('W1-C：单 item（无逗号）行为不变，向后兼容', () => {
  const g = generateChecklist('明天下午把合作方案发给王总确认');
  assert.equal(g.ok, true);
  const ev = g.draft.evidence;
  assert.equal(g.draft.items.length, 1);
  assert.equal(ev.quotes.length, 1);
  assert.deepEqual(ev.refs, ['item:0']);
});

// ga26 B2（2026-12-10）：一句话被逗号切成「开会」+「会议主题是GA26界面测试」，后者是修饰从句，不该建成第二条任务。
test('修饰从句（会议主题/地点/备注…）合并进上一条，不单列成任务', () => {
  const g = generateChecklist('明天10点提醒我开会，会议主题是GA26界面测试');
  assert.equal(g.ok, true);
  assert.equal(g.draft.items.length, 1, '只有一件事：开会');
  assert.equal(g.draft.items[0].when, '明天10点');
  assert.match(g.draft.items[0].what, /开会/);
  assert.match(g.draft.items[0].what, /GA26界面测试/, '主题细节保留在事项名里，不丢信息');
  assert.equal(g.draft.items[0].sourceQuote, '明天10点提醒我开会，会议主题是GA26界面测试');
  // 真正的第二件事仍要拆（不能因为过滤修饰从句把并列事项吞掉）
  const two = generateChecklist('明天10点开会，会议主题是GA26界面测试，下午3点交报告');
  assert.equal(two.ok, true);
  assert.equal(two.draft.items.length, 2);
  assert.equal(two.draft.items[1].when, '明天下午3点');
  assert.match(two.draft.items[1].what, /交报告/);
  // 修饰从句在前也一样：先存着，等下一件事出来再并进去
  const lead = generateChecklist('会议主题是GA26界面测试，明天10点开会');
  assert.equal(lead.ok, true);
  assert.equal(lead.draft.items.length, 1);
  assert.equal(lead.draft.items[0].when, '明天10点');
  assert.match(lead.draft.items[0].what, /GA26界面测试/);
});
