// 候选确认列表（摘要/类别/复选框/完整原文回写）随「自动记忆」下线：候选直接落库，不再等用户确认。
// 2026-12-14 清理死代码后，本文件改为守门：确认列表不得回归；记忆显示仍把「用户」说成「你」（只改显示）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tomorrowPageSource } from '../../scripts/lib/page-source.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const html = tomorrowPageSource();
const pageCss = fs.readFileSync(path.join(root, 'public', 'tomorrow-core.css'), 'utf8');

test('候选确认列表已下线：不再渲染待确认列表/摘要/类别/完整原文回写', () => {
  for (const needle of ['我猜的，对吗？', 'id="extractList"', 'function renderExtract(', 'function exSummary(', 'function exCategory(', 'data-ex-confirm', 'data-ex-text', "closest('#extractList"]) {
    assert.ok(!html.includes(needle), '确认列表残留：' + needle);
  }
  assert.ok(!pageCss.includes('.ex-check'), '候选复选框样式应已移除');
});

test('记忆显示仍把「用户」说成「你」（只改显示，不改数据）', () => {
  const v4 = fs.readFileSync(path.join(root, 'public', 'tomorrow-v4.js'), 'utf8');
  assert.ok(v4.includes("function youText(t) { return String(t == null ? '' : t).replace(/用户的/g, '你的').replace(/用户/g, '你'); }"), 'youText 显示映射保留');
  const mem = fs.readFileSync(path.join(root, 'public', 'js', 'tomorrow-memory.js'), 'utf8');
  assert.ok(mem.includes('esc(youText('), '记忆页显示走 youText');
});
