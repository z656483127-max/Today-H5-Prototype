// P1 消费面 A1（2026-12-05）：批量记忆确认 UI 静态契约测试（不启浏览器/不联网）。
// 校验：批量控件结构存在且默认不全选；前端请求体与后端回执字段逐字对齐（防止
// 前后端各写一套字段）；批量条 CSS 带 flex-wrap/min-width:0（三档不溢出兜底）。
// 说明：这是静态结构断言；视觉三档验收（0/几条/33条）需真机页面复核，本文件不做浏览器断言。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tomorrowPageSource } from '../../scripts/lib/page-source.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const html = tomorrowPageSource();
// E1 瘦身：批量条样式原样搬到 public/tomorrow-core.css，CSS 断言查样式源。
const pageCss = fs.readFileSync(path.join(root, 'public', 'tomorrow-core.css'), 'utf8');

test('批量控件结构：全选/批量确认/批量不对齐全，选择集默认空（默认不全选）', () => {
  assert.match(html, /id="extractSelectAll"/);
  assert.match(html, /data-ex-batch="ack"/);
  assert.match(html, /data-ex-batch="reject"/);
  // 默认不全选：选择集初始为空
  assert.match(html, /var extractSelected = new Set\(\)/);
  // 渲染时只按已知候选修剪选择集，不替用户默认选中
  assert.match(html, /extractSelected = new Set\(Array\.from\(extractSelected\)\.filter/);
  // 全选态由总数与选中数同步，未选中时批量按钮禁用
  assert.match(html, /all\.checked = total > 0 && sel === total/);
  assert.match(html, /btn\.disabled = extractBatchBusy \|\| sel === 0/);
});

test('前端↔后端字段对齐：一次 PATCH 批量（{batch:[{id,decision,at}]}），逐项回执驱动结果', () => {
  // 请求：一次批量请求，不在浏览器循环单条
  assert.match(html, /apiSend\('PATCH', '\/api\/tomorrow\/extract', \{ batch: items \}\)/);
  assert.match(html, /var item = \{ id: id, decision: decision \}/);
  assert.match(html, /if\(at\)\{ item\.at = at; \}/);
  // 回执：按 results[].ok 分流，失败项保留并继续选中，不谎报全成功
  assert.match(html, /var results = Array\.isArray\(d\.results\) \? d\.results : \[\]/);
  assert.match(html, /var badRows = results\.filter\(function\(r\)\{ return !r\.ok; \}\)/);
  assert.match(html, /extractSelected = new Set\(badRows\.map\(function\(r\)\{ return r\.id; \}\)\.filter\(Boolean\)\)/);
  assert.match(html, /失败项仍在列表里并保持选中/);
});

test('三档不溢出 CSS：批量条可换行、文本侧可收缩、计数不折行', () => {
  assert.match(pageCss, /\.ex-batch-bar\{display:flex;align-items:center;gap:10px;flex-wrap:wrap/);
  assert.match(pageCss, /\.ex-check \.ex-txt\{min-width:0;flex:1\}/);
  assert.match(pageCss, /\.ex-batch-count\{[^}]*white-space:nowrap\}/);
  assert.match(pageCss, /#extractList \.mem-item \.txt\{display:block\}/);
});
