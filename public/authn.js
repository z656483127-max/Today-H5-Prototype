(() => {
  'use strict';

  const ownerId = document.documentElement.dataset.authOwner;
  const apiRoot = '/api/tomorrow/authn/';
  const changeKey = 'tomorrow.authn.session-change';
  const nativeFetch = window.fetch.bind(window);
  let leaving = false;
  let rechecking;

  function clearOwnerCache() {
    if (!ownerId) return;
    const prefix = 'tomorrow.owner.' + ownerId + '.';
    try {
      for (let i = localStorage.length - 1; i >= 0; i--) {
        const key = localStorage.key(i);
        if (key?.startsWith(prefix)) localStorage.removeItem(key);
      }
    } catch {
      // Storage may be disabled. Server identity still controls access.
    }
  }

  function reload({ clear = false, broadcast = false } = {}) {
    if (leaving) return;
    leaving = true;
    document.documentElement.style.visibility = 'hidden';
    if (clear) clearOwnerCache();
    if (broadcast) {
      try { localStorage.setItem(changeKey, Date.now() + ':' + Math.random()); } catch {}
    }
    location.reload();
  }

  function goLogin() {
    if (leaving) return;
    leaving = true;
    document.documentElement.style.visibility = 'hidden';
    clearOwnerCache();
    try { localStorage.setItem(changeKey, Date.now() + ':' + Math.random()); } catch {}
    const here = (location.pathname || '') + (location.search || '');
    location.href = '/login?next=' + encodeURIComponent(here || '/');
  }

  function recheck() {
    if (!ownerId || leaving || rechecking) return;
    rechecking = nativeFetch(apiRoot + 'session', { cache: 'no-store', credentials: 'same-origin' })
      .then(async (response) => {
        if (response.status === 401 || response.status === 404) return goLogin();
        if (!response.ok) return;
        const session = await response.json();
        if (session.ownerId !== ownerId) goLogin();
      })
      .catch(() => {})
      .finally(() => { rechecking = undefined; });
  }

  if (ownerId) {
    window.fetch = (input, init) => {
      if (leaving) return Promise.reject(new Error('正在切换账号'));
      const url = new URL(input instanceof Request ? input.url : input, location.href);
      if (url.origin !== location.origin || !url.pathname.startsWith('/api/')) {
        return Promise.reject(new Error('账号会话仅可连接当前 Tomorrow 服务'));
      }
      const method = (init?.method || (input instanceof Request ? input.method : 'GET')).toUpperCase();
      const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
      headers.delete('x-p5-session');
      headers.set('x-tomorrow-owner', ownerId);
      if (method !== 'GET' && method !== 'HEAD') headers.set('X-Requested-With', 'fetch');
      return nativeFetch(input, { ...init, headers, cache: 'no-store', credentials: 'same-origin', redirect: 'error' }).then((response) => {
        if (response.status === 401 || response.status === 403) recheck();
        return response;
      });
    };
  }

  window.addEventListener('storage', (event) => {
    if (event.key === changeKey) {
      reload({ clear: !!ownerId });
    }
  });
  window.addEventListener('pagehide', (event) => {
    if (ownerId && event.persisted) document.documentElement.style.visibility = 'hidden';
  });
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) reload();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') recheck();
  });

  document.addEventListener('DOMContentLoaded', () => {
    const login = document.getElementById('auth-login');
    const password = document.getElementById('auth-password');
    const logout = document.getElementById('auth-logout');
    const status = document.getElementById('auth-status');
    if (!status) return;
    let submitting = false;

    async function action(name, body, control) {
      if (submitting || leaving) return false;
      submitting = true;
      control.disabled = true;
      status.textContent = '';
      const headers = { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' };
      if (ownerId) headers['x-tomorrow-owner'] = ownerId;
      try {
        const response = await nativeFetch(apiRoot + name, {
          method: 'POST', headers, body: JSON.stringify(body), credentials: 'same-origin', cache: 'no-store', redirect: 'error',
        });
        const result = await response.json().catch(() => ({}));
        if (!response.ok || result.ok !== true) {
          if (ownerId && (response.status === 401 || response.status === 403)) recheck();
          status.textContent = result.message || '操作未完成，请重试。';
          return false;
        }
        return true;
      } catch {
        status.textContent = '连接失败，请重试。';
        return false;
      } finally {
        submitting = false;
        control.disabled = false;
      }
    }

  function validNext(value) {
    if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//') || value.includes('://')) return null;
    return value;
  }

    login?.addEventListener('submit', async (event) => {
      event.preventDefault();
      const ok = await action('login', Object.fromEntries(new FormData(login)), login.querySelector('button'));
      if (!ok) return;
      const fromForm = login.querySelector('input[name="next"]')?.value;
      const fromUrl = new URLSearchParams(location.search || '').get('next');
      const next = validNext(fromForm || fromUrl);
      if (next) {
        if (leaving) return;
        leaving = true;
        document.documentElement.style.visibility = 'hidden';
        try { localStorage.setItem(changeKey, Date.now() + ':' + Math.random()); } catch {}
        location.href = next;
        return;
      }
      reload({ broadcast: true });
    });
    password?.addEventListener('submit', async (event) => {
      event.preventDefault();
      const ok = await action('password', Object.fromEntries(new FormData(password)), password.querySelector('button'));
      if (ok) {
        password.reset();
        status.textContent = '密码已修改。';
      }
    });
    logout?.addEventListener('click', async () => {
      if (await action('logout', {}, logout)) reload({ clear: true, broadcast: true });
    });
  });
})();
