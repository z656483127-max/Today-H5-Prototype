// lib/chat-route-failed-ui.test.mjs —— 卡 D2 · 前端展示 route.failed 回执（静态验收）
// 基线：分支 claude/serene-dijkstra-vb1n9x + 卡 D1（da7128b）。事件字段：
//   {target:null,hop,maxHops,via,status:'refused',routeId,reasonCode,reason,message}
//   reasonCode ∈ ak7-hop-limit-exceeded / ak7-handoff-loop / ak7-handoff-unknown-target
// 前端契约（public/tomorrow.html chatTurn 的 sseConsume）：
//   ① route.failed → 该轮气泡挂「路由已停止（原因码）」提示行（三个 reasonCode 各一）；
//   ② 回执文案（reason/message）仍由服务端经 message.delta 显示——前端绝不重复渲染 message；
//   ③ 无该事件时零变化（不挂行、不改正文）；失败/中断轮次不保留提示行。
// 运行（仓库根）：node --test lib/chat-route-failed-ui.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { tomorrowPageSource } from '../scripts/lib/page-source.mjs';

const source = tomorrowPageSource();
const helpers = source.slice(source.indexOf('  function addRouteFailedNote('), source.indexOf('  function chatTurn('));

function elStub(tag) {
  return {
    tagName: tag, children: [], className: '', textContent: '', parentNode: null, attributes: {},
    setAttribute(k, v) { this.attributes[k] = v; },
    appendChild(child) { child.parentNode = this; this.children.push(child); return child; },
    removeChild(child) { this.children = this.children.filter((x) => x !== child); child.parentNode = null; },
    querySelector(sel) {
      if (sel === '[data-route-failed-note]') {
        for (const child of this.children) {
          if (child.attributes && child.attributes['data-route-failed-note'] === '1') return child;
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

test('① 三个 reasonCode 各一：提示行按原因码渲染，缺码兜底「路由已停止」', () => {
  const f = fixture();
  const row = f.ctx.addRouteFailedNote(f.wrap, { reasonCode: 'ak7-hop-limit-exceeded', routeId: 'rt-a' });
  assert.ok(row);
  assert.equal(row.textContent, '路由已停止（ak7-hop-limit-exceeded）');
  f.ctx.addRouteFailedNote(f.wrap, { reasonCode: 'ak7-handoff-loop' });
  assert.equal(row.textContent, '路由已停止（ak7-handoff-loop）');
  f.ctx.addRouteFailedNote(f.wrap, { reasonCode: 'ak7-handoff-unknown-target' });
  assert.equal(row.textContent, '路由已停止（ak7-handoff-unknown-target）');
  f.ctx.addRouteFailedNote(f.wrap, { routeId: 'rt-x' });
  assert.equal(row.textContent, '路由已停止');
  /* 幂等：同一气泡只保留一行 */
  assert.equal(f.wrap.children.length, 1);
});

test('② 不重复渲染 message：route.failed 消费分支不写正文，message.delta 渲染路径零改动', () => {
  /* 消费分支只调 addRouteFailedNote（挂提示行），绝不 append/改写 out/b.txt */
  assert.match(source, /else if\(ev === "route\.failed"\)/);
  assert.match(source, /addRouteFailedNote\(b\.wrap, data \|\| \{\}\)/);
  assert.match(source, /ev === "message\.delta"/);
  /* 提示行与正文分离：reason/message 字段不进入提示行（只认 reasonCode） */
  const f = fixture();
  const row = f.ctx.addRouteFailedNote(f.wrap, { reasonCode: 'ak7-handoff-loop', reason: '长原因文案', message: '【路由失败回执】长正文' });
  assert.equal(row.textContent, '路由已停止（ak7-handoff-loop）');
  assert.doesNotMatch(row.textContent, /长原因文案|长正文/);
});

test('③ 无该事件时零变化：不调用不挂行，气泡结构与正文不受影响', () => {
  const f = fixture();
  assert.equal(f.wrap.children.length, 0, '未收到 route.failed 前零变化');
  /* 只在该事件到达时才渲染（SSE 分支为严格 else-if，不做无条件渲染） */
  assert.match(source, /else if\(ev === "route\.failed"\)\s*\{/);
  /* 失败/中断轮次清理提示行 */
  assert.match(source, /querySelector\('\[data-route-failed-note\]'\)/);
});
