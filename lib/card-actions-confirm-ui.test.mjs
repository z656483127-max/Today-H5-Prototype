// lib/card-actions-confirm-ui.test.mjs —— P1 消费面 A3（6ccce36）前端确认流静态验收
// 基线：master 1c3993d。服务端三级动作审批：L3（web.open 等）prepare 只登记待确认意图
// （confirmationRequired:true，无回执，state=pending_confirmation）；确认命令 POST
// {action,requestId,stage:'confirm',consent:true} 复验 owner/revision/有效期后才签发 prepared 回执。
// 前端契约：
//   ① public/tomorrow.html performCardAction 不再把 confirmationRequired fail-closed 报
//     「动作未准备完成」——返回待确认状态（pendingConfirmation），绝不未确认执行；
//   ② confirmCardAction POST stage:'confirm' consent:true → 拿 prepared 回执 → 执行 + ack；
//   ③ public/card-v2-renderer.js renderActionConfirmation 把被点动作按钮原位换成确认集群
//     （「确认打开链接」+ 链接预览/说明），点击回调宿主确认流程；渲染器不持有任务 API；
//   ④ 五层卡 card-v2:web-open 被宿主拦截（preventDefault，deferPopup）走服务端审批。
// 运行（仓库根）：node --test lib/card-actions-confirm-ui.test.mjs
// 注：未登记进 p5 清单（package.json p5TestFiles / scripts/p5-manifest.json 不在本批写域），
//     由调用方显式运行；登记动作见任务报告。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { tomorrowPageSource } from '../scripts/lib/page-source.mjs';

const html = tomorrowPageSource();
const rendererSource = fs.readFileSync(new URL('../public/card-v2-renderer.js', import.meta.url), 'utf8');
const actionBlock = html.slice(html.indexOf('  function cardActionButtons('), html.indexOf('  function showTaskDetail('));

function actionFixture({ confirmRequired = true, confirmOk = true, confirmReceipt = true, popup = true } = {}) {
  const calls = [], messages = [];
  const input = { value: '', focus() { this.focused = true; } };
  const win = { opened: 0, closed: false, location: {}, close() { this.closed = true; } };
  const c = {
    apiSend: async (m, p, b) => {
      calls.push(b);
      if (b.stage === 'ack') return { ok: true };
      if (b.stage === 'confirm') {
        if (!confirmOk) return { ok: false, data: { code: 'card.action_expired', message: '确认已过期，请重新发起动作' } };
        if (!confirmReceipt) return { ok: true, data: {} };
        return { ok: true, data: { receipt: { id: 'receipt-confirmed', type: b.action === 'open' ? 'web.open' : 'chat.composer.fill', url: 'https://example.com/result', replyContext: { title: '虚构任务', conversationId: 'main' } } } };
      }
      if (confirmRequired) return { ok: true, data: { confirmationRequired: true, requestId: b.requestId, tier: 'L3', policy: 'confirm', taskVersion: 1 } };
      return { ok: true, data: { receipt: { id: 'receipt', type: b.action === 'open' ? 'web.open' : 'chat.composer.fill', url: 'https://example.com/result', replyContext: { title: '虚构任务', conversationId: 'main' } } } };
    },
    window: { open() { win.opened += 1; return popup ? win : null; }, location: { href: 'https://tomorrow.test/' } },
    URL, Date, Math, Promise,
    showToast: (m) => messages.push(m),
    apiErr: (r) => ((r && r.data && r.data.message) || '请求失败'),
    composerInput: input, autoGrow() {}, convById: () => true, switchConv() {}, closeSubs() {}, goTab() {}, closeDrawer() {},
    esc: (v) => String(v).replace(/</g, '&lt;'), fmtWhen: String,
  };
  vm.createContext(c);
  vm.runInContext(actionBlock, c);
  return { c, calls, messages, input, win };
}

test('① static: tomorrow.html 接 confirm 流程（pending 分支 / stage confirm / 渲染器接线 / 事件拦截）', () => {
  assert.match(html, /result\.data\.confirmationRequired === true/);
  assert.match(html, /pendingConfirmation:true/);
  assert.match(html, /stage:"confirm",consent:true/);
  assert.match(html, /mountCardConfirm\(pending, button/);
  assert.match(html, /performCardAction\(task,button\.getAttribute\("data-task-card-action"\),function\(pending\)/);
  assert.match(html, /mountCardConfirm\(pending, btn/);
  assert.match(html, /card-v2:web-open/);
  assert.match(html, /deferPopup:true/);
  assert.match(html, /view\.__batchItem = item/);
  assert.match(html, /确认打开链接/);
  /* 旧 fail-closed 文案只保留在真正的准备失败路径（无回执且非待确认），不再吞掉确认态 */
  assert.match(html, /动作未准备完成，请刷新后重试/);
});

test('performCardAction: confirmationRequired 返回待确认状态，不执行、不开链接、不发 ack', async () => {
  const f = actionFixture();
  const seen = [];
  const r = await f.c.performCardAction({ id: 'task' }, 'open', (p) => seen.push(p), { deferPopup: true });
  assert.equal(r.pendingConfirmation, true);
  assert.equal(r.action, 'open');
  assert.equal(r.taskId, 'task');
  assert.match(r.requestId, /^card-/);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].requestId, r.requestId);
  assert.equal(f.win.opened, 0, 'deferPopup：确认流准备阶段不开空窗口');
  assert.equal(f.calls.length, 1, '只有 prepare 一次请求，无 ack、无 confirm');
  assert.equal(f.calls[0].action, 'open');
});

test('performCardAction: 直接路径（未 deferPopup）遇待确认时关闭预开空窗口，仍不执行', async () => {
  const f = actionFixture();
  const r = await f.c.performCardAction({ id: 'task' }, 'open');
  assert.equal(r.pendingConfirmation, true);
  assert.equal(f.win.opened, 1, '旧直接路径仍先开空窗口（冻结契约）');
  assert.equal(f.win.closed, true, '待确认时预开窗口必须关闭');
  assert.equal(f.calls.length, 1);
});

test('confirmCardAction: POST {action,requestId,stage:"confirm",consent:true} → prepared 回执 → 执行 + ack', async () => {
  const f = actionFixture();
  let pending = null;
  await f.c.performCardAction({ id: 'task' }, 'open', (p) => { pending = p; }, { deferPopup: true });
  const acked = await f.c.confirmCardAction(pending);
  assert.equal(acked, true, '浏览器报告回执已记录（acked）');
  assert.equal(f.calls.length, 3);
  /* 跨 VM 域对象不做 deepEqual（原型不同），逐字段核对 confirm 请求形状 */
  assert.equal(f.calls[1].action, 'open');
  assert.equal(f.calls[1].requestId, pending.requestId);
  assert.equal(f.calls[1].stage, 'confirm');
  assert.equal(f.calls[1].consent, true);
  assert.equal(Object.keys(f.calls[1]).sort().join(','), 'action,consent,requestId,stage');
  assert.equal(f.calls[2].stage, 'ack');
  assert.equal(f.calls[2].outcome, 'opened');
  assert.equal(f.calls[2].receiptId, 'receipt-confirmed');
  assert.equal(f.win.location.href, 'https://example.com/result', '确认后才真正打开来源链接');
});

test('confirmCardAction: 确认失败（过期/无回执）绝不执行，关闭空窗口、不发 ack、如实提示', async () => {
  const expired = actionFixture({ confirmOk: false });
  let pending = null;
  await expired.c.performCardAction({ id: 'task' }, 'open', (p) => { pending = p; }, { deferPopup: true });
  const acked = await expired.c.confirmCardAction(pending);
  assert.equal(acked, false);
  assert.equal(expired.calls.length, 2, '只有 prepare + confirm，无 ack');
  assert.equal(expired.win.closed, true);
  assert.match(expired.messages.at(-1), /确认未生效|确认已过期/);

  const noReceipt = actionFixture({ confirmReceipt: false });
  pending = null;
  await noReceipt.c.performCardAction({ id: 'task' }, 'open', (p) => { pending = p; }, { deferPopup: true });
  assert.equal(await noReceipt.c.confirmCardAction(pending), false);
  assert.equal(noReceipt.calls.length, 2);
});

test('mountCardConfirm: 调渲染器 renderActionConfirmation（label/url/onConfirm），确认回调走 confirmCardAction', async () => {
  const f = actionFixture();
  let pending = null;
  await f.c.performCardAction({ id: 'task' }, 'open', (p) => { pending = p; }, { deferPopup: true });
  let captured = null;
  f.c.window.CardV2Renderer = { renderActionConfirmation: (button, opts) => { captured = { button, opts }; return { parentNode: null }; } };
  const cluster = { parentNode: { removeChild() { cluster.removed = true; } } };
  const out = f.c.mountCardConfirm(pending, { mark: 'button' }, 'https://example.com/x', '确认打开链接');
  assert.ok(captured, '渲染器可用时必须走 renderActionConfirmation');
  assert.equal(captured.button.mark, 'button');
  assert.equal(captured.opts.label, '确认打开链接');
  assert.equal(captured.opts.url, 'https://example.com/x');
  assert.equal(captured.opts.action, 'web.open');
  assert.equal(typeof captured.opts.onConfirm, 'function');
  /* 渲染器回调 → confirmCardAction → confirm POST + ack；成功（acked）时宿主移除集群 */
  await captured.opts.onConfirm(cluster);
  assert.equal(cluster.removed, true);
  assert.equal(f.calls.length, 3);
  assert.equal(f.calls[1].action, 'open');
  assert.equal(f.calls[1].requestId, pending.requestId);
  assert.equal(f.calls[1].stage, 'confirm');
  assert.equal(f.calls[1].consent, true);
});

test('mountCardConfirm: 渲染器缺位时 fail-closed 轻提示，绝不直接执行', async () => {
  const f = actionFixture();
  let pending = null;
  await f.c.performCardAction({ id: 'task' }, 'open', (p) => { pending = p; }, { deferPopup: true });
  const out = f.c.mountCardConfirm(pending, {}, '', '确认打开链接');
  assert.equal(out, null);
  assert.equal(f.calls.length, 1, '渲染器缺位不触发确认请求');
  assert.match(f.messages.at(-1), /需要你确认/);
});

// ── 渲染器侧：renderActionConfirmation（结构 DOM 替身 vm 直测）──
function rendererHarness() {
  class El {
    constructor(tag) {
      this.tagName = tag; this.children = []; this.attributes = {}; this.className = '';
      this.style = { setProperty() {} }; this.parentNode = null; this.textContent = '';
      this.disabled = false; this.type = ''; this._handlers = {};
      const self = this;
      this.classList = {
        add(c) { self.className = self.className ? self.className + ' ' + c : c; },
        contains(c) { return (' ' + (self.className || '') + ' ').indexOf(' ' + c + ' ') !== -1; },
      };
    }
    setAttribute(k, v) { this.attributes[k] = v; }
    appendChild(ch) { ch.parentNode = this; this.children.push(ch); return ch; }
    replaceChild(next, old) { const i = this.children.indexOf(old); if (i >= 0) this.children[i] = next; next.parentNode = this; old.parentNode = null; return old; }
    addEventListener(ev, fn) { this._handlers[ev] = fn; }
    removeChild(ch) { this.children = this.children.filter((x) => x !== ch); ch.parentNode = null; }
  }
  const document = {
    createElement: (t) => new El(t),
    getElementById: () => ({}),
    head: new El('head'),
    createTextNode: (t) => { const n = new El('#text'); n.textContent = t; return n; },
    createDocumentFragment: () => new El('fragment'),
    dispatchEvent: () => true,
  };
  const sandbox = { document, console, URL, TextEncoder, TextDecoder, setTimeout, clearTimeout };
  sandbox.window = sandbox;
  vm.runInNewContext(rendererSource, sandbox);
  return sandbox;
}
function walk(root) { const all = []; const visit = (n) => { all.push(n); for (const ch of n.children || []) visit(ch); }; visit(root); return all; }

test('renderer: renderActionConfirmation 把动作按钮原位换成「确认打开链接」+ 链接预览，点击走 onConfirm', async () => {
  const sandbox = rendererHarness();
  assert.equal(typeof sandbox.CardV2Renderer.renderActionConfirmation, 'function', '公共 API 已导出');
  const button = sandbox.document.createElement('button');
  button.className = 'card-v2-action';
  const parent = sandbox.document.createElement('div');
  parent.appendChild(button);
  let confirmed = null;
  const cluster = sandbox.CardV2Renderer.renderActionConfirmation(button, {
    actionId: 'open:task', action: 'web.open', label: '确认打开链接', url: 'https://example.com/x',
    onConfirm: (cl) => { confirmed = cl; return Promise.resolve(true); },
  });
  assert.ok(cluster);
  assert.ok(cluster.classList.contains('card-v2-confirm'));
  assert.equal(cluster.attributes['data-card-v2-confirm'], '1');
  assert.equal(parent.children.length, 1);
  assert.equal(parent.children[0], cluster);
  const all = walk(cluster);
  const url = all.find((n) => n.className.indexOf('card-v2-confirm-url') !== -1);
  assert.equal(url.textContent, 'https://example.com/x');
  const btn = all.find((n) => n.className.indexOf('card-v2-confirm-btn') !== -1);
  assert.equal(btn.textContent, '确认打开链接');
  await btn._handlers.click();
  assert.equal(confirmed, cluster, '点击确认按钮回调宿主 onConfirm(cluster)');
  assert.equal(btn.disabled, true, '成功路径保持禁用（宿主移除集群）');
});

test('renderer: 无合法链接时渲染说明文字；onConfirm 失败恢复按钮可重试', async () => {
  const sandbox = rendererHarness();
  const button = sandbox.document.createElement('button');
  const parent = sandbox.document.createElement('div');
  parent.appendChild(button);
  const cluster = sandbox.CardV2Renderer.renderActionConfirmation(button, { url: 'javascript:alert(1)', onConfirm: () => false });
  const all = walk(cluster);
  assert.ok(all.some((n) => n.className.indexOf('card-v2-confirm-note') !== -1 && n.textContent === '确认后执行这条任务动作'), '非法/缺失链接只给说明文字');
  assert.equal(all.filter((n) => n.className.indexOf('card-v2-confirm-url') !== -1).length, 0);
  const btn = all.find((n) => n.className.indexOf('card-v2-confirm-btn') !== -1);
  await btn._handlers.click();
  assert.equal(btn.disabled, false, '失败路径恢复按钮允许重试');
});

test('renderer: 桥事件 detail.element 携带被点击按钮（宿主拦截替换用）', () => {
  assert.match(rendererSource, /element: button \|\| null/);
  assert.match(rendererSource, /renderActionConfirmation: renderActionConfirmation/);
  assert.match(rendererSource, /card-v2:action-confirm/);
});
