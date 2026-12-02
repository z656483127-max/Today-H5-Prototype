import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderLoginPage, safeNext } from '../../../app/login/view.js';
// NOTE: the app/tomorrow.html route was reverted (Next.js forbids a public
// file and a page file on the same path); the authenticated /tomorrow.html
// render is the baseline authenticated-page render, covered by its own tests.

const client = readFileSync(new URL('../../../public/authn.js', import.meta.url), 'utf8');

test('login page: default render keeps the DOM contract and the new asset names', () => {
  const html = renderLoginPage();
  assert.match(html, /id="auth-login" method="post" action="\/api\/tomorrow\/authn\/login"/);
  assert.match(html, /name="username"/);
  assert.match(html, /name="password" type="password"/);
  assert.match(html, /<p role="status" id="auth-status"><\/p>/);
  assert.ok(html.includes('/authn.css'));
  assert.ok(html.includes('/authn.js'));
  assert.doesNotMatch(html, /muse-authn/);
  assert.doesNotMatch(html, /muse/i);
  assert.doesNotMatch(html, /name="next"/);
});

test('login page: each known error code renders its message, unknown codes render nothing', () => {
  const cases = {
    'authn.invalid_credentials': '账号或密码错误',
    'authn.rate_limited': '登录尝试过多，请稍后重试',
    'authn.invalid_input': '请输入有效账号和密码',
    'authn.unavailable': '登录服务暂时不可用',
    'authn.account_suspended': '账号已被停用，请联系管理员',
  };
  for (const [code, message] of Object.entries(cases)) {
    assert.ok(renderLoginPage({ error: code }).includes(message), code);
  }
  const unknown = renderLoginPage({ error: 'authn.nope' });
  assert.match(unknown, /<p role="status" id="auth-status"><\/p>/);
});

test('login page: valid next renders a hidden input, invalid next renders none', () => {
  const valid = renderLoginPage({ next: '/tomorrow.html?tab=tasks' });
  assert.match(valid, /<input type="hidden" name="next" value="\/tomorrow\.html\?tab=tasks">/);
  for (const bad of ['//evil.test', 'https://evil.test', 'javascript:alert(1)', '']) {
    assert.doesNotMatch(renderLoginPage({ next: bad }), /name="next"/, bad || '(empty)');
  }
  const escaped = renderLoginPage({ next: '/tomorrow.html?tab=tasks&x="><script>' });
  assert.doesNotMatch(escaped, /"><script>/);
});

test('login page: unavailable renders the alert and no form', () => {
  const html = renderLoginPage({ unavailable: true });
  assert.match(html, /登录服务暂不可用/);
  assert.doesNotMatch(html, /id="auth-login"/);
});

test('login page: safeNext accepts same-origin paths and falls back to /', () => {
  assert.equal(safeNext('/tomorrow.html?tab=tasks'), '/tomorrow.html?tab=tasks');
  assert.equal(safeNext('/'), '/');
  assert.equal(safeNext('//evil'), '/');
  assert.equal(safeNext('https://x'), '/');
  assert.equal(safeNext(''), '/');
  assert.equal(safeNext(null), '/');
  assert.equal(safeNext(undefined), '/');
  // Backslash is a slash under WHATWG URL parsing (review M-1).
  assert.equal(safeNext('/\\evil.com'), '/');
  assert.equal(safeNext('/foo\\bar'), '/');
});

function runLoginClient({ search, formNext }) {
  const broadcasts = [];
  const localStorage = {
    setItem: (key) => { broadcasts.push(key); },
    getItem: () => null,
    removeItem: () => {},
    key: () => null,
    length: 0,
  };
  const documentElement = { dataset: {}, style: {} };
  const listeners = new Map();
  const status = { textContent: '' };
  const button = { disabled: false };
  const loginForm = {
    _entries: [['username', 'alice'], ['password', 'secret123']],
    addEventListener(name, fn) { listeners.set('login-' + name, fn); },
    querySelector(sel) {
      if (sel === 'button') return button;
      if (sel === 'input[name="next"]') return formNext === undefined ? null : { value: formNext };
      return null;
    },
  };
  const document = {
    documentElement,
    addEventListener(name, fn) { listeners.set('doc-' + name, fn); },
    getElementById(id) {
      if (id === 'auth-login') return loginForm;
      if (id === 'auth-status') return status;
      return null;
    },
  };
  const window = {
    addEventListener() {},
    fetch: async (input) => {
      if (String(input).endsWith('/authn/login')) {
        return Response.json({ ok: true, ownerId: 'account-a', username: 'alice' });
      }
      return Response.json({ ok: false }, { status: 404 });
    },
  };
  let reloads = 0;
  const location = {
    origin: 'http://localhost',
    href: 'http://localhost/login' + search,
    pathname: '/login',
    search,
    reload() { reloads++; },
  };
  class FakeFormData {
    constructor(form) { this._entries = form._entries || []; }
    [Symbol.iterator]() { return this._entries[Symbol.iterator](); }
  }
  vm.runInNewContext(client, {
    window, document, location, localStorage,
    URL, Headers, Request, URLSearchParams, FormData: FakeFormData, Date, Math,
  });
  listeners.get('doc-DOMContentLoaded')();
  return {
    listeners, location, broadcasts,
    get reloads() { return reloads; },
  };
}

test('login client: successful login navigates to a valid next instead of reloading', async () => {
  const run = runLoginClient({ search: '?next=/tomorrow.html?tab=tasks' });
  await run.listeners.get('login-submit')({ preventDefault() {} });
  assert.equal(run.location.href, '/tomorrow.html?tab=tasks');
  assert.equal(run.reloads, 0);
  assert.deepEqual(run.broadcasts, ['tomorrow.authn.session-change']);
});

test('login client: successful login falls back to reload when next is invalid', async () => {
  const run = runLoginClient({ search: '?next=https://evil.test' });
  await run.listeners.get('login-submit')({ preventDefault() {} });
  assert.equal(run.location.href, 'http://localhost/login?next=https://evil.test');
  assert.equal(run.reloads, 1);
});

test('login client: successful login honours the hidden next input in the form', async () => {
  const run = runLoginClient({ search: '', formNext: '/tomorrow.html?tab=memory' });
  await run.listeners.get('login-submit')({ preventDefault() {} });
  assert.equal(run.location.href, '/tomorrow.html?tab=memory');
  assert.equal(run.reloads, 0);
});
