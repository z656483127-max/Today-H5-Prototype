// lib/chat-handoff-ui.test.mjs —— 卡 D1 · 前端消费 handoff 事件（静态验收）
// 基线：分支 claude/serene-dijkstra-vb1n9x（87cc1f6）。事件字段：
//   {from,to,routeId,hop,maxHops,via,stampedAt,status,round}
// 前端契约（public/tomorrow.html chatTurn 的 sseConsume）：
//   ① handoff → 该轮气泡挂「已交接给 <to 中文名>」轻提示（tasks.create=任务助手 /
//     documents.generate=文档助手 / memory.append=记忆助手 / chat.plain=普通聊天）；
//   ② 正文照常经 message.delta 流式渲染——绝不拦截、绝不拼接；
//   ③ 同一气泡重复交接只更新不堆行；失败/中断轮次不保留提示行；
//   ④ 既有 loop.* 消费与 message.delta 分支零回退（lib/chat-loop-ui.test.mjs 不改且仍绿）。
// 运行（仓库根）：node --test lib/chat-handoff-ui.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { tomorrowPageSource } from '../scripts/lib/page-source.mjs';

const source = tomorrowPageSource();
const helpers = source.slice(source.indexOf('  var HANDOFF_TARGET_LABEL'), source.indexOf('  function chatTurn('));

function elStub(tag) {
  return {
    tagName: tag, children: [], className: '', textContent: '', parentNode: null, attributes: {},
    setAttribute(k, v) { this.attributes[k] = v; },
    appendChild(child) { child.parentNode = this; this.children.push(child); return child; },
    removeChild(child) { this.children = this.children.filter((x) => x !== child); child.parentNode = null; },
    querySelector(sel) {
      if (sel === '[data-handoff-note]') {
        for (const child of this.children) {
          if (child.attributes && child.attributes['data-handoff-note'] === '1') return child;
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

test('① 识别事件：chatTurn SSE 消费处存在 handoff 分支且挂载到该轮气泡', () => {
  assert.match(source, /else if\(ev === "handoff"\)/);
  assert.match(source, /addHandoffNote\(b\.wrap, data \|\| \{\}\)/);
  assert.match(source, /已交接给 /);
});

test('② 四个目标文案：tasks.create/documents.generate/memory.append/chat.plain 各映射中文名', () => {
  const f = fixture();
  assert.equal(f.ctx.handoffTargetLabel('tasks.create'), '任务助手');
  assert.equal(f.ctx.handoffTargetLabel('documents.generate'), '文档助手');
  assert.equal(f.ctx.handoffTargetLabel('memory.append'), '记忆助手');
  assert.equal(f.ctx.handoffTargetLabel('chat.plain'), '普通聊天');
});

test('③ 幂等不重复挂：同一气泡多次 handoff 只更新一行，缺 to 兜底「对方」', () => {
  const f = fixture();
  const row = f.ctx.addHandoffNote(f.wrap, { from: 'chat.plain', to: 'documents.generate', routeId: 'rt-x', round: 1 });
  assert.ok(row, '必须挂上提示行');
  assert.equal(f.wrap.children.length, 1);
  assert.equal(row.textContent, '已交接给 文档助手');
  assert.equal(f.ctx.addHandoffNote(f.wrap, { to: 'tasks.create', round: 2 }), row, '复用同一行');
  assert.equal(f.wrap.children.length, 1, '不堆行');
  assert.equal(row.textContent, '已交接给 任务助手');
  f.ctx.addHandoffNote(f.wrap, { hop: 2 });
  assert.equal(row.textContent, '已交接给 对方');
});

test('④ 零回退：既有 loop.* 与 message.delta 消费分支逐字保留', () => {
  assert.match(source, /else if\(ev === "loop\.hard_stop"\)/);
  assert.match(source, /else if\(ev === "loop\.warn"\)/);
  assert.match(source, /else if\(ev === "loop\.round"\)/);
  assert.match(source, /ev === "message\.delta"/);
  assert.match(source, /ev === "turn\.completed"/);
});
