// lib/chat-memory-updated-ui.test.mjs —— DSH D3b · 前端展示「记忆已更新」回执（静态验收）
// 后端契约（cc 5d07705/d18d552；server/tomorrow/application/chat.js）：说「记住 X」当场写入并发
//   SSE memory.updated = {turnId, conversationId, via:'explicit', items:[{factId, text, op}]}
//   op ∈ create（新建）/ duplicate（同一句早就记着，不重复写）。
// 前端契约（public/tomorrow.html chatTurn 的 sseConsume）：
//   ① memory.updated → 该轮气泡下补一行：op=create「记忆已更新：X」，op=duplicate「早就记着了：X」；
//   ② 同一 factId 只显示一次（不堆行），一条事件多项各一行；
//   ③ 消息正文仍只由 message.delta 渲染——回执分支绝不写 out/b.txt；
//   ④ 写入是真实副作用：失败/中断轮次保留回执（不像 handoff/route.failed 的进程态提示会被清理）；
//   ⑤ 后端事件形状（items + op 两态）仍与前端文案一一对应。
// 运行（仓库根）：node --test lib/chat-memory-updated-ui.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { tomorrowPageSource } from '../scripts/lib/page-source.mjs';

const source = tomorrowPageSource();
// E1 瘦身：页面样式已原样搬到 public/tomorrow-core.css，样式断言改从这份样式源查。
const pageCss = fs.readFileSync(new URL('../public/tomorrow-core.css', import.meta.url), 'utf8');
const helpers = source.slice(source.indexOf('  function addMemoryUpdatedNote('), source.indexOf('  function chatTurn('));
const serverChat = fs.readFileSync(new URL('../server/tomorrow/application/chat.js', import.meta.url), 'utf8');
const explicitMemory = fs.readFileSync(new URL('../server/tomorrow/application/explicitMemory.js', import.meta.url), 'utf8');

function elStub(tag) {
  return {
    tagName: tag, children: [], className: '', textContent: '', parentNode: null, attributes: {},
    setAttribute(k, v) { this.attributes[k] = v; },
    appendChild(child) { child.parentNode = this; this.children.push(child); return child; },
    removeChild(child) { this.children = this.children.filter((x) => x !== child); child.parentNode = null; },
    querySelector(sel) {
      if (sel === '[data-memory-updated-note]') {
        for (const child of this.children) {
          if (child.attributes && child.attributes['data-memory-updated-note'] === '1') return child;
        }
      }
      return null;
    },
  };
}

function fixture() {
  const wrap = elStub('div');
  const ctx = { scrollDrawer() {}, document: { createElement: (t) => elStub(t) } };
  vm.createContext(ctx);
  vm.runInContext(helpers, ctx);
  return { ctx, wrap };
}

test('① 两种状态文案：op=create →「记忆已更新：X」；op=duplicate →「早就记着了：X」', () => {
  const f = fixture();
  const created = f.ctx.addMemoryUpdatedNote(f.wrap, { items: [{ factId: 'f1', text: '我对花生过敏', op: 'create' }] });
  assert.ok(created, '必须挂上回执');
  assert.equal(created.textContent, '记忆已更新：我对花生过敏');
  const dup = f.ctx.addMemoryUpdatedNote(f.wrap, { items: [{ factId: 'f2', text: '我车牌是沪A12345', op: 'duplicate' }] });
  assert.equal(dup.textContent, '早就记着了：我车牌是沪A12345');
  /* 缺 op / 未知 op 按新建显示（后端只发两态，未知不猜成「早就记着」） */
  const noOp = f.ctx.addMemoryUpdatedNote(f.wrap, { items: [{ factId: 'f3', text: '我女儿叫小满' }] });
  assert.equal(noOp.textContent, '记忆已更新：我女儿叫小满');
});

test('② 幂等与多项：同一 factId 重复投递不堆行；一条事件两个 fact 各一行；空回执零变化', () => {
  const f = fixture();
  const row = f.ctx.addMemoryUpdatedNote(f.wrap, { items: [{ factId: 'fa', text: 'A', op: 'create' }, { factId: 'fb', text: 'B', op: 'duplicate' }] });
  assert.ok(row);
  assert.equal(f.wrap.children.length, 1, '一条事件只挂一个回执容器');
  const note = f.wrap.children[0];
  assert.equal(note.children.length, 2, '两个 fact 各一行');
  assert.equal(note.children[0].textContent, '记忆已更新：A');
  assert.equal(note.children[1].textContent, '早就记着了：B');
  /* 重连/重投同一 factId：不再追加 */
  f.ctx.addMemoryUpdatedNote(f.wrap, { items: [{ factId: 'fa', text: 'A', op: 'create' }] });
  assert.equal(note.children.length, 2, '同一 factId 只显示一次');
  /* 无 items / 空文本 / 空 data / 空气泡：不挂行、返回 null */
  assert.equal(f.ctx.addMemoryUpdatedNote(f.wrap, { items: [] }), null);
  assert.equal(f.ctx.addMemoryUpdatedNote(f.wrap, { items: [{ factId: 'fx', text: '   ' }] }), null);
  assert.equal(f.ctx.addMemoryUpdatedNote(f.wrap, null), null);
  assert.equal(f.ctx.addMemoryUpdatedNote(null, { items: [{ text: 'X' }] }), null);
  assert.equal(note.children.length, 2);
});

test('③ SSE 分支：chatTurn 消费 memory.updated，挂在该轮气泡（b.wrap），并按 turnId/会话/abort 过滤', () => {
  assert.match(source, /else if\(ev === "memory\.updated"\)/);
  assert.match(source, /addMemoryUpdatedNote\(b\.wrap, data\)/);
  assert.match(source, /if\(data\.turnId !== tid \|\| S\.activeConv !== convId \|\| ctl\.signal\.aborted\) return;/);
  /* 回执与正文分离：分支只挂提示行，绝不改 out/b.txt（message.delta 仍是唯一正文写入点） */
  const branch = source.slice(source.indexOf('else if(ev === "memory.updated")'), source.indexOf('else if(ev === "turn.cancelled")'));
  assert.doesNotMatch(branch, /b\.txt|out \+=|b\.done|message\.delta/);
  /* CSS 有对应提示行样式（样式源：public/tomorrow-core.css） */
  assert.match(pageCss, /\.memory-updated-note\{/);
});

test('④ 失败/中断不清理回执（记忆已真实写入），既有提示行清理只处理 handoff/route.failed', () => {
  const turnIdx = source.indexOf('function chatTurn(');
  const catchStart = source.indexOf('.catch(function(e){', turnIdx);
  const catchSeg = source.slice(catchStart, source.indexOf('var partial =', catchStart));
  assert.doesNotMatch(catchSeg, /data-memory-updated-note/, '失败轮次不得删掉「记忆已更新」回执——写入已经发生');
  assert.match(catchSeg, /data-handoff-note/);
  assert.match(catchSeg, /data-route-failed-note/);
});

test('⑤ 后端契约对得上：chat.js 先写后答发 memory.updated{items:[{factId,text,op}]}，op 只有 create/duplicate', () => {
  // 2026-12-13 修：回执行只允许带非空文本（空条目曾被渲染成「记忆已更新：。」）
  assert.match(serverChat, /const rememberedItems = memoryReceiptItems\(\[remembered\]\)/);
  assert.match(serverChat, /emit\('memory\.updated', \{ turnId, conversationId, via: 'explicit', items: rememberedItems \}\)/);
  // R7.1 P0-1：显式记忆写入额外带真实 turn 来源（conversationId/messageId/turnId）；回执仍来自当场写入。
  assert.match(serverChat, /remembered = rememberExplicit\(actor, turn\.text, \{ source: \{ conversationId: turn\.conversationId, messageId: turn\.user && turn\.user\.id, turnId: turn\.turnId, sourceKind: 'explicit_remember' \} \}\)/, 'memory.updated 来自当场写入');
  const emitIdx = serverChat.indexOf("emit('memory.updated'");
  const startedIdx = serverChat.indexOf("emit('turn.started'");
  assert.ok(emitIdx >= 0 && startedIdx > emitIdx, '先写记忆（发回执）再开始回复');
  assert.match(explicitMemory, /op: saved\.duplicate \? 'duplicate' : 'create'/, 'op 两态：duplicate/create');
});
