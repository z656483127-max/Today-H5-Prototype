import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderAuthenticatedMuse, renderLogin } from '../../../app/authenticated-muse/view.js';
import { assembleTomorrowPage } from '../../../app/authenticated-muse/assemble.js';

const template = assembleTomorrowPage(
  readFileSync(new URL('../../../public/tomorrow.html', import.meta.url), 'utf8'),
  (rel) => readFileSync(new URL('../../../public/' + rel, import.meta.url), 'utf8'),
);
const client = readFileSync(new URL('../../../public/authn.js', import.meta.url), 'utf8');

test('authn Muse: anonymous document and authenticated template have disjoint storage access', () => {
  const login = renderLogin();
  assert.match(login, /id="auth-login" method="post"/);
  assert.doesNotMatch(login, /id="composer"|localStorage|data-auth-owner/);

  const first = renderAuthenticatedMuse(template, { ownerId: 'account-a', username: 'A <B>' });
  const second = renderAuthenticatedMuse(template, { ownerId: 'account-b', username: 'B' });
  for (const [html, owner] of [[first, 'account-a'], [second, 'account-b']]) {
    assert.ok(html.includes('data-auth-owner="' + owner + '"'));
    for (const key of ['tomorrow.v1', 'tm-layout-adopted', 'tm-brief-len']) {
      assert.ok(html.includes('tomorrow.owner.' + owner + '.' + key), key);
    }
    assert.doesNotMatch(html, /localStorage\.(?:getItem|setItem)\((?:"tomorrow\.v1"|"tm-layout-adopted"|'tm-brief-len')/);
    assert.doesNotMatch(html, /fetch\(b \+ "\/api\/tomorrow\/session"/);
    assert.match(html, /id="auth-logout"/);
    assert.match(html, /id="auth-password" method="post"/);
  }
  assert.ok(first.includes('A &lt;B&gt;'));
  assert.ok(!second.includes('tomorrow.owner.account-a.'));
});

test('authn Muse: API transport binds requests to the rendered owner and clears stale cache on account change', async () => {
  const sessions = [
    { key: 'tomorrow.owner.account-a.tomorrow.v1', value: 'old owner data' },
    { key: 'tomorrow.owner.account-b.tomorrow.v1', value: 'active owner data' },
    { key: 'tomorrow.v1', value: 'legacy data' },
  ];
  const calls = [];
  let reloads = 0;
  let checkSession;
  const sessionRechecked = new Promise((resolve) => { checkSession = resolve; });
  const broadcasts = [];
  const localStorage = {
    get length() { return sessions.length; },
    key: (index) => sessions[index]?.key,
    removeItem: (key) => sessions.splice(sessions.findIndex((row) => row.key === key), 1),
    setItem: (key, value) => { broadcasts.push(key + '=' + value); },
  };
  const documentElement = { dataset: { authOwner: 'account-a' }, style: {} };
  const document = { documentElement, addEventListener() {} };
  const window = {
    addEventListener() {},
    fetch(input, init) {
      calls.push({ input, init });
      if (input === '/api/tomorrow/authn/session') {
        checkSession();
        return Promise.resolve(Response.json({ ok: true, ownerId: 'account-b' }));
      }
      return Promise.resolve(Response.json({ ok: false }, { status: 403 }));
    },
  };
  const location = {
    origin: 'http://localhost',
    href: 'http://localhost/tomorrow.html',
    pathname: '/tomorrow.html',
    search: '',
    reload() { reloads++; },
  };
  vm.runInNewContext(client, { window, document, location, localStorage, URL, Headers, Request, Date, Math });
  await assert.rejects(window.fetch('https://external.invalid/api/chat'), /当前 Tomorrow 服务/);
  assert.equal(calls.length, 0);
  const reply = await window.fetch('/api/chat', { method: 'POST', body: '{"text":"hello"}', headers: { 'x-p5-session': 'legacy' } });
  assert.equal(reply.status, 403);
  await sessionRechecked;
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls[0].init.headers.get('x-p5-session'), null);
  assert.equal(calls[0].init.headers.get('x-tomorrow-owner'), 'account-a');
  assert.equal(calls[0].init.headers.get('x-requested-with'), 'fetch');
  assert.equal(calls[0].init.body, '{"text":"hello"}');
  assert.equal(calls[0].init.credentials, 'same-origin');
  assert.equal(calls[0].init.redirect, 'error');
  assert.equal(reloads, 0);
  assert.equal(location.href, '/login?next=' + encodeURIComponent('/tomorrow.html'));
  assert.equal(broadcasts.length, 1);
  assert.ok(broadcasts[0].startsWith('tomorrow.authn.session-change='));
  assert.equal(documentElement.style.visibility, 'hidden');
  assert.deepEqual(sessions.map((row) => row.key), ['tomorrow.owner.account-b.tomorrow.v1', 'tomorrow.v1']);
});

test('authn Muse: a page entering BFCache conceals account content before it can be restored', () => {
  const events = new Map();
  const documentElement = { dataset: { authOwner: 'account-a' }, style: {} };
  const document = { documentElement, addEventListener() {} };
  const window = { addEventListener(name, listener) { events.set(name, listener); }, fetch() {} };
  let reloads = 0;
  const location = { reload() { reloads++; } };
  vm.runInNewContext(client, { window, document, location });
  events.get('pagehide')({ persisted: true });
  assert.equal(documentElement.style.visibility, 'hidden');
  assert.equal(reloads, 0);
  events.get('pageshow')({ persisted: true });
  assert.equal(reloads, 1);
});
