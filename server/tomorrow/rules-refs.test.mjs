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
