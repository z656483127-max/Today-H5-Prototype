// PF-05（呈现→反馈审计 2026-12-08）：聊天断流持久标记回归。
// 覆盖：messageStore.setInterrupted 往返/持久/幂等/参数校验；runChat 收尾接线（完成清标记、断流标标记）；
//       前端历史渲染读取 interrupted 标记（静态契约）。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMessageStore } from './messageStore.js';
import { tomorrowPageSource } from '../../scripts/lib/page-source.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pf05-chat-interrupted-'));
const filePath = path.join(dir, 'messages.json');
after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} });

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

test('PF-05 messageStore：断流标记可写入/读回/持久；重试成功清除；参数与未知 ID 安全', () => {
  const store = createMessageStore({ filePath });
  const user = store.append({ actor: 'alice', conversationId: 'main', id: 'user-turn-1', role: 'user', text: '今晚八点提醒我拿快递', ts: '2026-12-08T00:00:00.000Z' });
  assert.equal(user.ok, true);
  const marked = store.setInterrupted({ actor: 'alice', id: 'user-turn-1', interrupted: true, at: '2026-12-08T00:00:05.000Z' });
  assert.deepEqual({ ok: marked.ok, updated: marked.updated }, { ok: true, updated: true });
  const listed = store.list({ actor: 'alice' });
  const item = listed.items.find((m) => m.id === 'user-turn-1');
  assert.equal(item.interrupted, true, '用户消息带断流标记（刷新/换设备可读）');
  assert.equal(item.interruptedAt, '2026-12-08T00:00:05.000Z');
  // 重开（新进程等价）：标记仍在
  const reopened = createMessageStore({ filePath });
  assert.equal(reopened.list({ actor: 'alice' }).items.find((m) => m.id === 'user-turn-1').interrupted, true);
  // 同 turnId 重试成功 → 清掉标记（不留假中断）
  assert.equal(reopened.setInterrupted({ actor: 'alice', id: 'user-turn-1', interrupted: false }).updated, true);
  const cleared = reopened.list({ actor: 'alice' }).items.find((m) => m.id === 'user-turn-1');
  assert.equal(cleared.interrupted, undefined);
  assert.equal(cleared.interruptedAt, undefined);
  // 无变化不落盘（幂等收尾）
  assert.equal(reopened.setInterrupted({ actor: 'alice', id: 'user-turn-1', interrupted: false }).updated, false);
  // 参数/归属保护
  assert.equal(reopened.setInterrupted({ actor: 'alice', id: 'user-nope', interrupted: true }).updated, false, '未知 ID 安全返回');
  assert.equal(reopened.setInterrupted({ actor: 'alice', id: 'assistant-turn-1', interrupted: true }).updated, false, 'assistant 消息不接受断流标记');
  assert.equal(reopened.setInterrupted({ actor: '', id: 'user-turn-1', interrupted: true }).code, 'messages.invalid_input');
  assert.equal(reopened.setInterrupted({ actor: 'alice', id: 'user-turn-1', interrupted: 'yes' }).code, 'messages.invalid_input');
  // 标记不破坏重试幂等：同 ID 同文本再 append 仍 created:false
  assert.equal(store.append({ actor: 'alice', conversationId: 'main', id: 'user-turn-1', role: 'user', text: '今晚八点提醒我拿快递', ts: '2026-12-08T00:00:00.000Z' }).created, false);
});

test('PF-05 接线（静态）：runChat 在收尾按「未完成且被取消」标断流、完成时清标记；turn 暴露 markInterrupted', () => {
  const chat = read('server/tomorrow/application/chat.js');
  assert.match(chat, /let completed = false/);
  assert.match(chat, /completed = true;/, '收到 turn.completed 才算完成');
  assert.match(chat, /turn\.markInterrupted\(!completed && signal\.aborted\)/, '断流才标、完成/普通失败清标记');
  const turn = read('server/tomorrow/chat/turn.js');
  assert.match(turn, /markInterrupted\(interrupted\) \{/, 'turn 暴露 markInterrupted');
  assert.match(turn, /store\.setInterrupted\(\{ \.\.\.scope, id: 'user-' \+ turnId, interrupted \}\)/);
});

test('PF-05 前端（静态）：loadConvHistory 读服务端 interrupted 标记 → 显示「传输中断」并挂恢复入口', () => {
  const html = tomorrowPageSource();
  assert.match(html, /function markHistoryInterrupted\(wrap, it, allowRecovery\)/, '历史渲染必须有断流标记函数');
  assert.match(html, /it\.interrupted !== true/, '只对服务端标记过的轮次生效');
  assert.match(html, /传输中断 · 未确认完成/, '刷新/换设备后仍显示中断标记');
  assert.match(html, /addChatRecovery\(wrap, it\.text, m\[1\]\)/, '最后一轮断流挂恢复入口（可继续/重发）');
  assert.match(html, /markHistoryInterrupted\(fresh, it, it\.id === lastId\)/, 'loadConvHistory 对新渲染的用户消息打标');
});
