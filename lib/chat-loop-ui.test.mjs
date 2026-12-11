// lib/chat-loop-ui.test.mjs —— 第二批 ④ 前端消费面（loop.round/loop.warn/loop.hard_stop）静态验收
// 基线：master 1c3993d（服务端事件 6999c7c：loop.round{round,maxTurns,tools} /
// loop.warn{round,maxTurns,reason:'same_tool_repeat'|'approaching_limit',tools[,downgraded]} /
// loop.hard_stop{round,maxTurns,reason:'max_turns_exceeded',pendingTools}）。
// 前端契约（public/tomorrow.html chatTurn 的 sseConsume）：
//   ① loop.hard_stop → 该轮气泡挂「已达最大步骤，点击继续」按钮；点击重发一条「继续」
//     （新 turnId、新一轮预算），不覆盖正文、不重放旧轮；
//   ② loop.warn → 轻提示（重复工具 / 接近上限），服务端记录后继续、前端不打断；
//     降级形态（downgraded:true + max_turns_exceeded）与硬停同行为：同样给「点击继续」按钮；
//   ③ loop.round → 已识别、不产生 UI；既有事件消费分支（message.delta/turn.completed 等）零回退。
// 运行（仓库根）：node --test lib/chat-loop-ui.test.mjs
// 注：未登记进 p5 清单（package.json p5TestFiles / scripts/p5-manifest.json 不在本批写域），
//     由调用方显式运行；登记动作见任务报告。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { tomorrowPageSource } from '../scripts/lib/page-source.mjs';

const source = tomorrowPageSource();
const helpers = source.slice(source.indexOf('  function loopWarnText('), source.indexOf('  function chatTurn('));

function elStub(tag) {
  return {
    tagName: tag, children: [], className: '', textContent: '', parentNode: null, attributes: {},
    _handlers: {},
    setAttribute(k, v) { this.attributes[k] = v; },
    addEventListener(ev, fn) { this._handlers[ev] = fn; },
    appendChild(child) { child.parentNode = this; this.children.push(child); return child; },
    removeChild(child) { this.children = this.children.filter((x) => x !== child); child.parentNode = null; },
    querySelector(sel) {
      if (sel === '[data-loop-continue]') {
        for (const child of this.children) {
          if (child.attributes && child.attributes['data-loop-continue'] === '1') return child;
        }
      }
      return null;
    },
    remove() { if (this.parentNode) { this.parentNode.removeChild(this); } },
  };
}

function fixture() {
  const wrap = elStub('div');
  const sent = [];
  const ctx = {
    streaming: false,
    addUserMsg: (t) => sent.push(['user', t]),
    botReply: (t) => sent.push(['reply', t]),
    scrollDrawer() {},
    document: { createElement: (t) => elStub(t) },
    showToast: (m) => sent.push(['toast', m]),
  };
  vm.createContext(ctx);
  vm.runInContext(helpers, ctx);
  return { ctx, wrap, sent };
}

test('① chatTurn SSE 消费处识别 loop.hard_stop / loop.warn / loop.round 且既有消费分支零回退', () => {
  assert.match(source, /else if\(ev === "loop\.hard_stop"\)/);
  assert.match(source, /else if\(ev === "loop\.warn"\)/);
  assert.match(source, /else if\(ev === "loop\.round"\)/);
  assert.match(source, /addLoopContinue\(b\.wrap\)/);
  assert.match(source, /showToast\(loopWarnText\(warnData\)\)/);
  assert.match(source, /已达最大步骤，点击继续/);
  /* 既有渲染分支不破坏：正文/完成/失败/澄清/记忆回执消费全部还在 */
  assert.match(source, /ev === "message\.delta"/);
  assert.match(source, /ev === "turn\.completed"/);
  assert.match(source, /ev === "turn\.failed"/);
  assert.match(source, /ev === "clarify\.asks"/);
  assert.match(source, /ev === "memory\.admission"/);
  /* 失败/中断轮次不保留「点击继续」按钮 */
  assert.match(source, /b\.wrap\.querySelector\('\[data-loop-continue\]'\)/);
});

test('loopWarnText 把内部术语翻译成用户语言，且不漏轮数', () => {
  const f = fixture();
  assert.match(f.ctx.loopWarnText({ reason: 'same_tool_repeat', round: 2, maxTurns: 3, tools: ['a', 'a'] }), /重复/);
  assert.match(f.ctx.loopWarnText({ reason: 'same_tool_repeat', round: 2, maxTurns: 3 }), /第 2\/3 轮/);
  assert.match(f.ctx.loopWarnText({ reason: 'approaching_limit', round: 3, maxTurns: 3 }), /快到上限/);
  assert.match(f.ctx.loopWarnText({ reason: 'approaching_limit', round: 3, maxTurns: 3 }), /第 3\/3 轮/);
  assert.match(f.ctx.loopWarnText({ reason: 'max_turns_exceeded', downgraded: true }), /继续/);
  assert.match(f.ctx.loopWarnText({ reason: 'other' }), /有提醒/);
  assert.doesNotMatch(f.ctx.loopWarnText({ reason: 'other' }), /第 \d+\/\d+ 轮/);
  /* 内部术语绝不给用户看 */
  assert.doesNotMatch(f.ctx.loopWarnText({ reason: 'approaching_limit', round: 1, maxTurns: 3 }), /maxTurns|pendingTools/);
});

test('loop.hard_stop 按钮：挂一次（幂等）、点击重发一条「继续」', () => {
  const f = fixture();
  const row = f.ctx.addLoopContinue(f.wrap, 'main');
  assert.ok(row, '第一次必须挂上按钮行');
  assert.equal(f.wrap.children.length, 1);
  assert.equal(row.children[0].textContent, '已达最大步骤，点击继续');
  assert.equal(f.ctx.addLoopContinue(f.wrap, 'main'), null, '重复调用不重复挂（data-loop-continue 幂等）');
  assert.equal(f.wrap.children.length, 1);
  /* 点击（streaming=false）→ 移除按钮行 + 以与输入框相同的链路重发一条「继续」 */
  row.children[0]._handlers.click();
  assert.equal(f.wrap.children.length, 0);
  assert.deepEqual(f.sent, [['user', '继续'], ['reply', '继续']]);
});

test('loop.hard_stop 按钮：正在流式时不响应点击（不打断当前轮）', () => {
  const f = fixture();
  f.ctx.streaming = true;
  const row = f.ctx.addLoopContinue(f.wrap, 'main');
  row.children[0]._handlers.click();
  assert.equal(f.wrap.children.length, 1, '流式期间点击不生效，按钮行保留');
  assert.deepEqual(f.sent, []);
  /* 流结束后再点才重发 */
  f.ctx.streaming = false;
  row.children[0]._handlers.click();
  assert.deepEqual(f.sent, [['user', '继续'], ['reply', '继续']]);
});
