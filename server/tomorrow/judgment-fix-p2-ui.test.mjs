// P2 边角批（agent-13）：② 静默失败提示接线 + ⑤ 审计筛选补 delete —— 静态接线护栏
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const htmlUrl = new URL('../../public/tomorrow.html', import.meta.url);
const auditUrl = new URL('../../app/admin/audit/route.js', import.meta.url);
const html = readFileSync(htmlUrl, 'utf8');
const auditPage = readFileSync(auditUrl, 'utf8');

test('② tomorrow.html 在 SSE 回调里消费 memory.admission：ok:false → 轻提示「记忆未抽成，可重发」', () => {
  const idx = html.indexOf('ev === "memory.admission"');
  assert.ok(idx > 0, 'tomorrow.html 必须有 memory.admission 消费分支');
  // 分支必须位于某个 sseConsume 回调内（服务端事件只有那里能收到）
  const before = html.lastIndexOf('sseConsume(resp, function(ev, data){', idx);
  assert.ok(before > 0 && before < idx, '分支必须在 sseConsume 回调内');
  const after = html.indexOf('turn.cancelled', idx);
  assert.ok(after > idx && after < idx + 3000, '分支必须与 turn.cancelled 同一回调');
  // 只看 admission 分支本身（从所在行首到该分支闭合大括号）
  const lineStart = html.lastIndexOf('\n', idx) + 1;
  const close = html.indexOf('}', idx);
  const branch = html.slice(lineStart, html.indexOf('\n', close));
  assert.ok(branch.includes('showToast("记忆未抽成，可重发")'), 'ok:false 时必须轻提示可重发');
  assert.ok(branch.includes('data.ok === false'), '只在抽取失败时提示');
  assert.ok(branch.includes('ctl.signal.aborted'), '中止后不再提示');
  // 不得打断正文：分支内不 throw、不把本轮标成失败
  assert.ok(!branch.includes('throw'), 'admission 分支不得抛错打断正文');
});

test('② chatTurn 区块 JS 语法有效（新增分支不破坏页面脚本）', () => {
  const start = html.indexOf('function chatTurn(text, turnId, userWrap, voice){');
  const end = html.indexOf('/* ---------- 整理成任务', start);
  assert.ok(start > 0 && end > start, '找不到 chatTurn 区块');
  const block = html.slice(start, end);
  // 仅编译不执行：函数体引用外部闭包合法
  assert.doesNotThrow(() => Function(block + '\n;return chatTurn;'), 'chatTurn 区块必须可编译');
});

test('⑤ 审计页筛选下拉包含 delete（删除账号）选项', () => {
  assert.ok(auditPage.includes('<option value="delete">删除账号</option>'), '审计筛选须有 delete 选项');
});
