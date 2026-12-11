// mobile-ux-wave0.test.mjs —— xv6 手机体验 P0（wave0，DSH）：①QA 卡重载裸奔/不可点 ②聊天历史交互卡失效
// ③验证码登录假入口 ④iPhone 推送/到点提醒无引导 ⑤触控目标 <44px。
// 口径：qa-card.js 用最小假 DOM 在 vm 里跑 restore()（真行为，不是只看字符串）；
// tomorrow.html / user-login.html 的静态接线与尺寸用源码断言；行数门单列一条（与 server/tck/today-tck.test.mjs 同口径）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tomorrowPageSource, tomorrowHtmlSource } from '../../scripts/lib/page-source.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const tomorrow = tomorrowPageSource();
// E1 瘦身：页面样式原样搬到 public/tomorrow-core.css（页面只留 <link>）；尺寸断言查这份样式源。
const tomorrowCss = fs.readFileSync(path.join(root, 'public/tomorrow-core.css'), 'utf8');
// 本次拆分：页面内联样式搬到 public/css/tomorrow.css
const tomorrowPageCss = fs.readFileSync(path.join(root, 'public/css/tomorrow.css'), 'utf8');
const qaSource = fs.readFileSync(path.join(root, 'public/qa/qa-card.js'), 'utf8');
const login = fs.readFileSync(path.join(root, 'public/user-login.html'), 'utf8');

/* ---------- 最小假 DOM（只为 qa-card.js 的 renderCard/restore 路径服务） ---------- */

class ClassList {
  constructor() { this.s = new Set(); }
  add(...c) { c.forEach((x) => this.s.add(x)); }
  remove(...c) { c.forEach((x) => this.s.delete(x)); }
  contains(c) { return this.s.has(c); }
  toggle(c, force) {
    const on = force === undefined ? !this.s.has(c) : !!force;
    if (on) this.s.add(c); else this.s.delete(c);
    return on;
  }
}

class El {
  constructor(tag) {
    this.tagName = String(tag || 'div').toLowerCase();
    this.children = [];
    this.parentNode = null;
    this.classList = new ClassList();
    this.dataset = {};
    this._attrs = {};
    this._handlers = {};
    this.textContent = '';
    this._html = '';
    this.value = '';
    this.disabled = false;
    this.maxLength = 0;
    this.type = '';
    this.placeholder = '';
    this.id = '';
    this._className = '';
    this.style = {};
    this._isFragment = false;
  }
  get className() { return this._className; }
  set className(v) {
    this._className = String(v);
    this.classList = new ClassList();
    String(v).split(/\s+/).filter(Boolean).forEach((c) => this.classList.add(c));
  }
  set innerHTML(v) {
    this._html = String(v);
    this.children = [];
    /* 只有 qa-card 自己的 head 会在设置后用 querySelector('.qc-progress')；按 class 建占位子节点 */
    const re = /class="([^"]+)"/g;
    let m;
    while ((m = re.exec(this._html))) {
      const child = new El('span');
      child.className = m[1];
      this.appendChild(child);
    }
  }
  get innerHTML() { return this._html; }
  setAttribute(k, v) { this._attrs[k] = String(v); if (k === 'id') this.id = String(v); }
  getAttribute(k) { return this._attrs[k] === undefined ? null : this._attrs[k]; }
  addEventListener(t, fn) { (this._handlers[t] = this._handlers[t] || []).push(fn); }
  appendChild(c) {
    if (!c) return c;
    if (c._isFragment) { c.children.splice(0).forEach((x) => this.appendChild(x)); return c; }
    if (c.parentNode) c.parentNode.removeChild(c);
    c.parentNode = this;
    this.children.push(c);
    return c;
  }
  insertBefore(c, ref) {
    if (c.parentNode) c.parentNode.removeChild(c);
    const i = this.children.indexOf(ref);
    c.parentNode = this;
    if (i < 0) this.children.push(c); else this.children.splice(i, 0, c);
    return c;
  }
  removeChild(c) {
    const i = this.children.indexOf(c);
    if (i >= 0) this.children.splice(i, 1);
    c.parentNode = null;
    return c;
  }
  remove() { if (this.parentNode) this.parentNode.removeChild(this); }
  querySelectorAll(sel) {
    const out = [];
    const match = (el, s) => {
      if (s.startsWith('.')) return el.classList.contains(s.slice(1));
      return el.tagName === s.toLowerCase();
    };
    const sels = String(sel).split(',').map((s) => s.trim()).filter(Boolean);
    const walk = (node) => {
      for (const child of node.children) {
        if (sels.some((s) => match(child, s))) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  get nextSibling() {
    if (!this.parentNode) return null;
    const i = this.parentNode.children.indexOf(this);
    return i >= 0 ? this.parentNode.children[i + 1] || null : null;
  }
}

function makeDocument() {
  const rootEl = new El('html');
  const body = new El('body');
  const head = new El('head');
  const chatBody = new El('div');
  chatBody.id = 'chatBody';
  rootEl.appendChild(body);
  body.appendChild(chatBody);
  const all = () => {
    const out = [];
    const walk = (n) => { for (const c of n.children) { out.push(c); walk(c); } };
    walk(rootEl); walk(head);
    return out;
  };
  const doc = {
    readyState: 'loading',
    head,
    createElement: (t) => new El(t),
    createDocumentFragment: () => { const f = new El('fragment'); f._isFragment = true; return f; },
    getElementById: (id) => all().find((el) => el.id === id) || null,
    querySelectorAll: (sel) => {
      const sels = String(sel).split(',').map((s) => s.trim()).filter(Boolean);
      return all().filter((el) => sels.some((s) => (s.startsWith('.') ? el.classList.contains(s.slice(1)) : el.tagName === s.toLowerCase())));
    },
    addEventListener() {},
  };
  return { doc, rootEl, chatBody };
}

function pendingAsk() {
  return {
    askId: 'ask-1',
    status: 'pending',
    ask: {
      version: 2, skipLabel: '跳过', collects: null,
      questions: [{ qid: 'q1', type: 'select', title: '想几点提醒你？', options: [{ id: 'a', label: '早上' }, { id: 'b', label: '晚上' }], allowOther: true, otherMaxLength: 500 }],
    },
  };
}

function loadQa(items) {
  const { doc, rootEl, chatBody } = makeDocument();
  const windowStub = {};
  const calls = [];
  const fetchStub = async (url, opts) => {
    calls.push({ url: String(url), opts });
    if (String(url) === '/api/tomorrow/session') return { ok: true, json: async () => ({ token: 'demo-token' }) };
    if (String(url).startsWith('/api/tomorrow/asks')) return { ok: true, status: 200, json: async () => ({ items }) };
    return { ok: false, status: 404, json: async () => ({}) };
  };
  const ctx = vm.createContext({
    window: windowStub, document: doc, fetch: fetchStub, console,
    setTimeout: () => 0, clearTimeout() {}, Event: class { constructor(type, o) { this.type = type; this.bubbles = !!(o && o.bubbles); } },
  });
  vm.runInContext(qaSource, ctx);
  assert.ok(windowStub.__qaCard, 'qa-card.js 必须挂 window.__qaCard');
  return { doc, rootEl, chatBody, windowStub, calls };
}

function deadCard(askId) {
  const card = new El('div');
  card.className = 'qa-card';
  card.id = 'qaCardV2';
  card.dataset.askId = askId;
  const status = new El('div');
  status.className = 'qc-status';
  card.appendChild(status);
  const opt = new El('button');
  opt.className = 'qc-opt';
  card.appendChild(opt);
  return card;
}

/* ---------- ① QA 卡：快照里的 pending 死卡要重建（样式 + 监听），已答卡要就地只读 ---------- */

test('① restore：DOM 快照已有同 askId 的 pending 死卡 → 无条件注入样式、原地重建、选项可点', async () => {
  const env = loadQa([pendingAsk()]);
  const dead = deadCard('ask-1');
  env.chatBody.appendChild(dead);

  await env.windowStub.__qaCard.restore('main');

  assert.ok(env.doc.getElementById('qa-card-css'), 'restore 必须无条件注入 qa-card-css（不再裸文本）');
  const cards = env.chatBody.querySelectorAll('.qa-card');
  assert.equal(cards.length, 1, '死卡应被替换，而不是新卡叠在下面');
  assert.notEqual(cards[0], dead, '快照死卡必须被重建');
  assert.equal(cards[0].dataset.askId, 'ask-1');
  assert.equal(cards[0].dataset.restored, '1');
  assert.ok(cards[0].id === 'qaCardV2', '新卡仍用原 id');
  const opts = cards[0].querySelectorAll('.qc-opt');
  assert.equal(opts.length, 2, '选项按钮要重新生成');
  opts[0]._handlers.click[0]();
  assert.ok(opts[0].classList.contains('on'), '点选项后状态变化 → 监听已重绑（快照卡点不动）');
  assert.equal(cards[0].querySelector('.qc-progress').textContent, '进度 1/1');
  assert.match(env.calls.map((c) => c.url).join(','), /\/api\/tomorrow\/asks\?conversationId=main/);
});

test('① restore：已答/已跳过/已过期的快照卡 → 就地只读 + 状态文案，不新建卡', async () => {
  for (const [askId, status, text] of [['ask-a', 'answered', '已回答'], ['ask-b', 'skipped', '已跳过'], ['ask-c', 'expired', '已过期']]) {
    const env = loadQa([{ askId, status }]);
    const dead = deadCard(askId);
    env.chatBody.appendChild(dead);
    await env.windowStub.__qaCard.restore('main');
    assert.equal(env.chatBody.querySelectorAll('.qa-card').length, 1, askId + ' 不应新建卡');
    assert.ok(dead.classList.contains('readonly'), askId + ' 快照卡要标只读');
    assert.equal(dead.querySelector('.qc-status').textContent, text, askId + ' 状态文案');
    assert.equal(dead.querySelector('.qc-opt').disabled, true, askId + ' 输入要禁用');
    assert.ok(env.doc.getElementById('qa-card-css'), askId + ' 样式仍要注入');
  }
});

test('① restore 源码：恢复入口先 ensureStyle，且不再因快照已有卡而提前 return', () => {
  const src = qaSource.slice(qaSource.indexOf('async function restore'), qaSource.indexOf('if (typeof window !=='));
  assert.match(src, /ensureStyle\(\)/, 'restore 入口必须无条件 ensureStyle');
  assert.match(src, /snapshotCardOf\(item\.askId\)/, '要按 askId 找回快照卡');
  assert.match(src, /insertBefore\(card, dead\)/, '重建卡要插回快照原位');
  assert.doesNotMatch(src, /var known = /, '旧的「已有快照卡就 return」必须去掉');
});

/* ---------- ② 聊天历史交互卡：任务草案卡按落盘 runId 重绑（不再只重绑 chip/反馈） ---------- */

test('② renderPlanCard 把 runId 落进 DOM；rebindChat 按 data-run-id 重挂草案卡（仅在 API 在线时）', () => {
  assert.match(tomorrow, /st\.card\._planBound = true; if\(st\.runId\)\{ st\.card\.dataset\.runId = st\.runId; \}/, '草案卡要把 runId 写进 DOM 快照');
  assert.match(tomorrow, /if\(apiOn\(\)\)\{ \$\$\("\.draft-card\[data-run-id\]", chatBody\)\.forEach/, 'rebindChat 要按 data-run-id 重绑历史草案卡');
  assert.match(tomorrow, /restorePlanCard\(host, card\.getAttribute\("data-run-id"\)\)/, '重绑走 restorePlanCard（服务端读回最新草案 + 监听）');
  assert.match(tomorrow, /if\(card\._planBound\)\{ return; \}/, '重绑要幂等，避免重复挂');
  assert.match(tomorrow, /S\.recoveredRun === open\.id[\s\S]{0,400}restorePlanCard\(host, open\.id\)/, '旧快照没有 runId 时，仍按唯一 open run 兜底复活');
});

/* ---------- ③ 验证码登录假入口：标注「暂未开放」+ 不再误报「太频繁」 ---------- */

test('③ user-login：SMS 未接入时入口标「暂未开放」并拦住点击/方向键/忘记密码引导', () => {
  assert.match(login, /SMS_DISABLED: '验证码登录暂未开放，请用「密码登录」；短信通道接入后就会开放。'/, 'ERROR_TEXT 要有 SMS_DISABLED 专用文案');
  assert.match(login, /if \(!SMS_ENABLED\) \{ showFormError\('SMS_DISABLED'\); return; \}/, '点验证码 tab / 发码前要拦截并说明');
  assert.match(login, /\$\('tabSms'\)\.setAttribute\('aria-disabled', 'true'\)/, '验证码 tab 要标 aria-disabled');
  assert.match(login, /\$\('tabSms'\)\.textContent = '验证码登录（暂未开放）'/, '验证码 tab 要可见标注「暂未开放」');
  assert.match(login, /\$\('forgotToSms'\)\.hidden = true/, '忘记密码不再引导去未开放的验证码登录');
  assert.match(login, /err && err\.code === 'SMS_DISABLED'\) \? '验证码登录暂未开放，请用「密码登录」' : '验证码发送太频繁，请稍后再试'/, '发码失败按真实原因说话，SMS_DISABLED 不再误报太频繁');
  assert.match(login, /function sendCode[\s\S]{0,200}if \(!SMS_ENABLED\) \{ showFormError\('SMS_DISABLED'\); return; \}/, 'sendCode 在发请求前就拦住');
});

/* ---------- ④ iPhone 推送/到点提醒：非 standalone 时给「添加到主屏幕」可执行指引 ---------- */

test('④ 我的 → 订阅推送：iOS 非主屏 PWA 时说明原因 + 给「添加到主屏幕」路径；建任务回执仍保留指引', () => {
  assert.match(tomorrow, /iP\(hone\|od\|ad\)/, '要识别 iPhone/iPad');
  assert.match(tomorrow, /iPhone\/iPad 的浏览器标签页收不到推送：点 Safari 分享按钮 →「添加到主屏幕」/, 'unsupported 文案要告诉 iPhone 用户怎么办');
  assert.match(tomorrow, /!navigator\.standalone/, '仅在非 standalone（浏览器标签页）时给该指引');
  assert.match(tomorrow, /iPhone 需先在 Safari 里「添加到主屏幕」，再从主屏打开/, '建任务/到点提醒回执也要保留同一指引');
});

/* ---------- ⑤ 触控目标：关键操作 ≥44px（today/user-login 的 CSS token 级修复） ---------- */

test('⑤ 触控目标：任务页/Feed/记忆批量/更多菜单/QA 选项/登录页链接都提到 ≥44px', () => {
  const tok = (s) => s.replace(/\s+/g, '');
  const html = tok(tomorrow + tomorrowCss + tomorrowPageCss);
  for (const [label, needle] of [
    ['任务卡 5 个操作', '.task-card.task-act{min-height:44px'],
    ['任务分组头折叠按钮', '#taskList.task-group-title{display:flex;align-items:center;width:100%;min-height:44px'],
    ['Feed 卡 CTA', '.fc-actions.btn{flex:1;min-width:96px;min-height:44px'],
    ['Feed 处置四钮', '.fc-disp{min-height:44px'],
    ['Feed 安静按钮', '.fc-quiet-btn{min-height:44px'],
    ['记忆批量按钮', '.ex-batch-bar.btn{min-height:44px'],
    ['记忆候选复选框热区', '.ex-check{display:flex;align-items:center;min-height:44px'],
    ['Feed 更多 ⋯', '.tb-more{flex:none;display:inline-flex;align-items:center;justify-content:center;width:44px;height:44px'],
    ['引导「试试」', '.ob-try-send{flex:none;min-height:44px'],
    ['语音模式按钮', '.vs-mode-btn{display:flex;align-items:center;gap:5px;min-height:44px'],
  ]) assert.ok(html.includes(tok(needle)), label + ' 未到 44px：' + needle);

  assert.match(qaSource, /\.qc-opt\{[^}]*min-height:44px/, 'QA 选项按钮 ≥44px');
  assert.match(qaSource, /\.qc-btn\{[^}]*min-height:44px/, 'QA 上/下一题/跳过按钮 ≥44px');
  assert.match(qaSource, /\.qc-other\{[^}]*min-height:44px/, 'QA 其他输入框 ≥44px');

  const log = tok(login);
  assert.ok(log.includes(tok('.segmented button{flex:1;position:relative;z-index:1;min-height:44px')), '登录方式 tab ≥44px');
  assert.ok(log.includes(tok('.link-btn{font-size:13.5px;color:var(--accent-text);font-weight:500;position:relative;min-height:36px')), '忘记密码/管理员开通等链接基础高度');
  assert.ok(log.includes(tok('.link-btn::after{content:"";position:absolute;left:0;right:0;top:-4px;bottom:-4px}')), '链接热区 + 上下 4px = 44px（不撑高整行）');
  assert.ok(log.includes(tok('.legal-link{color:var(--text);font-weight:600;font-size:12px;padding:2px 1px')), '协议链接基础样式');
  assert.ok(log.includes(tok('.legal-link::after{content:"";position:absolute;left:-6px;right:-6px;top:-10px;bottom:-10px}')), '协议/隐私链接热区抬到 44px');
});

/* ---------- 行数门：tomorrow.html 只许减不许增 ---------- */

test('行数门：tomorrow.html ≤ 11200（E1 瘦身后新门限，与 server/tck/today-tck.test.mjs 同一门限，本轮不得抬高）', () => {
  const lines = tomorrowHtmlSource().replace(/\r\n/g, '\n').split('\n');
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  assert.ok(lines.length <= 11200, 'tomorrow.html 行数 ' + lines.length + ' 超过门限 11200');
});
