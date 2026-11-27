// H11 网页监控 diff 单测：normalizeLine 屏蔽规则、diffPages 四类结果（增/删/改/不变）与确定性。
// 隔离：模块为纯函数无 IO；仍按共享规范在 import 前预置 store 环境变量（防御性）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pagediff-'));
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.P5_STORE_PATH = path.join(dir, 'p5.sqlite');
fs.mkdirSync(path.join(dir, 'store'), { recursive: true });

const { normalizeLine, diffPages } = await import('./pageDiff.js');

test.after(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

// ── normalizeLine ──

test('normalizeLine：trim 与连续空白压缩', () => {
  assert.equal(normalizeLine('  hello  '), 'hello');
  assert.equal(normalizeLine('a   b\t c'), 'a b c');
});

test('normalizeLine：相对时间屏蔽为 <relative>', () => {
  assert.equal(normalizeLine('刚刚'), '<relative>');
  assert.equal(normalizeLine('5秒前'), '<relative>');
  assert.equal(normalizeLine('3 分钟前'), '<relative>');
  assert.equal(normalizeLine('2小时前'), '<relative>');
  assert.equal(normalizeLine('1天前'), '<relative>');
  assert.equal(normalizeLine('回复于 刚刚，3 小时前'), '回复于 <relative>，<relative>', '一行多处屏蔽');
});

test('normalizeLine：纯数字片段替换为 #', () => {
  assert.equal(normalizeLine('共 12 条评论'), '共 # 条评论');
  assert.equal(normalizeLine('2026-11-27'), '#-#-#');
  assert.equal(normalizeLine('版本 v2 热度 99%'), '版本 v# 热度 #%');
});

test('normalizeLine：组合顺序（相对时间优先于数字，数字不留残骸）', () => {
  assert.equal(normalizeLine('更新于 3 分钟前，浏览 1234 次'), '更新于 <relative>，浏览 # 次');
});

// ── diffPages：四类 ──

test('diffPages：不变行计入 unchanged', () => {
  const r = diffPages(['首页', '关于我们', '联系我们'], ['首页', '关于我们', '联系我们']);
  assert.equal(r.unchanged, 3);
  assert.deepEqual(r.added, []);
  assert.deepEqual(r.removed, []);
  assert.deepEqual(r.updated, []);
});

test('diffPages：新增行 → added（保持 next 顺序）', () => {
  const r = diffPages(['首页'], ['首页', '新功能', '另一条']);
  assert.equal(r.unchanged, 1);
  assert.deepEqual(r.added, ['新功能', '另一条']);
  assert.deepEqual(r.removed, []);
});

test('diffPages：删除行 → removed（保持 prev 顺序）', () => {
  const r = diffPages(['首页', '旧功能', '旧公告'], ['首页']);
  assert.equal(r.unchanged, 1);
  assert.deepEqual(r.removed, ['旧功能', '旧公告']);
  assert.deepEqual(r.added, []);
});

test('diffPages：归一化相等但原文不同 → updated（关键语义）', () => {
  const r = diffPages(
    ['首页', '价格 100 元', '关于我们'],
    ['首页', '价格 150 元', '联系方式'],
  );
  assert.equal(r.unchanged, 1);
  assert.deepEqual(r.updated, [{ old: '价格 100 元', new: '价格 150 元' }]);
  assert.deepEqual(r.removed, ['关于我们']);
  assert.deepEqual(r.added, ['联系方式']);
});

test('diffPages：相对时间变化视为更新而非增删', () => {
  const r = diffPages(['更新于 3 分钟前'], ['更新于 刚刚']);
  assert.deepEqual(r.updated, [{ old: '更新于 3 分钟前', new: '更新于 刚刚' }]);
  assert.equal(r.unchanged, 0);
  assert.deepEqual(r.added, []);
  assert.deepEqual(r.removed, []);
});

// ── multiset 与顺序 ──

test('diffPages：重复行 multiset 诚实计数（2 条相同，1 条删）', () => {
  const r = diffPages(['a', 'a'], ['a']);
  assert.equal(r.unchanged, 1);
  assert.deepEqual(r.removed, ['a'], '剩余一条 a 记为删除，不去重');
});

test('diffPages：更新配对按 prev 顺序，夹杂删除保持顺序', () => {
  const r = diffPages(['x 1', 'y', 'x 2'], ['x 3', 'x 4']);
  assert.deepEqual(r.updated, [
    { old: 'x 1', new: 'x 3' },
    { old: 'x 2', new: 'x 4' },
  ]);
  assert.deepEqual(r.removed, ['y'], 'y 保持在 prev 中的位置语义');
  assert.deepEqual(r.added, []);
});

test('diffPages：同归一化桶内 multiset 配对（1 更新 1 删除）', () => {
  const r = diffPages(['价格 9 元', '价格 8 元'], ['价格 7 元']);
  assert.deepEqual(r.updated, [{ old: '价格 9 元', new: '价格 7 元' }]);
  assert.deepEqual(r.removed, ['价格 8 元']);
});

test('diffPages：空输入', () => {
  assert.deepEqual(diffPages([], []), { added: [], removed: [], updated: [], unchanged: 0 });
  const r = diffPages([], ['a']);
  assert.deepEqual(r.added, ['a']);
  assert.equal(r.unchanged, 0);
});

// ── 确定性 ──

test('确定性：同输入多次运行输出完全一致', () => {
  const prev = ['首页', '价格 100 元', '关于我们', '刚刚'];
  const next = ['首页', '价格 150 元', '联系方式', '3 分钟前'];
  const a = JSON.stringify(diffPages(prev, next));
  const b = JSON.stringify(diffPages(prev, next));
  const c = JSON.stringify(diffPages(prev, next));
  assert.equal(a, b);
  assert.equal(b, c);
});
