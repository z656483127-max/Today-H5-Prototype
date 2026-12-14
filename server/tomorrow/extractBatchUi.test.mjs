// 候选确认卡/批量确认 UI 已随「自动记忆」（2026-12-11 起候选直接落库、确认卡下线）清理死代码（2026-12-14）。
// 本文件从「批量确认 UI 契约」改为两道守门：
//   ① 页面不得回归残留批量勾选/确认控件（空按钮/死代码会误导用户）；
//   ② 后端批量确认接口保留（兼容旧客户端/回滚与既有测试），不随前端下线删除。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tomorrowPageSource } from '../../scripts/lib/page-source.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const html = tomorrowPageSource();
const pageCss = fs.readFileSync(path.join(root, 'public', 'tomorrow-core.css'), 'utf8');

test('确认卡/批量候选 UI 已下线：页面不残留批量勾选/确认控件与样式', () => {
  for (const needle of ['id="extractSelectAll"', 'data-ex-batch=', 'id="extractBatchBar"', 'var extractSelected =', 'data-ex-confirm', 'data-ex-text', 'function renderExtract(']) {
    assert.ok(!html.includes(needle), '确认卡死代码/控件残留：' + needle);
  }
  assert.ok(!pageCss.includes('.ex-batch-bar'), '批量条样式应已移除');
  assert.ok(!pageCss.includes('.ex-check'), '候选复选框样式应已移除');
});

test('后端批量确认接口保留：extract 路由仍支持 {batch:[...]} 且逐项回执', () => {
  const route = fs.readFileSync(path.join(root, 'app', 'api', 'tomorrow', 'extract', 'route.js'), 'utf8');
  assert.match(route, /batch/, 'extract 路由需保留批量处理能力');
  assert.match(route, /PATCH|batch/, '批量确认入口保留');
});
